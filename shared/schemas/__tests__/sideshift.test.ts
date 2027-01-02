import { describe, expect, it } from 'vitest';
import {
  CoinPriceSchema,
  CoinSchema,
  SideShiftCheckoutResponseSchema,
  SideShiftQuoteSchema,
} from '../sideshift';

describe('SideShiftQuoteSchema', () => {
  const validQuote = {
    id: 'quote-1',
    depositCoin: 'ETH',
    depositNetwork: 'ethereum',
    settleCoin: 'BTC',
    settleNetwork: 'bitcoin',
    depositAmount: '1.5',
    settleAmount: '0.05',
    rate: '0.0333',
    affiliateId: 'affiliate-1',
  };

  it('accepts a complete quote', () => {
    expect(SideShiftQuoteSchema.parse(validQuote)).toEqual(validQuote);
  });

  it('accepts an error quote with optional fields omitted', () => {
    const result = SideShiftQuoteSchema.safeParse({
      ...validQuote,
      id: undefined,
      error: { code: 'amount_too_low', message: 'Amount is below the minimum' },
    });
    expect(result.success).toBe(true);
  });

  it('rejects a quote missing a required amount', () => {
    const { settleAmount: _omitted, ...incomplete } = validQuote;
    expect(SideShiftQuoteSchema.safeParse(incomplete).success).toBe(false);
  });

  it('rejects non-string amounts from the API', () => {
    expect(
      SideShiftQuoteSchema.safeParse({ ...validQuote, depositAmount: 1.5 }).success
    ).toBe(false);
  });
});

describe('SideShiftCheckoutResponseSchema', () => {
  it('accepts a checkout response', () => {
    const checkout = {
      id: 'checkout-1',
      url: 'https://pay.example.test/checkout-1',
      settleAmount: '0.05',
      settleCoin: 'BTC',
    };
    expect(SideShiftCheckoutResponseSchema.parse(checkout)).toEqual(checkout);
  });

  it('rejects a checkout response without a url', () => {
    expect(
      SideShiftCheckoutResponseSchema.safeParse({
        id: 'checkout-1',
        settleAmount: '0.05',
        settleCoin: 'BTC',
      }).success
    ).toBe(false);
  });
});

describe('CoinSchema', () => {
  it('accepts a coin with network availability flags', () => {
    const coin = {
      coin: 'ETH',
      name: 'Ethereum',
      networks: [
        { network: 'ethereum', depositOffline: false, settleOffline: false },
        { network: 'arbitrum', tokenContract: '0x0000000000000000000000000000000000000000' },
      ],
      chainData: { chain: 'ethereum', mainnet: true },
    };
    expect(CoinSchema.parse(coin)).toEqual(coin);
  });

  it('rejects networks that are not an array', () => {
    expect(
      CoinSchema.safeParse({ coin: 'ETH', name: 'Ethereum', networks: 'ethereum' }).success
    ).toBe(false);
  });
});

describe('CoinPriceSchema', () => {
  it('accepts an available coin price', () => {
    const price = {
      coin: 'ETH',
      name: 'Ethereum',
      network: 'ethereum',
      usdPrice: '3000.00',
      available: true,
    };
    expect(CoinPriceSchema.parse(price)).toEqual(price);
  });

  it('rejects a price without availability', () => {
    expect(
      CoinPriceSchema.safeParse({ coin: 'ETH', name: 'Ethereum', network: 'ethereum' }).success
    ).toBe(false);
  });
});
