import logger from '../services/logger';

export enum RecoveryStrategy {
  RETRY = 'RETRY',
  ROLLBACK = 'ROLLBACK',
  COMPENSATE = 'COMPENSATE',
  DEGRADE = 'DEGRADE',
  FAIL_SAFE = 'FAIL_SAFE',
}

interface IdempotencyRecord {
  key: string;
  operation: string;
  status: 'pending' | 'completed' | 'failed';
  result?: unknown;
  error?: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface RollbackHandler {
  operation: string;
  execute: () => Promise<void>;
}

export interface RecoveryContext {
  operationId: string;
  operationName: string;
  idempotencyKey?: string;
  rollbackHandlers: RollbackHandler[];
  attempts: number;
  maxAttempts: number;
  lastError?: Error | string;
}

export class ErrorRecoveryManager {
  private idempotencyMap = new Map<string, IdempotencyRecord>();
  private pendingOperations = new Set<string>();
  private readonly IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
  private readonly MAX_IDEMPOTENCY_ENTRIES = 10_000;

  async executeWithRecovery<T>(
    operationName: string,
    fn: (context: RecoveryContext) => Promise<T>,
    idempotencyKey?: string
  ): Promise<T> {
    const operationId = this.generateOperationId();
    const context: RecoveryContext = {
      operationId,
      operationName,
      idempotencyKey,
      rollbackHandlers: [],
      attempts: 0,
      maxAttempts: 3,
    };

    if (idempotencyKey && this.idempotencyMap.has(idempotencyKey)) {
      const record = this.idempotencyMap.get(idempotencyKey)!;
      if (record.status === 'completed') {
        logger.info(`[Recovery] Returning cached result for idempotent operation: ${idempotencyKey}`);
        return record.result as T;
      }
      if (record.status === 'pending') {
        throw new Error(`Operation still in progress: ${idempotencyKey}`);
      }
    }

    if (idempotencyKey) {
      this.cleanupExpiredIdempotencyRecords();
      this.enforceIdempotencyCap();
      this.idempotencyMap.set(idempotencyKey, {
        key: idempotencyKey,
        operation: operationName,
        status: 'pending',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + this.IDEMPOTENCY_TTL_MS),
      });
    }

    this.pendingOperations.add(operationId);

    try {
      const result = await this.executeWithRetry(fn, context);
      if (idempotencyKey) {
        const record = this.idempotencyMap.get(idempotencyKey);
        if (record) {
          record.status = 'completed';
          record.result = result;
        }
      }
      return result;
    } catch (error) {
      if (idempotencyKey) {
        const record = this.idempotencyMap.get(idempotencyKey);
        if (record) {
          record.status = 'failed';
          record.error = error instanceof Error ? error.message : String(error);
        }
      }
      await this.rollback(context);
      throw error;
    } finally {
      this.pendingOperations.delete(operationId);
      this.cleanupExpiredIdempotencyRecords();
    }
  }

  private async executeWithRetry<T>(
    fn: (context: RecoveryContext) => Promise<T>,
    context: RecoveryContext
  ): Promise<T> {
    while (context.attempts < context.maxAttempts) {
      try {
        context.attempts++;
        logger.info(`[Recovery] Executing ${context.operationName} (attempt ${context.attempts}/${context.maxAttempts})`);
        return await fn(context);
      } catch (error) {
        context.lastError = error instanceof Error ? error : new Error(String(error));
        if (context.attempts < context.maxAttempts && this.isRetryable(error)) {
          const delay = this.calculateBackoffDelay(context.attempts);
          logger.warn(`[Recovery] ${context.operationName} failed, retrying in ${delay}ms`, {
            error: error instanceof Error ? error.message : error,
          });
          await this.sleep(delay);
        } else {
          throw error;
        }
      }
    }
    throw new Error(`Max retries exceeded for ${context.operationName}`);
  }

  registerRollback(context: RecoveryContext, handler: RollbackHandler): void {
    context.rollbackHandlers.push(handler);
    logger.debug(`[Recovery] Registered rollback handler: ${handler.operation}`);
  }

