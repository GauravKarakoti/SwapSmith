/**
 * LayerZero Adapter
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
  applySlippageBps,
  createBaseQuote,
  handleBridgeError,
  safeBigInt,
  withRetry,
} from './base-bridge-adapter';

interface LayerZeroQuoteResponse {
  dstChainId?: number;
  destination?: string;
  bridgeFee?: string;
  gasFee?: string;
  estimatedAmount?: string;
  estimatedGas?: string;
  depositAddress?: string;
  payload?: string;
}

const CHAIN_IDS: Record<string, number> = {
  ethereum: 101,
  polygon: 109,
  arbitrum: 110,
  optimism: 111,
  avalanche: 106,
  bsc: 102,
  base: 184,
  fantom: 112,
  celo: 125,
};

const TOKENS_BY_CHAIN: Record<string, string[]> = {
  ethereum: ['ETH', 'USDC', 'USDT', 'WBTC', 'LZTOKEN'],
  polygon: ['MATIC', 'USDC', 'USDT', 'LZTOKEN'],
  arbitrum: ['ETH', 'USDC', 'USDT', 'LZTOKEN'],
  optimism: ['ETH', 'USDC', 'USDT', 'LZTOKEN'],
  avalanche: ['AVAX', 'USDC', 'USDT', 'LZTOKEN'],
  bsc: ['BNB', 'USDC', 'USDT', 'LZTOKEN'],
  base: ['ETH', 'USDC', 'USDT'],
  fantom: ['FTM', 'USDC', 'USDT'],
  celo: ['CELO', 'cUSD', 'cEUR'],
};

export class LayerZeroAdapter extends BaseBridgeAdapter {
  private readonly apiKey: string;

  constructor(config: BridgeConfig) {
    super('layerzero', config);
    this.apiKey = process.env['LAYERZERO_API_KEY'] ?? '';
  }

  async getQuote(request: BridgeQuoteRequest): Promise<BridgeQuote> {
    try {
      const response = await withRetry(
        () =>
          axios.get<LayerZeroQuoteResponse>(`${this.config.apiBaseUrl}/quote`, {
            params: {
              sourceChainId: this.getChainId(request.fromChain),
              destinationChainId: this.getChainId(request.toChain),
              sourceTokenAddress: request.fromToken,
              destinationTokenAddress: request.toToken,
              amount: request.amount,
              userAddress: request.userAddress,
            },
            headers: this.getHeaders(),
            timeout: this.config.timeout,
          }),
        this.config.retryAttempts
      );

      const data = response.data;
      const gasEstimate = safeBigInt(data.estimatedGas, 300_000n);
      const gasFee = safeBigInt(data.gasFee, 0n);
      const bridgeFee = safeBigInt(data.bridgeFee, 0n);
      const totalFee = gasFee + bridgeFee;

      const outputAmount = safeBigInt(data.estimatedAmount, safeBigInt(request.amount, 0n));
      const outputMin = applySlippageBps(outputAmount, request.slippage ?? 0.5);

      return createBaseQuote(
        this.name,
        this.config.displayName,
        request,
        outputMin.toString(),
        {
          gasEstimate: gasEstimate.toString(),
          gasFee: gasFee.toString(),
          bridgeFee: bridgeFee.toString(),
          totalFee: totalFee.toString(),
          depositAddress: data.depositAddress,
          allowanceTarget: data.depositAddress,
          txData: data.payload,
          estimatedTime: this.config.avgExecutionTime,
          instant: this.config.features.instantExecution,
          confidence: this.config.reliability.score,
          route: [request.fromChain, request.toChain],
        }
      );
    } catch (error) {
      throw handleBridgeError(error, 'LayerZero');
    }
  }

  async createOrder(request: BridgeOrderRequest): Promise<BridgeOrder> {
    const { quote } = request;
    if (!quote.depositAddress) {
      throw handleBridgeError(new Error('No deposit address in quote'), 'LayerZero');
    }

    return {
      orderId: `layerzero-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      depositAddress: quote.depositAddress,
      depositAmount: quote.fromAmount,
      depositToken: quote.fromToken,
      depositChain: quote.fromChain,
      receiveAmount: quote.toAmount,
      receiveToken: quote.toToken,
      receiveChain: quote.toChain,
      status: 'pending',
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

  async getSupportedTokens(chain: string): Promise<string[]> {
    return TOKENS_BY_CHAIN[chain.toLowerCase()] ?? [];
  }

  async estimateGas(request: BridgeQuoteRequest): Promise<string> {
    try {
      return (await this.getQuote(request)).gasEstimate;
    } catch {
      return '300000';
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
      return quote.allowanceTarget ?? null;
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
    return CHAIN_IDS[chainName.toLowerCase()] ?? 101;
  }
}

export function createLayerZeroAdapter(): LayerZeroAdapter {
  return new LayerZeroAdapter(BRIDGE_CONFIGS.layerzero);
}
