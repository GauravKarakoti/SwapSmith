import axios from 'axios';
import logger from './logger';

export interface YieldPool {
  chain: string;
  project: string;
  symbol: string;
  apy: number;
  tvlUsd: number;
  poolId?: string;
  depositAddress?: string;
  rewardToken?: string;
  underlyingToken?: string;
}

export interface YieldProtocol {
  name: string;
  project: string;
  depositAddress: string;
  chain: string;
  rewardToken: string;
  apyType: 'variable' | 'fixed' | 'dynamic';
}

export const YIELD_PROTOCOLS: YieldProtocol[] = [
  {
    name: 'Aave V3',
    project: 'aave-v3',
    depositAddress: '0x87870Bca3F3fD6335E32cdC2d17F6b8d2c2A3eE1',
    chain: 'Ethereum',
    rewardToken: 'AAVE',
    apyType: 'variable',
  },
  {
    name: 'Aave V3',
    project: 'aave-v3',
    depositAddress: '0x625E7708f30cA75bfd92586e17077590C60eb4cD',
    chain: 'Arbitrum',
    rewardToken: 'AAVE',
    apyType: 'variable',
  },
  {
    name: 'Aave V3',
    project: 'aave-v3',
    depositAddress: '0x625E7708f30cA75bfd92586e17077590C60eb4cD',
    chain: 'Polygon',
    rewardToken: 'AAVE',
    apyType: 'variable',
  },
  {
    name: 'Compound V3',
    project: 'compound-v3',
    depositAddress: '0xc3d688B66703497DAA19211EEdff47f253B8A93',
    chain: 'Ethereum',
    rewardToken: 'COMP',
    apyType: 'variable',
  },
  {
    name: 'Lido',
    project: 'lido',
    depositAddress: '0xae7ab96520DE3A18f5e31e70f08B3B58f1dB0c9A',
    chain: 'Ethereum',
    rewardToken: 'LDO',
    apyType: 'dynamic',
  },
  {
    name: 'Yearn',
    project: 'yearn',
    depositAddress: '0x5f18C75AbDAe578b483E2F0EA721C3aB1893D7a6',
    chain: 'Ethereum',
    rewardToken: 'YFI',
    apyType: 'variable',
  },
  {
    name: 'Morpho Blue',
    project: 'morpho-blue',
    depositAddress: '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb',
    chain: 'Ethereum',
    rewardToken: 'MORPHO',
    apyType: 'variable',
  },
  {
    name: 'Euler V2',
    project: 'euler',
    depositAddress: '0xD8b27CF359b7D15710a5BE299AF6e7Bf904984C2',
    chain: 'Ethereum',
    rewardToken: 'EUL',
    apyType: 'variable',
  },
  {
    name: 'Spark',
    project: 'spark',
    depositAddress: '0xC13e21B648A5Ee794902342038FF3aDAB66BE987',
    chain: 'Ethereum',
    rewardToken: 'SPK',
    apyType: 'variable',
  },
];

export interface StakingProvider {
  token: string;
  provider: string;
  stakingToken: string;
  apr: number;
  chain: string;
  depositAddress: string;
  supportsRestaking?: boolean;
}

export const STAKING_PROVIDERS: Record<string, StakingProvider[]> = {
  ETH: [
    {
      token: 'ETH',
      provider: 'Lido',
      stakingToken: 'stETH',
      apr: 3.8,
      chain: 'ethereum',
      depositAddress: '0xae7ab96520DE3A18f5e31e70f08B3B58f1dB0c9A',
      supportsRestaking: true,
    },
    {
      token: 'ETH',
      provider: 'Rocket Pool',
      stakingToken: 'rETH',
      apr: 3.6,
      chain: 'ethereum',
      depositAddress: '0xae7ab96520DE3A18f5e31e70f08B3B58f1dB0c9A',
      supportsRestaking: true,
    },
  ],
  MATIC: [
    {
      token: 'MATIC',
      provider: 'Stader',
      stakingToken: 'MATICx',
      apr: 4.2,
      chain: 'polygon',
      depositAddress: '0x0000000000000000000000000000000000000000',
    },
    {
      token: 'MATIC',
      provider: 'Lido',
      stakingToken: 'stMATIC',
      apr: 4.0,
      chain: 'polygon',
      depositAddress: '0x0000000000000000000000000000000000000000',
    },
  ],
  SOL: [
    {
      token: 'SOL',
      provider: 'Marinade',
      stakingToken: 'mSOL',
      apr: 6.8,
      chain: 'solana',
      depositAddress: 'MarinadeStake11111111111111111111111111111',
    },
  ],
  ATOM: [
    {
      token: 'ATOM',
      provider: 'Stride',
      stakingToken: 'stATOM',
      apr: 18.5,
      chain: 'cosmos',
      depositAddress: 'cosmos1placeholder',
    },
  ],
  USDC: [
    {
      token: 'USDC',
      provider: 'Aave',
      stakingToken: 'aUSDC',
      apr: 4.5,
      chain: 'ethereum',
      depositAddress: '0x87870Bca3F3f6335e32cdC2d17F6b8d2c2A3eE1',
    },
    {
      token: 'USDC',
      provider: 'Compound',
      stakingToken: 'cUSDC',
      apr: 4.2,
      chain: 'ethereum',
      depositAddress: '0xc3d688B66703497DAA19211EEdff47f253B8A93',
    },
  ],
};

