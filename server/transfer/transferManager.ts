import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  HistoryRecord,
  TransferFileMeta,
  TransferStatus,
  TransportMode,
} from '@/types';
import {
  isPotentiallyDangerousFile,
  isSafeSubpath,
  sanitizeFilename,
} from '@/lib/security/sanitize';
import { DEFAULT_MAX_FILE_SIZE_BYTES } from '@/lib/validation/schemas';
import type { LocalShareDatabase } from '../db/sqlite';
import type { DeviceRegistry } from '../discovery/deviceRegistry';
import type { TransferTokenManager } from '../security/tokens';

export interface ReceiverLegState {
  receiverId: string;
  receiverName: string;
  status: TransferStatus;
  bytesTransferred: number;
  speedBps: number;
  etaSeconds: number | null;
  downloadToken: string | null;
  downloadCompleted: boolean;
  receiverChecksum: string | null;
  errorMessage: string | null;
  historyRecorded: boolean;
  completedAt: number | null;
}

export interface LiveRendezvousSlot {
  uploadReq: IncomingMessage | null;
  uploadRes: ServerResponse | null;
  downloadReq: IncomingMessage | null;
  downloadRes: ServerResponse | null;
  timeoutTimer: NodeJS.Timeout | null;
  started: boolean;
}

export interface ManagedFileTransfer {
  groupId: string;
  fileId: string;
  fileName: string;
  sanitizedName: string;
  fileSize: number;
  mimeType: string;
  isExecutableWarning: boolean;
  senderId: string;
  senderName: string;
  transportMode: TransportMode;
  uploadToken: string | null;
  tempFilePath: string | null;
  uploadReceivedBytes: number;
  uploadComplete: boolean;
  uploadHasher: crypto.Hash | null;
  serverChecksum: string | null;
  senderChecksum: string | null;
  createdAt: number;
  lastActivityAt: number;
  legs: Map<string, ReceiverLegState>;
  liveSlot: LiveRendezvousSlot | null;
}

export interface ManagedTransferGroup {
  groupId: string;
  senderId: string;
  senderName: string;
  transportMode: TransportMode;
  createdAt: number;
  expiresAt: number;
  files: Map<string, ManagedFileTransfer>;
}

const SESSION_IDLE_TTL_MS = 15 * 60_000;

export class TransferManager {
  private groups = new Map<string, ManagedTransferGroup>();
  private db: LocalShareDatabase;
  private registry: DeviceRegistry;
  private tokenManager: TransferTokenManager;
  private io: SocketIOServer | null = null;
  private sweeperTimer: NodeJS.Timeout;
  public readonly maxFileSizeBytes: number;

  constructor(
    db: LocalShareDatabase,
    registry: DeviceRegistry,
    tokenManager: TransferTokenManager
  ) {
    this.db = db;
    this.registry = registry;
    this.tokenManager = tokenManager;
    const envLimit = Number(process.env.MAX_FILE_SIZE_BYTES);
    this.maxFileSizeBytes =
      Number.isFinite(envLimit) && envLimit > 0
        ? envLimit
        : DEFAULT_MAX_FILE_SIZE_BYTES;

    this.cleanOrphanedTempFiles();
    this.sweeperTimer = setInterval(() => this.sweepExpiredSessions(), 60_000);
    this.sweeperTimer.unref();
  }

  public attachSocketServer(io: SocketIOServer): void {
    this.io = io;
  }

  private cleanOrphanedTempFiles(): void {
    try {
      const entries = fs.readdirSync(this.db.tempDir);
      for (const name of entries) {
        if (name.endsWith('.part')) {
          const fullPath = path.join(this.db.tempDir, name);
          if (isSafeSubpath(this.db.tempDir, fullPath)) {
            fs.unlinkSync(fullPath);
          }
        }
      }
    } catch {
      // ignore startup sweep errors
    }
  }

