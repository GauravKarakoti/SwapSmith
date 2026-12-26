import { Telegraf } from 'telegraf';
import { eq, and } from 'drizzle-orm';
import { db, stakeOrders, type StakeOrder } from '../services/database';
import { getOrderStatus } from '../services/sideshift-client';
import logger, { handleError } from '../services/logger';
import {
  buildStakingTransaction,
  isAutoStakingAvailable,
  getEstimatedStakingFee,
  formatStakingInstructions,
} from '../services/stake-client';
import { getOptimizationRecommendation } from '../../../shared/services/gas-estimator';

const CHECK_INTERVAL_MS = 2 * 60 * 1000;
const SIDESHIFT_IP = process.env['SIDESHIFT_CLIENT_IP'] || '127.0.0.1';

export class StakeOrderWorker {
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isChecking = false;
  private bot: Telegraf | null = null;

  public start(telegrafBot: Telegraf) {
    if (this.isRunning) {
      logger.warn('[StakeWorker] start() called but worker is already running.');
      return;
    }

    this.bot = telegrafBot;
    this.isRunning = true;

    logger.info('🚀 [StakeWorker] Starting Stake Order Worker...');
    void this.checkAndProcessStakeOrders();

    this.intervalId = setInterval(() => {
      void this.checkAndProcessStakeOrders();
    }, CHECK_INTERVAL_MS);
  }

