import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import type { ServerServices } from '../../../server/services';

export function getLanServicesOrNull(): ServerServices | null {
  return (globalThis as { __localShareServices?: ServerServices }).__localShareServices ?? null;
}

export function isLanHostMode(): boolean {
  return Boolean(getLanServicesOrNull());
}

export function normalizeRequestIp(rawIp: string | null | undefined): string {
  if (!rawIp) return '127.0.0.1';
  const trimmed = rawIp.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  if (trimmed === '::1') return '127.0.0.1';
  return trimmed;
}

export function extractRequestClientIp(req: NextRequest | Request): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return normalizeRequestIp(xff.split(',')[0]);
  const xReal = req.headers.get('x-real-ip');
  if (xReal) return normalizeRequestIp(xReal);
  const host = req.headers.get('host');
  if (host && (host.startsWith('localhost') || host.startsWith('127.0.0.1'))) {
    return '127.0.0.1';
  }
  return '127.0.0.1';
}

export function extractRequestOrigin(req: NextRequest | Request): string {
  const proto = req.headers.get('x-forwarded-proto') || 'https';
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (host) {
    const scheme =
      host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : proto;
    return `${scheme}://${host}`;
  }
  try {
    return new URL(req.url).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function computePublicRoomId(ip: string): string {
  const norm = normalizeRequestIp(ip);
  const hash = crypto.createHash('sha256').update(`localshare-room:${norm}`).digest('hex');
  return `net-${hash.slice(0, 12)}`;
}
