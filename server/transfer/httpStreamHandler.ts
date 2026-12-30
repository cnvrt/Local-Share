import crypto from 'node:crypto';
import fs from 'node:fs';
import { Transform, pipeline } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { encodeContentDisposition } from '@/lib/security/sanitize';
import { enforceLanGuard } from '../middleware/lanGuard';
import type { TransferTokenManager } from '../security/tokens';
import type { LiveRendezvousSlot, ManagedFileTransfer, TransferManager } from './transferManager';

const STREAM_PATH_REGEX =
  /^\/api\/transfer\/stream\/([^/]+)\/([^/]+)\/(live|chunk|download|status)$/;

class MeteredHashTransform extends Transform {
  private bytesSeen: number;
  private maxAllowedBytes: number;
  private hasher: crypto.Hash;
  private lastEmitAt = 0;
  private lastBytes = 0;
  private ewmaSpeed = 0;
  private onMeter: (bytes: number, speedBps: number, etaSec: number | null) => void;

  constructor(params: {
    initialBytes: number;
    maxAllowedBytes: number;
    hasher: crypto.Hash;
    onMeter: (bytes: number, speedBps: number, etaSec: number | null) => void;
  }) {
    super();
    this.bytesSeen = params.initialBytes;
    this.lastBytes = params.initialBytes;
    this.maxAllowedBytes = params.maxAllowedBytes;
    this.hasher = params.hasher;
    this.onMeter = params.onMeter;
    this.lastEmitAt = Date.now();
  }

