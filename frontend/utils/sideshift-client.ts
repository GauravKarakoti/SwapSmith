import axios from 'axios';
import { SIDESHIFT_CONFIG, getApiUrl } from '../../shared/config/sideshift';
import { SideShiftQuoteSchema, SideShiftCheckoutResponseSchema } from '../../shared/schemas/sideshift';
import { validateDepositAddressForNetwork } from './addressValidation';
import { z } from 'zod';

const proxyClient = axios.create();

const publicShiftClient = axios.create({
  baseURL: SIDESHIFT_CONFIG.BASE_URL,
});

// ============================================
// Type Definitions
// ============================================

export interface SideShiftQuote {
  id?: string;
  depositCoin: string;
  depositNetwork: string;
  settleCoin: string;
  settleNetwork: string;
  depositAddress?: string;
  depositAmount: string;
  settleAmount: string;
  rate: string;
  affiliateId?: string;
  error?: { code: string; message: string };
  memo?: string;
  expiry?: string;
}

export interface SideShiftCheckoutResponse {
  id: string;
  url: string;
  settleAmount: string;
  settleCoin: string;
}

export interface CoinNetwork {
  network: string;
  tokenContract?: string;
  depositAddressType?: string;
  depositOffline?: boolean;
  settleOffline?: boolean;
}

export interface Coin {
  coin: string;
  name: string;
  networks: CoinNetwork[];
  chainData?: {
    chain: string;
    mainnet: boolean;
  };
}

export interface CoinPrice {
  coin: string;
  name: string;
  network: string;
  usdPrice?: string;
  btcPrice?: string;
  available: boolean;
}

// ============================================
// Zod Schemas for Runtime Validation
// ============================================

const CoinNetworkSchema: z.ZodSchema<CoinNetwork> = z.object({
  network: z.string(),
  tokenContract: z.string().optional(),
  depositAddressType: z.string().optional(),
  depositOffline: z.boolean().optional(),
  settleOffline: z.boolean().optional(),
});

const CoinSchema = z.object({
  coin: z.string(),
  name: z.string(),
  networks: z.array(CoinNetworkSchema),
  chainData: z
    .object({
      chain: z.string(),
      mainnet: z.boolean(),
    })
    .optional(),
});

function validateResponse<T>(schema: z.ZodSchema<T>, data: unknown, context: string): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`SideShift API response validation failed for ${context}: ${issues}`);
  }
  return result.data;
}

function extractApiErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { error?: string | { message?: string }; message?: string } | undefined;
    if (typeof data?.error === 'string' && data.error.trim()) {
      return data.error;
    }
    if (data?.error && typeof data.error === 'object' && typeof data.error.message === 'string') {
      return data.error.message;
    }
    if (typeof data?.message === 'string' && data.message.trim()) {
      return data.message;
    }
  }
  return fallback;
}

// ============================================
// API Functions
// ============================================

export async function createQuote(
  fromAsset: string,
  fromNetwork: string,
  toAsset: string,
  toNetwork: string,
  amount: number,
  _userIP?: string
): Promise<SideShiftQuote> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Quote amount must be a positive number');
  }

  try {
    const response = await proxyClient.post('/api/sideshift/quote', {
      depositCoin: fromAsset,
      depositNetwork: fromNetwork,
      settleCoin: toAsset,
      settleNetwork: toNetwork,
      depositAmount: amount,
    });

    const data = response.data || {};
    const quote: SideShiftQuote = { ...data, id: data.id };

    if (quote.depositAddress) {
      const addressCheck = validateDepositAddressForNetwork(quote.depositNetwork, quote.depositAddress);
      if (!addressCheck.passed) {
        console.error('SECURITY: SideShift quote failed deposit address validation:', {
          quoteId: quote.id,
          depositNetwork: quote.depositNetwork,
          depositAddress: quote.depositAddress,
          message: addressCheck.message,
        });
        throw new Error(`Invalid quote: ${addressCheck.message}. Please try again.`);
      }
    }

    return quote;
  } catch (error: unknown) {
    if (axios.isAxiosError(error)) {
      throw new Error(extractApiErrorMessage(error, 'Failed to create quote'));
    }
    throw error;
  }
}

export async function createCheckout(
  settleCoin: string,
  settleNetwork: string,
  settleAmount: number,
  settleAddress: string,
  _userIP?: string
): Promise<SideShiftCheckoutResponse> {
  if (!Number.isFinite(settleAmount) || settleAmount <= 0) {
    throw new Error('Checkout amount must be a positive number');
  }

  try {
    const response = await proxyClient.post('/api/sideshift/checkout', {
      settleCoin,
      settleNetwork,
      settleAmount,
      settleAddress,
    });

    const validatedData = SideShiftCheckoutResponseSchema.parse(response.data);

    return {
      id: validatedData.id,
      url: validatedData.url || `${SIDESHIFT_CONFIG.CHECKOUT_URL}/${validatedData.id}`,
      settleAmount: validatedData.settleAmount,
      settleCoin: validatedData.settleCoin,
    };
  } catch (error: unknown) {
    if (axios.isAxiosError(error)) {
      throw new Error(extractApiErrorMessage(error, 'Failed to create checkout'));
    }
    throw error;
  }
}

let coinsCache: Coin[] | null = null;
let coinsCacheTimestamp = 0;
const CACHE_TTL = 5 * 60 * 1000;

export async function getCoins(): Promise<Coin[]> {
  if (coinsCache && Date.now() - coinsCacheTimestamp < CACHE_TTL) {
    return coinsCache;
  }

  try {
    const response = await publicShiftClient.get(getApiUrl('coins'), { timeout: 10000 });
    const validated = validateResponse(CoinSchema.array(), response.data, 'getCoins');
    coinsCache = validated;
    coinsCacheTimestamp = Date.now();
    return validated;
  } catch (error: unknown) {
    if (axios.isAxiosError(error)) {
      throw new Error(extractApiErrorMessage(error, 'Failed to fetch coins'));
    }
    throw error;
  }
}

