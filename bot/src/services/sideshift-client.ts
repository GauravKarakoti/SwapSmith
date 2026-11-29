import axios from 'axios';
import { z } from 'zod';
import dotenv from 'dotenv';
import { SIDESHIFT_CONFIG, getApiEndpoint } from '../../../shared/config/sideshift';
import { SideShiftQuoteSchema, SideShiftCheckoutResponseSchema } from '../../../shared/schemas/sideshift';

dotenv.config();

const AFFILIATE_ID = process.env['AFFILIATE_ID'];
const API_KEY = process.env['SIDESHIFT_API_KEY'];
const DEFAULT_USER_IP = process.env['SIDESHIFT_CLIENT_IP'] || '127.0.0.1';
const parsedTimeout = Number.parseInt(process.env['SIDESHIFT_API_TIMEOUT_MS'] || '', 10);
const API_TIMEOUT = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 10000;

export class RateLimitError extends Error {
  public readonly retryAfter: number;

  constructor(retryAfter: number) {
    super(`SideShift API rate limit exceeded. Retry after ${retryAfter} seconds.`);
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, RateLimitError);
    }
  }
}

function parseRetryAfter(retryAfterHeader: string | undefined): number {
  if (!retryAfterHeader) return 60;

  const seconds = Number.parseInt(retryAfterHeader, 10);
  if (Number.isFinite(seconds) && seconds > 0) return seconds;

  const retryDate = new Date(retryAfterHeader);
  if (!Number.isNaN(retryDate.getTime())) {
    const diffSeconds = Math.ceil((retryDate.getTime() - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : 60;
  }

  return 60;
}

export interface SideShiftPair {
  depositCoin: string;
  settleCoin: string;
  depositNetwork: string;
  settleNetwork: string;
  min: string;
  max: string;
  rate: string;
  hasMemo: boolean;
}

export interface SideShiftQuote {
  id: string;
  depositCoin: string;
  depositNetwork: string;
  depositAddress?: string;
  settleCoin: string;
  settleNetwork: string;
  depositAmount: string;
  settleAmount: string;
  rate: string;
  affiliateId?: string;
  error?: { code: string; message: string };
  memo?: string;
  expiry?: string;
}

export interface SideShiftOrder {
  id: string;
  createdAt: string;
  depositCoin: string;
  depositNetwork: string;
  depositAddress: string | { address: string; memo: string };
  depositAmount: string;
  settleCoin: string;
  settleNetwork: string;
  settleAddress: string;
  settleAmount: string;
  rate: string;
  expiresAt?: string;
  status?: string;
}

export interface SideShiftOrderStatus {
  id: string;
  status: string;
  depositCoin: string;
  depositNetwork: string;
  settleCoin: string;
  settleNetwork: string;
  depositAddress?: string | { address?: string | null; memo?: string | null } | null;
  settleAddress?: string | { address?: string | null; memo?: string | null } | null;
  depositAmount?: string | null;
  settleAmount?: string | null;
  depositHash?: string | null;
  settleHash?: string | null;
  createdAt: string;
  updatedAt?: string;
  error?: { code: string; message: string };
}

export interface SideShiftCheckoutRequest {
  settleCoin: string;
  settleNetwork: string;
  settleAmount: string;
  settleAddress: string;
  affiliateId?: string;
  successUrl: string;
  cancelUrl: string;
}

export interface SideShiftCheckoutResponse {
  id: string;
  url: string;
  settleCoin: string;
  settleNetwork: string;
  settleAddress: string;
  settleAmount: string;
  affiliateId?: string;
  successUrl: string;
  cancelUrl: string;
  createdAt: string;
  updatedAt: string;
  error?: { code: string; message: string };
}

export interface TokenDetail {
  contractAddress: string;
  decimals: number;
}

export interface SideShiftCoin {
  networks: string[];
  coin: string;
  name: string;
  hasMemo: boolean;
  deprecated?: boolean;
  fixedOnly: string[] | boolean;
  variableOnly: string[] | boolean;
  tokenDetails?: Record<string, TokenDetail>;
  networksWithMemo: string[];
  depositOffline: string[] | boolean;
  settleOffline: string[] | boolean;
}

const TokenDetailSchema = z.object({
  contractAddress: z.string(),
  decimals: z.number(),
});

const SideShiftErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
});