  private async rollback(context: RecoveryContext): Promise<void> {
    if (context.rollbackHandlers.length === 0) return;

    logger.info(`[Recovery] Executing rollback for ${context.operationName} (${context.rollbackHandlers.length} handlers)`);
    for (let i = context.rollbackHandlers.length - 1; i >= 0; i--) {
      const handler = context.rollbackHandlers[i];
      try {
        logger.info(`[Recovery] Rolling back: ${handler?.operation}`);
        await handler?.execute();
      } catch (error) {
        logger.error(`[Recovery] Rollback failed for ${handler?.operation}`, error);
      }
    }
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof Error) {
      const message = error.message.toLowerCase();
      return (
        message.includes('timeout') ||
        message.includes('network') ||
        message.includes('econnrefused') ||
        message.includes('enotfound') ||
        message.includes('429') ||
        message.includes('rate limit')
      );
    }
    return false;
  }

  private calculateBackoffDelay(attempt: number): number {
    const baseDelay = 1000;
    const maxDelay = 30000;
    let delay = Math.min(baseDelay * Math.pow(2, attempt - 1), maxDelay);
    delay = delay * (0.9 + Math.random() * 0.2);
    return delay;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private generateOperationId(): string {
    return `op_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
  }

  private cleanupExpiredIdempotencyRecords(): void {
    const now = new Date();
    const keysToDelete: string[] = [];

    this.idempotencyMap.forEach((record, key) => {
      if (record.expiresAt < now) keysToDelete.push(key);
    });

    keysToDelete.forEach((key) => this.idempotencyMap.delete(key));

    if (keysToDelete.length > 0) {
      logger.debug(`[Recovery] Cleaned up ${keysToDelete.length} expired idempotency records`);
    }
  }

  private enforceIdempotencyCap(): void {
    if (this.idempotencyMap.size < this.MAX_IDEMPOTENCY_ENTRIES) return;
    const oldestKey = this.idempotencyMap.keys().next().value;
    if (oldestKey !== undefined) {
      this.idempotencyMap.delete(oldestKey);
    }
  }

  getOperationStatus(idempotencyKey: string): IdempotencyRecord | undefined {
    return this.idempotencyMap.get(idempotencyKey);
  }

  cancelOperation(operationId: string): void {
    this.pendingOperations.delete(operationId);
    logger.info(`[Recovery] Cancelled operation: ${operationId}`);
  }

  getMetrics() {
    return {
      pendingOperations: this.pendingOperations.size,
      idempotencyRecords: this.idempotencyMap.size,
      expiredRecords: Array.from(this.idempotencyMap.values()).filter((r) => r.expiresAt < new Date()).length,
    };
  }
}

export class DCARecoveryStrategy {
  static async handleDCAFailure(
    scheduleId: number | string,
    _userId: number | string,
    error: unknown,
    updateNextExecution: (scheduleId: number | string, nextExecution: Date) => Promise<void>
  ): Promise<{ strategy: RecoveryStrategy; action: string; nextRetry?: Date }> {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error(`[DCA Recovery] Schedule ${scheduleId} failed:`, error);

    if (
      errorMessage.includes('network') ||
      errorMessage.includes('timeout') ||
      errorMessage.includes('ECONNREFUSED')
    ) {
      const nextRetry = new Date(Date.now() + 5 * 60 * 1000);
      await updateNextExecution(scheduleId, nextRetry);
      return { strategy: RecoveryStrategy.RETRY, action: 'Scheduled retry in 5 minutes', nextRetry };
    }

    if (errorMessage.includes('quote')) {
      const nextRetry = new Date(Date.now() + 30 * 60 * 1000);
      await updateNextExecution(scheduleId, nextRetry);
      return { strategy: RecoveryStrategy.RETRY, action: 'Quote unavailable, retrying in 30 minutes', nextRetry };
    }

    if (errorMessage.includes('order')) {
      const nextRetry = new Date(Date.now() + 60 * 60 * 1000);
      await updateNextExecution(scheduleId, nextRetry);
      return { strategy: RecoveryStrategy.COMPENSATE, action: 'Order creation failed, will retry next interval', nextRetry };
    }

    if (errorMessage.includes('wallet') || errorMessage.includes('invalid')) {
      return { strategy: RecoveryStrategy.FAIL_SAFE, action: 'Configuration issue detected, manual intervention required' };
    }

    return { strategy: RecoveryStrategy.DEGRADE, action: 'Unexpected error, skipping this execution' };
  }
}

export class OrderRecoveryStrategy {
  static async handleOrderFailure(
    orderId: string,
    error: unknown,
    _maxRetries = 3
  ): Promise<{ strategy: RecoveryStrategy; shouldRetry: boolean; reason: string }> {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error(`[Order Recovery] Order ${orderId} monitoring failed:`, error);

    if (errorMessage.includes('network') || errorMessage.includes('timeout') || errorMessage.includes('ENOTFOUND')) {
      return { strategy: RecoveryStrategy.RETRY, shouldRetry: true, reason: 'Transient network error, will retry' };
    }

    if (errorMessage.includes('rate') || errorMessage.includes('429')) {
      return { strategy: RecoveryStrategy.RETRY, shouldRetry: true, reason: 'Rate limited, backing off' };
    }

    if (errorMessage.includes('not found') || errorMessage.includes('404')) {
      return { strategy: RecoveryStrategy.COMPENSATE, shouldRetry: false, reason: 'Order not found, checking alternate sources' };
    }

    if (errorMessage.includes('invalid') || errorMessage.includes('parse')) {
      return { strategy: RecoveryStrategy.FAIL_SAFE, shouldRetry: false, reason: 'Invalid response format, manual review needed' };
    }

    return { strategy: RecoveryStrategy.DEGRADE, shouldRetry: false, reason: 'Skipping this check, will retry next interval' };
  }
}

export const errorRecoveryManager = new ErrorRecoveryManager();
