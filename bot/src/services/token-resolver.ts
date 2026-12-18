import { getCoins } from './sideshift-client';
import logger from './logger';

interface TokenInfo {
  address: string;
  decimals: number;
}

class TokenResolver {
  private cache = new Map<string, TokenInfo>();
  private lastFetch = 0;
  private inflightRefresh: Promise<void> | null = null;
  private readonly CACHE_DURATION = 3600_000;

  async getTokenInfo(asset: string, network: string): Promise<TokenInfo | null> {
    await this.ensureCacheLoaded();
    return this.cache.get(`${asset.toUpperCase()}-${network.toLowerCase()}`) || null;
  }

  async isNativeToken(asset: string, network: string): Promise<boolean> {
    await this.ensureCacheLoaded();
    return !this.cache.has(`${asset.toUpperCase()}-${network.toLowerCase()}`);
  }

  private async ensureCacheLoaded(): Promise<void> {
    const now = Date.now();
    if (this.cache.size === 0 || now - this.lastFetch > this.CACHE_DURATION) {
      if (!this.inflightRefresh) {
        this.inflightRefresh = this.refreshCache().finally(() => {
          this.inflightRefresh = null;
        });
      }
      await this.inflightRefresh;
    }
  }

  private async refreshCache(): Promise<void> {
    try {
      const coins = await getCoins();
      const nextCache = new Map<string, TokenInfo>();

      for (const coin of coins) {
        if (!coin.tokenDetails) continue;
        for (const [network, details] of Object.entries(coin.tokenDetails)) {
          nextCache.set(`${coin.coin.toUpperCase()}-${network.toLowerCase()}`, {
            address: details.contractAddress,
            decimals: details.decimals,
          });
        }
      }

      this.cache = nextCache;
      this.lastFetch = Date.now();
      logger.info(`✅ Token cache refreshed: ${this.cache.size} tokens loaded`);
    } catch (error) {
      logger.error('Failed to refresh token cache:', error);
    }
  }

  clearCache(): void {
    this.cache.clear();
    this.lastFetch = 0;
  }
}

export const tokenResolver = new TokenResolver();
