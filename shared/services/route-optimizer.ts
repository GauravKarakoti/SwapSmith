/**
 * Route Optimizer Service
 * Optimizes cross-chain routes based on user preferences, market conditions,
 * and historical bridge reliability.
 */

import type { BridgeQuote } from './bridges';
import {
  type BridgePreferences,
  DEFAULT_BRIDGE_PREFERENCES,
} from '../config/bridge-config';

export interface OptimizedRoute {
  quote: BridgeQuote;
  score: number;
  breakdown: {
    outputScore: number;
    feeScore: number;
    speedScore: number;
    reliabilityScore: number;
  };
  reasons: string[];
}

export interface RouteComparison {
  routes: OptimizedRoute[];
  fastestRoute: OptimizedRoute;
  cheapestRoute: OptimizedRoute;
  bestValueRoute: OptimizedRoute;
  recommendedRoute: OptimizedRoute;
}

export interface RouteOptimizationOptions {
  preferences?: BridgePreferences;
  maxSlippage?: number;
  excludeBridges?: string[];
  includeBridges?: string[];
}

function safeParseFloat(val: string | number | undefined | null, fallback = 0): number {
  if (val === undefined || val === null) return fallback;
  const parsed = typeof val === 'number' ? val : parseFloat(val);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export class RouteOptimizer {
  optimizeRoutes(
    quotes: BridgeQuote[],
    options: RouteOptimizationOptions = {}
  ): OptimizedRoute[] {
    const prefs: BridgePreferences = {
      ...DEFAULT_BRIDGE_PREFERENCES,
      ...options.preferences,
    };

    const filteredQuotes = this.filterQuotes(quotes, options, prefs);
    if (filteredQuotes.length === 0) return [];

    const scoredRoutes = filteredQuotes.map((quote) =>
      this.scoreRoute(quote, filteredQuotes, prefs)
    );

    return scoredRoutes.sort((a, b) => b.score - a.score);
  }

  compareRoutes(
    quotes: BridgeQuote[],
    options: RouteOptimizationOptions = {}
  ): RouteComparison {
    const optimizedRoutes = this.optimizeRoutes(quotes, options);

    if (optimizedRoutes.length === 0) {
      const fallbackRoute = this.createFallbackRoute(quotes[0]);
      return {
        routes: [],
        fastestRoute: fallbackRoute,
        cheapestRoute: fallbackRoute,
        bestValueRoute: fallbackRoute,
        recommendedRoute: fallbackRoute,
      };
    }

    const validQuotes = optimizedRoutes.map((opt) => opt.quote);

    return {
      routes: optimizedRoutes,
      fastestRoute: this.findFastestRoute(validQuotes),
      cheapestRoute: this.findCheapestRoute(validQuotes),
      bestValueRoute: this.findBestValueRoute(validQuotes),
      recommendedRoute: optimizedRoutes[0]!,
    };
  }

  private scoreRoute(
    quote: BridgeQuote,
    allQuotes: BridgeQuote[],
    preferences: BridgePreferences
  ): OptimizedRoute {
    const breakdown = {
      outputScore: this.calculateOutputScore(quote, allQuotes),
      feeScore: this.calculateFeeScore(quote, allQuotes),
      speedScore: this.calculateSpeedScore(quote, allQuotes),
      reliabilityScore: this.calculateReliabilityScore(quote),
    };

    const weights = this.getWeights(preferences);
    const score =
      breakdown.outputScore * weights.output +
      breakdown.feeScore * weights.fee +
      breakdown.speedScore * weights.speed +
      breakdown.reliabilityScore * weights.reliability;

    return {
      quote,
      score,
      breakdown,
      reasons: this.generateReasons(breakdown, preferences),
    };
  }

  private calculateOutputScore(quote: BridgeQuote, allQuotes: BridgeQuote[]): number {
    if (allQuotes.length <= 1) return 100;
    const amounts = allQuotes.map((q) => safeParseFloat(q.toAmount));
    const maxAmount = Math.max(...amounts);
    const minAmount = Math.min(...amounts);
    if (maxAmount === minAmount) return 100;

    const score = ((safeParseFloat(quote.toAmount) - minAmount) / (maxAmount - minAmount)) * 100;
    return Math.max(0, Math.min(100, score));
  }

  private calculateFeeScore(quote: BridgeQuote, allQuotes: BridgeQuote[]): number {
    if (allQuotes.length <= 1) return 100;
    const fees = allQuotes.map((q) => safeParseFloat(q.totalFee));
    const maxFee = Math.max(...fees);
    const minFee = Math.min(...fees);
    if (maxFee === minFee) return 100;

    const score = ((maxFee - safeParseFloat(quote.totalFee)) / (maxFee - minFee)) * 100;
    return Math.max(0, Math.min(100, score));
  }

  private calculateSpeedScore(quote: BridgeQuote, allQuotes: BridgeQuote[]): number {
    if (allQuotes.length <= 1) return 100;
    const times = allQuotes.map((q) => q.estimatedTime?.max ?? 60);
    const maxTime = Math.max(...times);
    const minTime = Math.min(...times);
    if (maxTime === minTime) return 100;

    const currentTime = quote.estimatedTime?.max ?? 60;
    const score = ((maxTime - currentTime) / (maxTime - minTime)) * 100;
    return Math.max(0, Math.min(100, score));
  }

  private calculateReliabilityScore(quote: BridgeQuote): number {
    return quote.confidence ?? 80;
  }

  private getWeights(preferences: BridgePreferences): {
    output: number;
    fee: number;
    speed: number;
    reliability: number;
  } {
    switch (preferences.priority) {
      case 'cost':
        return { output: 0.2, fee: 0.5, speed: 0.15, reliability: 0.15 };
      case 'speed':
        return { output: 0.2, fee: 0.15, speed: 0.5, reliability: 0.15 };
      case 'reliability':
        return { output: 0.2, fee: 0.15, speed: 0.15, reliability: 0.5 };
      case 'balanced':
      default:
        return { output: 0.3, fee: 0.25, speed: 0.25, reliability: 0.2 };
    }
  }

  private filterQuotes(
    quotes: BridgeQuote[],
    options: RouteOptimizationOptions,
    prefs: BridgePreferences
  ): BridgeQuote[] {
    let filtered = [...quotes];

    if (options.includeBridges && options.includeBridges.length > 0) {
      const includes = new Set(options.includeBridges.map((b) => b.toLowerCase()));
      filtered = filtered.filter((q) => includes.has(q.bridge.toLowerCase()));
    }

    const excludesSet = new Set<string>([
      ...(options.excludeBridges ?? []),
      ...(prefs.avoidBridges ?? []),
    ].map((b) => b.toLowerCase()));

    if (excludesSet.size > 0) {
      filtered = filtered.filter((q) => !excludesSet.has(q.bridge.toLowerCase()));
    }

    if (options.maxSlippage !== undefined) {
      filtered = filtered.filter((q) => {
        const rate = safeParseFloat(q.rate);
        const expected = safeParseFloat(q.fromAmount);
        if (expected === 0 || rate === 0) return true;

        const output = safeParseFloat(q.toAmount);
        const slippage = Math.abs((output / expected - rate) / rate) * 100;
        return slippage <= options.maxSlippage!;
      });
    }

    if (prefs.instantOnly) {
      filtered = filtered.filter((q) => q.instant);
    }

    return filtered;
  }

  private findFastestRoute(quotes: BridgeQuote[]): OptimizedRoute {
    const sorted = [...quotes].sort(
      (a, b) => (a.estimatedTime?.max ?? 60) - (b.estimatedTime?.max ?? 60)
    );
    return this.createComparatorRoute(sorted[0]!, ['Fastest execution time'], { speedScore: 100 });
  }

  private findCheapestRoute(quotes: BridgeQuote[]): OptimizedRoute {
    const sorted = [...quotes].sort(
      (a, b) => safeParseFloat(a.totalFee) - safeParseFloat(b.totalFee)
    );
    return this.createComparatorRoute(sorted[0]!, ['Lowest fees'], { feeScore: 100 });
  }

  private findBestValueRoute(quotes: BridgeQuote[]): OptimizedRoute {
    const sorted = [...quotes].sort((a, b) => {
      const valA = safeParseFloat(a.toAmount) / Math.max(safeParseFloat(a.totalFee), 1e-6);
      const valB = safeParseFloat(b.toAmount) / Math.max(safeParseFloat(b.totalFee), 1e-6);
      return valB - valA;
    });
    return this.createComparatorRoute(sorted[0]!, ['Best value for money'], {
      outputScore: 50,
      feeScore: 50,
    });
  }

  private createComparatorRoute(
    quote: BridgeQuote,
    reasons: string[],
    overrides: Partial<OptimizedRoute['breakdown']>
  ): OptimizedRoute {
    return {
      quote,
      score: 100,
      breakdown: {
        outputScore: 0,
        feeScore: 0,
        speedScore: 0,
        reliabilityScore: 0,
        ...overrides,
      },
      reasons,
    };
  }

  private generateReasons(
    breakdown: OptimizedRoute['breakdown'],
    preferences: BridgePreferences
  ): string[] {
    const reasons: string[] = [];

    if (breakdown.outputScore >= 80) reasons.push('Best output amount');
    if (breakdown.feeScore >= 80) reasons.push('Lowest fees');
    if (breakdown.speedScore >= 80) reasons.push('Fastest execution');
    if (breakdown.reliabilityScore >= 90) reasons.push('Highly reliable bridge');

    switch (preferences.priority) {
      case 'cost':
        if (!reasons.includes('Lowest fees')) reasons.push('Optimized for cost');
        break;
      case 'speed':
        if (!reasons.includes('Fastest execution')) reasons.push('Optimized for speed');
        break;
      case 'reliability':
        if (!reasons.includes('Highly reliable bridge')) reasons.push('Optimized for reliability');
        break;
      default:
        reasons.push('Balanced optimization');
    }

    return reasons;
  }

  getMarketInsights(quotes: BridgeQuote[]): {
    averageOutput: string;
    averageFee: string;
    averageTime: number;
    bestBridge: string;
  } {
    if (quotes.length === 0) {
      return { averageOutput: '0', averageFee: '0', averageTime: 0, bestBridge: 'N/A' };
    }

    const totalOutput = quotes.reduce((sum, q) => sum + safeParseFloat(q.toAmount), 0);
    const totalFee = quotes.reduce((sum, q) => sum + safeParseFloat(q.totalFee), 0);
    const totalTime = quotes.reduce((sum, q) => sum + (q.estimatedTime?.max ?? 0), 0);

    const bestBridge =
      [...quotes].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0]?.bridge || 'N/A';

    return {
      averageOutput: (totalOutput / quotes.length).toFixed(4),
      averageFee: (totalFee / quotes.length).toFixed(6),
      averageTime: Math.round(totalTime / quotes.length),
      bestBridge,
    };
  }

  private createFallbackRoute(seedQuote?: BridgeQuote): OptimizedRoute {
    return {
      quote:
        seedQuote ??
        ({
          bridge: 'none',
          displayName: 'No Routes Available',
          fromChain: '0',
          toChain: '0',
          fromToken: '',
          toToken: '',
          fromAmount: '0',
          toAmount: '0',
          rate: '0',
          gasEstimate: '0',
          gasFee: '0',
          bridgeFee: '0',
          totalFee: '0',
          estimatedTime: { min: 0, max: 0 },
          instant: false,
          confidence: 0,
        } as BridgeQuote),
      score: 0,
      breakdown: { outputScore: 0, feeScore: 0, speedScore: 0, reliabilityScore: 0 },
      reasons: ['No viable routes found matching criteria'],
    };
  }
}

export const routeOptimizer = new RouteOptimizer();

export function optimizeRoutes(
  quotes: BridgeQuote[],
  options?: RouteOptimizationOptions
): OptimizedRoute[] {
  return routeOptimizer.optimizeRoutes(quotes, options);
}

export function compareRoutes(
  quotes: BridgeQuote[],
  options?: RouteOptimizationOptions
): RouteComparison {
  return routeOptimizer.compareRoutes(quotes, options);
}