const SideShiftCoinSchema = z.object({
  networks: z.array(z.string()),
  coin: z.string(),
  name: z.string(),
  hasMemo: z.boolean(),
  deprecated: z.boolean().optional(),
  fixedOnly: z.union([z.array(z.string()), z.boolean()]),
  variableOnly: z.union([z.array(z.string()), z.boolean()]),
  tokenDetails: z.record(z.string(), TokenDetailSchema).optional(),
  networksWithMemo: z.array(z.string()),
  depositOffline: z.union([z.array(z.string()), z.boolean()]),
  settleOffline: z.union([z.array(z.string()), z.boolean()]),
});

const SideShiftPairSchema = z.object({
  depositCoin: z.string(),
  settleCoin: z.string(),
  depositNetwork: z.string(),
  settleNetwork: z.string(),
  min: z.string(),
  max: z.string(),
  rate: z.string(),
  hasMemo: z.boolean(),
});

const SideShiftOrderDepositAddressSchema = z.union([
  z.string(),
  z.object({
    address: z.string(),
    memo: z.string(),
  }),
]);

const SideShiftOrderSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  depositCoin: z.string(),
  depositNetwork: z.string(),
  depositAddress: SideShiftOrderDepositAddressSchema,
  depositAmount: z.string(),
  settleCoin: z.string(),
  settleNetwork: z.string(),
  settleAddress: z.string(),
  settleAmount: z.string(),
  rate: z.string(),
  expiresAt: z.string().optional(),
  status: z.string().optional(),
});

const SideShiftFlexibleAddressSchema = z
  .union([
    z.string(),
    z
      .object({
        address: z.string().nullable().optional(),
        memo: z.string().nullable().optional(),
      })
      .passthrough(),
  ])
  .nullable()
  .optional();

const SideShiftOrderStatusSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    depositCoin: z.string(),
    depositNetwork: z.string(),
    settleCoin: z.string(),
    settleNetwork: z.string(),
    depositAddress: SideShiftFlexibleAddressSchema,
    settleAddress: SideShiftFlexibleAddressSchema,
    depositAmount: z.string().nullable().optional(),
    settleAmount: z.string().nullable().optional(),
    depositHash: z.string().nullable().optional(),
    settleHash: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string().optional(),
    error: SideShiftErrorSchema.optional(),
  })
  .passthrough();

function buildHeaders(userIP?: string, includeJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
    headers['Accept'] = 'application/json';
  }
  if (API_KEY) {
    headers['x-sideshift-secret'] = API_KEY;
  }
  const ip = userIP || DEFAULT_USER_IP;
  if (ip) {
    headers['x-user-ip'] = ip;
  }
  return headers;
}

function extractErrorMessage(error: unknown, fallback: string): string {
  const err = error as {
    response?: { data?: { error?: string | { message?: string }; message?: string } };
    message?: string;
  };
  if (typeof err?.response?.data?.error === 'object' && err.response.data.error?.message) {
    return err.response.data.error.message;
  }
  if (typeof err?.response?.data?.error === 'string') {
    return err.response.data.error;
  }
  if (typeof err?.response?.data?.message === 'string') {
    return err.response.data.message;
  }
  if (typeof err?.message === 'string' && err.message.trim()) {
    return err.message;
  }
  return fallback;
}

function validateResponse<T>(schema: z.ZodSchema<T>, data: unknown, context: string): T {
  if (data === null || data === undefined) {
    throw new Error(`SideShift API response validation failed for ${context}: received null or undefined response`);
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`SideShift API response validation failed for ${context}: ${issues}`);
  }
  return result.data;
}

export async function getCoins(userIP?: string): Promise<SideShiftCoin[]> {
  try {
    const response = await axios.get(getApiEndpoint('COINS'), {
      headers: buildHeaders(userIP, false),
      timeout: API_TIMEOUT,
    });
    return validateResponse(SideShiftCoinSchema.array(), response?.data, 'getCoins');
  } catch (error) {
    throw new Error(extractErrorMessage(error, 'Failed to fetch coins'));
  }
}

export async function getPairs(userIP?: string): Promise<SideShiftPair[]> {
  try {
    const response = await axios.get(getApiEndpoint('PAIRS'), {
      headers: buildHeaders(userIP, false),
      timeout: API_TIMEOUT,
    });
    return validateResponse(SideShiftPairSchema.array(), response?.data, 'getPairs');
  } catch (error) {
    throw new Error(extractErrorMessage(error, 'Failed to fetch trading pairs'));
  }
}