  private emitToDevice(deviceId: string, event: string, payload: unknown): void {
    if (!this.io) return;
    const socketIds = this.registry.getSocketIds(deviceId);
    for (const sid of socketIds) {
      this.io.to(sid).emit(event, payload);
    }
  }

  public createOffer(params: {
    groupId: string;
    senderId: string;
    targetDeviceIds: string[];
    files: Array<{ fileId: string; name: string; size: number; mimeType: string }>;
    requestedMode: TransportMode;
  }): {
    ok: boolean;
    error?: string;
    group?: ManagedTransferGroup;
    effectiveMode?: TransportMode;
  } {
    const sender = this.registry.getDevice(params.senderId);
    if (!sender) {
      return { ok: false, error: 'Sender device is not registered.' };
    }

    const uniqueTargets = Array.from(new Set(params.targetDeviceIds)).filter(
      (id) => id !== params.senderId && Boolean(this.registry.getDevice(id))
    );

    if (uniqueTargets.length === 0) {
      return { ok: false, error: 'No online target devices selected.' };
    }

    for (const f of params.files) {
      if (f.size > this.maxFileSizeBytes) {
        return {
          ok: false,
          error: `File "${f.name}" exceeds the configured maximum size limit.`,
        };
      }
    }

    // Multiple recipients require spooling so the sender uploads once and all receivers stream concurrently.
    let effectiveMode: TransportMode = params.requestedMode;
    if (uniqueTargets.length > 1 && effectiveMode === 'lan-direct') {
      effectiveMode = 'lan-spool';
    }

    const now = Date.now();
    const expiresAt = now + SESSION_IDLE_TTL_MS;
    const filesMap = new Map<string, ManagedFileTransfer>();

    for (const f of params.files) {
      const sanitizedName = sanitizeFilename(f.name);
      const isExecutableWarning = isPotentiallyDangerousFile(sanitizedName);
      const legs = new Map<string, ReceiverLegState>();

      for (const targetId of uniqueTargets) {
        const target = this.registry.getDevice(targetId);
        if (!target) continue;
        legs.set(targetId, {
          receiverId: targetId,
          receiverName: target.name,
          status: 'pending_acceptance',
          bytesTransferred: 0,
          speedBps: 0,
          etaSeconds: null,
          downloadToken: null,
          downloadCompleted: false,
          receiverChecksum: null,
          errorMessage: null,
          historyRecorded: false,
          completedAt: null,
        });
      }

      const tempFilePath =
        effectiveMode === 'lan-spool'
          ? path.join(this.db.tempDir, `${crypto.randomUUID()}.part`)
          : null;

      filesMap.set(f.fileId, {
        groupId: params.groupId,
        fileId: f.fileId,
        fileName: f.name,
        sanitizedName,
        fileSize: f.size,
        mimeType: f.mimeType || 'application/octet-stream',
        isExecutableWarning,
        senderId: sender.id,
        senderName: sender.name,
        transportMode: effectiveMode,
        uploadToken: null,
        tempFilePath,
        uploadReceivedBytes: 0,
        uploadComplete: false,
        uploadHasher: effectiveMode === 'lan-spool' ? crypto.createHash('sha256') : null,
        serverChecksum: null,
        senderChecksum: null,
        createdAt: now,
        lastActivityAt: now,
        legs,
        liveSlot: null,
      });
    }

    const group: ManagedTransferGroup = {
      groupId: params.groupId,
      senderId: sender.id,
      senderName: sender.name,
      transportMode: effectiveMode,
      createdAt: now,
      expiresAt,
      files: filesMap,
    };

    this.groups.set(params.groupId, group);

    const fileMetas: TransferFileMeta[] = Array.from(filesMap.values()).map((f) => ({
      fileId: f.fileId,
      name: f.fileName,
      sanitizedName: f.sanitizedName,
      size: f.fileSize,
      mimeType: f.mimeType,
      isExecutableWarning: f.isExecutableWarning,
    }));
    const totalSize = fileMetas.reduce((acc, f) => acc + f.size, 0);

    for (const targetId of uniqueTargets) {
      this.emitToDevice(targetId, 'transfer:incoming', {
        groupId: group.groupId,
        sender: {
          id: sender.id,
          name: sender.name,
          type: sender.type,
          ip: sender.ip,
          isTrusted: sender.isTrusted,
        },
        files: fileMetas,
        totalSize,
        transportMode: effectiveMode,
        createdAt: now,
        expiresAt,
      });
    }

    return { ok: true, group, effectiveMode };
  }

