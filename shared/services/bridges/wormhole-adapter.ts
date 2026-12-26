/**
 * Wormhole Adapter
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

interface WormholeQuoteResponse {
  amountOut?: string;
  amountOutMin?: string;
  bridgeFee?: string;
  estimatedGas?: string;
  depositAddress?: string;
  vaa?: string;
}

const CHAIN_IDS: Record<string, number> = {
  ethereum: 2,
  polygon: 5,
  arbitrum: 23,
  optimism: 24,
  avalanche: 6,
  bsc: 4,
  solana: 1,
  base: 30,
  fantom: 10,
  celo: 14,
};

const TOKENS_BY_CHAIN: Record<string, string[]> = {
  ethereum: ['ETH', 'USDC', 'USDT', 'WBTC', 'WETH', 'WH'],
  polygon: ['MATIC', 'USDC', 'USDT', 'WMATIC', 'WH'],
  arbitrum: ['ETH', 'USDC', 'USDT', 'WETH', 'WH'],
  optimism: ['ETH', 'USDC', 'USDT', 'WETH', 'WH'],
  avalanche: ['AVAX', 'USDC', 'USDT', 'WAVAX', 'WH'],
  bsc: ['BNB', 'USDC', 'USDT', 'WBNB', 'WH'],
  solana: ['SOL', 'USDC', 'USDT', 'WSOL'],
  base: ['ETH', 'USDC', 'USDT', 'WETH'],
  fantom: ['FTM', 'USDC', 'USDT', 'WFTM'],
  celo: ['CELO', 'cUSD', 'cEUR'],
};

export class WormholeAdapter extends BaseBridgeAdapter {
  private readonly apiKey: string;

  constructor(config: BridgeConfig) {
    super('wormhole', config);
    this.apiKey = process.env['WORMHOLE_API_KEY'] ?? '';
  }

  async getQuote(request: BridgeQuoteRequest): Promise<BridgeQuote> {
    try {
      const response = await withRetry(
        () =>
          axios.get<WormholeQuoteResponse>(`${this.config.apiBaseUrl}/v1/quote`, {
            params: {
              sourceChain: this.getChainId(request.fromChain),
              destinationChain: this.getChainId(request.toChain),
              sourceToken: request.fromToken,
              destinationToken: request.toToken,
              amount: request.amount,
              walletAddress: request.userAddress,
            },
            headers: this.getHeaders(),
            timeout: this.config.timeout,
          }),
        this.config.retryAttempts
      );

      const data = response.data;
      const gasEstimate = safeBigInt(data.estimatedGas, 250_000n);
      const gasFee = (gasEstimate * 20_000_000_000n) / 10n ** 18n;
      const bridgeFee = safeBigInt(data.bridgeFee, 0n);
      const totalFee = gasFee + bridgeFee;
      const outputMin = safeBigInt(data.amountOutMin ?? data.amountOut, 0n);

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
          estimatedTime: this.config.avgExecutionTime,
          instant: this.config.features.instantExecution,
          confidence: this.config.reliability.score,
          route: [request.fromChain, request.toChain],
        }
      );
    } catch (error) {
      throw handleBridgeError(error, 'Wormhole');
    }
  }

  async createOrder(request: BridgeOrderRequest): Promise<BridgeOrder> {
    const { quote } = request;
    if (!quote.depositAddress) {
      throw handleBridgeError(new Error('No deposit address in quote'), 'Wormhole');
    }

    return {
      orderId: `wormhole-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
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
      return '250000';
    }
  }

  async validateAddress(address: string, chain: string): Promise<boolean> {
    if (chain.toLowerCase() === 'solana') {
      return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
    }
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
    return CHAIN_IDS[chainName.toLowerCase()] ?? 2;
  }
}

export function createWormholeAdapter(): WormholeAdapter {
  return new WormholeAdapter(BRIDGE_CONFIGS.wormhole);
}
