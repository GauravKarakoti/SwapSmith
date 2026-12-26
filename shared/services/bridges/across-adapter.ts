/**
 * Across Protocol Adapter
 */

import crypto from 'crypto';
import axios from 'axios';
import { BRIDGE_CONFIGS, type BridgeConfig } from '../../config/bridge-config';
import {
  BaseBridgeAdapter,
  type BridgeQuote,
  type BridgeOrder,
  type BridgeQuoteRequest,
  type BridgeOrderRequest,
  createBaseQuote,
  handleBridgeError,
  safeBigInt,
  withRetry,
} from './base-bridge-adapter';

interface AcrossQuoteResponse {
  route?: {
    fromToken: string;
    toToken: string;
    fromChain: number;
    toChain: number;
  };
  inputAmount?: string;
  outputAmount?: string;
  outputAmountMin?: string;
  estimatedGas?: string;
  gasPrice?: string;
  relayerFee?: string;
  recipient?: string;
  depositAddress?: string;
  quoteTimestamp?: number;
  fillDeadline?: number;
}

const CHAIN_IDS: Record<string, number> = {
  ethereum: 1,
  polygon: 137,
  arbitrum: 42161,
  optimism: 10,
  base: 8453,
};

export class AcrossAdapter extends BaseBridgeAdapter {
  private readonly apiKey: string;

  constructor(config: BridgeConfig) {
    super('across', config);
    this.apiKey = process.env['ACROSS_API_KEY'] ?? '';
  }

  async getQuote(request: BridgeQuoteRequest): Promise<BridgeQuote> {
    try {
      const response = await withRetry(
        () =>
          axios.get<AcrossQuoteResponse>(`${this.config.apiBaseUrl}/api/suggested-fees`, {
            params: {
              token: request.fromToken,
              amount: request.amount,
              destinationChainId: this.getChainId(request.toChain),
              originChainId: this.getChainId(request.fromChain),
              recipient: request.userAddress,
            },
            headers: this.getHeaders(),
            timeout: this.config.timeout,
          }),
        this.config.retryAttempts
      );

      const data = response.data;
      const gasEstimate = safeBigInt(data.estimatedGas, 200_000n);
      const gasFee = (gasEstimate * safeBigInt(data.gasPrice, 20_000_000_000n)) / 10n ** 18n;
      const relayerFee = safeBigInt(data.relayerFee, 0n);
      const totalFee = gasFee + relayerFee;
      const outputMin = safeBigInt(data.outputAmountMin ?? data.outputAmount, 0n);

      const quote = createBaseQuote(
        this.name,
        this.config.displayName,
        request,
        outputMin.toString(),
        {
          gasEstimate: gasEstimate.toString(),
          gasFee: gasFee.toString(),
          bridgeFee: relayerFee.toString(),
          totalFee: totalFee.toString(),
          depositAddress: data.depositAddress,
          allowanceTarget: data.depositAddress,
          estimatedTime: this.config.avgExecutionTime,
          instant: this.config.features.instantExecution,
          confidence: this.config.reliability.score,
          expiresAt: data.fillDeadline
            ? new Date(data.fillDeadline * 1000).toISOString()
            : undefined,
          route: [request.fromChain, request.toChain],
        }
      );

      return quote;
    } catch (error) {
      throw handleBridgeError(error, 'Across');
    }
  }

  async createOrder(request: BridgeOrderRequest): Promise<BridgeOrder> {
    const { quote } = request;
    if (!quote.depositAddress) {
      throw handleBridgeError(new Error('No deposit address in quote'), 'Across');
    }

    return {
      orderId: `across-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      depositAddress: quote.depositAddress,
      depositAmount: quote.fromAmount,
      depositToken: quote.fromToken,
      depositChain: quote.fromChain,
      receiveAmount: quote.toAmount,
      receiveToken: quote.toToken,
      receiveChain: quote.toChain,
      status: 'pending',
      expiry: quote.expiresAt,
    };
  }

  async getOrderStatus(orderId: string): Promise<BridgeOrder> {
    return {
      orderId,
      depositAddress: '',
      depositAmount: '0',
      depositToken: '',
      depositChain: '',
      receiveAmount: '0',
      receiveToken: '',
      receiveChain: '',
      status: 'pending',
    };
  }

  async getSupportedTokens(_chain: string): Promise<string[]> {
    return ['ETH', 'USDC', 'USDT', 'WBTC', 'DAI', 'WETH'];
  }

  async estimateGas(request: BridgeQuoteRequest): Promise<string> {
    try {
      return (await this.getQuote(request)).gasEstimate;
    } catch {
      return '200000';
    }
  }

  async validateAddress(address: string, _chain: string): Promise<boolean> {
    return /^0x[a-fA-F0-9]{40}$/.test(address);
  }

  async getAllowanceTarget(fromToken: string, fromChain: string): Promise<string | null> {
    try {
      const quote = await this.getQuote({
        fromChain,
        toChain: 'polygon',
        fromToken,
        toToken: fromToken,
        amount: '1',
      });
      return quote.allowanceTarget ?? quote.depositAddress ?? null;
    } catch {
      return null;
    }
  }

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    return headers;
  }

  private getChainId(chainName: string): number {
    return CHAIN_IDS[chainName.toLowerCase()] ?? 1;
  }
}

export function createAcrossAdapter(): AcrossAdapter {
  return new AcrossAdapter(BRIDGE_CONFIGS.across);
}
