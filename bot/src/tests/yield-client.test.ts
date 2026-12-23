import axios from 'axios';
import { getTopYieldPools } from '../services/yield-client';

jest.mock('axios');
jest.mock('../services/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const get = axios.get as jest.Mock;

const llamaPool = { chain: 'Base', project: 'aave-v3', symbol: 'USDC', tvlUsd: 5_000_000, apy: 4.1, pool: 'id-1' };
const btbMarket = { chain: 'Ethereum', protocol: 'Aave V3', tvlUsd: 9_000_000, supplyApyPct: 3.2 };

function answer(llama: () => unknown, btb: (token: string) => unknown) {
  get.mockImplementation(async (url: string, config?: { params?: { token?: string } }) =>
    url.includes('llama') ? { data: llama() } : { data: btb(config?.params?.token ?? '') }
  );
}

const down = () => {
  throw new Error('down');
};

describe('getTopYieldPools', () => {
  beforeEach(() => get.mockReset());

  it('uses DefiLlama when it answers', async () => {
    answer(() => ({ data: [llamaPool] }), down);

    expect(await getTopYieldPools()).toEqual([
      { chain: 'Base', project: 'aave-v3', symbol: 'USDC', tvlUsd: 5_000_000, apy: 4.1, poolId: 'id-1' },
    ]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('uses the second live source when DefiLlama fails', async () => {
    answer(down, (token) => ({ markets: token === 'USDC' ? [btbMarket] : [] }));

    expect(await getTopYieldPools()).toEqual([
      { chain: 'Ethereum', project: 'aave-v3', symbol: 'USDC', tvlUsd: 9_000_000, apy: 3.2 },
    ]);
  });

  it('keeps the tokens that answer when one token fails', async () => {
    answer(down, (token) => (token === 'DAI' ? down() : { markets: [btbMarket] }));

    expect((await getTopYieldPools()).map((p) => p.symbol)).toEqual(['USDC', 'USDT']);
  });

  it('returns no rates when every source fails', async () => {
    answer(down, down);

    expect(await getTopYieldPools()).toEqual([]);
  });

  it('leaves out small pools and other chains, and sorts by APY', async () => {
    answer(
      () => ({
        data: [
          llamaPool,
          { ...llamaPool, apy: 9, tvlUsd: 1000 },
          { ...llamaPool, apy: 8, chain: 'Tron' },
          { ...llamaPool, apy: 6 },
        ],
      }),
      down
    );

    expect((await getTopYieldPools()).map((p) => p.apy)).toEqual([6, 4.1]);
  });
});
