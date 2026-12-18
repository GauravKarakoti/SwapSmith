import type { SideShiftOrderStatus } from './sideshift-client';
import { RateLimitError } from './sideshift-client';
import type { Order } from './database';
import { TERMINAL_STATUSES_LIST } from '../constants';
import logger from './logger';

interface TrackedOrder {
  orderId: string;
  telegramId: number;
  createdAt: Date;
  lastChecked: number;
  lastStatus: string;
}

export type StatusChangeCallback = (
  telegramId: number,
  orderId: string,
  oldStatus: string,
  newStatus: string,
  orderDetails: SideShiftOrderStatus
) => void;

export interface WatchedOrderRecord {
  sideshiftOrderId: string;
  telegramId: number;
  lastStatus: string;
  createdAt?: Date | null;
}

export interface OrderMonitorDeps {
  getOrderStatus: (orderId: string) => Promise<SideShiftOrderStatus>;
  updateOrderStatus: (orderId: string, newStatus: string) => Promise<void>;
  updateWatchedOrderStatus: (orderId: string, newStatus: string) => Promise<void>;
  getPendingOrders: () => Promise<Order[]>;
  getPendingWatchedOrders: () => Promise<WatchedOrderRecord[]>;
  addWatchedOrder: (telegramId: number, orderId: string, initialStatus: string) => Promise<void>;
  onStatusChange: StatusChangeCallback;
}

export const TERMINAL_STATUSES = new Set(TERMINAL_STATUSES_LIST);

const parsedMaxConcurrent = parseInt(process.env['MAX_CONCURRENT_ORDERS'] || '5', 10);
const MAX_CONCURRENT = Number.isFinite(parsedMaxConcurrent) && parsedMaxConcurrent > 0 ? parsedMaxConcurrent : 5;

const parsedTickInterval = parseInt(process.env['ORDER_MONITOR_TICK_INTERVAL_MS'] || '10000', 10);
const TICK_INTERVAL = Number.isFinite(parsedTickInterval) && parsedTickInterval > 0 ? parsedTickInterval : 10000;

export function getBackoffInterval(ageMs: number): number {
  if (ageMs < 5 * 60_000) return 15_000;
  if (ageMs < 30 * 60_000) return 60_000;
  if (ageMs < 2 * 3_600_000) return 5 * 60_000;
  return 15 * 60_000;
}

export class OrderMonitor {
  private tracked: Map<string, TrackedOrder> = new Map();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private activePollCount = 0;
  private deps: OrderMonitorDeps;
  private rateLimitCooldownUntil: number | null = null;
  private isShuttingDown = false;