export async function createQuote(
  fromAsset: string,
  fromNetwork: string,
  toAsset: string,
  toNetwork: string,
  amount: number,
  userIP?: string
): Promise<SideShiftQuote> {
  try {
    const payload: Record<string, string> = {
      depositCoin: fromAsset,
      depositNetwork: fromNetwork,
      settleCoin: toAsset,
      settleNetwork: toNetwork,
      depositAmount: amount.toString(),
    };
    if (AFFILIATE_ID) {
      payload.affiliateId = AFFILIATE_ID;
    }

    const response = await axios.post(getApiEndpoint('QUOTES'), payload, {
      headers: buildHeaders(userIP, true),
      timeout: API_TIMEOUT,
    });

    const validated = validateResponse(SideShiftQuoteSchema, response?.data, 'createQuote');
    if ((validated as { error?: { message?: string } }).error) {
      throw new Error(`SideShift quote error: ${(validated as { error: { message: string } }).error.message}`);
    }

    return validated as unknown as SideShiftQuote;
  } catch (error) {
    throw new Error(extractErrorMessage(error, `Failed to create quote for ${fromAsset} to ${toAsset}`));
  }
}

export async function createOrder(
  quoteId: string,
  settleAddress: string,
  refundAddress: string,
  userIP?: string
): Promise<SideShiftOrder> {
  try {
    const payload: Record<string, string> = {
      quoteId,
      settleAddress,
      refundAddress,
    };
    if (AFFILIATE_ID) {
      payload.affiliateId = AFFILIATE_ID;
    }

    const response = await axios.post(getApiEndpoint('ORDERS'), payload, {
      headers: buildHeaders(userIP, true),
      timeout: API_TIMEOUT,
    });

    return validateResponse(SideShiftOrderSchema, response?.data, 'createOrder');
  } catch (error) {
    throw new Error(extractErrorMessage(error, 'Failed to create order'));
  }
}

export async function getOrderStatus(orderId: string, userIP?: string): Promise<SideShiftOrderStatus> {
  try {
    const response = await axios.get(
      `${SIDESHIFT_CONFIG.BASE_URL}/${SIDESHIFT_CONFIG.ENDPOINTS.SHIFTS}/${encodeURIComponent(orderId)}`,
      {
        headers: buildHeaders(userIP, false),
        timeout: API_TIMEOUT,
      }
    );
    return validateResponse(SideShiftOrderStatusSchema, response?.data, 'getOrderStatus');
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 429) {
      const rawRetryAfter = error.response.headers?.['retry-after'];
      const retryAfterHeader = Array.isArray(rawRetryAfter)
        ? rawRetryAfter[0]
        : rawRetryAfter != null
          ? String(rawRetryAfter)
          : undefined;
      throw new RateLimitError(parseRetryAfter(retryAfterHeader));
    }
    if (error instanceof Error) {
      throw new Error(extractErrorMessage(error, `Failed to get order status for ${orderId}`));
    }
    throw new Error(`Failed to get order status for ${orderId}`);
  }
}

export async function createCheckout(
  settleCoin: string,
  settleNetwork: string,
  settleAmount: number,
  settleAddress: string,
  userIP?: string
): Promise<SideShiftCheckoutResponse> {
  try {
    const payload: SideShiftCheckoutRequest = {
      settleCoin,
      settleNetwork,
      settleAmount: settleAmount.toString(),
      settleAddress,
      successUrl: SIDESHIFT_CONFIG.SUCCESS_URL,
      cancelUrl: SIDESHIFT_CONFIG.CANCEL_URL,
      ...(AFFILIATE_ID ? { affiliateId: AFFILIATE_ID } : {}),
    };

    const response = await axios.post(getApiEndpoint('CHECKOUT'), payload, {
      headers: buildHeaders(userIP, true),
      timeout: API_TIMEOUT,
    });

    const validated = validateResponse(SideShiftCheckoutResponseSchema, response?.data, 'createCheckout');
    const maybeError = validated as unknown as { error?: { message?: string } };
    if (maybeError.error) {
      throw new Error(`SideShift checkout error: ${maybeError.error.message}`);
    }

    return validated as unknown as SideShiftCheckoutResponse;
  } catch (error) {
    throw new Error(extractErrorMessage(error, 'Failed to create checkout'));
  }
}