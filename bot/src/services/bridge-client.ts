import axios from 'axios';
import dotenv from 'dotenv';
import { SIDESHIFT_CONFIG, getApiUrl } from '../../../shared/config/sideshift';
import { routeOptimizer } from '@shared/services/route-optimizer';

dotenv.config();

const AFFILIATE_ID = process.env['AFFILIATE_ID'];
const API_KEY = process.env['SIDESHIFT_API_KEY'];
const DEFAULT_USER_IP = process.env['SIDESHIFT_CLIENT_IP'] || '127.0.0.1';
const BRIDGE_API_URL = process.env['BRIDGE_API_URL'] || '';

interface BridgeConfig {
  name: string;
  displayName: string;
  supportedChains: string[];
  features: { instantExecution: boolean };
  reliability: { score: number };
  avgExecutionTime: { min: number; max: number };
}

const BRIDGE_CONFIGS: Record<string, BridgeConfig> = {
  sideshift: {
    name: 'sideshift',
    displayName: SIDESHIFT_CONFIG.DISPLAY_NAME,
    supportedChains: ['ethereum', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'bsc', 'base', 'solana'],
    features: { instantExecution: false },
    reliability: { score: 85 },
    avgExecutionTime: { min: 10, max: 60 },
  },
  across: {
    name: 'across',
    displayName: 'Across Protocol',
    supportedChains: ['ethereum', 'polygon', 'arbitrum', 'optimism', 'base'],
    features: { instantExecution: true },
    reliability: { score: 95 },
    avgExecutionTime: { min: 2, max: 30 },
  },
  stargate: {
    name: 'stargate',
    displayName: 'Stargate',
    supportedChains: ['ethereum', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'bsc', 'base'],
    features: { instantExecution: true },
    reliability: { score: 92 },
    avgExecutionTime: { min: 5, max: 45 },
  },
  wormhole: {
    name: 'wormhole',
    displayName: 'Wormhole',
    supportedChains: ['ethereum', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'bsc', 'solana', 'base'],
    features: { instantExecution: true },
    reliability: { score: 90 },
    avgExecutionTime: { min: 5, max: 40 },
  },
};

export interface BridgePreferences {
  preferredBridges: string[];
  avoidBridges: string[];
  priority: 'speed' | 'cost' | 'reliability' | 'balanced';
  maxSlippage: number;
  instantOnly: boolean;
}

const DEFAULT_BRIDGE_PREFERENCES: BridgePreferences = {
  preferredBridges: [],
  avoidBridges: [],
  priority: 'balanced',
  maxSlippage: 0.5,
  instantOnly: false,
};

type BridgePriority = 'cost' | 'speed' | 'reliability' | 'balanced';

export interface BridgeQuoteRequest {
  fromChain: string;
  toChain: string;
  fromToken: string;
  toToken: string;
  amount: string;
  userAddress?: string;
  slippage?: number;
}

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
  gasFee: string;
  bridgeFee: string;
  totalFee: string;
  estimatedTime: { min: number; max: number };
  instant: boolean;
  confidence: number;
  depositAddress?: string;
}

export interface AggregatedQuotes {
  quotes: BridgeQuote[];
  bestQuote: BridgeQuote;
  recommendedQuote: BridgeQuote;
  availableBridges: string[];
  errors: Record<string, string>;
}

export async function getAggregatedQuotes(
  request: BridgeQuoteRequest,
  preferences?: Partial<BridgePreferences>
): Promise<AggregatedQuotes> {
  const mergedPrefs: BridgePreferences = {
    ...DEFAULT_BRIDGE_PREFERENCES,
    ...preferences,
  };
  const errors: Record<string, string> = {};

  if (BRIDGE_API_URL) {
    try {
      const response = await axios.post<{
        success: boolean;
        data: AggregatedQuotes;
        error?: string;
      }>(
        `${BRIDGE_API_URL}/api/bridge-quote`,
        { ...request, preferences: mergedPrefs, optimize: true },
        { headers: { 'Content-Type': 'application/json' }, timeout: 30000 }
      );

      if (response.data.success && response.data.data?.quotes?.length) {
        const rawQuotes = response.data.data.quotes;
        const comparison = routeOptimizer.compareRoutes(rawQuotes as never, {
          preferences: mergedPrefs as never,
          excludeBridges: mergedPrefs.avoidBridges,
          maxSlippage: request.slippage,
        });
        const rankedQuotes = comparison.routes.map((r: any) => r.quote as unknown as BridgeQuote);
        const recommended = (comparison.recommendedRoute?.quote as unknown as BridgeQuote) ?? rankedQuotes[0]!;
        const best = (comparison.bestValueRoute?.quote as unknown as BridgeQuote) ?? recommended;

        return {
          quotes: rankedQuotes,
          bestQuote: best,
          recommendedQuote: recommended,
          availableBridges: rankedQuotes.map((q: any) => q.bridge),
          errors: response.data.data.errors || {},
        };
      }
    } catch (error) {
      errors['aggregator'] = error instanceof Error ? error.message : 'Unavailable';
      console.warn('Bridge aggregator unavailable, falling back to SideShift:', error);
    }
  }

  const fallback = await getSideShiftQuotes(request);
  return { ...fallback, errors: { ...errors, ...fallback.errors } };
}

