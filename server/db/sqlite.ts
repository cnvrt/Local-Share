import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  DeviceType,
  HistoryRecord,
  PairedDeviceRecord,
  TransferStatus,
  TransportMode,
} from '@/types';

export class LocalShareDatabase {
  private db: DatabaseSync;
  public readonly dataDir: string;
  public readonly tempDir: string;

  constructor(baseDir = process.env.LOCALSHARE_DATA_DIR || process.cwd()) {
    this.dataDir = path.join(baseDir, 'data');
    this.tempDir = path.join(this.dataDir, 'tmp');
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.tempDir, { recursive: true });

    const dbPath = path.join(this.dataDir, 'localshare.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS transfer_history (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        file_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        mime_type TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        receiver_id TEXT NOT NULL,
        receiver_name TEXT NOT NULL,
        direction TEXT NOT NULL,
        status TEXT NOT NULL,
        transport_mode TEXT NOT NULL,
        checksum TEXT,
        checksum_verified INTEGER,
        error_message TEXT,
        started_at INTEGER NOT NULL,
        completed_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_history_started_at
        ON transfer_history(started_at DESC);

      CREATE INDEX IF NOT EXISTS idx_history_group_file
        ON transfer_history(group_id, file_id, receiver_id);

      CREATE TABLE IF NOT EXISTS paired_devices (
        device_id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        device_type TEXT NOT NULL,
        ip TEXT NOT NULL,
        paired_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS host_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  public recordTransferHistory(record: HistoryRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO transfer_history (
        id, group_id, file_id, file_name, file_size, mime_type,
        sender_id, sender_name, receiver_id, receiver_name,
        direction, status, transport_mode, checksum, checksum_verified,
        error_message, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        checksum = COALESCE(excluded.checksum, transfer_history.checksum),
        checksum_verified = COALESCE(excluded.checksum_verified, transfer_history.checksum_verified),
        error_message = excluded.error_message,
        completed_at = excluded.completed_at
    `);

    stmt.run(
      record.id,
      record.groupId,
      record.fileId,
      record.fileName,
      record.fileSize,
      record.mimeType,
      record.senderId,
      record.senderName,
      record.receiverId,
      record.receiverName,
      record.direction,
      record.status,
      record.transportMode,
      record.checksum ?? null,
      record.checksumVerified == null ? null : record.checksumVerified ? 1 : 0,
      record.errorMessage ?? null,
      record.startedAt,
      record.completedAt ?? null
    );
  }

  public getTransferHistory(params: {
    direction?: 'all' | 'sent' | 'received';
    status?: 'all' | 'completed' | 'failed' | 'cancelled' | 'rejected';
    search?: string;
    limit?: number;
  } = {}): HistoryRecord[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];

    if (params.direction && params.direction !== 'all') {
      clauses.push('direction = ?');
      args.push(params.direction);
    }

    if (params.status && params.status !== 'all') {
      clauses.push('status = ?');
      args.push(params.status);
    }

    if (params.search && params.search.trim().length > 0) {
      const q = `%${params.search.trim().toLowerCase()}%`;
      clauses.push(
        '(LOWER(file_name) LIKE ? OR LOWER(sender_name) LIKE ? OR LOWER(receiver_name) LIKE ?)'
      );
      args.push(q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);
    args.push(limit);

    const stmt = this.db.prepare(`
      SELECT
        id, group_id, file_id, file_name, file_size, mime_type,
        sender_id, sender_name, receiver_id, receiver_name,
        direction, status, transport_mode, checksum, checksum_verified,
        error_message, started_at, completed_at
      FROM transfer_history
      ${where}
      ORDER BY started_at DESC
      LIMIT ?
    `);

    const rows = stmt.all(...args) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      groupId: String(row.group_id),
      fileId: String(row.file_id),
      fileName: String(row.file_name),
      fileSize: Number(row.file_size),
      mimeType: String(row.mime_type),
      senderId: String(row.sender_id),
      senderName: String(row.sender_name),
      receiverId: String(row.receiver_id),
      receiverName: String(row.receiver_name),
      direction: (row.direction === 'sent' ? 'sent' : 'received') as 'sent' | 'received',
      status: String(row.status) as TransferStatus,
      transportMode: String(row.transport_mode) as TransportMode,
      checksum: row.checksum == null ? null : String(row.checksum),
      checksumVerified:
        row.checksum_verified == null ? null : Number(row.checksum_verified) === 1,
      errorMessage: row.error_message == null ? null : String(row.error_message),
      startedAt: Number(row.started_at),
      completedAt: row.completed_at == null ? null : Number(row.completed_at),
    }));
  }

  public clearTransferHistory(): void {
    this.db.exec('DELETE FROM transfer_history;');
  }

  public upsertPairedDevice(device: PairedDeviceRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO paired_devices (device_id, device_name, device_type, ip, paired_at, last_seen)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        device_name = excluded.device_name,
        device_type = excluded.device_type,
        ip = excluded.ip,
        last_seen = excluded.last_seen
    `);
    stmt.run(
      device.deviceId,
      device.deviceName,
      device.deviceType,
      device.ip,
      device.pairedAt,
      device.lastSeen
    );
  }

  public getPairedDevices(): PairedDeviceRecord[] {
    const stmt = this.db.prepare(`
      SELECT device_id, device_name, device_type, ip, paired_at, last_seen
      FROM paired_devices
      ORDER BY last_seen DESC
    `);
    const rows = stmt.all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      deviceId: String(row.device_id),
      deviceName: String(row.device_name),
      deviceType: String(row.device_type) as DeviceType,
      ip: String(row.ip),
      pairedAt: Number(row.paired_at),
      lastSeen: Number(row.last_seen),
    }));
  }

  public isPairedDevice(deviceId: string): boolean {
    const stmt = this.db.prepare(
      'SELECT 1 as ok FROM paired_devices WHERE device_id = ? LIMIT 1'
    );
    return Boolean(stmt.get(deviceId));
  }

  public revokePairedDevice(deviceId: string): boolean {
    const stmt = this.db.prepare('DELETE FROM paired_devices WHERE device_id = ?');
    const result = stmt.run(deviceId);
    return Number(result.changes) > 0;
  }

  public getHostSetting(key: string): string | null {
    const stmt = this.db.prepare(
      'SELECT value FROM host_settings WHERE key = ? LIMIT 1'
    );
    const row = stmt.get(key) as { value?: string } | undefined;
    return row?.value ?? null;
  }

  public setHostSetting(key: string, value: string): void {
    const stmt = this.db.prepare(`
      INSERT INTO host_settings (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run(key, value);
  }

  public close(): void {
    this.db.close();
  }
}
