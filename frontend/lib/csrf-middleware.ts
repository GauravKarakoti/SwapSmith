import { NextRequest, NextResponse } from 'next/server';

export const CSRF_CONFIG = {
  tokenCookie: 'csrf-token',
  tokenHeader: 'x-csrf-token',
  tokenLength: 32,
  cookieMaxAge: 24 * 60 * 60, // 24 hours
  tokenRotationInterval: 30 * 60 * 1000, // 30 minutes
};

const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim().replace(/\/$/, '')).filter((o) => o.length > 0)
  : ['http://localhost:3000', 'http://localhost:3001', 'https://swapsmith.ai', 'https://www.swapsmith.ai'];

export function generateCSRFToken(length: number = CSRF_CONFIG.tokenLength): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

function isOriginAllowed(origin: string | null): boolean {
  if (!origin) return false;
  return ALLOWED_ORIGINS.includes(origin.replace(/\/$/, ''));
}

function isRefererAllowed(referer: string | null): boolean {
  if (!referer) return false;
  try {
    const refererUrl = new URL(referer);
    const refererOrigin = `${refererUrl.protocol}//${refererUrl.host}`;
    return isOriginAllowed(refererOrigin);
  } catch {
    return false;
  }
}

export interface CSRFValidationResult {
  isValid: boolean;
  shouldRotate?: boolean;
  reason?: string;
}

export function validateCSRF(request: NextRequest): CSRFValidationResult {
  const method = request.method;
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    return { isValid: true };
  }

  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');

  const isDevelopment = process.env.NODE_ENV === 'development';
  if (!isDevelopment && !origin && !referer) {
    return { isValid: false, reason: 'Missing Origin or Referer header' };
  }

  if (origin || referer) {
    const originValid = origin ? isOriginAllowed(origin) : false;
    const refererValid = referer ? isRefererAllowed(referer) : false;

    if (!originValid && !refererValid) {
      return { isValid: false, reason: 'Invalid Origin or Referer header' };
    }
  }

  // Always enforce double-submit CSRF token comparison (no x-requested-with bypass)
  const headerToken = request.headers.get(CSRF_CONFIG.tokenHeader);
  const cookieToken = request.cookies.get(CSRF_CONFIG.tokenCookie)?.value;

  if (!headerToken || !cookieToken) {
    return { isValid: false, reason: 'Missing CSRF token in header or cookie' };
  }

  if (!constantTimeEqual(headerToken, cookieToken)) {
    return { isValid: false, reason: 'CSRF token mismatch' };
  }

  const tokenTimestamp = request.cookies.get('csrf-token-ts')?.value;
  const shouldRotate = tokenTimestamp
    ? Date.now() - parseInt(tokenTimestamp, 10) > CSRF_CONFIG.tokenRotationInterval
    : false;

  return { isValid: true, shouldRotate };
}

export function setCSRFToken(response: NextResponse, token?: string, rotate = false): NextResponse {
  const tokenValue = token || generateCSRFToken();
  const now = Date.now().toString();

  response.cookies.set(CSRF_CONFIG.tokenCookie, tokenValue, {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: CSRF_CONFIG.cookieMaxAge,
    path: '/',
  });

  response.cookies.set('csrf-token-ts', now, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: CSRF_CONFIG.cookieMaxAge,
    path: '/',
  });

  if (rotate) {
    const sessionToken = generateCSRFToken(48);
    response.cookies.set('session-token', sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: CSRF_CONFIG.cookieMaxAge,
      path: '/',
    });
  }

  return response;
}

export function csrfMiddleware(request: NextRequest): NextResponse | null {
  const pathname = request.nextUrl.pathname;
  const isApiRoute = pathname.startsWith('/api/');
  const isStateChangingMethod = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(request.method);

  if (isApiRoute && isStateChangingMethod) {
    if (pathname.startsWith('/api/admin/')) {
      return null;
    }

    const validation = validateCSRF(request);
    if (!validation.isValid) {
      console.warn('[CSRF Protection] Request blocked:', {
        path: pathname,
        method: request.method,
        reason: validation.reason,
        ip: request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown',
      });

      return NextResponse.json(
        { error: 'CSRF validation failed', code: 'CSRF_INVALID' },
        { status: 403 }
      );
    }

    if (validation.shouldRotate) {
      const response = NextResponse.next();
      return setCSRFToken(response, undefined, true);
    }
  }

  return null;
}

export function ensureCSRFToken(response: NextResponse, request: NextRequest): NextResponse {
  const existingToken = request.cookies.get(CSRF_CONFIG.tokenCookie);
  if (!existingToken) {
    return setCSRFToken(response);
  }
  return response;
}