async function getSideShiftQuotes(request: BridgeQuoteRequest): Promise<AggregatedQuotes> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (API_KEY) headers['x-sideshift-secret'] = API_KEY;
  if (DEFAULT_USER_IP) headers['x-user-ip'] = DEFAULT_USER_IP;

  const payload: Record<string, string> = {
    depositCoin: request.fromToken,
    depositNetwork: request.fromChain,
    settleCoin: request.toToken,
    settleNetwork: request.toChain,
    depositAmount: request.amount,
  };
  if (AFFILIATE_ID) payload.affiliateId = AFFILIATE_ID;

  const response = await axios.post(getApiUrl('quotes'), payload, { headers });
  const data = response.data || {};
  const quote: BridgeQuote = {
    bridge: 'sideshift',
    displayName: SIDESHIFT_CONFIG.DISPLAY_NAME,
    fromChain: request.fromChain,
    toChain: request.toChain,
    fromToken: request.fromToken,
    toToken: request.toToken,
    fromAmount: request.amount,
    toAmount: String(data.settleAmount || data.rate || '0'),
    rate: String(data.rate || '0'),
    gasFee: '0',
    bridgeFee: '0',
    totalFee: '0',
    estimatedTime: { min: 10, max: 60 },
    instant: false,
    confidence: 85,
    depositAddress: data.depositAddress,
  };

  return {
    quotes: [quote],
    bestQuote: quote,
    recommendedQuote: quote,
    availableBridges: ['sideshift'],
    errors: {},
  };
}

export async function getSingleBridgeQuote(
  bridge: string,
  request: BridgeQuoteRequest
): Promise<BridgeQuote> {
  if (bridge === 'sideshift') {
    const result = await getSideShiftQuotes(request);
    return result.quotes[0]!;
  }

  if (!BRIDGE_API_URL) {
    throw new Error(`Bridge ${bridge} is not available without BRIDGE_API_URL.`);
  }

  const response = await axios.post<{
    success: boolean;
    data: { quotes: BridgeQuote[] };
    error?: string;
  }>(
    `${BRIDGE_API_URL}/api/bridge-quote`,
    { ...request, bridge },
    { headers: { 'Content-Type': 'application/json' }, timeout: 15000 }
  );

  if (response.data.success && response.data.data?.quotes?.[0]) {
    return response.data.data.quotes[0];
  }
  throw new Error(response.data.error || `Failed to get ${bridge} quote`);
}

export function getSupportedBridges(fromChain: string, toChain: string): string[] {
  const bridges = new Set<string>(['sideshift']);
  for (const [name, config] of Object.entries(BRIDGE_CONFIGS)) {
    if (
      config.supportedChains.includes(fromChain.toLowerCase()) &&
      config.supportedChains.includes(toChain.toLowerCase())
    ) {
      bridges.add(name);
    }
  }
  return Array.from(bridges);
}

export function getBestQuote(quotes: BridgeQuote[], priority: BridgePriority = 'balanced'): BridgeQuote {
  if (quotes.length === 0) throw new Error('No quotes available');
  if (quotes.length === 1) return quotes[0]!;

  const comparison = routeOptimizer.compareRoutes(quotes as never, {
    preferences: { ...DEFAULT_BRIDGE_PREFERENCES, priority } as never,
  });

  if (priority === 'cost') return comparison.cheapestRoute.quote as unknown as BridgeQuote;
  if (priority === 'speed') return comparison.fastestRoute.quote as unknown as BridgeQuote;
  if (priority === 'reliability') return comparison.routes[0]!.quote as unknown as BridgeQuote;
  return comparison.recommendedRoute.quote as unknown as BridgeQuote;
}

export function formatQuoteForDisplay(quote: BridgeQuote): string {
  const lines = [
    `🌉 ${quote.displayName}`,
    `💰 You receive: ${quote.toAmount} ${quote.toToken}`,
    `⏱️ Time: ${quote.estimatedTime?.min ?? '?'}-${quote.estimatedTime?.max ?? '?'} min`,
    `📊 Rate: 1 ${quote.fromToken} = ${quote.rate} ${quote.toToken}`,
    ...(quote.instant ? ['⚡ Instant execution'] : []),
    `✅ Reliability: ${quote.confidence}%`,
  ];
  return lines.join('\n');
}

export function formatQuotesForSelection(quotes: BridgeQuote[]): string {
  if (quotes.length === 0) return 'No bridge quotes available for this route.';
  const lines = ['🌉 Available Bridges:', ''];
  quotes.forEach((quote, idx) => {
    lines.push(`${idx + 1}. ${quote.displayName}`);
    lines.push(`   💰 ${quote.toAmount} ${quote.toToken}`);
    lines.push(`   ⏱️ ${quote.estimatedTime?.min ?? '?'}-${quote.estimatedTime?.max ?? '?'} min`);
    lines.push(`   📊 ${quote.confidence}% reliable`);
    if (quote.instant) lines.push('   ⚡ Instant');
    lines.push('');
  });
  return lines.join('\n');
}