  _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null, data?: Buffer) => void
  ): void {
    this.bytesSeen += chunk.length;
    if (this.bytesSeen > this.maxAllowedBytes) {
      callback(new Error('Payload exceeds declared file size'));
      return;
    }

    this.hasher.update(chunk);

    const now = Date.now();
    const dtMs = now - this.lastEmitAt;
    if (dtMs >= 120) {
      const deltaBytes = this.bytesSeen - this.lastBytes;
      const instantSpeed = (deltaBytes / dtMs) * 1000;
      this.ewmaSpeed =
        this.ewmaSpeed === 0 ? instantSpeed : 0.35 * instantSpeed + 0.65 * this.ewmaSpeed;
      const remaining = Math.max(0, this.maxAllowedBytes - this.bytesSeen);
      const eta = this.ewmaSpeed > 0 ? remaining / this.ewmaSpeed : null;
      this.lastEmitAt = now;
      this.lastBytes = this.bytesSeen;
      this.onMeter(this.bytesSeen, this.ewmaSpeed, eta);
    }

    callback(null, chunk);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function createHttpStreamHandler(
  transferManager: TransferManager,
  tokenManager: TransferTokenManager
) {
  return function handleTransferStreamRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): boolean {
    const rawUrl = req.url ?? '/';
    const url = new URL(rawUrl, 'http://localhost');
    const match = STREAM_PATH_REGEX.exec(url.pathname);
    if (!match) return false;

    if (!enforceLanGuard(req, res)) return true;

    const groupId = decodeURIComponent(match[1]);
    const fileId = decodeURIComponent(match[2]);
    const action = match[3] as 'live' | 'chunk' | 'download' | 'status';
    const token = url.searchParams.get('token') ?? req.headers['x-transfer-token']?.toString();

    const file = transferManager.getFileTransfer(groupId, fileId);
    if (!file) {
      sendJson(res, 404, { error: 'Transfer session not found or expired.' });
      return true;
    }

    if (action === 'live') {
      if (req.method === 'PUT' || req.method === 'POST') {
        handleLiveUpload(req, res, file, token, transferManager, tokenManager);
        return true;
      }
      if (req.method === 'GET') {
        handleLiveDownload(req, res, file, token, transferManager, tokenManager);
        return true;
      }
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }

    if (action === 'status' && req.method === 'GET') {
      const verified = tokenManager.verifyToken({
        token,
        groupId,
        fileId,
        role: 'upload',
      });
      if (!verified) {
        sendJson(res, 401, { error: 'Invalid or expired upload token.' });
        return true;
      }
      sendJson(res, 200, {
        receivedBytes: file.uploadReceivedBytes,
        totalBytes: file.fileSize,
        uploadComplete: file.uploadComplete,
        serverChecksum: file.serverChecksum,
      });
      return true;
    }

    if (action === 'chunk' && (req.method === 'PUT' || req.method === 'POST')) {
      const offset = Number(url.searchParams.get('offset') ?? '0');
      handleChunkUpload(req, res, file, token, offset, transferManager, tokenManager);
      return true;
    }

    if (action === 'download' && req.method === 'GET') {
      handleSpoolDownload(req, res, file, token, transferManager, tokenManager);
      return true;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
    return true;
  };
}

function getOrCreateLiveSlot(file: ManagedFileTransfer): LiveRendezvousSlot {
  if (!file.liveSlot) {
    file.liveSlot = {
      uploadReq: null,
      uploadRes: null,
      downloadReq: null,
      downloadRes: null,
      timeoutTimer: null,
      started: false,
    };
  }
  return file.liveSlot;
}

function tryStartLivePipe(
  file: ManagedFileTransfer,
  receiverId: string,
  transferManager: TransferManager
): void {
  const slot = file.liveSlot;
  if (!slot || slot.started || !slot.uploadReq || !slot.uploadRes || !slot.downloadRes) {
    return;
  }
  slot.started = true;
  if (slot.timeoutTimer) {
    clearTimeout(slot.timeoutTimer);
    slot.timeoutTimer = null;
  }

  const uploadReq = slot.uploadReq;
  const uploadRes = slot.uploadRes;
  const downloadRes = slot.downloadRes;

  downloadRes.statusCode = 200;
  downloadRes.setHeader('Content-Type', 'application/octet-stream');
  downloadRes.setHeader('Content-Length', String(file.fileSize));
  downloadRes.setHeader('Content-Disposition', encodeContentDisposition(file.sanitizedName));
  downloadRes.setHeader('Cache-Control', 'no-store');
  downloadRes.setHeader('X-Content-Type-Options', 'nosniff');

  // Handle 0-byte files cleanly
  if (file.fileSize === 0) {
    const emptyHash = crypto.createHash('sha256').digest('hex');
    file.serverChecksum = emptyHash;
    uploadReq.resume();
    downloadRes.end();
    sendJson(uploadRes, 200, { ok: true, serverChecksum: emptyHash, bytesTransferred: 0 });
    transferManager.markLegCompleted({
      groupId: file.groupId,
      fileId: file.fileId,
      receiverId,
      serverChecksum: emptyHash,
    });
    return;
  }

  const hasher = crypto.createHash('sha256');
  let bytesTransferred = 0;

  const meter = new MeteredHashTransform({
    initialBytes: 0,
    maxAllowedBytes: file.fileSize,
    hasher,
    onMeter: (bytes, speedBps, etaSec) => {
      bytesTransferred = bytes;
      transferManager.emitProgress({
        groupId: file.groupId,
        fileId: file.fileId,
        receiverId,
        status: 'transferring',
        bytesTransferred: bytes,
        totalBytes: file.fileSize,
        speedBps,
        etaSeconds: etaSec,
      });
    },
  });

  transferManager.emitProgress({
    groupId: file.groupId,
    fileId: file.fileId,
    receiverId,
    status: 'transferring',
    bytesTransferred: 0,
    totalBytes: file.fileSize,
    speedBps: 0,
    etaSeconds: null,
  });

  pipeline(uploadReq, meter, downloadRes, (err) => {
    if (err) {
      const msg = err.message || 'Live stream interrupted';
      transferManager.markLegFailed({
        groupId: file.groupId,
        fileId: file.fileId,
        receiverId,
        errorMessage: msg,
      });
      if (!uploadRes.headersSent) {
        sendJson(uploadRes, 500, { error: msg });
      }
      return;
    }

    const digest = hasher.digest('hex');
    file.serverChecksum = digest;
    bytesTransferred = file.fileSize;
    sendJson(uploadRes, 200, {
      ok: true,
      serverChecksum: digest,
      bytesTransferred,
    });
    transferManager.markLegCompleted({
      groupId: file.groupId,
      fileId: file.fileId,
      receiverId,
      serverChecksum: digest,
    });
  });
}

function handleLiveUpload(
  req: IncomingMessage,
  res: ServerResponse,
  file: ManagedFileTransfer,
  token: string | undefined,
  transferManager: TransferManager,
  tokenManager: TransferTokenManager
): void {
  const verified = tokenManager.verifyToken({
    token,
    groupId: file.groupId,
    fileId: file.fileId,
    role: 'upload',
  });
  if (!verified) {
    sendJson(res, 401, { error: 'Invalid or expired upload token.' });
    return;
  }

  const firstLeg = Array.from(file.legs.values())[0];
  if (!firstLeg || (firstLeg.status !== 'accepted' && firstLeg.status !== 'transferring')) {
    sendJson(res, 403, { error: 'Transfer has not been accepted by the receiver.' });
    return;
  }

  const slot = getOrCreateLiveSlot(file);
  slot.uploadReq = req;
  slot.uploadRes = res;

  if (!slot.downloadRes && !slot.timeoutTimer) {
    slot.timeoutTimer = setTimeout(() => {
      if (!slot.started) {
        transferManager.markLegFailed({
          groupId: file.groupId,
          fileId: file.fileId,
          receiverId: firstLeg.receiverId,
          errorMessage: 'Receiver download stream timed out waiting to connect.',
        });
        sendJson(res, 504, { error: 'Receiver stream timed out.' });
      }
    }, 30_000);
  }

  req.on('close', () => {
    if (!slot.started && !res.writableEnded) {
      transferManager.markLegFailed({
        groupId: file.groupId,
        fileId: file.fileId,
        receiverId: firstLeg.receiverId,
        errorMessage: 'Sender disconnected before transfer completed.',
      });
    }
  });

  tryStartLivePipe(file, firstLeg.receiverId, transferManager);
}

function handleLiveDownload(
  req: IncomingMessage,
  res: ServerResponse,
  file: ManagedFileTransfer,
  token: string | undefined,
  transferManager: TransferManager,
  tokenManager: TransferTokenManager
): void {
  const verified = tokenManager.verifyToken({
    token,
    groupId: file.groupId,
    fileId: file.fileId,
    role: 'download',
  });
  if (!verified) {
    sendJson(res, 401, { error: 'Invalid or expired download token.' });
    return;
  }

  const leg = file.legs.get(verified.deviceId);
  if (!leg || (leg.status !== 'accepted' && leg.status !== 'transferring')) {
    sendJson(res, 403, { error: 'Transfer must be accepted before downloading.' });
    return;
  }

  const slot = getOrCreateLiveSlot(file);
  slot.downloadReq = req;
  slot.downloadRes = res;

  if (!slot.uploadReq && !slot.timeoutTimer) {
    slot.timeoutTimer = setTimeout(() => {
      if (!slot.started) {
        transferManager.markLegFailed({
          groupId: file.groupId,
          fileId: file.fileId,
          receiverId: leg.receiverId,
          errorMessage: 'Sender upload stream timed out waiting to connect.',
        });
        sendJson(res, 504, { error: 'Sender stream timed out.' });
      }
    }, 30_000);
  }

  tryStartLivePipe(file, leg.receiverId, transferManager);
}

function handleChunkUpload(
  req: IncomingMessage,
  res: ServerResponse,
  file: ManagedFileTransfer,
  token: string | undefined,
  offset: number,
  transferManager: TransferManager,
  tokenManager: TransferTokenManager
): void {
  const verified = tokenManager.verifyToken({
    token,
    groupId: file.groupId,
    fileId: file.fileId,
    role: 'upload',
  });
  if (!verified) {
    sendJson(res, 401, { error: 'Invalid or expired upload token.' });
    return;
  }

  if (!file.tempFilePath || !file.uploadHasher) {
    sendJson(res, 400, { error: 'This transfer is not configured for chunked spooling.' });
    return;
  }

  if (!Number.isInteger(offset) || offset < 0 || offset !== file.uploadReceivedBytes) {
    sendJson(res, 409, {
      error: 'Chunk offset mismatch.',
      expectedOffset: file.uploadReceivedBytes,
    });
    return;
  }

  // Handle 0-byte file
  if (file.fileSize === 0) {
    fs.writeFileSync(file.tempFilePath, Buffer.alloc(0));
    file.uploadComplete = true;
    file.serverChecksum = file.uploadHasher.digest('hex');
    transferManager.notifySpoolReadyForDownload(file);
    sendJson(res, 200, {
      ok: true,
      receivedBytes: 0,
      uploadComplete: true,
      serverChecksum: file.serverChecksum,
    });
    return;
  }

  const writeStream = fs.createWriteStream(file.tempFilePath, {
    flags: offset === 0 ? 'w' : 'r+',
    start: offset,
  });

  let chunkBytes = 0;
  const hasher = file.uploadHasher;
  const maxRemaining = file.fileSize - offset;

  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      chunkBytes += chunk.length;
      if (chunkBytes > maxRemaining) {
        cb(new Error('Upload exceeds declared file size'));
        return;
      }
      hasher.update(chunk);
      file.uploadReceivedBytes = offset + chunkBytes;

      for (const leg of file.legs.values()) {
        if (leg.status === 'accepted' || leg.status === 'transferring') {
          transferManager.emitProgress({
            groupId: file.groupId,
            fileId: file.fileId,
            receiverId: leg.receiverId,
            status: 'transferring',
            bytesTransferred: file.uploadReceivedBytes,
            totalBytes: file.fileSize,
            speedBps: 0,
            etaSeconds: null,
          });
        }
      }
      cb(null, chunk);
    },
  });

  pipeline(req, meter, writeStream, (err) => {
    if (err) {
      sendJson(res, 500, { error: err.message || 'Chunk write failed' });
      return;
    }

    if (file.uploadReceivedBytes === file.fileSize) {
      file.uploadComplete = true;
      file.serverChecksum = hasher.digest('hex');
      transferManager.notifySpoolReadyForDownload(file);
    }

    sendJson(res, 200, {
      ok: true,
      receivedBytes: file.uploadReceivedBytes,
      uploadComplete: file.uploadComplete,
      serverChecksum: file.serverChecksum,
    });
  });
}

