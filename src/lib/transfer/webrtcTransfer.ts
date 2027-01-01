import type { RealtimeClient } from '@/lib/realtime/realtimeClient';
import { createIncrementalSha256 } from '@/lib/security/sha256';
import { sanitizeFilename } from '@/lib/security/sanitize';
import {
  saveBlobWithAndroidFallback,
  type SavedFileResult,
} from '@/lib/networking/androidBridge';
import { writeStreamToDirectory } from '@/lib/networking/fileSystemAccess';
import { guessMimeType } from '@/lib/utils';

const WEBRTC_CHUNK_SIZE = 64 * 1024; // 64 KB
const HIGH_WATER_MARK = 4 * 1024 * 1024; // 4 MB backpressure threshold

const CLOUD_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export interface WebRtcSendOptions {
  client: RealtimeClient;
  targetDeviceId: string;
  groupId: string;
  fileId: string;
  file: File;
  useStun?: boolean;
  onProgress: (
    sentBytes: number,
    totalBytes: number,
    speedBps: number,
    etaSec: number | null
  ) => void;
  signal?: AbortSignal;
}

export async function sendFileViaWebRtc(opts: WebRtcSendOptions): Promise<string> {
  if (typeof RTCPeerConnection === 'undefined') {
    throw new Error(
      'WebRTC DataChannels are not supported in this browser.'
    );
  }

  const pc = new RTCPeerConnection({
    iceServers: opts.useStun ? CLOUD_ICE_SERVERS : [],
  });
  const channel = pc.createDataChannel('localshare-file', { ordered: true });
  channel.binaryType = 'arraybuffer';
  channel.bufferedAmountLowThreshold = 512 * 1024;

  let remoteDescSet = false;
  const pendingIce: RTCIceCandidateInit[] = [];

  const cleanup = () => {
    opts.client.off('webrtc:answer', onAnswer);
    opts.client.off('webrtc:ice-candidate', onIce);
    try {
      channel.close();
    } catch {
      // ignore
    }
    try {
      pc.close();
    } catch {
      // ignore
    }
  };

  const onAnswer = async (data: {
    fromDeviceId: string;
    groupId: string;
    fileId?: string;
    payload: RTCSessionDescriptionInit;
  }) => {
    if (
      data.fromDeviceId === opts.targetDeviceId &&
      data.groupId === opts.groupId &&
      data.fileId === opts.fileId
    ) {
      await pc.setRemoteDescription(new RTCSessionDescription(data.payload));
      remoteDescSet = true;
      for (const candidate of pendingIce.splice(0)) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // ignore
        }
      }
    }
  };

  const onIce = async (data: {
    fromDeviceId: string;
    groupId: string;
    fileId?: string;
    payload: RTCIceCandidateInit;
  }) => {
    if (
      data.fromDeviceId === opts.targetDeviceId &&
      data.groupId === opts.groupId &&
      data.fileId === opts.fileId
    ) {
      if (!remoteDescSet) {
        pendingIce.push(data.payload);
        return;
      }
      try {
        await pc.addIceCandidate(new RTCIceCandidate(data.payload));
      } catch {
        // ignore late/duplicate ICE candidate
      }
    }
  };

  opts.client.on('webrtc:answer', onAnswer);
  opts.client.on('webrtc:ice-candidate', onIce);

  pc.onicecandidate = (ev) => {
    if (ev.candidate) {
      opts.client.emit('webrtc:ice-candidate', {
        targetDeviceId: opts.targetDeviceId,
        groupId: opts.groupId,
        fileId: opts.fileId,
        payload: ev.candidate.toJSON(),
      });
    }
  };

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    opts.client.emit('webrtc:offer', {
      targetDeviceId: opts.targetDeviceId,
      groupId: opts.groupId,
      fileId: opts.fileId,
      payload: offer,
    });

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(
          new Error(
            opts.useStun
              ? 'WebRTC peer-to-peer connection timed out (strict NAT or firewall).'
              : 'WebRTC peer-to-peer connection timed out (possible router AP isolation or firewall). Try retrying via LAN HTTP Stream.'
          )
        );
      }, 15_000);

      const onAbort = () => {
        clearTimeout(timeout);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      channel.onopen = () => {
        clearTimeout(timeout);
        opts.signal?.removeEventListener('abort', onAbort);
        resolve();
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') {
          clearTimeout(timeout);
          opts.signal?.removeEventListener('abort', onAbort);
          reject(
            new Error(
              opts.useStun
                ? 'WebRTC P2P ICE negotiation failed across this network.'
                : 'WebRTC P2P ICE negotiation failed on this network. Use "Retry via LAN Stream" fallback.'
            )
          );
        }
      };
    });

    const hasher = createIncrementalSha256();
    const total = opts.file.size;
    let offset = 0;
    const startTime = Date.now();

    channel.send(
      JSON.stringify({
        type: 'meta',
        name: sanitizeFilename(opts.file.name),
        size: total,
        mimeType: guessMimeType(opts.file.name, opts.file.type),
      })
    );

    while (offset < total) {
      if (opts.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      if (channel.bufferedAmount > HIGH_WATER_MARK) {
        await new Promise<void>((resolve) => {
          channel.onbufferedamountlow = () => {
            channel.onbufferedamountlow = null;
            resolve();
          };
        });
      }

      const end = Math.min(offset + WEBRTC_CHUNK_SIZE, total);
      const buf = await opts.file.slice(offset, end).arrayBuffer();
      hasher.update(new Uint8Array(buf));
      channel.send(buf);
      offset = end;

      const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
      const speedBps = offset / elapsedSec;
      const eta = speedBps > 0 ? Math.max(0, total - offset) / speedBps : null;
      opts.onProgress(offset, total, speedBps, eta);
    }

    const checksum = hasher.digestHex();
    channel.send(JSON.stringify({ type: 'eof', checksum }));
    await new Promise((r) => setTimeout(r, 350));
    return checksum;
  } finally {
    cleanup();
  }
}