  public stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    this.bot = null;
    logger.info('🛑 [StakeWorker] Stake Order Worker stopped.');
  }

  private async safeSendMessage(chatId: number, text: string): Promise<void> {
    if (!this.bot || !Number.isFinite(chatId)) return;
    try {
      await this.bot.telegram.sendMessage(chatId, text, { parse_mode: 'Markdown' });
    } catch (err) {
      logger.error('[StakeWorker] Failed to send Telegram notification:', err);
    }
  }

  private async checkAndProcessStakeOrders(): Promise<void> {
    if (this.isChecking) return;
    this.isChecking = true;

    try {
      const pendingOrders = await db
        .select()
        .from(stakeOrders)
        .where(eq(stakeOrders.stakeStatus, 'pending'));

      if (pendingOrders.length === 0) return;
      logger.info(`🔍 [StakeWorker] Evaluating ${pendingOrders.length} pending stake orders...`);

      for (const order of pendingOrders) {
        await this.processStakeOrder(order);
      }
    } catch (error) {
      await handleError(
        'StakeOrderCheckError',
        { error: error instanceof Error ? error.message : 'Unknown error' },
        undefined,
        false,
        'medium'
      );
    } finally {
      this.isChecking = false;
    }
  }

  private async processStakeOrder(order: StakeOrder): Promise<void> {
    try {
      const swapStatus = await getOrderStatus(order.sideshiftOrderId, SIDESHIFT_IP);

      if (swapStatus.status !== order.swapStatus) {
        await db
          .update(stakeOrders)
          .set({
            swapStatus: swapStatus.status,
            settleAmount: swapStatus.settleAmount
              ? swapStatus.settleAmount.toString()
              : order.settleAmount,
          })
          .where(eq(stakeOrders.id, order.id));

        await this.notifySwapStatusChange(order, swapStatus.status);
      }

      if (swapStatus.status === 'settled' && order.stakeStatus === 'pending') {
        await this.executeStakingSafely(order, swapStatus);
      }
    } catch (error) {
      logger.error(`[StakeWorker] ❌ Error processing stake order ${order.id}:`, error);

      await db
        .update(stakeOrders)
        .set({ stakeStatus: 'failed' })
        .where(eq(stakeOrders.id, order.id));

      await this.safeSendMessage(
        Number(order.telegramId),
        `❌ *Stake Order Failed*\n\n` +
          `Order ID: \`${order.sideshiftOrderId}\`\n` +
          `Error: ${error instanceof Error ? error.message : 'Unknown error'}\n\n` +
          `Your swapped tokens have been safely deposited to your wallet, but automated staking failed.`
      );
    }
  }

  private async executeStakingSafely(
    order: StakeOrder,
    swapStatus: { settleAmount?: string | number | null }
  ): Promise<void> {
    const claimed = await db
      .update(stakeOrders)
      .set({ stakeStatus: 'processing' })
      .where(and(eq(stakeOrders.id, order.id), eq(stakeOrders.stakeStatus, 'pending')))
      .returning();

    if (claimed.length === 0) {
      logger.warn(
        `⚠️ [StakeWorker] Order #${order.id} is already being processed or was cancelled.`
      );
      return;
    }

    const settleAmount = String(swapStatus.settleAmount ?? order.settleAmount ?? '0');
    const canAutoStake = isAutoStakingAvailable(order.stakeProtocol, order.stakeNetwork);

    const gasRecommendation = await getOptimizationRecommendation(
      order.stakeNetwork,
      undefined,
      false
    );
    if (gasRecommendation.method === 'timing' && gasRecommendation.canOptimize) {
      logger.info(
        `[StakeWorker] ⏳ High gas detected on ${order.stakeNetwork}. Delaying staking for order ${order.id}.`
      );
      await db
        .update(stakeOrders)
        .set({ stakeStatus: 'pending' })
        .where(eq(stakeOrders.id, order.id));
      return;
    }

    if (canAutoStake && order.stakeAddress) {
      logger.info(
        `[StakeWorker] ⚡ Attempting auto-stake for order ${order.id} on ${order.stakeProtocol}`
      );

      try {
        const stakeTx = await buildStakingTransaction(
          order.stakeProtocol,
          settleAmount,
          order.stakeAddress,
          order.depositAddress || ''
        );
        const estimatedFee = getEstimatedStakingFee(order.stakeProtocol, settleAmount);

        await db
          .update(stakeOrders)
          .set({ stakeStatus: 'submitted' })
          .where(eq(stakeOrders.id, order.id));

        await this.notifyStakingProcessing(order, settleAmount, estimatedFee, stakeTx);
        return;
      } catch (stakingError) {
        logger.error(`[StakeWorker] Error building staking tx for ${order.id}:`, stakingError);
        await db
          .update(stakeOrders)
          .set({ stakeStatus: 'pending' })
          .where(eq(stakeOrders.id, order.id));
        await this.provideManualStakingInstructions(order, settleAmount);
        return;
      }
    }

    await db
      .update(stakeOrders)
      .set({ stakeStatus: 'pending' })
      .where(eq(stakeOrders.id, order.id));
    await this.provideManualStakingInstructions(order, settleAmount);
  }

  private async provideManualStakingInstructions(
    order: StakeOrder,
    settleAmount: string
  ): Promise<void> {
    const instructionsMessage = formatStakingInstructions(order as never, settleAmount);
    await this.safeSendMessage(Number(order.telegramId), instructionsMessage);
  }

  private async notifyStakingProcessing(
    order: StakeOrder,
    settleAmount: string,
    estimatedFee: number,
    stakeTx: { to: string; data: string; value: string }
  ): Promise<void> {
    await this.safeSendMessage(
      Number(order.telegramId),
      `⚙️ *Staking in Progress*\n\n` +
        `*Order:* \`${order.sideshiftOrderId}\`\n` +
        `*Amount:* ${settleAmount} ${order.stakeAsset}\n` +
        `*Protocol:* ${order.stakeProtocol}\n` +
        `*Network:* ${order.stakeNetwork}\n\n` +
        `📊 *Transaction Details:*\n` +
        `To: \`${stakeTx.to}\`\n` +
        `Est. Fee: $${estimatedFee.toFixed(2)}\n\n` +
        `⏳ The transaction has been submitted automatically.\n` +
        `I'll notify you the moment it confirms on-chain!`
    );
  }

  private async notifySwapStatusChange(order: StakeOrder, newStatus: string): Promise<void> {
    const emojiMap: Record<string, string> = {
      waiting: '⏳',
      pending: '⏳',
      processing: '⚙️',
      settling: '📤',
      settled: '✅',
      refunded: '↩️',
      expired: '⏰',
      failed: '❌',
    };

    const emoji = emojiMap[newStatus] || '🔔';
    let statusMessage = '';
    if (newStatus === 'settled') {
      statusMessage =
        '\n\nGreat news! Your cross-chain swap is complete. Preparing to route your tokens to the staking contract...';
    } else if (newStatus === 'failed') {
      statusMessage =
        '\n\n⚠️ Your swap failed. Funds will be refunded to your original address.';
    } else if (newStatus === 'refunded') {
      statusMessage =
        "\n\n✅ Refund initiated. You'll receive your original tokens shortly.";
    }

    await this.safeSendMessage(
      Number(order.telegramId),
      `${emoji} *Swap & Stake Update*\n\n` +
        `*Bridge Order:* \`${order.sideshiftOrderId}\`\n` +
        `*Status:* ${newStatus.toUpperCase()}\n` +
        `*From:* ${order.fromAmount} ${order.fromAsset}\n` +
        `*To:* ${order.stakeAsset} (${order.stakeProtocol})\n` +
        `*Destination:* ${order.stakeNetwork}` +
        statusMessage
    );
  }
}

export const stakeOrderWorker = new StakeOrderWorker();