  constructor(deps: OrderMonitorDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.tickTimer) return;
    this.isShuttingDown = false;
    logger.info(`[OrderMonitor] Started — tracking ${this.tracked.size} order(s)`);
    this.tickTimer = setInterval(() => this.tick(), TICK_INTERVAL);
  }

  stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
      logger.info('[OrderMonitor] Stopped');
    }
  }

  async gracefulStop(timeoutMs = 10000): Promise<void> {
    logger.info('[OrderMonitor] Initiating graceful shutdown...');
    this.isShuttingDown = true;

    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }

    const startTime = Date.now();
    while (this.activePollCount > 0) {
      if (Date.now() - startTime > timeoutMs) {
        logger.warn(
          `[OrderMonitor] Graceful shutdown timeout after ${timeoutMs}ms with ${this.activePollCount} active polls remaining`
        );
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    logger.info(
      `[OrderMonitor] Graceful shutdown complete. Tracked orders: ${this.tracked.size}, Active polls: ${this.activePollCount}`
    );
  }

  trackOrder(orderId: string, telegramId: number, createdAt?: Date): void {
    if (this.tracked.has(orderId)) return;
    this.tracked.set(orderId, {
      orderId,
      telegramId,
      createdAt: createdAt ?? new Date(),
      lastChecked: 0,
      lastStatus: 'pending',
    });

    this.deps.addWatchedOrder(telegramId, orderId, 'pending').catch((err) => {
      logger.error(`[OrderMonitor] Failed to persist watched order ${orderId}:`, err);
    });

    logger.info(`[OrderMonitor] Now tracking order ${orderId} (total: ${this.tracked.size})`);
  }

  untrackOrder(orderId: string): void {
    this.tracked.delete(orderId);
  }

  async loadPendingOrders(): Promise<void> {
    try {
      const pendingOrders = await this.deps.getPendingOrders();
      let loadedCount = 0;

      for (const order of pendingOrders) {
        if (!this.tracked.has(order.sideshiftOrderId)) {
          this.tracked.set(order.sideshiftOrderId, {
            orderId: order.sideshiftOrderId,
            telegramId: order.telegramId,
            createdAt: order.createdAt ? new Date(order.createdAt) : new Date(),
            lastChecked: 0,
            lastStatus: order.status,
          });
          loadedCount++;
        }
      }

      const pendingWatched = await this.deps.getPendingWatchedOrders();
      for (const order of pendingWatched) {
        if (!this.tracked.has(order.sideshiftOrderId)) {
          this.tracked.set(order.sideshiftOrderId, {
            orderId: order.sideshiftOrderId,
            telegramId: order.telegramId,
            createdAt: order.createdAt ? new Date(order.createdAt) : new Date(),
            lastChecked: 0,
            lastStatus: order.lastStatus,
          });
          loadedCount++;
        }
      }

      logger.info(`[OrderMonitor] Loaded ${loadedCount} pending order(s) from DB`);
    } catch (error) {
      logger.error('[OrderMonitor] Failed to load pending orders:', error);
    }
  }

  async reconcile(): Promise<void> {
    logger.info('[OrderMonitor] Running hourly reconciliation...');
    try {
      await this.loadPendingOrders();
      const allTracked = Array.from(this.tracked.values());
      for (let i = 0; i < allTracked.length; i += MAX_CONCURRENT) {
        const batch = allTracked.slice(i, i + MAX_CONCURRENT);
        await Promise.allSettled(batch.map((order) => this.pollOrder(order)));
      }
      logger.info(`[OrderMonitor] Reconciliation complete for ${allTracked.length} orders.`);
    } catch (error) {
      logger.error('[OrderMonitor] Reconciliation failed:', error);
    }
  }

  get trackedCount(): number {
    return this.tracked.size;
  }

  getTrackedOrderIds(): string[] {
    return Array.from(this.tracked.keys());
  }

  private async tick(): Promise<void> {
    if (this.rateLimitCooldownUntil !== null) {
      if (Date.now() < this.rateLimitCooldownUntil) {
        return;
      }
      this.rateLimitCooldownUntil = null;
      logger.info('[OrderMonitor] Rate-limit cooldown expired. Resuming polling.');
    }

    if (this.isShuttingDown) return;

    const now = Date.now();
    const toPoll: TrackedOrder[] = [];

    for (const order of this.tracked.values()) {
      const interval = getBackoffInterval(now - order.createdAt.getTime());
      if (now - order.lastChecked >= interval) {
        toPoll.push(order);
      }
    }

    if (toPoll.length === 0) return;

    const availableSlots = Math.max(0, MAX_CONCURRENT - this.activePollCount);
    const batch = toPoll.slice(0, availableSlots);
    if (batch.length === 0) return;

    await Promise.allSettled(batch.map((order) => this.pollOrder(order)));
  }

  private async pollOrder(order: TrackedOrder): Promise<void> {
    this.activePollCount++;
    try {
      const status = await this.deps.getOrderStatus(order.orderId);
      order.lastChecked = Date.now();

      const newStatus = status.status;
      const oldStatus = order.lastStatus;

      if (newStatus !== oldStatus) {
        order.lastStatus = newStatus;

        try {
          await Promise.all([
            this.deps.updateOrderStatus(order.orderId, newStatus),
            this.deps.updateWatchedOrderStatus(order.orderId, newStatus),
          ]);
        } catch (err) {
          order.lastStatus = oldStatus;
          logger.error(`[OrderMonitor] Failed to persist status update for ${order.orderId}:`, err);
          return;
        }

        // Delegate notification and reputation recording to onStatusChange (in bot.ts)
        this.deps.onStatusChange(order.telegramId, order.orderId, oldStatus, newStatus, status);

        if (TERMINAL_STATUSES.has(newStatus)) {
          this.untrackOrder(order.orderId);
          logger.info(`[OrderMonitor] Order ${order.orderId} reached terminal state: ${newStatus}`);
        }
      }
    } catch (error) {
      if (error instanceof RateLimitError) {
        this.rateLimitCooldownUntil = Date.now() + error.retryAfter * 1000;
        logger.warn(
          `[OrderMonitor] ⚠️ SideShift API rate limit exceeded (HTTP 429). Pausing polling for ${error.retryAfter}s.`
        );
      } else {
        logger.error(`[OrderMonitor] Error polling order ${order.orderId}:`, error);
      }
    } finally {
      this.activePollCount--;
    }
  }
}
