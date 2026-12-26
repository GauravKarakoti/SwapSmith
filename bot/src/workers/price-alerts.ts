import { Telegraf } from 'telegraf';
import axios from 'axios';
import { and, eq } from 'drizzle-orm';
import { db, priceAlerts, type PriceAlert, type User } from '../services/database';
import logger from '../services/logger';
import { batchLoadUsersByIds } from '../utils/dataLoader';

const parsedInterval = Number.parseInt(
  process.env['PRICE_ALERT_CHECK_INTERVAL_MS'] ?? '60000',
  10
);
const CHECK_INTERVAL_MS =
  Number.isFinite(parsedInterval) && parsedInterval > 0 ? parsedInterval : 60000;

const ASSET_ID_MAP: Record<string, string> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  USDC: 'usd-coin',
  USDT: 'tether',
  DAI: 'dai',
  MATIC: 'polygon',
  SOL: 'solana',
  AVAX: 'avalanche-2',
  ARB: 'arbitrum',
  OP: 'optimism',
  BNB: 'binancecoin',
  DOGE: 'dogecoin',
  ADA: 'cardano',
  DOT: 'polkadot',
  LINK: 'chainlink',
  UNI: 'uniswap',
  AAVE: 'aave',
  MKR: 'maker',
  SHIB: 'shiba-inu',
  PEPE: 'pepe',
  WIF: 'dogwifhat',
  BONK: 'bonk',
  JUP: 'jupiter-exchange-solana',
  APT: 'aptos',
  SUI: 'sui',
  TIA: 'celestia',
};

export class PriceAlertWorker {
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isChecking = false;
  private bot: Telegraf | null = null;

  public start(bot: Telegraf) {
    if (this.isRunning) return;
    this.isRunning = true;
    this.bot = bot;

    logger.info('🚀 Starting Price Alert Worker...');
    void this.checkAlerts();

    this.intervalId = setInterval(() => {
      void this.checkAlerts();
    }, CHECK_INTERVAL_MS);
  }

  public stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    this.bot = null;
    logger.info('🛑 Price Alert Worker stopped.');
  }

  private async checkAlerts() {
    if (this.isChecking) return;
    this.isChecking = true;

    try {
      const activeAlerts: PriceAlert[] = await db
        .select()
        .from(priceAlerts)
        .where(eq(priceAlerts.isActive, true));
      if (activeAlerts.length === 0) return;

      logger.info(`🔍 Checking ${activeAlerts.length} active price alerts...`);

      const assetsToFetch = new Set<string>();
      for (const alert of activeAlerts) {
        assetsToFetch.add(alert.coin.toUpperCase());
      }

      const prices = await this.fetchPrices(Array.from(assetsToFetch));
      const alertsToTrigger: PriceAlert[] = [];

      for (const alert of activeAlerts) {
        const currentPrice = prices.get(alert.coin.toUpperCase());
        if (currentPrice === undefined) {
          logger.warn(`⚠️ No price found for ${alert.coin}, skipping alert ${alert.id}`);
          continue;
        }

        const targetPrice = Number.parseFloat(alert.targetPrice.toString());
        if (!Number.isFinite(targetPrice)) continue;

        if (this.isConditionMet(alert.condition, currentPrice, targetPrice)) {
          alertsToTrigger.push(alert);
        }
      }

      if (alertsToTrigger.length === 0) return;

      const userIdsNeeded = Array.from(
        new Set(
          alertsToTrigger
            .filter((a) => a.userId && !a.telegramId)
            .map((a) => Number(a.userId))
            .filter((id) => Number.isInteger(id) && id > 0)
        )
      );
      const userMap = await batchLoadUsersByIds(userIdsNeeded);

      for (const alert of alertsToTrigger) {
        const currentPrice = prices.get(alert.coin.toUpperCase())!;
        const numericUserId = Number(alert.userId);
        const user = Number.isInteger(numericUserId) ? userMap.get(numericUserId) : undefined;
        await this.triggerAlert(alert, currentPrice, user);
      }
    } catch (error) {
      logger.error('❌ Error in Price Alert Worker loop:', error);
    } finally {
      this.isChecking = false;
    }
  }

  private async fetchPrices(assets: string[]): Promise<Map<string, number>> {
    const priceMap = new Map<string, number>();
    const idsToFetch: string[] = [];
    const idToAssetMap = new Map<string, string>();

    for (const asset of assets) {
      const id = ASSET_ID_MAP[asset];
      if (id) {
        idsToFetch.push(id);
        idToAssetMap.set(id, asset);
      } else {
        logger.warn(`⚠️ No CoinGecko ID mapping for ${asset}`);
      }
    }

    if (idsToFetch.length === 0) return priceMap;

    try {
      const response = await axios.get('https://api.coingecko.com/api/v3/simple/price', {
        params: { ids: idsToFetch.join(','), vs_currencies: 'usd' },
        timeout: 10000,
      });

      const data = response.data || {};
      for (const [id, priceData] of Object.entries(data) as [string, { usd?: number }][]) {
        const asset = idToAssetMap.get(id);
        if (asset && typeof priceData?.usd === 'number' && Number.isFinite(priceData.usd)) {
          priceMap.set(asset, priceData.usd);
        }
      }
    } catch (error: unknown) {
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        logger.warn('⏳ CoinGecko rate limit hit, skipping this check cycle.');
      } else {
        logger.error(
          '❌ Failed to fetch prices from CoinGecko:',
          error instanceof Error ? error.message : String(error)
        );
      }
    }

    return priceMap;
  }

  private isConditionMet(condition: string, currentPrice: number, targetPrice: number): boolean {
    if (condition === 'gt') return currentPrice > targetPrice;
    if (condition === 'lt') return currentPrice < targetPrice;
    return false;
  }

  private async triggerAlert(alert: PriceAlert, currentPrice: number, user?: User) {
    const targetPrice = Number.parseFloat(alert.targetPrice.toString());
    const conditionText = alert.condition === 'gt' ? 'above' : 'below';

    try {
      const updated = await db
        .update(priceAlerts)
        .set({ isActive: false, triggeredAt: new Date() })
        .where(and(eq(priceAlerts.id, alert.id), eq(priceAlerts.isActive, true)))
        .returning();

      if (updated.length === 0) {
        return;
      }

      logger.info(
        `⚡ Alert triggered for ${alert.coin}: Price is $${currentPrice}, target was ${conditionText} $${targetPrice}`
      );

      const telegramId = alert.telegramId || user?.telegramId;

      if (this.bot && telegramId) {
        const message =
          `🔔 *Price Alert Triggered!*\n\n` +
          `*${alert.name} (${alert.coin.toUpperCase()})*\n` +
          `Current Price: *$${currentPrice.toLocaleString()}*\n` +
          `Target: ${alert.condition === 'gt' ? 'Above' : 'Below'} $${targetPrice.toLocaleString()}\n\n` +
          `Network: ${alert.network}`;

        try {
          await this.bot.telegram.sendMessage(Number(telegramId), message, {
            parse_mode: 'Markdown',
          });
          logger.info(`✅ Notification sent for alert ${alert.id}`);
        } catch (err) {
          logger.error('Failed to send Telegram notification:', err);
        }
      } else if (!telegramId) {
        logger.warn(`⚠️ No Telegram ID for alert ${alert.id}, cannot send notification`);
      }
    } catch (error) {
      logger.error(`❌ Error triggering alert ${alert.id}:`, error);
    }
  }
}

export const priceAlertWorker = new PriceAlertWorker();