export function getStakingProvider(
  token: string,
  preferredProvider?: string
): StakingProvider | null {
  const providers = STAKING_PROVIDERS[token.toUpperCase()];
  if (!providers || providers.length === 0) return null;

  if (preferredProvider) {
    const match = providers.find(
      (p) => p.provider.toLowerCase() === preferredProvider.toLowerCase()
    );
    if (match) return match;
  }

  return providers.reduce((best, current) =>
    current.apr > best.apr ? current : best
  );
}

export function isStakingSupported(token: string): boolean {
  return token.toUpperCase() in STAKING_PROVIDERS;
}

export function getSupportedStakingTokens(): string[] {
  return Object.keys(STAKING_PROVIDERS);
}

const YIELD_ASSETS = ['USDC', 'USDT', 'DAI'];
const YIELD_CHAINS = ['Ethereum', 'Polygon', 'Arbitrum', 'Optimism', 'Base', 'Avalanche'];
const MIN_TVL_USD = 1_000_000;

function topByApy(pools: YieldPool[]): YieldPool[] {
  return pools
    .filter(
      (p) =>
        YIELD_ASSETS.includes(p.symbol.toUpperCase()) &&
        YIELD_CHAINS.includes(p.chain) &&
        p.tvlUsd > MIN_TVL_USD
    )
    .sort((a, b) => b.apy - a.apy)
    .slice(0, 5);
}

async function fetchDefiLlamaPools(): Promise<YieldPool[]> {
  const response = await axios.get('https://yields.llama.fi/pools', { timeout: 10000 });
  const rawPools = Array.isArray(response.data)
    ? response.data
    : Array.isArray(response.data?.data)
      ? response.data.data
      : [];

  return rawPools.map((p: any) => ({
    chain: String(p.chain || ''),
    project: p.project,
    symbol: String(p.symbol || ''),
    tvlUsd: Number(p.tvlUsd || 0),
    apy: Number(p.apy || 0),
    poolId: p.pool,
  }));
}

// Second live source: lending rates from BTB Finance. No API key needed.
// Docs: https://mcp.btb.finance/developers
async function fetchBtbLendingRates(): Promise<YieldPool[]> {
  const results = await Promise.allSettled(
    YIELD_ASSETS.map(async (asset) => {
      const response = await axios.get('https://mcp.btb.finance/api/v1/lend/rates', {
        params: { token: asset, limit: 50 },
        timeout: 10000,
      });
      const markets = Array.isArray(response.data?.markets) ? response.data.markets : [];

      return markets.map((m: any) => ({
        chain: String(m.chain || ''),
        project: String(m.protocol || '').toLowerCase().replace(/\s+/g, '-'),
        symbol: asset,
        tvlUsd: Number(m.tvlUsd || 0),
        apy: Number(m.supplyApyPct || 0),
      }));
    })
  );

  return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}

/**
 * Top stablecoin yields from the first live source that answers.
 * Returns an empty list when none does, so callers never show outdated rates as live.
 */
export async function getTopYieldPools(): Promise<YieldPool[]> {
  for (const fetchPools of [fetchDefiLlamaPools, fetchBtbLendingRates]) {
    try {
      const pools = topByApy(await fetchPools());
      if (pools.length > 0) return pools;
      logger.warn(`${fetchPools.name} returned no matching pools`);
    } catch (error) {
      logger.error(`${fetchPools.name} failed:`, error);
    }
  }

  return [];
}

export async function findBestYieldPool(symbol: string, chain: string): Promise<YieldPool | null> {
  const pools = await getTopYieldPools();
  const exactMatch = pools.find(
    (p) =>
      p.symbol.toUpperCase() === symbol.toUpperCase() &&
      p.chain.toLowerCase() === chain.toLowerCase()
  );
  if (exactMatch) return exactMatch;

  return pools.find((p) => p.symbol.toUpperCase() === symbol.toUpperCase()) || null;
}

export function getDepositAddress(pool: YieldPool): string | null {
  const protocol = YIELD_PROTOCOLS.find(
    (p) =>
      p.project.toLowerCase() === pool.project.toLowerCase() &&
      p.chain.toLowerCase() === pool.chain.toLowerCase()
  );
  return protocol?.depositAddress || null;
}

export function getProtocolInfo(pool: YieldPool): YieldProtocol | null {
  return (
    YIELD_PROTOCOLS.find(
      (p) =>
        p.project.toLowerCase() === pool.project.toLowerCase() &&
        p.chain.toLowerCase() === pool.chain.toLowerCase()
    ) || null
  );
}

export function enrichPoolWithDepositAddress(pool: YieldPool): YieldPool {
  const protocol = getProtocolInfo(pool);

  return {
    ...pool,
    depositAddress: protocol?.depositAddress,
    rewardToken: protocol?.rewardToken,
    underlyingToken: pool.symbol,
  };
}

export function isPlaceholderAddress(address: string | undefined | null): boolean {
  return (
    !address ||
    address.includes('placeholder') ||
    address === '0x0000000000000000000000000000000000000000'
  );
}