export interface WebRtcReceiveOptions {
  client: RealtimeClient;
  fromDeviceId: string;
  groupId: string;
  fileId: string;
  offer: RTCSessionDescriptionInit;
  useStun?: boolean;
  directoryHandle?: FileSystemDirectoryHandle | null;
  onProgress: (
    receivedBytes: number,
    totalBytes: number,
    speedBps: number,
    etaSec: number | null
  ) => void;
  onComplete: (checksum: string, saved?: SavedFileResult) => void;
  onError: (err: Error) => void;
}

export function attachWebRtcReceiver(opts: WebRtcReceiveOptions): () => void {
  if (typeof RTCPeerConnection === 'undefined') {
    opts.onError(new Error('WebRTC DataChannels are not supported in this browser.'));
    return () => {};
  }

  const pc = new RTCPeerConnection({
    iceServers: opts.useStun ? CLOUD_ICE_SERVERS : [],
  });
  const hasher = createIncrementalSha256();
  const chunks: Uint8Array[] = [];
  let fileName = 'received-file';
  let fileMime = 'application/octet-stream';
  let totalSize = 0;
  let receivedBytes = 0;
  const startTime = Date.now();
  let completed = false;
  let remoteDescSet = false;
  const pendingIce: RTCIceCandidateInit[] = [];

  const cleanup = () => {
    opts.client.off('webrtc:ice-candidate', onIce);
    try {
      pc.close();
    } catch {
      // ignore
    }
  };

  const onIce = async (data: {
    fromDeviceId: string;
    groupId: string;
    fileId?: string;
    payload: RTCIceCandidateInit;
  }) => {
    if (
      data.fromDeviceId === opts.fromDeviceId &&
      data.groupId === opts.groupId &&
      data.fileId === opts.fileId
    ) {
      if (!remoteDescSet) {
        pendingIce.push(data.payload);
        return;
      }
      try {
        await pc.addIceCandidate(new RTCIceCandidate(data.payload));
      } catch {
        // ignore
      }
    }
  };

  opts.client.on('webrtc:ice-candidate', onIce);

  pc.onicecandidate = (ev) => {
    if (ev.candidate) {
      opts.client.emit('webrtc:ice-candidate', {
        targetDeviceId: opts.fromDeviceId,
        groupId: opts.groupId,
        fileId: opts.fileId,
        payload: ev.candidate.toJSON(),
      });
    }
  };

  pc.ondatachannel = (ev) => {
    const channel = ev.channel;
    channel.binaryType = 'arraybuffer';

    channel.onmessage = async (msg) => {
      if (typeof msg.data === 'string') {
        try {
          const ctrl = JSON.parse(msg.data);
          if (ctrl.type === 'meta') {
            fileName = sanitizeFilename(String(ctrl.name || 'received-file'));
            totalSize = Number(ctrl.size) || 0;
            fileMime = guessMimeType(fileName, typeof ctrl.mimeType === 'string' ? ctrl.mimeType : undefined);
          } else if (ctrl.type === 'eof' && !completed) {
            completed = true;
            const digest = hasher.digestHex();
            const blob = new Blob(chunks as BlobPart[], { type: fileMime });

            if (opts.directoryHandle) {
              const savedName = await writeStreamToDirectory(
                opts.directoryHandle,
                fileName,
                blob.stream() as ReadableStream<Uint8Array>
              );
              opts.onComplete(digest, {
                savedName,
                savedUri: null,
                mimeType: fileMime,
                previewUrl: null,
              });
            } else {
              const saved = await saveBlobWithAndroidFallback(blob, fileName, fileMime);
              opts.onComplete(digest, saved);
            }
            cleanup();
          }
        } catch {
          // ignore malformed control JSON
        }
        return;
      }

      if (msg.data instanceof ArrayBuffer) {
        const view = new Uint8Array(msg.data);
        chunks.push(view);
        hasher.update(view);
        receivedBytes += view.byteLength;
        const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
        const speedBps = receivedBytes / elapsedSec;
        const eta = speedBps > 0 ? Math.max(0, totalSize - receivedBytes) / speedBps : null;
        opts.onProgress(receivedBytes, totalSize, speedBps, eta);
      }
    };
  };

  pc.oniceconnectionstatechange = () => {
    if (!completed && pc.iceConnectionState === 'failed') {
      opts.onError(new Error('WebRTC P2P connection failed on this network.'));
      cleanup();
    }
  };

  (async () => {
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(opts.offer));
      remoteDescSet = true;
      for (const candidate of pendingIce.splice(0)) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // ignore
        }
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      opts.client.emit('webrtc:answer', {
        targetDeviceId: opts.fromDeviceId,
        groupId: opts.groupId,
        fileId: opts.fileId,
        payload: answer,
      });
    } catch (err) {
      opts.onError(err instanceof Error ? err : new Error('WebRTC negotiation failed'));
      cleanup();
    }
  })();

  return cleanup;
}
