import { Telegraf } from 'telegraf';
import axios from 'axios';
import { eq, and, or, isNull, lte } from 'drizzle-orm';
import { db, limitOrders, LimitOrder, updateLimitOrderStatus, addWatchedOrder, type User } from '../services/database';
import { getCoins } from '../services/sideshift-client';
import logger, { handleError } from '../services/logger';
import { batchLoadUsersByTelegramIds } from '../utils/dataLoader';
import { bridgeAggregator, createBridgeOrder } from '../../../shared/services/bridge-aggregator';
import { routeOptimizer } from '../../../shared/services/route-optimizer';

const CHECK_INTERVAL_MS = 60 * 1000;
const MAX_RETRIES = 5;

export class LimitOrderWorker {
  private intervalId: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isChecking = false;
  private symbolToIdMap: Map<string, string> = new Map();
  private bot: Telegraf | null = null;

  constructor() {
    this.symbolToIdMap.set('BTC', 'bitcoin');
    this.symbolToIdMap.set('ETH', 'ethereum');
    this.symbolToIdMap.set('SOL', 'solana');
    this.symbolToIdMap.set('AVAX', 'avalanche-2');
    this.symbolToIdMap.set('MATIC', 'matic-network');
    this.symbolToIdMap.set('BNB', 'binancecoin');
    this.symbolToIdMap.set('DOGE', 'dogecoin');
    this.symbolToIdMap.set('USDC', 'usd-coin');
    this.symbolToIdMap.set('USDT', 'tether');
  }

  public async start(bot: Telegraf) {
    if (this.isRunning) return;
    this.isRunning = true;
    this.bot = bot;

    logger.info('🚀 Starting Limit Order Worker...');
    await this.buildCoinMap();
    this.checkOrders();

    this.intervalId = setInterval(() => {
      this.checkOrders();
    }, CHECK_INTERVAL_MS);
  }

