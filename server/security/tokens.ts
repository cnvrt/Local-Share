import crypto from 'node:crypto';

export type TransferTokenRole = 'upload' | 'download';

export interface TransferTokenPayload {
  token: string;
  groupId: string;
  fileId: string;
  deviceId: string;
  role: TransferTokenRole;
  expiresAt: number;
}

export class TransferTokenManager {
  private tokens = new Map<string, TransferTokenPayload>();
  private cleanupTimer: NodeJS.Timeout;

  constructor() {
    this.cleanupTimer = setInterval(() => this.pruneExpired(), 60_000);
    this.cleanupTimer.unref();
  }

  public issueToken(params: {
    groupId: string;
    fileId: string;
    deviceId: string;
    role: TransferTokenRole;
    ttlMs?: number;
  }): TransferTokenPayload {
    const token = crypto.randomBytes(32).toString('hex');
    const payload: TransferTokenPayload = {
      token,
      groupId: params.groupId,
      fileId: params.fileId,
      deviceId: params.deviceId,
      role: params.role,
      expiresAt: Date.now() + (params.ttlMs ?? 30 * 60_000),
    };
    this.tokens.set(token, payload);
    return payload;
  }

  public verifyToken(params: {
    token: string | null | undefined;
    groupId: string;
    fileId: string;
    role: TransferTokenRole;
  }): TransferTokenPayload | null {
    if (!params.token || typeof params.token !== 'string') return null;
    const stored = this.tokens.get(params.token);
    if (!stored) return null;

    // Constant-time comparison on equal-length buffers
    const a = Buffer.from(params.token, 'utf8');
    const b = Buffer.from(stored.token, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    if (Date.now() > stored.expiresAt) {
      this.tokens.delete(params.token);
      return null;
    }

    if (
      stored.groupId !== params.groupId ||
      stored.fileId !== params.fileId ||
      stored.role !== params.role
    ) {
      return null;
    }

    return stored;
  }

  public revokeGroupTokens(groupId: string, fileId?: string): void {
    for (const [token, payload] of this.tokens.entries()) {
      if (payload.groupId === groupId && (!fileId || payload.fileId === fileId)) {
        this.tokens.delete(token);
      }
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [token, payload] of this.tokens.entries()) {
      if (now > payload.expiresAt) {
        this.tokens.delete(token);
      }
    }
  }

  public shutdown(): void {
    clearInterval(this.cleanupTimer);
    this.tokens.clear();
  }
}