export async function getCoinPrices(): Promise<CoinPrice[]> {
  const coinGeckoMap: Record<string, { id: string; name: string; network: string }> = {
    btc: { id: 'bitcoin', name: 'Bitcoin', network: 'bitcoin' },
    eth: { id: 'ethereum', name: 'Ethereum', network: 'ethereum' },
    usdt: { id: 'tether', name: 'Tether', network: 'ethereum' },
    bnb: { id: 'binancecoin', name: 'BNB', network: 'bsc' },
    usdc: { id: 'usd-coin', name: 'USD Coin', network: 'ethereum' },
    xrp: { id: 'ripple', name: 'XRP', network: 'ripple' },
    ada: { id: 'cardano', name: 'Cardano', network: 'cardano' },
    doge: { id: 'dogecoin', name: 'Dogecoin', network: 'dogecoin' },
    sol: { id: 'solana', name: 'Solana', network: 'solana' },
    trx: { id: 'tron', name: 'TRON', network: 'tron' },
    ltc: { id: 'litecoin', name: 'Litecoin', network: 'litecoin' },
    matic: { id: 'matic-network', name: 'Polygon', network: 'polygon' },
    dot: { id: 'polkadot', name: 'Polkadot', network: 'polkadot' },
    dai: { id: 'dai', name: 'Dai', network: 'ethereum' },
    avax: { id: 'avalanche-2', name: 'Avalanche', network: 'avalanche' },
    link: { id: 'chainlink', name: 'Chainlink', network: 'ethereum' },
    bch: { id: 'bitcoin-cash', name: 'Bitcoin Cash', network: 'bitcoincash' },
    uni: { id: 'uniswap', name: 'Uniswap', network: 'ethereum' },
    xlm: { id: 'stellar', name: 'Stellar', network: 'stellar' },
    atom: { id: 'cosmos', name: 'Cosmos', network: 'cosmos' },
  };

  try {
    const coinIds = Object.values(coinGeckoMap)
      .map((c) => c.id)
      .join(',');

    const response = await axios.get('https://api.coingecko.com/api/v3/simple/price', {
      params: {
        ids: coinIds,
        vs_currencies: 'usd',
        include_24hr_change: 'true',
      },
      timeout: 10000,
    });

    const priceData = (response.data || {}) as Record<string, { usd?: number }>;
    const results: CoinPrice[] = [];

    for (const [symbol, coinInfo] of Object.entries(coinGeckoMap)) {
      const price = priceData[coinInfo.id];
      if (price && typeof price.usd === 'number' && Number.isFinite(price.usd)) {
        results.push({
          coin: symbol,
          name: coinInfo.name,
          network: coinInfo.network,
          usdPrice: price.usd.toString(),
          available: true,
        });
      }
    }

    if (results.length < 15) {
      throw new Error('Insufficient price data available');
    }

    return results;
  } catch (error: unknown) {
    if (error instanceof Error) {
      console.error('CoinGecko API error:', error.message);
    }

    try {
      const coins = await getCoins();
      const popularCoins = [
        'btc', 'eth', 'usdt', 'bnb', 'usdc', 'xrp', 'ada',
        'doge', 'sol', 'trx', 'ltc', 'matic', 'dot', 'dai', 'avax',
      ];

      const filteredCoins = coins
        .filter((c) => popularCoins.includes(c.coin.toLowerCase()))
        .slice(0, 15);

      const pricesPromises = filteredCoins.map(async (coin): Promise<CoinPrice | null> => {
        try {
          const network = coin.networks[0];
          if (!network) return null;

          if (['usdt', 'usdc', 'dai'].includes(coin.coin.toLowerCase())) {
            return {
              coin: coin.coin,
              name: coin.name,
              network: network.network,
              usdPrice: '1.00',
              available: true,
            };
          }

          const quoteResponse = await proxyClient.post('/api/sideshift/quote', {
            depositCoin: coin.coin,
            depositNetwork: network.network,
            settleCoin: 'usdt',
            settleNetwork: 'ethereum',
            depositAmount: '1',
          });

          const validatedQuote = validateResponse(
            SideShiftQuoteSchema,
            quoteResponse.data,
            'getCoinPrices-fallback'
          );
          const settleAmount = parseFloat(validatedQuote.settleAmount || validatedQuote.rate);

          if (Number.isFinite(settleAmount) && settleAmount > 0) {
            return {
              coin: coin.coin,
              name: coin.name,
              network: network.network,
              usdPrice: settleAmount.toString(),
              available: true,
            };
          }
          return null;
        } catch {
          return null;
        }
      });

      const prices = await Promise.all(pricesPromises);
      return prices.filter((p): p is CoinPrice => p !== null);
    } catch {
      throw new Error('Failed to fetch coin prices from all sources');
    }
  }
}

export async function getCoinPrice(coin: string, network: string): Promise<string | null> {
  try {
    const quoteResponse = await proxyClient.post('/api/sideshift/quote', {
      depositCoin: coin,
      depositNetwork: network,
      settleCoin: 'usdt',
      settleNetwork: 'ethereum',
      depositAmount: '1',
    });

    const validatedQuote = validateResponse(SideShiftQuoteSchema, quoteResponse.data, 'getCoinPrice');
    const rate = parseFloat(validatedQuote.rate);
    return Number.isFinite(rate) && rate > 0 ? (1 / rate).toFixed(6) : null;
  } catch {
    return null;
  }
}