  public getFileTransfer(
    groupId: string,
    fileId: string
  ): ManagedFileTransfer | null {
    return this.groups.get(groupId)?.files.get(fileId) ?? null;
  }

  public acceptOffer(params: {
    groupId: string;
    receiverId: string;
    fileIds?: string[];
  }): { ok: boolean; error?: string } {
    const group = this.groups.get(params.groupId);
    if (!group) return { ok: false, error: 'Transfer session not found or expired.' };

    const acceptedIds = params.fileIds ? new Set(params.fileIds) : null;
    const now = Date.now();
    group.expiresAt = now + SESSION_IDLE_TTL_MS;

    const acceptedPayloadFiles: Array<{
      fileId: string;
      uploadUrl: string | null;
      uploadToken: string | null;
      downloadUrl: string | null;
      downloadToken: string | null;
      transportMode: TransportMode;
    }> = [];

    for (const file of group.files.values()) {
      const leg = file.legs.get(params.receiverId);
      if (!leg || leg.status !== 'pending_acceptance') continue;
      if (acceptedIds && !acceptedIds.has(file.fileId)) {
        leg.status = 'rejected';
        leg.completedAt = now;
        this.recordHistoryForLeg(file, leg);
        continue;
      }

      leg.status = 'accepted';
      file.lastActivityAt = now;

      if (file.transportMode === 'webrtc-p2p') {
        acceptedPayloadFiles.push({
          fileId: file.fileId,
          uploadUrl: null,
          uploadToken: null,
          downloadUrl: null,
          downloadToken: null,
          transportMode: 'webrtc-p2p',
        });
        continue;
      }

      // Issue upload token once per file if not already issued
      if (!file.uploadToken) {
        file.uploadToken = this.tokenManager.issueToken({
          groupId: group.groupId,
          fileId: file.fileId,
          deviceId: file.senderId,
          role: 'upload',
        }).token;
      }

      // Issue download token scoped to this receiver
      const dlToken = this.tokenManager.issueToken({
        groupId: group.groupId,
        fileId: file.fileId,
        deviceId: params.receiverId,
        role: 'download',
      }).token;
      leg.downloadToken = dlToken;

      const isDirect = file.transportMode === 'lan-direct';
      const uploadUrl = isDirect
        ? `/api/transfer/stream/${group.groupId}/${file.fileId}/live?token=${file.uploadToken}`
        : `/api/transfer/stream/${group.groupId}/${file.fileId}/chunk`;
      const downloadUrl = isDirect
        ? `/api/transfer/stream/${group.groupId}/${file.fileId}/live?token=${dlToken}`
        : `/api/transfer/stream/${group.groupId}/${file.fileId}/download?token=${dlToken}`;

      acceptedPayloadFiles.push({
        fileId: file.fileId,
        uploadUrl,
        uploadToken: file.uploadToken,
        downloadUrl,
        downloadToken: dlToken,
        transportMode: file.transportMode,
      });
    }

    if (acceptedPayloadFiles.length === 0) {
      return { ok: false, error: 'No pending files to accept in this offer.' };
    }

    // Notify receiver with its authorized download URLs
    this.emitToDevice(params.receiverId, 'transfer:accepted-ack', {
      groupId: group.groupId,
      receiverId: params.receiverId,
      files: acceptedPayloadFiles.map((f) => ({
        fileId: f.fileId,
        downloadUrl: f.downloadUrl,
        downloadToken: f.downloadToken,
        transportMode: f.transportMode,
      })),
    });

    // Notify sender to begin streaming upload
    this.emitToDevice(group.senderId, 'transfer:accepted', {
      groupId: group.groupId,
      receiverId: params.receiverId,
      files: acceptedPayloadFiles.map((f) => ({
        fileId: f.fileId,
        uploadUrl: f.uploadUrl,
        uploadToken: f.uploadToken,
        transportMode: f.transportMode,
      })),
    });

    this.updateBusyStates(group.senderId, params.receiverId);
    return { ok: true };
  }

