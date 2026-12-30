import type { IncomingMessage, ServerResponse } from 'node:http';
import { ipv4ToInt, normalizeIp } from '../discovery/networkInterfaces';

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return false;

  const b0 = (n >>> 24) & 255;
  const b1 = (n >>> 16) & 255;

  // 127.0.0.0/8 loopback
  if (b0 === 127) return true;
  // 10.0.0.0/8 RFC1918
  if (b0 === 10) return true;
  // 172.16.0.0/12 RFC1918
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true;
  // 192.168.0.0/16 RFC1918
  if (b0 === 192 && b1 === 168) return true;
  // 169.254.0.0/16 link-local
  if (b0 === 169 && b1 === 254) return true;

  return false;
}

export function isLanAddress(rawIp: string | undefined | null): boolean {
  if (process.env.ALLOW_EXTERNAL_IPS === 'true') return true;
  const ip = normalizeIp(rawIp);
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (isPrivateIpv4(ip)) return true;

  // IPv6 ULA fc00::/7 or Link-local fe80::/10
  const lower = ip.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
    return true;
  }

  return false;
}

export function getClientIpFromRequest(req: IncomingMessage): string {
  return normalizeIp(req.socket.remoteAddress);
}

export function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

export function enforceLanGuard(req: IncomingMessage, res: ServerResponse): boolean {
  const clientIp = getClientIpFromRequest(req);
  if (!isLanAddress(clientIp)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: 'Forbidden: LocalShare only accepts connections from the local network (LAN).',
      })
    );
    return false;
  }
  applySecurityHeaders(res);
  return true;
}
