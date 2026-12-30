import crypto from 'node:crypto';
import QRCode from 'qrcode';
import type { DeviceType, PairingCreateResponse } from '@/types';
import type { LocalShareDatabase } from '../db/sqlite';
import type { NetworkInterfaceManager } from '../discovery/networkInterfaces';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_TTL_MS = 5 * 60_000;

interface PairingSession {
  token: string;
  code: string;
  expiresAt: number;
}

export class PairingManager {
  private sessions = new Map<string, PairingSession>();
  private db: LocalShareDatabase;
  private networkManager: NetworkInterfaceManager;
  private cleanupTimer: NodeJS.Timeout;

  constructor(db: LocalShareDatabase, networkManager: NetworkInterfaceManager) {
    this.db = db;
    this.networkManager = networkManager;
    this.cleanupTimer = setInterval(() => this.pruneExpired(), 60_000);
    this.cleanupTimer.unref();
  }

  private generateCode(): string {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    return code;
  }

  public async createPairingSession(): Promise<PairingCreateResponse> {
    this.pruneExpired();
    const token = crypto.randomBytes(16).toString('hex');
    const code = this.generateCode();
    const expiresAt = Date.now() + PAIRING_TTL_MS;

    const session: PairingSession = { token, code, expiresAt };
    this.sessions.set(token, session);

    const lanUrl = this.networkManager.getActiveLanUrl();
    const url = `${lanUrl}/?pair=${token}`;

    const qrDataUrl = await QRCode.toDataURL(url, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });

    return {
      token,
      code: `${code.slice(0, 3)}-${code.slice(3)}`,
      qrDataUrl,
      url,
      expiresAt,
    };
  }

  public verifyAndPair(params: {
    token?: string;
    code?: string;
    deviceId: string;
    deviceName: string;
    deviceType: DeviceType;
    ip: string;
  }): { valid: boolean; reason?: string } {
    this.pruneExpired();
    const now = Date.now();
    let matched: PairingSession | undefined;

    if (params.token) {
      const candidate = this.sessions.get(params.token);
      if (candidate) {
        const a = Buffer.from(params.token, 'utf8');
        const b = Buffer.from(candidate.token, 'utf8');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          matched = candidate;
        }
      }
    } else if (params.code) {
      const normalized = params.code.toUpperCase().replace(/[^A-Z0-9]/g, '');
      for (const s of this.sessions.values()) {
        if (s.code === normalized) {
          matched = s;
          break;
        }
      }
    }

    if (!matched) {
      return { valid: false, reason: 'Invalid or expired pairing token/code.' };
    }

    if (now > matched.expiresAt) {
      this.sessions.delete(matched.token);
      return { valid: false, reason: 'Pairing session has expired. Generate a new QR code.' };
    }

    // Consume single-use session
    this.sessions.delete(matched.token);

    this.db.upsertPairedDevice({
      deviceId: params.deviceId,
      deviceName: params.deviceName,
      deviceType: params.deviceType,
      ip: params.ip,
      pairedAt: now,
      lastSeen: now,
    });

    return { valid: true };
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [token, session] of this.sessions.entries()) {
      if (now > session.expiresAt) {
        this.sessions.delete(token);
      }
    }
  }

  public shutdown(): void {
    clearInterval(this.cleanupTimer);
    this.sessions.clear();
  }
}