  public rejectOffer(params: {
    groupId: string;
    receiverId: string;
    reason?: string;
  }): void {
    const group = this.groups.get(params.groupId);
    if (!group) return;
    const now = Date.now();

    for (const file of group.files.values()) {
      const leg = file.legs.get(params.receiverId);
      if (!leg) continue;
      if (
        leg.status === 'pending_acceptance' ||
        leg.status === 'accepted' ||
        leg.status === 'transferring'
      ) {
        leg.status = 'rejected';
        leg.errorMessage = params.reason ?? 'Declined by receiver';
        leg.completedAt = now;
        this.recordHistoryForLeg(file, leg);
      }
    }

    this.emitToDevice(group.senderId, 'transfer:rejected', {
      groupId: group.groupId,
      receiverId: params.receiverId,
      reason: params.reason ?? 'Declined by receiver',
    });

    this.cleanupFileIfFinished(group);
    this.updateBusyStates(group.senderId, params.receiverId);
  }

  public cancelTransfer(params: {
    groupId: string;
    actorId: string;
    fileId?: string;
    receiverId?: string;
  }): void {
    const group = this.groups.get(params.groupId);
    if (!group) return;
    const now = Date.now();

    for (const file of group.files.values()) {
      if (params.fileId && file.fileId !== params.fileId) continue;

      for (const leg of file.legs.values()) {
        if (params.receiverId && leg.receiverId !== params.receiverId) continue;
        // Only sender or the specific receiver can cancel this leg
        if (params.actorId !== file.senderId && params.actorId !== leg.receiverId) {
          continue;
        }
        if (
          leg.status === 'completed' ||
          leg.status === 'rejected' ||
          leg.status === 'cancelled'
        ) {
          continue;
        }

        leg.status = 'cancelled';
        leg.errorMessage = 'Transfer cancelled';
        leg.completedAt = now;
        this.recordHistoryForLeg(file, leg);

        const payload = {
          groupId: group.groupId,
          fileId: file.fileId,
          receiverId: leg.receiverId,
          cancelledBy: params.actorId,
        };
        this.emitToDevice(file.senderId, 'transfer:cancelled', payload);
        this.emitToDevice(leg.receiverId, 'transfer:cancelled', payload);
      }

      if (file.liveSlot) {
        this.destroyLiveSlot(file.liveSlot);
      }
    }

    this.cleanupFileIfFinished(group);
    this.updateBusyStates(group.senderId, params.receiverId);
  }

