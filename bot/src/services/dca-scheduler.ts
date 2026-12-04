import { eq, lte, and, sql, inArray } from 'drizzle-orm';
import { db, dcaSchedules, orders, watchedOrders, getUser } from './database';
import { createQuote, createOrder } from './sideshift-client';
import logger from './logger';
import { errorRecoveryManager, DCARecoveryStrategy, type RecoveryContext } from '../utils/error-recovery';

const MAX_PROCESSING_TIME_MINUTES = parseInt(process.env['DCA_MAX_PROCESSING_TIME_MINUTES'] ?? '10', 10);
const SCHEDULER_CHECK_INTERVAL_MS = parseInt(process.env['DCA_SCHEDULER_CHECK_INTERVAL_MS'] ?? '60000', 10);

export class DCAScheduler {
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.intervalId = setInterval(() => this.processSchedules(), SCHEDULER_CHECK_INTERVAL_MS);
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
    try {
      const now = new Date();

      const dueSchedules = await db
        .select()
        .from(dcaSchedules)
        .where(and(eq(dcaSchedules.isActive, 1), lte(dcaSchedules.nextExecutionAt, now)));

      if (dueSchedules.length > 0) {
        const lockTime = new Date(Date.now() + MAX_PROCESSING_TIME_MINUTES * 60 * 1000);
        const ids = dueSchedules.map((s) => s.id);

        await db
          .update(dcaSchedules)
          .set({ nextExecutionAt: lockTime })
          .where(inArray(dcaSchedules.id, ids));
      }

      logger.info(`Checking DCA schedules: found ${dueSchedules.length} due.`);

      for (const schedule of dueSchedules) {
        this.executeScheduleWithRecovery(schedule).catch((error) => {
          logger.error(`Unrecoverable error in DCA ${schedule.id}`, error);
        });
      }
    } catch (e) {
      logger.error('Error in DCA loop', e);
    }
  }

  private async executeScheduleWithRecovery(schedule: any): Promise<void> {
    const execTimestamp = schedule.nextExecutionAt instanceof Date
      ? schedule.nextExecutionAt.getTime()
      : new Date(schedule.nextExecutionAt).getTime();
    const idempotencyKey = `dca_${schedule.id}_${execTimestamp}`;

    await errorRecoveryManager.executeWithRecovery(
      `DCA Schedule ${schedule.id}`,
      async (context: RecoveryContext) => {
        await this.executeSchedule(schedule, context);
      },
      idempotencyKey
    );
  }

  private async executeSchedule(schedule: any, context?: RecoveryContext) {
    try {
      const user = await getUser(Number(schedule.telegramId));
      if (!user?.walletAddress) {
        logger.warn(`Skipping DCA ${schedule.id}: No wallet address`);
        await this.releaseLock(schedule.id, schedule.intervalHours);
        return;
      }

      const amount = parseFloat(String(schedule.amountPerOrder));
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error(`Invalid amountPerOrder for DCA schedule ${schedule.id}`);
      }

      const quote = await createQuote(
        schedule.fromAsset,
        schedule.fromNetwork,
        schedule.toAsset,
        schedule.toNetwork,
        amount
      );

      if (quote.error) {
        throw new Error(`Quote error: ${quote.error.message}`);
      }

      const order = await createOrder(quote.id, user.walletAddress, user.walletAddress);

      if (!order.id) {
        throw new Error('Failed to create order - no order ID returned');
      }

      if (context) {
        errorRecoveryManager.registerRollback(context, {
          operation: 'cleanup_partial_order',
          execute: async () => {
            logger.info(`[Rollback] Cleaning up partial order for schedule ${schedule.id}`);
          },
        });
      }

      await db.transaction(async (tx) => {
        const depositAddr =
          typeof order.depositAddress === 'string'
            ? order.depositAddress
            : order.depositAddress?.address;
        const depositMemo =
          typeof order.depositAddress === 'object'
            ? order.depositAddress?.memo
            : null;

        if (!depositAddr) {
          throw new Error('Missing deposit address in order response');
        }

        await tx.insert(orders).values({
          telegramId: schedule.telegramId,
          sideshiftOrderId: order.id,
          quoteId: quote.id,
          fromAsset: schedule.fromAsset,
          fromNetwork: schedule.fromNetwork,
          fromAmount: schedule.amountPerOrder,
          toAsset: schedule.toAsset,
          toNetwork: schedule.toNetwork,
          settleAmount: String(quote.settleAmount ?? '0'),
          depositAddress: depositAddr,
          depositMemo: depositMemo || null,
          status: 'pending',
        });

        if (context) {
          errorRecoveryManager.registerRollback(context, {
            operation: 'cleanup_orders_table',
            execute: async () => {
              logger.info(`[Rollback] Removing order ${order.id} from database`);
            },
          });
        }

        await tx
          .insert(watchedOrders)
          .values({
            telegramId: schedule.telegramId,
            sideshiftOrderId: order.id,
            lastStatus: 'pending',
          })
          .onConflictDoNothing();

        const nextExecution = this.calculateNextExecution(schedule.intervalHours);
        await tx
          .update(dcaSchedules)
          .set({
            ordersExecuted: sql`orders_executed + 1`,
            nextExecutionAt: nextExecution,
          })
          .where(eq(dcaSchedules.id, schedule.id));
      });

      logger.info(`Executed DCA Schedule #${schedule.id}, Order: ${order.id}`);
    } catch (error) {
      const recovery = await DCARecoveryStrategy.handleDCAFailure(
        schedule.id,
        schedule.telegramId,
        error,
        async (scheduleId, nextExecution) => {
          await db
            .update(dcaSchedules)
            .set({ nextExecutionAt: nextExecution })
            .where(eq(dcaSchedules.id, Number(scheduleId)));
        }
      );

      logger.warn(`[DCA Recovery] Schedule ${schedule.id}: ${recovery.strategy} - ${recovery.action}`, {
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
    const hours = Number.isFinite(Number(intervalHours)) && Number(intervalHours) > 0 ? Number(intervalHours) : 24;
    return new Date(Date.now() + hours * 60 * 60 * 1000);
  }
}