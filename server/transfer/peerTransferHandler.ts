import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Transform, pipeline } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Server as SocketIOServer } from 'socket.io';
import { isSafeSubpath, sanitizeFilename } from '@/lib/security/sanitize';
import type { LocalShareDatabase } from '../db/sqlite';
import type { UdpPeerMesh } from '../discovery/udpPeerMesh';
import { enforceLanGuard } from '../middleware/lanGuard';

export function getDownloadsLocalShareDir(): string {
  const dir = path.join(os.homedir(), 'Downloads', 'LocalShare');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveUniqueDesktopFilename(dir: string, rawName: string): string {
  const clean = sanitizeFilename(rawName);
  const dot = clean.lastIndexOf('.');
  const base = dot > 0 && dot < clean.length - 1 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 && dot < clean.length - 1 ? clean.slice(dot) : '';

  let candidate = clean;
  let counter = 1;
  while (fs.existsSync(path.join(dir, candidate)) && counter < 1000) {
    candidate = `${base} (${counter})${ext}`;
    counter += 1;
  }
  return candidate;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function createPeerTransferHandler(params: {
  hostId: string;
  hostName: string;
  port: number;
  db: LocalShareDatabase;
  udpMesh: UdpPeerMesh;
  getIo: () => SocketIOServer | null;
}) {
  return function handlePeerRequest(req: IncomingMessage, res: ServerResponse): boolean {
    const rawUrl = req.url ?? '/';
    const url = new URL(rawUrl, 'http://localhost');
    if (!url.pathname.startsWith('/api/peer/')) return false;

    if (!enforceLanGuard(req, res)) return true;

    if (url.pathname === '/api/peer/info' && req.method === 'GET') {
      sendJson(res, 200, {
        app: 'localshare',
        v: 2,
        deviceId: params.hostId,
        name: params.hostName,
        port: params.port,
      });
      return true;
    }

    if (url.pathname === '/api/peer/chat' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total <= 32768) chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            id?: string;
            senderId?: string;
            senderName?: string;
            senderType?: 'desktop' | 'laptop' | 'mobile' | 'tablet' | 'server';
            text?: string;
            createdAt?: number;
          };
          const text = (parsed.text ?? '').trim();
          const senderId = (parsed.senderId ?? 'mesh-peer').trim();
          const senderName = (parsed.senderName ?? 'Nearby Device').trim();
          if (!text) {
            sendJson(res, 400, { error: 'text is required' });
            return;
          }
          const msg = {
            id: parsed.id || crypto.randomUUID(),
            conversationId: `dm:${[senderId, params.hostId].sort().join(':')}`,
            scope: 'direct' as const,
            roomCode: null,
            senderId,
            senderName,
            senderType: parsed.senderType || ('mobile' as const),
            recipientId: params.hostId,
            text: text.slice(0, 4000),
            replyTo: null,
            attachment: null,
            status: 'delivered' as const,
            createdAt: parsed.createdAt || Date.now(),
          };
          params.db.saveChatMessage(msg);
          params.getIo()?.emit('chat:message', msg);
          sendJson(res, 200, { ok: true, id: msg.id });
        } catch {
          sendJson(res, 400, { error: 'Invalid chat JSON payload' });
        }
      });
      return true;
    }

    if (
      url.pathname === '/api/peer/upload' &&
      (req.method === 'POST' || req.method === 'PUT')
    ) {
      const rawName = url.searchParams.get('name') || 'received-file';
      const senderId = url.searchParams.get('senderId') || 'mesh-peer';
      const senderName = url.searchParams.get('senderName') || 'Nearby Device';
      const mimeType = url.searchParams.get('mimeType') || 'application/octet-stream';
      const declaredSize = Number(url.searchParams.get('size') || req.headers['content-length'] || 0);
      const transferId = url.searchParams.get('transferId') || crypto.randomUUID();

      const targetDir = getDownloadsLocalShareDir();
      const uniqueName = resolveUniqueDesktopFilename(targetDir, rawName);
      const destPath = path.join(targetDir, uniqueName);
      if (!isSafeSubpath(targetDir, destPath)) {
        sendJson(res, 400, { error: 'Invalid target path' });
        return true;
      }

      const hasher = crypto.createHash('sha256');
      let bytesWritten = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          bytesWritten += chunk.length;
          hasher.update(chunk);
          cb(null, chunk);
        },
      });

      const writeStream = fs.createWriteStream(destPath);
      const startedAt = Date.now();

      pipeline(req, meter, writeStream, (err) => {
        if (err) {
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
          } catch {
            // ignore
          }
          sendJson(res, 500, { error: err.message || 'Peer upload failed' });
          return;
        }

        const sha256 = hasher.digest('hex');
        const completedAt = Date.now();
        const fileSize = bytesWritten || declaredSize;

        params.db.recordTransferHistory({
          id: `peer:${transferId}:received`,
          groupId: transferId,
          fileId: transferId,
          fileName: uniqueName,
          fileSize,
          mimeType,
          senderId,
          senderName,
          receiverId: params.hostId,
          receiverName: params.hostName,
          direction: 'received',
          status: 'completed',
          transportMode: 'lan-direct',
          checksum: sha256,
          checksumVerified: true,
          errorMessage: null,
          startedAt,
          completedAt,
        });

        const io = params.getIo();
        io?.emit('transfer:peer-received', {
          groupId: transferId,
          fileId: transferId,
          fileName: uniqueName,
          savedFileName: uniqueName,
          savedPath: destPath,
          fileSize,
          mimeType,
          senderId,
          senderName,
          receiverId: params.hostId,
          receiverName: params.hostName,
          checksum: sha256,
          startedAt,
          completedAt,
        });

        sendJson(res, 200, {
          ok: true,
          savedName: uniqueName,
          savedPath: destPath,
          sha256,
          bytes: bytesWritten,
        });
      });

      return true;
    }

    if (
      url.pathname === '/api/peer/proxy-send' &&
      (req.method === 'POST' || req.method === 'PUT')
    ) {
      const targetDeviceId = url.searchParams.get('targetDeviceId') || '';
      const targetPeer = params.udpMesh.getPeer(targetDeviceId);
      if (!targetPeer) {
        sendJson(res, 404, { error: 'Target offline mesh peer not found.' });
        return true;
      }

      const fileName = url.searchParams.get('name') || 'file';
      const fileSize = Number(url.searchParams.get('size') || req.headers['content-length'] || 0);
      const mimeType = url.searchParams.get('mimeType') || 'application/octet-stream';
      const senderId = url.searchParams.get('senderId') || params.hostId;
      const senderName = url.searchParams.get('senderName') || params.hostName;
      const groupId = url.searchParams.get('groupId') || crypto.randomUUID();
      const fileId = url.searchParams.get('fileId') || crypto.randomUUID();

      const qs = new URLSearchParams({
        name: fileName,
        size: String(fileSize),
        senderId,
        senderName,
        mimeType,
        transferId: fileId,
      });

      const io = params.getIo();
      const proxyReq = http.request(
        {
          hostname: targetPeer.ip,
          port: targetPeer.httpPort,
          path: `/api/peer/upload?${qs.toString()}`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            ...(req.headers['content-length']
              ? { 'Content-Length': req.headers['content-length'] }
              : {}),
          },
        },
        (proxyRes) => {
          let raw = '';
          proxyRes.setEncoding('utf8');
          proxyRes.on('data', (d) => {
            raw += d;
          });
          proxyRes.on('end', () => {
            if ((proxyRes.statusCode ?? 500) >= 200 && (proxyRes.statusCode ?? 500) < 300) {
              let parsed: { sha256?: string } = {};
              try {
                parsed = JSON.parse(raw);
              } catch {
                // ignore
              }
              io?.emit('transfer:progress', {
                groupId,
                fileId,
                receiverId: targetDeviceId,
                status: 'completed',
                bytesTransferred: fileSize,
                totalBytes: fileSize,
                speedBps: 0,
                etaSeconds: 0,
                progress: 100,
                serverChecksum: parsed.sha256 ?? null,
                checksumVerified: Boolean(parsed.sha256),
              });
              sendJson(res, 200, { ok: true, ...parsed });
            } else {
              sendJson(res, proxyRes.statusCode || 502, {
                error: raw || 'Peer rejected upload',
              });
            }
          });
        }
      );

      proxyReq.on('error', (err) => {
        sendJson(res, 502, { error: err.message || 'Failed to reach peer' });
      });

      let sentBytes = 0;
      let lastEmit = Date.now();
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          sentBytes += chunk.length;
          const now = Date.now();
          if (now - lastEmit >= 120) {
            lastEmit = now;
            io?.emit('transfer:progress', {
              groupId,
              fileId,
              receiverId: targetDeviceId,
              status: 'transferring',
              bytesTransferred: sentBytes,
              totalBytes: fileSize,
              speedBps: 0,
              etaSeconds: null,
              progress: fileSize > 0 ? Math.min(100, (sentBytes / fileSize) * 100) : 100,
            });
          }
          cb(null, chunk);
        },
      });

      pipeline(req, meter, proxyReq, (err) => {
        if (err && !res.headersSent) {
          sendJson(res, 500, { error: err.message || 'Proxy stream failed' });
        }
      });
      return true;
    }

    return false;
  };
}