  public retryTransfer(params: {
    groupId: string;
    fileId: string;
    receiverId: string;
    actorId: string;
    transportMode?: TransportMode;
  }): { ok: boolean; error?: string } {
    const group = this.groups.get(params.groupId);
    if (!group) return { ok: false, error: 'Transfer session expired.' };
    const file = group.files.get(params.fileId);
    if (!file) return { ok: false, error: 'File transfer not found.' };
    const leg = file.legs.get(params.receiverId);
    if (!leg) return { ok: false, error: 'Receiver leg not found.' };

    if (params.actorId !== file.senderId && params.actorId !== leg.receiverId) {
      return { ok: false, error: 'Not authorized to retry this transfer.' };
    }

    // If switching from failed WebRTC to LAN spool/direct
    if (params.transportMode && params.transportMode !== file.transportMode) {
      file.transportMode =
        file.legs.size > 1 && params.transportMode === 'lan-direct'
          ? 'lan-spool'
          : params.transportMode;
    }

    if (file.transportMode === 'lan-spool' && !file.tempFilePath) {
      file.tempFilePath = path.join(this.db.tempDir, `${crypto.randomUUID()}.part`);
      file.uploadReceivedBytes = 0;
      file.uploadComplete = false;
      file.uploadHasher = crypto.createHash('sha256');
    }

    // Re-issue fresh tokens
    file.uploadToken = this.tokenManager.issueToken({
      groupId: group.groupId,
      fileId: file.fileId,
      deviceId: file.senderId,
      role: 'upload',
    }).token;

    leg.downloadToken = this.tokenManager.issueToken({
      groupId: group.groupId,
      fileId: file.fileId,
      deviceId: leg.receiverId,
      role: 'download',
    }).token;

    leg.status = 'accepted';
    leg.errorMessage = null;
    leg.completedAt = null;
    leg.historyRecorded = false;
    leg.downloadCompleted = false;
    file.lastActivityAt = Date.now();
    group.expiresAt = Date.now() + SESSION_IDLE_TTL_MS;

    const isDirect = file.transportMode === 'lan-direct';
    const uploadUrl = isDirect
      ? `/api/transfer/stream/${group.groupId}/${file.fileId}/live?token=${file.uploadToken}`
      : `/api/transfer/stream/${group.groupId}/${file.fileId}/chunk`;
    const downloadUrl = isDirect
      ? `/api/transfer/stream/${group.groupId}/${file.fileId}/live?token=${leg.downloadToken}`
      : `/api/transfer/stream/${group.groupId}/${file.fileId}/download?token=${leg.downloadToken}`;

    this.emitToDevice(leg.receiverId, 'transfer:retry-ready', {
      groupId: group.groupId,
      fileId: file.fileId,
      receiverId: leg.receiverId,
      downloadUrl,
      downloadToken: leg.downloadToken,
      transportMode: file.transportMode,
    });

    this.emitToDevice(file.senderId, 'transfer:retry-ready', {
      groupId: group.groupId,
      fileId: file.fileId,
      receiverId: leg.receiverId,
      uploadUrl,
      uploadToken: file.uploadToken,
      resumeOffset: file.uploadComplete ? file.fileSize : file.uploadReceivedBytes,
      uploadAlreadyComplete: file.uploadComplete,
      transportMode: file.transportMode,
    });

    return { ok: true };
  }

  public emitProgress(params: {
    groupId: string;
    fileId: string;
    receiverId: string;
    status: TransferStatus;
    bytesTransferred: number;
    totalBytes: number;
    speedBps: number;
    etaSeconds: number | null;
    serverChecksum?: string | null;
    errorMessage?: string | null;
  }): void {
    const file = this.getFileTransfer(params.groupId, params.fileId);
    if (!file) return;
    const leg = file.legs.get(params.receiverId);
    if (!leg) return;

    file.lastActivityAt = Date.now();
    leg.status = params.status;
    leg.bytesTransferred = params.bytesTransferred;
    leg.speedBps = params.speedBps;
    leg.etaSeconds = params.etaSeconds;
    if (params.errorMessage !== undefined) {
      leg.errorMessage = params.errorMessage;
    }

    const progress =
      params.totalBytes > 0
        ? Math.min(100, Math.round((params.bytesTransferred / params.totalBytes) * 1000) / 10)
        : params.status === 'completed'
        ? 100
        : 0;

    const payload = {
      groupId: params.groupId,
      fileId: params.fileId,
      receiverId: params.receiverId,
      status: params.status,
      bytesTransferred: params.bytesTransferred,
      totalBytes: params.totalBytes,
      speedBps: params.speedBps,
      etaSeconds: params.etaSeconds,
      progress,
      serverChecksum: params.serverChecksum ?? file.serverChecksum,
      senderChecksum: file.senderChecksum,
      errorMessage: params.errorMessage ?? null,
    };

    this.emitToDevice(file.senderId, 'transfer:progress', payload);
    this.emitToDevice(leg.receiverId, 'transfer:progress', payload);
  }

