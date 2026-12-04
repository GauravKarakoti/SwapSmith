import { NextResponse } from 'next/server';
import axios from 'axios';
import { getApiUrl } from '../../../../../shared/config/sideshift';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const response = await axios.get(getApiUrl('coins'), {
      timeout: Number(process.env.SIDESHIFT_API_TIMEOUT_MS) || 10000,
    });
    return NextResponse.json(response.data);
  } catch (error: unknown) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status || 502;
      console.error('SideShift Coins API Error:', error.response?.data || error.message);
      return NextResponse.json({ error: 'Failed to fetch coins from SideShift' }, { status });
    }
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error('SideShift Coins API Error:', errorMessage);
    return NextResponse.json({ error: 'Failed to fetch coins from SideShift' }, { status: 500 });
  }
}