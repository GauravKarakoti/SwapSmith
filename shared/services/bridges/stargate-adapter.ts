/**
 * Stargate Adapter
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

interface StargateQuoteResponse {
  amount?: string;
  eqFee?: { gas?: string; gasPrice?: string; eqGas?: string };
  bridgeFee?: string;
  totalFee?: string;
  depositAddress?: string;
  fromTokenAddress?: string;
}

const CHAIN_IDS: Record<string, number> = {
  ethereum: 101,
  polygon: 109,
  arbitrum: 110,
  optimism: 111,
  avalanche: 106,
  bsc: 102,
  base: 184,
};

const TOKENS_BY_CHAIN: Record<string, string[]> = {
  ethereum: ['ETH', 'USDC', 'USDT', 'WBTC', 'STG'],
  polygon: ['MATIC', 'USDC', 'USDT', 'STG'],
  arbitrum: ['ETH', 'USDC', 'USDT', 'STG'],
  optimism: ['ETH', 'USDC', 'USDT', 'STG'],
  avalanche: ['AVAX', 'USDC', 'USDT', 'STG'],
  bsc: ['BNB', 'USDC', 'USDT', 'STG'],
  base: ['ETH', 'USDC', 'USDT'],
};

export class StargateAdapter extends BaseBridgeAdapter {
  constructor(config: BridgeConfig) {
    super('stargate', config);
  }

  async getQuote(request: BridgeQuoteRequest): Promise<BridgeQuote> {
    try {
      const response = await withRetry(
        () =>
          axios.get<StargateQuoteResponse>(`${this.config.apiBaseUrl}/quote`, {
            params: {
              srcChainId: this.getChainId(request.fromChain),
              dstChainId: this.getChainId(request.toChain),
              srcTokenAddress: request.fromToken,
              dstTokenAddress: request.toToken,
              amount: request.amount,
              userAddress: request.userAddress,
              slippage: request.slippage ?? 0.5,
            },
            headers: { 'Content-Type': 'application/json' },
            timeout: this.config.timeout,
          }),
        this.config.retryAttempts
      );

      const data = response.data;
      const gasEstimate = safeBigInt(data.eqFee?.gas, 300_000n);
      const gasPrice = safeBigInt(data.eqFee?.gasPrice, 20_000_000_000n);
      const gasFee = (gasEstimate * gasPrice) / 10n ** 18n;
      const bridgeFee = safeBigInt(data.bridgeFee, 0n);
      const totalFee = safeBigInt(data.totalFee, gasFee + bridgeFee);

      const outputAmount = safeBigInt(data.amount, 0n);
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
          allowanceTarget: data.fromTokenAddress,
          estimatedTime: this.config.avgExecutionTime,
          instant: this.config.features.instantExecution,
          confidence: this.config.reliability.score,
          route: [request.fromChain, request.toChain],
        }
      );
    } catch (error) {
      throw handleBridgeError(error, 'Stargate');
    }
  }

  async createOrder(request: BridgeOrderRequest): Promise<BridgeOrder> {
    const { quote } = request;
    if (!quote.depositAddress) {
      throw handleBridgeError(new Error('No deposit address in quote'), 'Stargate');
    }

    return {
      orderId: `stargate-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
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

  private getChainId(chainName: string): number {
    return CHAIN_IDS[chainName.toLowerCase()] ?? 101;
  }
}

export function createStargateAdapter(): StargateAdapter {
  return new StargateAdapter(BRIDGE_CONFIGS.stargate);
}