  public markLegCompleted(params: {
    groupId: string;
    fileId: string;
    receiverId: string;
    serverChecksum?: string | null;
  }): void {
    const group = this.groups.get(params.groupId);
    const file = group?.files.get(params.fileId);
    const leg = file?.legs.get(params.receiverId);
    if (!group || !file || !leg) return;

    if (params.serverChecksum) {
      file.serverChecksum = params.serverChecksum;
    }

    leg.status = 'completed';
    leg.downloadCompleted = true;
    leg.bytesTransferred = file.fileSize;
    leg.speedBps = 0;
    leg.etaSeconds = 0;
    leg.completedAt = Date.now();

    const checksumVerified =
      file.senderChecksum && file.serverChecksum
        ? file.senderChecksum.toLowerCase() === file.serverChecksum.toLowerCase()
        : null;

    const payload = {
      groupId: group.groupId,
      fileId: file.fileId,
      receiverId: leg.receiverId,
      status: 'completed' as TransferStatus,
      bytesTransferred: file.fileSize,
      totalBytes: file.fileSize,
      speedBps: 0,
      etaSeconds: 0,
      progress: 100,
      serverChecksum: file.serverChecksum,
      senderChecksum: file.senderChecksum,
      checksumVerified,
    };

    this.emitToDevice(file.senderId, 'transfer:progress', payload);
    this.emitToDevice(leg.receiverId, 'transfer:progress', payload);

    this.recordHistoryForLeg(file, leg);
    this.cleanupFileIfFinished(group);
    this.updateBusyStates(file.senderId, leg.receiverId);
  }

  public markLegFailed(params: {
    groupId: string;
    fileId: string;
    receiverId: string;
    errorMessage: string;
  }): void {
    const group = this.groups.get(params.groupId);
    const file = group?.files.get(params.fileId);
    const leg = file?.legs.get(params.receiverId);
    if (!group || !file || !leg) return;
    if (leg.status === 'cancelled' || leg.status === 'rejected' || leg.status === 'completed') {
      return;
    }

    leg.status = 'failed';
    leg.errorMessage = params.errorMessage;
    leg.speedBps = 0;
    leg.etaSeconds = null;
    leg.completedAt = Date.now();

    this.emitProgress({
      groupId: group.groupId,
      fileId: file.fileId,
      receiverId: leg.receiverId,
      status: 'failed',
      bytesTransferred: leg.bytesTransferred,
      totalBytes: file.fileSize,
      speedBps: 0,
      etaSeconds: null,
      errorMessage: params.errorMessage,
    });

    this.recordHistoryForLeg(file, leg);
    this.cleanupFileIfFinished(group);
    this.updateBusyStates(file.senderId, leg.receiverId);
  }

  public setSenderChecksum(params: {
    groupId: string;
    fileId: string;
    checksum: string;
  }): void {
    const file = this.getFileTransfer(params.groupId, params.fileId);
    if (!file) return;
    file.senderChecksum = params.checksum.toLowerCase();

    const verified = file.serverChecksum
      ? file.senderChecksum === file.serverChecksum.toLowerCase()
      : null;

    const payload = {
      groupId: params.groupId,
      fileId: params.fileId,
      senderChecksum: file.senderChecksum,
      serverChecksum: file.serverChecksum,
      checksumVerified: verified,
    };

    this.emitToDevice(file.senderId, 'transfer:checksum', payload);
    for (const leg of file.legs.values()) {
      this.emitToDevice(leg.receiverId, 'transfer:checksum', payload);
      if (leg.historyRecorded) {
        leg.historyRecorded = false;
        this.recordHistoryForLeg(file, leg);
      }
    }
  }

