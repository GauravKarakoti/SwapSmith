import { eq, lte, and, sql, inArray } from 'drizzle-orm';
import { db, dcaSchedules, orders, watchedOrders, getUser } from './database';
import { createQuote, createOrder } from './sideshift-client';
import logger from './logger';
import {
  errorRecoveryManager,
  DCARecoveryStrategy,
  type RecoveryContext,
} from '../utils/error-recovery';

const MAX_PROCESSING_TIME_MINUTES = Number.parseInt(
  process.env['DCA_MAX_PROCESSING_TIME_MINUTES'] ?? '10',
  10
);
const SCHEDULER_CHECK_INTERVAL_MS = Number.parseInt(
  process.env['DCA_SCHEDULER_CHECK_INTERVAL_MS'] ?? '60000',
  10
);

export class DCAScheduler {
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isProcessing = false;

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    void this.processSchedules();
    this.intervalId = setInterval(() => {
      void this.processSchedules();
    }, SCHEDULER_CHECK_INTERVAL_MS);
    logger.info('DCA Scheduler started');
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    logger.info('DCA Scheduler stopped');
  }

  async processSchedules() {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      const now = new Date();

      const dueSchedules = await db
        .select()
        .from(dcaSchedules)
        .where(and(eq(dcaSchedules.isActive, 1), lte(dcaSchedules.nextExecutionAt, now)));

      if (dueSchedules.length > 0) {
        const lockTime = new Date(
          Date.now() + (Number.isFinite(MAX_PROCESSING_TIME_MINUTES) ? MAX_PROCESSING_TIME_MINUTES : 10) * 60 * 1000
        );
        const ids = dueSchedules.map((s) => s.id);

        await db
          .update(dcaSchedules)
          .set({ nextExecutionAt: lockTime })
          .where(inArray(dcaSchedules.id, ids));
      }

      logger.info(`Checking DCA schedules: found ${dueSchedules.length} due.`);

      await Promise.allSettled(
        dueSchedules.map((schedule) => this.executeScheduleWithRecovery(schedule))
      );
    } catch (e) {
      logger.error('Error in DCA loop', e);
    } finally {
      this.isProcessing = false;
    }
  }

  private async executeScheduleWithRecovery(schedule: Record<string, unknown>): Promise<void> {
    const rawExec = schedule.nextExecutionAt;
    const execTimestamp =
      rawExec instanceof Date ? rawExec.getTime() : new Date(String(rawExec)).getTime();
    const idempotencyKey = `dca_${schedule.id}_${execTimestamp}`;

    await errorRecoveryManager.executeWithRecovery(
      `DCA Schedule ${schedule.id}`,
      async (context: RecoveryContext) => {
        await this.executeSchedule(schedule, context);
      },
      idempotencyKey
    );
  }

  private async executeSchedule(schedule: Record<string, unknown>, context?: RecoveryContext) {
    const scheduleId = Number(schedule.id);
    const telegramId = Number(schedule.telegramId);
    const intervalHours = Number(schedule.intervalHours);

    try {
      const user = await getUser(telegramId);
      if (!user?.walletAddress) {
        logger.warn(`Skipping DCA ${scheduleId}: No wallet address`);
        await this.releaseLock(scheduleId, intervalHours);
        return;
      }

      const amount = Number.parseFloat(String(schedule.amountPerOrder));
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error(`Invalid amountPerOrder for DCA schedule ${scheduleId}`);
      }

      const quote = await createQuote(
        String(schedule.fromAsset),
        String(schedule.fromNetwork),
        String(schedule.toAsset),
        String(schedule.toNetwork),
        amount
      );

      if (quote.error) {
        throw new Error(`Quote error: ${quote.error.message}`);
      }

      const order = await createOrder(quote.id, user.walletAddress, user.walletAddress);
      if (!order.id) {
        throw new Error('Failed to create order - no order ID returned');
      }

      const depositAddr =
        typeof order.depositAddress === 'string'
          ? order.depositAddress
          : order.depositAddress?.address;
      const depositMemo =
        typeof order.depositAddress === 'object' ? order.depositAddress?.memo : null;

      if (!depositAddr) {
        throw new Error('Missing deposit address in order response');
      }

      if (context) {
        errorRecoveryManager.registerRollback(context, {
          operation: 'cleanup_orders_table',
          execute: async () => {
            logger.info(`[Rollback] Removing order ${order.id} from database`);
          },
        });
      }

      await db.transaction(async (tx) => {
        await tx.insert(orders).values({
          telegramId,
          sideshiftOrderId: order.id,
          quoteId: quote.id,
          fromAsset: String(schedule.fromAsset),
          fromNetwork: String(schedule.fromNetwork),
          fromAmount: String(schedule.amountPerOrder),
          toAsset: String(schedule.toAsset),
          toNetwork: String(schedule.toNetwork),
          settleAmount: String(quote.settleAmount ?? '0'),
          depositAddress: depositAddr,
          depositMemo: depositMemo || null,
          status: 'pending',
        });

        await tx
          .insert(watchedOrders)
          .values({
            telegramId,
            sideshiftOrderId: order.id,
            lastStatus: 'pending',
          })
          .onConflictDoNothing();

        const nextExecution = this.calculateNextExecution(intervalHours);
        await tx
          .update(dcaSchedules)
          .set({
            ordersExecuted: sql`${dcaSchedules.ordersExecuted} + 1`,
            nextExecutionAt: nextExecution,
          })
          .where(eq(dcaSchedules.id, scheduleId));
      });

      logger.info(`Executed DCA Schedule #${scheduleId}, Order: ${order.id}`);
    } catch (error) {
      const recovery = await DCARecoveryStrategy.handleDCAFailure(
        scheduleId,
        telegramId,
        error,
        async (id, nextExecution) => {
          await db
            .update(dcaSchedules)
            .set({ nextExecutionAt: nextExecution })
            .where(eq(dcaSchedules.id, Number(id)));
        }
      );

      logger.warn(`[DCA Recovery] Schedule ${scheduleId}: ${recovery.strategy} - ${recovery.action}`, {
        error: error instanceof Error ? error.message : error,
        nextRetry: recovery.nextRetry?.toISOString(),
      });
    }
  }

  private async releaseLock(scheduleId: number, intervalHours: number): Promise<void> {
    const nextExecution = this.calculateNextExecution(intervalHours);
    await db
      .update(dcaSchedules)
      .set({ nextExecutionAt: nextExecution })
      .where(eq(dcaSchedules.id, scheduleId));
  }

  private calculateNextExecution(intervalHours: number): Date {
    const hours =
      Number.isFinite(intervalHours) && intervalHours > 0 ? intervalHours : 24;
    return new Date(Date.now() + hours * 60 * 60 * 1000);
  }
}
