import logger from './logger';

export interface ShutdownHandler {
  name: string;
  stop: () => Promise<void> | void;
  timeout?: number;
}

export class ShutdownManager {
  private handlers: ShutdownHandler[] = [];
  private isShuttingDown = false;

  register(handler: ShutdownHandler): void {
    this.handlers.push(handler);
    logger.info(`[ShutdownManager] Registered: ${handler.name}`);
  }

  async shutdown(signal: string): Promise<void> {
    if (this.isShuttingDown) {
      logger.warn('[ShutdownManager] Shutdown already in progress');
      return;
    }

    this.isShuttingDown = true;
    logger.info(`[ShutdownManager] Initiating graceful shutdown (${signal})`);

    const results: Array<{ name: string; success: boolean; error?: Error }> = [];

    for (const handler of this.handlers) {
      const timeout = handler.timeout || 10000;
      let timerId: NodeJS.Timeout | undefined;

      try {
        logger.info(`[ShutdownManager] Stopping ${handler.name}...`);

        await Promise.race([
          Promise.resolve().then(() => handler.stop()),
          new Promise((_, reject) => {
            timerId = setTimeout(() => reject(new Error(`Timeout after ${timeout}ms`)), timeout);
          }),
        ]);

        results.push({ name: handler.name, success: true });
        logger.info(`[ShutdownManager] ✅ ${handler.name} stopped successfully`);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        results.push({ name: handler.name, success: false, error: err });
        logger.error(`[ShutdownManager] ❌ ${handler.name} failed to stop:`, err.message);
      } finally {
        if (timerId) clearTimeout(timerId);
      }
    }

    const successful = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;

    logger.info(`[ShutdownManager] Shutdown complete: ${successful} successful, ${failed} failed`);

    if (failed > 0) {
      logger.warn(
        '[ShutdownManager] Some services failed to stop gracefully:',
        results.filter((r) => !r.success).map((r) => r.name)
      );
    }
  }

  isShutdown(): boolean {
    return this.isShuttingDown;
  }
}

export const shutdownManager = new ShutdownManager();

export function registerProcessHandlers(onShutdown: (signal: string) => Promise<void>): void {
  const signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGUSR2'];

  signals.forEach((signal) => {
    process.once(signal, async () => {
      logger.info(`[Process] Received ${signal}`);
      try {
        await onShutdown(signal);
        process.exit(0);
      } catch (error) {
        logger.error('[Process] Shutdown error:', error);
        process.exit(1);
      }
    });
  });

  process.on('uncaughtException', (error) => {
    logger.error('[Process] Uncaught exception:', error);
    if (shutdownManager.isShutdown()) {
      process.exit(1);
    }
    onShutdown('uncaughtException').finally(() => process.exit(1));
  });

  process.on('unhandledRejection', (reason, promise) => {
    logger.error('[Process] Unhandled promise rejection:', { reason, promise });
    if (shutdownManager.isShutdown()) {
      process.exit(1);
    }
    onShutdown('unhandledRejection').finally(() => process.exit(1));
  });

  logger.info('[Process] Signal handlers registered');
}
