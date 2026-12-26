import { NextRequest, NextResponse } from 'next/server'
import { csrfMiddleware, ensureCSRFToken } from '@/lib/csrf-middleware'
import { rateLimitMiddleware, RATE_LIMITS } from '@/lib/rate-limiter'
import { securityMiddleware } from '@/lib/security-headers'
import { VALIDATION_LIMITS } from '@/../shared/utils/validation'

function validateInputSize(request: NextRequest): NextResponse | null {
  const rawLen = request.headers.get('content-length')
  if (!rawLen) return null
  const contentLength = Number.parseInt(rawLen, 10)
  if (Number.isFinite(contentLength) && contentLength > VALIDATION_LIMITS.INPUT_MAX * 10) {
    return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 })
  }
  return null
}

function isSafeMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  const sizeResponse = validateInputSize(request)
  if (sizeResponse) return sizeResponse

  if (pathname.startsWith('/admin/dashboard')) {
    const adminSession = request.cookies.get('admin-session')
    if (!adminSession?.value) {
      const loginUrl = new URL('/admin/login', request.url)
      loginUrl.searchParams.set('from', pathname)
      return NextResponse.redirect(loginUrl)
    }
  }

  if (pathname.startsWith('/api/')) {
    const csrfExemptPaths = [
      '/api/track',
      '/api/user/ensure',
      '/api/rewards/wallet-connected',
      '/api/rewards/daily-login',
      '/api/security-scan',
      '/api/parse-command',
    ]
    const isExempt = csrfExemptPaths.some((p) => pathname.startsWith(p))

    if (!isSafeMethod(request.method) && !isExempt) {
      const csrfResponse = csrfMiddleware(request)
      if (csrfResponse) return csrfResponse
    }

    const rateLimitResponse = rateLimitMiddleware(request, getRateLimitConfig(pathname))
    if (rateLimitResponse) return rateLimitResponse

    const nextResponse = ensureCSRFToken(NextResponse.next(), request)
    return securityMiddleware(nextResponse)
  }

  return securityMiddleware(NextResponse.next())
}

function getRateLimitConfig(pathname: string) {
  if (pathname.includes('/swap') || pathname.includes('/create-swap')) {
    return { ...RATE_LIMITS.swap, message: 'Too many swap requests. Please wait before trying again.' }
  }
  if (pathname.includes('/payment') || pathname.includes('/checkout')) {
    return { ...RATE_LIMITS.payment, message: 'Too many payment requests. Please wait before trying again.' }
  }
  if (pathname.includes('/auth') || pathname.includes('/login') || pathname.includes('/register')) {
    return { ...RATE_LIMITS.auth, message: 'Too many authentication attempts. Please wait before trying again.' }
  }
  if (pathname.includes('/profile') || pathname.includes('/user') || pathname.includes('/settings')) {
    return { ...RATE_LIMITS.profile, message: 'Too many profile requests. Please wait before trying again.' }
  }
  if (pathname.includes('/admin/')) {
    return { ...RATE_LIMITS.admin, message: 'Too many admin requests. Please wait before trying again.' }
  }
  if (pathname.includes('/transcribe') || pathname.includes('/parse-command') || pathname.includes('/yields')) {
    return { ...RATE_LIMITS.strict, message: 'Too many requests. Please wait before trying again.' }
  }
  return { ...RATE_LIMITS.default, message: 'Too many requests. Please wait before trying again.' }
}

export const config = {
  matcher: ['/admin/dashboard/:path*', '/api/:path*', '/((?!_next/static|_next/image|favicon.ico).*)'],
}
