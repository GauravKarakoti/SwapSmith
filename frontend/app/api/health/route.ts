import { NextRequest, NextResponse } from 'next/server';
import { adminAuth } from '@/lib/firebase-admin';
import logger from '@/lib/logger';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-cache, no-store, must-revalidate',
  'Content-Type': 'application/json',
};

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const detailed = searchParams.get('detailed') === 'true';

    if (detailed) {
      const authHeader = request.headers.get('authorization');
      if (!authHeader?.startsWith('Bearer ')) {
        return NextResponse.json(
          { error: 'Unauthorized: Detailed health info requires authentication' },
          { status: 401, headers: NO_STORE_HEADERS }
        );
      }

      try {
        const token = authHeader.slice(7).trim();
        await adminAuth.verifyIdToken(token);
      } catch {
        return NextResponse.json(
          { error: 'Unauthorized: Invalid token' },
          { status: 401, headers: NO_STORE_HEADERS }
        );
      }

      return getDetailedHealthStatus();
    }

    return NextResponse.json(
      { status: 'healthy', timestamp: new Date().toISOString() },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    logger.error('[Health Check] Error', {
      error: error instanceof Error ? error.message : String(error),
    });

    return NextResponse.json(
      { status: 'unhealthy', timestamp: new Date().toISOString() },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
}

async function getDetailedHealthStatus() {
  try {
    const checks = {
      memory: getMemoryUsage(),
      database: checkDatabaseConnection(),
      services: checkServicesAvailability(),
    };

    const isHealthy = Object.values(checks).every(
      (check) => check.status === 'ok' || check.status === 'warning'
    );

    return NextResponse.json(
      {
        status: isHealthy ? 'healthy' : 'unhealthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        environment: process.env.NODE_ENV || 'development',
        checks,
      },
      { status: isHealthy ? 200 : 503, headers: NO_STORE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { status: 'unhealthy', timestamp: new Date().toISOString(), error: 'Health check failed' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
}

function getMemoryUsage() {
  try {
    const memUsage = process.memoryUsage();
    const totalMemoryMB = Math.round(memUsage.rss / 1024 / 1024);
    const heapUsedMB = Math.round(memUsage.heapUsed / 1024 / 1024);
    const heapTotalMB = Math.round(memUsage.heapTotal / 1024 / 1024);

    return {
      status: 'ok' as const,
      totalMemoryMB,
      heapUsedMB,
      heapTotalMB,
      memoryUsagePercent: heapTotalMB > 0 ? Math.round((heapUsedMB / heapTotalMB) * 100) : 0,
    };
  } catch {
    return { status: 'error' as const, message: 'Failed to get memory usage' };
  }
}

function checkDatabaseConnection() {
  if (!process.env.DATABASE_URL) {
    return { status: 'warning' as const, message: 'Database not configured' };
  }
  return { status: 'ok' as const, message: 'Database configured' };
}

function checkServicesAvailability() {
  const services = {
    database: Boolean(process.env.DATABASE_URL),
    firebase: Boolean(process.env.FIREBASE_PROJECT_ID),
    sideshift: Boolean(process.env.SIDESHIFT_API_KEY),
  };
  const allAvailable = Object.values(services).every(Boolean);

  return {
    status: allAvailable ? ('ok' as const) : ('warning' as const),
    message: allAvailable ? 'All services configured' : 'Some services not configured',
    available: services,
  };
}
