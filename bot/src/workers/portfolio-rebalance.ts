import { Telegraf } from 'telegraf';
import { checkAndRebalancePortfolios, executePortfolioRebalance } from '../services/portfolio-rebalancer';
import { analyzePortfolioDrift } from '../services/portfolio-analyzer';
import logger from '../services/logger';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;

export class PortfolioRebalanceWorker {
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isChecking = false;
  private bot: Telegraf | null = null;

  public async start(bot: Telegraf) {
    if (this.isRunning) return;
    this.isRunning = true;
    this.bot = bot;

    logger.info('🚀 Starting Portfolio Rebalance Worker...');
    this.checkPortfolios();

    this.intervalId = setInterval(() => {
      this.checkPortfolios();
    }, CHECK_INTERVAL_MS);
  }

  public stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    logger.info('🛑 Portfolio Rebalance Worker stopped.');
  }

  private async checkPortfolios() {
    if (this.isChecking) {
      logger.debug('⏳ Skipping portfolio check — previous cycle still running.');
      return;
    }

    this.isChecking = true;
    try {
      logger.info('🔍 Checking portfolios for rebalancing...');
      const result = await checkAndRebalancePortfolios();
      logger.info(`✅ Portfolio check complete: ${result.checked} checked, ${result.rebalanced} rebalanced`);

      if (result.errors.length > 0) {
        logger.warn(`⚠️ Portfolio rebalance errors: ${result.errors.join(', ')}`);
      }
    } catch (error) {
      logger.error('❌ Error in Portfolio Rebalance Worker:', error);
    } finally {
      this.isChecking = false;
    }
  }

  public async triggerRebalance(
    portfolioTargetId: number,
    telegramId?: number,
    settleAddress?: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      logger.info(`🔄 Manual rebalance triggered for portfolio ${portfolioTargetId}`);
      const analysis = await analyzePortfolioDrift(portfolioTargetId);

      if (!analysis) {
        return { success: false, message: 'Portfolio not found' };
      }

      if (!analysis.needsRebalance) {
        return {
          success: true,
          message: `Portfolio is within threshold. Total drift: ${analysis.totalDrift.toFixed(2)}%`,
        };
      }

      const result = await executePortfolioRebalance(portfolioTargetId, 'manual', settleAddress);

      if (this.bot && telegramId) {
        const message = this.formatRebalanceMessage(result);
        try {
          await this.bot.telegram.sendMessage(telegramId, message, { parse_mode: 'Markdown' });
        } catch (err) {
          logger.error('Failed to send Telegram notification:', err);
        }
      }

      return {
        success: result.success,
        message: result.success
          ? `Rebalanced successfully! ${result.swapsExecuted.length} swaps executed.`
          : `Rebalancing failed: ${result.error || 'Unknown error'}`,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error('❌ Manual rebalance error:', error);
      return { success: false, message: errorMessage };
    }
  }

  private formatRebalanceMessage(
    result: Awaited<ReturnType<typeof executePortfolioRebalance>>
  ): string {
    let message = `📊 *Portfolio Rebalanced*\n\n`;
    message += `Status: ${result.success ? '✅ Success' : '❌ Failed'}\n`;
    message += `Swaps Executed: ${result.swapsExecuted.length}\n\n`;

    if (result.swapsExecuted.length > 0) {
      message += `*Swaps:*\n`;
      for (const swap of result.swapsExecuted) {
        const statusIcon = swap.status === 'completed' ? '✅' : '❌';
        message += `${statusIcon} ${swap.fromAmount} ${swap.fromAsset} → ${swap.toAmount} ${swap.toAsset}\n`;
      }
    }

    if (result.error) {
      message += `\n⚠️ Error: ${result.error}`;
    }

    return message;
  }
}

export const portfolioRebalanceWorker = new PortfolioRebalanceWorker();