  public stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    logger.info('🛑 Limit Order Worker stopped.');
  }

  private async buildCoinMap() {
    try {
      const coins = await getCoins();
      for (const coin of coins) {
        const symbol = coin.coin.toUpperCase();
        if (!this.symbolToIdMap.has(symbol)) {
          const id = coin.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
          if (id) {
            this.symbolToIdMap.set(symbol, id);
          }
        }
      }
      logger.info(`✅ Built coin map with ${this.symbolToIdMap.size} entries.`);
    } catch (error) {
      logger.error('⚠️ Failed to build coin map from SideShift, using defaults.', error);
    }
  }

  private async checkOrders() {
    if (this.isChecking) return;
    this.isChecking = true;

    try {
      const pendingOrders = await db
        .select()
        .from(limitOrders)
        .where(
          and(
            eq(limitOrders.isActive, 1),
            eq(limitOrders.status, 'pending'),
            or(isNull(limitOrders.retryAfter), lte(limitOrders.retryAfter, new Date()))
          )
        );

      if (pendingOrders.length === 0) return;

      logger.info(`🔍 Checking ${pendingOrders.length} pending limit orders...`);

      const telegramIds = Array.from(new Set(pendingOrders.map((o) => Number(o.telegramId))));
      const usersByTelegramId = await batchLoadUsersByTelegramIds(telegramIds);

      const assetsToFetch = new Set<string>();
      for (const order of pendingOrders) {
        const asset = (order.conditionAsset || order.fromAsset || '').toUpperCase();
        if (asset) assetsToFetch.add(asset);
      }

      const prices = await this.fetchPrices(Array.from(assetsToFetch));

      for (const order of pendingOrders) {
        const asset = (order.conditionAsset || order.fromAsset || '').toUpperCase();
        const currentPrice = prices.get(asset);

        if (currentPrice === undefined) {
          logger.warn(`⚠️ No price found for ${asset}, skipping order ${order.id}`);
          continue;
        }

        if (this.isConditionMet(order, currentPrice)) {
          const user = usersByTelegramId.get(Number(order.telegramId));
          await this.executeOrder(order, currentPrice, user);
        }
      }
    } catch (error) {
      logger.error('❌ Error in Limit Order Worker loop:', error);
    } finally {
      this.isChecking = false;
    }
  }

  private async fetchPrices(assets: string[]): Promise<Map<string, number>> {
    const priceMap = new Map<string, number>();
    const idsToFetch: string[] = [];
    const idToAssetMap = new Map<string, string>();

    for (const asset of assets) {
      const symbol = asset.toUpperCase();
      const id = this.symbolToIdMap.get(symbol);
      if (id) {
        idsToFetch.push(id);
        idToAssetMap.set(id, symbol);
      } else {
        logger.warn(`⚠️ No CoinGecko ID mapping for ${symbol}`);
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
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        logger.warn('⏳ CoinGecko rate limit hit, skipping this check cycle.');
      } else {
        logger.error('❌ Failed to fetch prices from CoinGecko:', error instanceof Error ? error.message : String(error));
      }
    }

    return priceMap;
  }

  private isConditionMet(order: LimitOrder, currentPrice: number): boolean {
    const { conditionOperator, conditionValue, targetPrice } = order;
    const rawTarget =
      conditionValue !== null && conditionValue !== undefined
        ? Number(conditionValue)
        : parseFloat(targetPrice || '');

    if (!Number.isFinite(rawTarget) || rawTarget <= 0) return false;
    if (conditionOperator === 'gt') return currentPrice > rawTarget;
    if (conditionOperator === 'lt') return currentPrice < rawTarget;
    return false;
  }

  private async executeOrder(order: LimitOrder, triggerPrice: number, user?: User) {
    const asset = (order.conditionAsset || order.fromAsset || '').toUpperCase();
    const target = order.conditionValue ?? order.targetPrice;

    logger.info(
      `⚡ Condition met for Order #${order.id}: ${asset} is ${triggerPrice} (Target: ${order.conditionOperator} ${target})`
    );

    // 1. Atomic DB claim inside a short transaction so long HTTP calls don't hold locks
    const claimed = await db.transaction(async (tx) => {
      return tx
        .update(limitOrders)
        .set({ status: 'executing' })
        .where(and(eq(limitOrders.id, order.id), eq(limitOrders.status, 'pending'), eq(limitOrders.isActive, 1)))
        .returning();
    });

    if (claimed.length === 0) {
      logger.warn(`⚠️ Order #${order.id} was already picked up or cancelled.`);
      return;
    }

    // 2. Execute external route quoting & bridge order creation outside the transaction
    try {
      const settleAddress = order.settleAddress || user?.walletAddress;
      if (!settleAddress) {
        throw new Error('No settle address provided and no wallet linked to user.');
      }

      const amountStr = String(order.fromAmount);
      logger.info(`Optimizing route for ${amountStr} ${order.fromAsset} -> ${order.toAsset}`);

      const aggregatedQuotes = await bridgeAggregator.getQuotes({
        fromChain: order.fromNetwork,
        toChain: order.toNetwork,
        fromToken: order.fromAsset,
        toToken: order.toAsset,
        amount: amountStr,
        userAddress: settleAddress,
      });

      const { recommendedRoute } = routeOptimizer.compareRoutes(aggregatedQuotes.quotes);
      if (!recommendedRoute || !recommendedRoute.quote || recommendedRoute.quote.bridge === 'none') {
        throw new Error('No viable or profitable route found across bridges under current gas conditions.');
      }

      const bestQuote = recommendedRoute.quote;
      logger.info(`Best route found via ${bestQuote.bridge} (Score: ${recommendedRoute.score.toFixed(2)})`);

      const bridgeOrder = await createBridgeOrder(bestQuote.bridge, {
        quote: bestQuote,
        receiveAddress: settleAddress,
        refundAddress: settleAddress,
      });

      if (!bridgeOrder || !bridgeOrder.orderId) {
        throw new Error(`Failed to create order on ${bestQuote.bridge}`);
      }

      await db
        .update(limitOrders)
        .set({ status: 'executed', sideShiftOrderId: bridgeOrder.orderId })
        .where(eq(limitOrders.id, order.id));

      await addWatchedOrder(Number(order.telegramId), bridgeOrder.orderId, 'pending');
      logger.info(`✅ Order #${order.id} executed via ${bestQuote.bridge} (Order ID: ${bridgeOrder.orderId})`);

      if (this.bot && Number.isFinite(Number(order.telegramId))) {
        const message =
          `🚀 *Limit Order Triggered!*\n\n` +
          `Condition: ${asset} reached ${triggerPrice}\n` +
          `Route: ${bestQuote.bridge.toUpperCase()} (Optimal Value)\n` +
          `Swap: ${amountStr} ${order.fromAsset} -> ~${bestQuote.toAmount} ${order.toAsset}\n\n` +
          `*Action Required:*\n` +
          `Send ${amountStr} ${order.fromAsset} to:\n` +
          `\`${bridgeOrder.depositAddress}\`\n\n` +
          `Order ID: \`${bridgeOrder.orderId}\``

        try {
          const [res] = await Promise.allSettled([
            this.bot.telegram.sendMessage(Number(order.telegramId), message, { parse_mode: 'Markdown' }),
          ])
          if (res.status === 'rejected') {
            logger.error('Failed to send notification to user:', res.reason)
          }
        } catch (err) {
          logger.error('Failed to send notification to user:', err);
        }
      }
    } catch (error) {
      logger.error(`❌ Failed to execute order #${order.id}:`, error);
      const currentRetries = order.retryCount || 0;
      const errMsg = error instanceof Error ? error.message : 'Unknown error';

      if (currentRetries < MAX_RETRIES) {
        const nextRetryCount = currentRetries + 1;
        const backoffMs = Math.pow(2, currentRetries) * 60 * 1000;
        const nextRetryAfter = new Date(Date.now() + backoffMs);

        await db
          .update(limitOrders)
          .set({
            retryCount: nextRetryCount,
            retryAfter: nextRetryAfter,
            error: errMsg,
            status: 'pending',
          })
          .where(and(eq(limitOrders.id, order.id), eq(limitOrders.isActive, 1)));

        logger.info(`⏳ Scheduled retry ${nextRetryCount}/${MAX_RETRIES} for order #${order.id} at ${nextRetryAfter.toISOString()}`);
      } else {
        logger.warn(`🚫 Max retries reached for order #${order.id}, marking as permanently failed.`);
        await updateLimitOrderStatus(order.id, 'failed', undefined, errMsg);

        if (this.bot) {
          try {
            await this.bot.telegram.sendMessage(
              Number(order.telegramId),
              `⚠️ Limit Order #${order.id} permanently failed after ${MAX_RETRIES} retries due to suboptimal network/route conditions: ${errMsg}`
            );
          } catch (e) {
            await handleError(
              'LimitOrderNotificationError',
              {
                error: e instanceof Error ? e.message : 'Unknown error',
                orderId: order.id,
                telegramId: order.telegramId,
                message: `Failed to send failure notification for order #${order.id}`,
              },
              undefined,
              true,
              'high'
            );
          }
        }
      }
    }
  }
}

export const limitOrderWorker = new LimitOrderWorker();