function handleSpoolDownload(
  req: IncomingMessage,
  res: ServerResponse,
  file: ManagedFileTransfer,
  token: string | undefined,
  transferManager: TransferManager,
  tokenManager: TransferTokenManager
): void {
  const verified = tokenManager.verifyToken({
    token,
    groupId: file.groupId,
    fileId: file.fileId,
    role: 'download',
  });
  if (!verified) {
    sendJson(res, 401, { error: 'Invalid or expired download token.' });
    return;
  }

  const leg = file.legs.get(verified.deviceId);
  if (!leg || (leg.status !== 'accepted' && leg.status !== 'transferring')) {
    sendJson(res, 403, { error: 'Transfer must be accepted before downloading.' });
    return;
  }

  if (!file.uploadComplete || !file.tempFilePath || !fs.existsSync(file.tempFilePath)) {
    sendJson(res, 425, { error: 'File upload is still in progress.' });
    return;
  }

  const totalSize = file.fileSize;
  const rangeHeader = req.headers.range;
  let start = 0;
  let end = totalSize > 0 ? totalSize - 1 : 0;
  let statusCode = 200;

  if (rangeHeader && totalSize > 0) {
    const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
    if (m) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), totalSize - 1) : totalSize - 1;
      if (start > end || start >= totalSize) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.end();
        return;
      }
      statusCode = 206;
    }
  }

  const contentLength = totalSize === 0 ? 0 : end - start + 1;
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', encodeContentDisposition(file.sanitizedName));
  res.setHeader('Content-Length', String(contentLength));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (statusCode === 206) {
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
  }

  if (totalSize === 0) {
    res.end();
    transferManager.markLegCompleted({
      groupId: file.groupId,
      fileId: file.fileId,
      receiverId: leg.receiverId,
      serverChecksum: file.serverChecksum,
    });
    return;
  }

  const readStream = fs.createReadStream(file.tempFilePath, { start, end });
  const dummyHash = crypto.createHash('sha256');
  const meter = new MeteredHashTransform({
    initialBytes: start,
    maxAllowedBytes: end + 1,
    hasher: dummyHash,
    onMeter: (bytes, speedBps, etaSec) => {
      transferManager.emitProgress({
        groupId: file.groupId,
        fileId: file.fileId,
        receiverId: leg.receiverId,
        status: 'transferring',
        bytesTransferred: bytes,
        totalBytes: totalSize,
        speedBps,
        etaSeconds: etaSec,
      });
    },
  });

  pipeline(readStream, meter, res, (err) => {
    if (err) {
      transferManager.markLegFailed({
        groupId: file.groupId,
        fileId: file.fileId,
        receiverId: leg.receiverId,
        errorMessage: err.message || 'Download stream interrupted',
      });
      return;
    }

    if (end === totalSize - 1) {
      transferManager.markLegCompleted({
        groupId: file.groupId,
        fileId: file.fileId,
        receiverId: leg.receiverId,
        serverChecksum: file.serverChecksum,
      });
    }
  });
}
