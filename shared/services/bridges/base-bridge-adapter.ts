/**
 * Base Bridge Adapter
 * Abstract base class for all bridge protocol adapters
 */

import type { BridgeConfig } from '../../config/bridge-config';

export interface BridgeQuote {
  bridge: string;
  displayName: string;
  fromChain: string;
  toChain: string;
  fromToken: string;
  toToken: string;
  fromAmount: string;
  toAmount: string;
  rate: string;
  gasEstimate: string;
  gasFee: string;
  bridgeFee: string;
  totalFee: string;
  estimatedTime: {
    min: number;
    max: number;
  };
  depositAddress?: string;
  memo?: string;
  txData?: string;
  allowanceTarget?: string;
  route?: string[];
  instant: boolean;
  confidence: number;
  expiresAt?: string;
}

export interface BridgeOrder {
  orderId: string;
  depositAddress: string;
  depositAmount: string;
  depositToken: string;
  depositChain: string;
  receiveAmount: string;
  receiveToken: string;
  receiveChain: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'refunded';
  txHash?: string;
  memo?: string;
  expiry?: string;
}

export interface BridgeQuoteRequest {
  fromChain: string;
  toChain: string;
  fromToken: string;
  toToken: string;
  amount: string;
  userAddress?: string;
  slippage?: number;
}

export interface BridgeOrderRequest {
  quote: BridgeQuote;
  receiveAddress: string;
  refundAddress: string;
  userIP?: string;
}

export function safeBigInt(value: string | undefined, fallback = 0n): bigint {
  if (!value) return fallback;
  try {
    const normalized = value.includes('.') ? value.split('.')[0]! : value;
    return BigInt(normalized || '0');
  } catch {
    return fallback;
  }
}

export function applySlippageBps(amount: bigint, slippagePercent = 0.5): bigint {
  const clamped = Math.max(0, Math.min(50, slippagePercent));
  const bps = BigInt(Math.round(clamped * 100));
  return (amount * (10_000n - bps)) / 10_000n;
}

export abstract class BaseBridgeAdapter {
  protected readonly config: BridgeConfig;
  protected readonly name: string;

  constructor(bridgeName: string, config: BridgeConfig) {
    this.name = bridgeName;
    this.config = config;
  }

  getName(): string {
    return this.name;
  }

  getDisplayName(): string {
    return this.config.displayName;
  }

  supportsChain(chain: string): boolean {
    return this.config.supportedChains.includes(chain.toLowerCase());
  }

  supportsRoute(fromChain: string, toChain: string): boolean {
    return this.supportsChain(fromChain) && this.supportsChain(toChain);
  }

  getReliabilityScore(): number {
    return this.config.reliability.score;
  }

  getAvgExecutionTime(): { min: number; max: number } {
    return this.config.avgExecutionTime;
  }

  supportsInstantExecution(): boolean {
    return this.config.features.instantExecution;
  }

  canHandle(request: BridgeQuoteRequest): boolean {
    return this.supportsRoute(request.fromChain, request.toChain);
  }

  abstract getQuote(request: BridgeQuoteRequest): Promise<BridgeQuote>;
  abstract createOrder(request: BridgeOrderRequest): Promise<BridgeOrder>;
  abstract getOrderStatus(orderId: string): Promise<BridgeOrder>;
  abstract getSupportedTokens(chain: string): Promise<string[]>;
  abstract estimateGas(request: BridgeQuoteRequest): Promise<string>;
  abstract validateAddress(address: string, chain: string): Promise<boolean>;
  abstract getAllowanceTarget(fromToken: string, fromChain: string): Promise<string | null>;
}

export function createBaseQuote(
  bridgeName: string,
  displayName: string,
  request: BridgeQuoteRequest,
  toAmount: string,
  options?: Partial<BridgeQuote>
): BridgeQuote {
  const fromNum = Number(request.amount);
  const toNum = Number(toAmount);
  const rate =
    Number.isFinite(fromNum) && fromNum > 0 && Number.isFinite(toNum)
      ? (toNum / fromNum).toFixed(8)
      : '0';

  return {
    bridge: bridgeName,
    displayName,
    fromChain: request.fromChain,
    toChain: request.toChain,
    fromToken: request.fromToken,
    toToken: request.toToken,
    fromAmount: request.amount,
    toAmount,
    rate,
    gasEstimate: '0',
    gasFee: '0',
    bridgeFee: '0',
    totalFee: '0',
    estimatedTime: { min: 10, max: 30 },
    instant: false,
    confidence: 90,
    ...options,
  };
}

export function handleBridgeError(error: unknown, bridgeName: string): Error {
  if (error instanceof Error) {
    return new Error(`${bridgeName}: ${error.message}`);
  }
  return new Error(`${bridgeName}: Unknown error occurred`);
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  delayMs = 1000
): Promise<T> {
  let lastError: Error | undefined;

  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * (i + 1)));
      }
    }
  }

  throw lastError ?? new Error('Retry attempts exhausted');
}
