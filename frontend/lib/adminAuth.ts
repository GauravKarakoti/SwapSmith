import { adminAuth } from '@/lib/firebase-admin';

export interface AdminTokenPayload {
  uid: string;
  email?: string;
}

export async function verifyAdminToken(authHeader: string): Promise<AdminTokenPayload | null> {
  try {
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
    if (!token) return null;

    try {
      const decoded = await adminAuth.verifyIdToken(token);
      return { uid: decoded.uid, email: decoded.email };
    } catch {
      const allowDevFallback =
        process.env.NODE_ENV !== 'production' &&
        process.env.ALLOW_INSECURE_JWT_DEV_FALLBACK === 'true';
      if (!allowDevFallback) return null;

      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
      const uid = payload.user_id || payload.sub || payload.uid;
      if (!uid) return null;
      return { uid, email: payload.email ?? undefined };
    }
  } catch {
    return null;
  }
}
