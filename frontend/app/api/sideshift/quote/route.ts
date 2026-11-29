import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { SIDESHIFT_CONFIG, getApiUrl } from '../../../../../shared/config/sideshift';
import { rateLimitMiddleware, RATE_LIMITS } from '@/lib/rate-limiter';

const API_KEY = process.env.SIDESHIFT_API_KEY;
const AFFILIATE_ID = process.env.AFFILIATE_ID;
const FALLBACK_IP = process.env.SIDESHIFT_CLIENT_IP || '127.0.0.1';

function getClientIp(req: NextRequest): string {
  const forwardedFor = req.headers.get('x-forwarded-for');
  return (
    forwardedFor?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip')?.trim() ||
    FALLBACK_IP
  );
}

export async function POST(req: NextRequest) {
  const rateLimitResponse = rateLimitMiddleware(req, {
    ...RATE_LIMITS.swap,
    message: 'Too many quote requests. Please try again later.',
  });
  if (rateLimitResponse) return rateLimitResponse;

  try {
    const body = await req.json();
    const { depositCoin, depositNetwork, settleCoin, settleNetwork, depositAmount } = body ?? {};

    if (!depositCoin || !depositNetwork || !settleCoin || !settleNetwork || depositAmount === undefined || depositAmount === null || depositAmount === '') {
      return NextResponse.json(
        { error: 'Missing required fields: depositCoin, depositNetwork, settleCoin, settleNetwork, depositAmount' },
        { status: 400 }
      );
    }

    const numericAmount = Number(depositAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      return NextResponse.json(
        { error: 'depositAmount must be a positive number' },
        { status: 400 }
      );
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'x-user-ip': getClientIp(req),
    };
    if (API_KEY) {
      headers['x-sideshift-secret'] = API_KEY;
    }

    const payload: Record<string, string> = {
      depositCoin: String(depositCoin).toLowerCase(),
      depositNetwork: String(depositNetwork).toLowerCase(),
      settleCoin: String(settleCoin).toLowerCase(),
      settleNetwork: String(settleNetwork).toLowerCase(),
      depositAmount: numericAmount.toString(),
    };
    if (AFFILIATE_ID) {
      payload.affiliateId = AFFILIATE_ID;
    }

    const response = await axios.post(getApiUrl('quotes'), payload, {
      headers,
      timeout: Number(process.env.SIDESHIFT_API_TIMEOUT_MS) || 10000,
    });

    return NextResponse.json(response.data);
  } catch (error: unknown) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status || 502;
      const apiMessage =
        (error.response?.data as { error?: { message?: string }; message?: string } | undefined)?.error?.message ||
        (error.response?.data as { message?: string } | undefined)?.message ||
        'Failed to create quote';
      console.error('[SideShift Quote API Error]', error.response?.data || error.message);
      return NextResponse.json({ error: apiMessage }, { status });
    }

    console.error('[SideShift Quote API Error]', error);
    return NextResponse.json({ error: 'Internal server error while creating quote' }, { status: 500 });
  }
}