  public setReceiverVerified(params: {
    groupId: string;
    fileId: string;
    receiverId: string;
    checksum: string;
  }): void {
    const group = this.groups.get(params.groupId);
    const file = group?.files.get(params.fileId);
    const leg = file?.legs.get(params.receiverId);
    if (!group || !file || !leg) return;

    leg.receiverChecksum = params.checksum.toLowerCase();
    const reference = file.senderChecksum ?? file.serverChecksum;
    const verified = reference
      ? leg.receiverChecksum === reference.toLowerCase()
      : true;

    if (file.transportMode === 'webrtc-p2p' && leg.status !== 'completed') {
      if (!file.serverChecksum) file.serverChecksum = leg.receiverChecksum;
      this.markLegCompleted({
        groupId: group.groupId,
        fileId: file.fileId,
        receiverId: leg.receiverId,
        serverChecksum: leg.receiverChecksum,
      });
    }

    const payload = {
      groupId: group.groupId,
      fileId: file.fileId,
      receiverId: leg.receiverId,
      receiverChecksum: leg.receiverChecksum,
      senderChecksum: file.senderChecksum,
      serverChecksum: file.serverChecksum,
      checksumVerified: verified,
    };

    this.emitToDevice(file.senderId, 'transfer:checksum', payload);
    this.emitToDevice(leg.receiverId, 'transfer:checksum', payload);
  }

  public notifySpoolReadyForDownload(file: ManagedFileTransfer): void {
    for (const leg of file.legs.values()) {
      if (leg.status === 'accepted' || leg.status === 'transferring') {
        const downloadUrl = `/api/transfer/stream/${file.groupId}/${file.fileId}/download?token=${leg.downloadToken}`;
        this.emitToDevice(leg.receiverId, 'transfer:ready-for-download', {
          groupId: file.groupId,
          fileId: file.fileId,
          receiverId: leg.receiverId,
          downloadUrl,
          serverChecksum: file.serverChecksum,
        });
      }
    }
  }

  private recordHistoryForLeg(file: ManagedFileTransfer, leg: ReceiverLegState): void {
    if (leg.historyRecorded) return;
    leg.historyRecorded = true;

    const checksum =
      file.serverChecksum ?? file.senderChecksum ?? leg.receiverChecksum ?? null;
    const checksumVerified =
      file.senderChecksum && (file.serverChecksum || leg.receiverChecksum)
        ? file.senderChecksum.toLowerCase() ===
          (file.serverChecksum ?? leg.receiverChecksum ?? '').toLowerCase()
        : file.serverChecksum
        ? true
        : null;

    const base: Omit<HistoryRecord, 'id' | 'direction'> = {
      groupId: file.groupId,
      fileId: file.fileId,
      fileName: file.sanitizedName,
      fileSize: file.fileSize,
      mimeType: file.mimeType,
      senderId: file.senderId,
      senderName: file.senderName,
      receiverId: leg.receiverId,
      receiverName: leg.receiverName,
      status: leg.status,
      transportMode: file.transportMode,
      checksum,
      checksumVerified,
      errorMessage: leg.errorMessage,
      startedAt: file.createdAt,
      completedAt: leg.completedAt ?? Date.now(),
    };

    this.db.recordTransferHistory({
      ...base,
      id: `${file.groupId}:${file.fileId}:${leg.receiverId}:sent`,
      direction: 'sent',
    });

    this.db.recordTransferHistory({
      ...base,
      id: `${file.groupId}:${file.fileId}:${leg.receiverId}:received`,
      direction: 'received',
    });
  }

