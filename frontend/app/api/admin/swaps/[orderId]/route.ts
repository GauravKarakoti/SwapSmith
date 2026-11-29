import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { SIDESHIFT_CONFIG, getApiUrl, getCheckoutUrl } from '../../../../../../shared/config/sideshift';;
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
    ...RATE_LIMITS.payment,
    message: 'Too many checkout requests. Please try again later.',
  });
  if (rateLimitResponse) return rateLimitResponse;

  try {
    const body = await req.json();
    const { settleCoin, settleNetwork, settleAmount, settleAddress } = body ?? {};

    if (!settleCoin || !settleNetwork || settleAmount === undefined || settleAmount === null || settleAmount === '' || !settleAddress) {
      return NextResponse.json(
        { error: 'Missing required fields: settleCoin, settleNetwork, settleAmount, settleAddress' },
        { status: 400 }
      );
    }

    const numericAmount = Number(settleAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      return NextResponse.json(
        { error: 'settleAmount must be a positive number' },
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
      settleCoin: String(settleCoin).toLowerCase(),
      settleNetwork: String(settleNetwork).toLowerCase(),
      settleAmount: numericAmount.toString(),
      settleAddress: String(settleAddress).trim(),
      successUrl: SIDESHIFT_CONFIG.SUCCESS_URL,
      cancelUrl: SIDESHIFT_CONFIG.CANCEL_URL,
    };
    if (AFFILIATE_ID) {
      payload.affiliateId = AFFILIATE_ID;
    }

    const response = await axios.post(getApiUrl('checkout'), payload, {
      headers,
      timeout: Number(process.env.SIDESHIFT_API_TIMEOUT_MS) || 10000,
    });

    return NextResponse.json({
      id: response.data.id,
      url: response.data.url || getCheckoutUrl(response.data.id),
      settleAmount: response.data.settleAmount,
      settleCoin: response.data.settleCoin,
    });
  } catch (error: unknown) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status || 502;
      const apiMessage =
        (error.response?.data as { error?: { message?: string }; message?: string } | undefined)?.error?.message ||
        (error.response?.data as { message?: string } | undefined)?.message ||
        'Failed to create checkout';
      console.error('[SideShift Checkout API Error]', error.response?.data || error.message);
      return NextResponse.json({ error: apiMessage }, { status });
    }

    console.error('[SideShift Checkout API Error]', error);
    return NextResponse.json({ error: 'Internal server error while creating checkout' }, { status: 500 });
  }
}