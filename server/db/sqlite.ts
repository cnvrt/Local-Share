import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ChatMessage,
  ChatMessageStatus,
  ChatScope,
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

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        room_code TEXT,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        sender_type TEXT NOT NULL,
        recipient_id TEXT,
        text TEXT NOT NULL,
        reply_to_json TEXT,
        attachment_json TEXT,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_conv_time
        ON chat_messages(conversation_id, created_at DESC);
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

  public saveChatMessage(msg: ChatMessage): void {
    const stmt = this.db.prepare(`
      INSERT INTO chat_messages (
        id, conversation_id, scope, room_code, sender_id, sender_name,
        sender_type, recipient_id, text, reply_to_json, attachment_json,
        status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status
    `);
    stmt.run(
      msg.id,
      msg.conversationId,
      msg.scope,
      msg.roomCode ?? null,
      msg.senderId,
      msg.senderName,
      msg.senderType,
      msg.recipientId ?? null,
      msg.text,
      msg.replyTo ? JSON.stringify(msg.replyTo) : null,
      msg.attachment ? JSON.stringify(msg.attachment) : null,
      msg.status,
      msg.createdAt
    );
  }

  public getChatMessages(conversationId?: string, limit = 150): ChatMessage[] {
    const capped = Math.min(Math.max(limit, 1), 500);
    const stmt = conversationId
      ? this.db.prepare(`
          SELECT * FROM chat_messages
          WHERE conversation_id = ?
          ORDER BY created_at DESC
          LIMIT ?
        `)
      : this.db.prepare(`
          SELECT * FROM chat_messages
          ORDER BY created_at DESC
          LIMIT ?
        `);
    const rows = (
      conversationId ? stmt.all(conversationId, capped) : stmt.all(capped)
    ) as Array<Record<string, unknown>>;

    return rows
      .map((row) => ({
        id: String(row.id),
        conversationId: String(row.conversation_id),
        scope: String(row.scope) as ChatScope,
        roomCode: row.room_code == null ? null : String(row.room_code),
        senderId: String(row.sender_id),
        senderName: String(row.sender_name),
        senderType: String(row.sender_type) as DeviceType,
        recipientId: row.recipient_id == null ? null : String(row.recipient_id),
        text: String(row.text),
        replyTo: row.reply_to_json ? JSON.parse(String(row.reply_to_json)) : null,
        attachment: row.attachment_json ? JSON.parse(String(row.attachment_json)) : null,
        status: String(row.status) as ChatMessageStatus,
        createdAt: Number(row.created_at),
      }))
      .reverse();
  }

  public markChatMessagesRead(messageIds: string[]): void {
    if (messageIds.length === 0) return;
    const stmt = this.db.prepare(`UPDATE chat_messages SET status = 'read' WHERE id = ?`);
    for (const id of messageIds) {
      stmt.run(id);
    }
  }

  public clearChatMessages(conversationId?: string): void {
    if (conversationId) {
      this.db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(conversationId);
    } else {
      this.db.exec('DELETE FROM chat_messages;');
    }
  }

  public close(): void {
    this.db.close();
  }
}