  private destroyLiveSlot(slot: LiveRendezvousSlot): void {
    if (slot.timeoutTimer) {
      clearTimeout(slot.timeoutTimer);
      slot.timeoutTimer = null;
    }
    try {
      slot.uploadReq?.destroy();
    } catch {
      // ignore
    }
    try {
      slot.downloadRes?.destroy();
    } catch {
      // ignore
    }
  }

  private deleteTempFile(file: ManagedFileTransfer): void {
    if (!file.tempFilePath) return;
    const target = file.tempFilePath;
    if (isSafeSubpath(this.db.tempDir, target) && fs.existsSync(target)) {
      try {
        fs.unlinkSync(target);
      } catch {
        // ignore unlink errors
      }
    }
    file.tempFilePath = null;
  }

  private cleanupFileIfFinished(group: ManagedTransferGroup): void {
    let allGroupDone = true;

    for (const file of group.files.values()) {
      const legs = Array.from(file.legs.values());
      const anyActive = legs.some(
        (l) =>
          l.status === 'pending_acceptance' ||
          l.status === 'accepted' ||
          l.status === 'transferring' ||
          l.status === 'verifying'
      );

      if (anyActive) {
        allGroupDone = false;
      } else {
        // Only delete temp spool if no leg is failed-and-retryable? Wait:
        // If all legs are completed/cancelled/rejected, delete immediately.
        // If a leg failed, keep for 15 min TTL for Retry UNLESS all legs were cancelled/rejected/completed.
        const anyFailed = legs.some((l) => l.status === 'failed');
        if (!anyFailed) {
          this.deleteTempFile(file);
          this.tokenManager.revokeGroupTokens(group.groupId, file.fileId);
        }
      }
    }

    if (allGroupDone) {
      const anyRetryable = Array.from(group.files.values()).some((f) =>
        Array.from(f.legs.values()).some((l) => l.status === 'failed')
      );
      if (!anyRetryable) {
        this.groups.delete(group.groupId);
      }
    }
  }

  private updateBusyStates(...deviceIds: Array<string | undefined>): void {
    for (const id of deviceIds) {
      if (!id) continue;
      let isBusy = false;
      for (const group of this.groups.values()) {
        for (const file of group.files.values()) {
          if (file.senderId === id) {
            for (const leg of file.legs.values()) {
              if (leg.status === 'transferring') isBusy = true;
            }
          }
          const leg = file.legs.get(id);
          if (leg && leg.status === 'transferring') isBusy = true;
        }
      }
      const updated = this.registry.setDeviceStatus(id, isBusy ? 'busy' : 'online');
      if (updated && this.io) {
        this.io.emit('device:updated', updated);
      }
    }
  }

  private sweepExpiredSessions(): void {
    const now = Date.now();
    for (const [groupId, group] of this.groups.entries()) {
      if (now <= group.expiresAt) continue;

      for (const file of group.files.values()) {
        if (now - file.lastActivityAt < SESSION_IDLE_TTL_MS) continue;
        for (const leg of file.legs.values()) {
          if (
            leg.status === 'pending_acceptance' ||
            leg.status === 'accepted' ||
            leg.status === 'transferring'
          ) {
            leg.status = 'failed';
            leg.errorMessage = 'Transfer session expired due to inactivity';
            leg.completedAt = now;
            this.recordHistoryForLeg(file, leg);
          }
        }
        if (file.liveSlot) this.destroyLiveSlot(file.liveSlot);
        this.deleteTempFile(file);
      }

      this.tokenManager.revokeGroupTokens(groupId);
      this.groups.delete(groupId);
    }
  }

  public shutdown(): void {
    clearInterval(this.sweeperTimer);
    for (const group of this.groups.values()) {
      for (const file of group.files.values()) {
        if (file.liveSlot) this.destroyLiveSlot(file.liveSlot);
        this.deleteTempFile(file);
      }
    }
    this.groups.clear();
  }
}
