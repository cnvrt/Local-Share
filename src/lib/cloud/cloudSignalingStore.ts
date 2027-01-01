import crypto from 'node:crypto';
import { getCache, type WebSocket } from '@vercel/functions';
import QRCode from 'qrcode';
import type {
  ChatMessage,
  DeviceType,
  PairingCreateResponse,
  PeerDevice,
  TransferFileMeta,
  WalkieChannel,
  WalkieMember,
  WalkieSpeakerState,
} from '@/types';
import { isPotentiallyDangerousFile, sanitizeFilename } from '@/lib/security/sanitize';
import {
  chatJoinGlobalSchema,
  chatReadSchema,
  chatSendSchema,
  chatTypingSchema,
  deviceRegisterSchema,
  deviceUpdateSchema,
  transferAcceptSchema,
  transferCancelSchema,
  transferChecksumSchema,
  transferOfferSchema,
  transferRejectSchema,
  transferRetrySchema,
  walkieAudioChunkSchema,
  walkieJoinSchema,
  walkiePttStartSchema,
  walkiePttStopSchema,
  webrtcSignalSchema,
} from '@/lib/validation/schemas';

const PEER_TTL_MS = 45_000;
const PAIRING_TTL_MS = 5 * 60_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface CloudQueuedMessage {
  event: string;
  payload: unknown;
  ts: number;
}

interface CloudPairingSession {
  token: string;
  code: string;
  roomId: string;
  expiresAt: number;
}

interface CloudOfferRecord {
  groupId: string;
  senderId: string;
  senderName: string;
  roomId: string;
  files: TransferFileMeta[];
  targetDeviceIds: string[];
  createdAt: number;
}

interface MemCacheEntry {
  value: unknown;
  expiresAt: number;
}

// Local in-memory fallback & warm-instance acceleration
const globalCloud = globalThis as typeof globalThis & {
  __localShareCloudMem?: Map<string, MemCacheEntry>;
  __localShareCloudSockets?: Map<string, WebSocket>;
  __localShareCloudDeviceRooms?: Map<string, string>;
};

const memStore = (globalCloud.__localShareCloudMem ??= new Map<string, MemCacheEntry>());
const wsByDeviceId = (globalCloud.__localShareCloudSockets ??= new Map<string, WebSocket>());
const roomByDeviceId = (globalCloud.__localShareCloudDeviceRooms ??= new Map<string, string>());

function getVercelCacheSafe() {
  try {
    return getCache({ namespace: 'localshare' });
  } catch {
    return null;
  }
}

async function cacheGet<T>(key: string): Promise<T | null> {
  const now = Date.now();
  const mem = memStore.get(key);
  if (mem && mem.expiresAt > now) {
    return mem.value as T;
  }
  if (mem && mem.expiresAt <= now) {
    memStore.delete(key);
  }

  const rc = getVercelCacheSafe();
  if (rc) {
    try {
      const val = await rc.get(key);
      if (val !== null && val !== undefined) {
        return val as T;
      }
    } catch {
      // Runtime cache unavailable outside Vercel runtime; fallback to memStore
    }
  }
  return null;
}

async function cacheSet(key: string, value: unknown, ttlSeconds = 60): Promise<void> {
  memStore.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });

  const rc = getVercelCacheSafe();
  if (rc) {
    try {
      await rc.set(key, value, { ttl: ttlSeconds });
    } catch {
      // ignore outside Vercel runtime
    }
  }
}

async function cacheDelete(key: string): Promise<void> {
  memStore.delete(key);
  const rc = getVercelCacheSafe();
  if (rc) {
    try {
      await rc.delete(key);
    } catch {
      // ignore
    }
  }
}

function generatePairingCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function registerCloudSocket(deviceId: string, ws: WebSocket, roomId: string): void {
  wsByDeviceId.set(deviceId, ws);
  roomByDeviceId.set(deviceId, roomId);
}

export function unregisterCloudSocket(deviceId: string, ws?: WebSocket): void {
  const current = wsByDeviceId.get(deviceId);
  if (!ws || current === ws) {
    wsByDeviceId.delete(deviceId);
  }
}

export async function listRoomPeers(roomId: string): Promise<PeerDevice[]> {
  const key = `room:${roomId}:peers`;
  const raw = (await cacheGet<Record<string, PeerDevice>>(key)) ?? {};
  const now = Date.now();
  const active: PeerDevice[] = [];
  let changed = false;

  for (const [id, peer] of Object.entries(raw)) {
    if (now - peer.lastSeen <= PEER_TTL_MS) {
      active.push(peer);
    } else {
      delete raw[id];
      changed = true;
    }
  }

  if (changed) {
    await cacheSet(key, raw, 60);
  }

  return active.sort((a, b) => a.name.localeCompare(b.name));
}

async function upsertRoomPeer(roomId: string, peer: PeerDevice): Promise<PeerDevice[]> {
  const key = `room:${roomId}:peers`;
  const raw = (await cacheGet<Record<string, PeerDevice>>(key)) ?? {};
  const now = Date.now();
  for (const [id, existing] of Object.entries(raw)) {
    if (now - existing.lastSeen > PEER_TTL_MS) {
      delete raw[id];
    }
  }
  raw[peer.id] = { ...peer, lastSeen: now };
  await cacheSet(key, raw, 60);
  roomByDeviceId.set(peer.id, roomId);
  return Object.values(raw).sort((a, b) => a.name.localeCompare(b.name));
}

export async function removeRoomPeer(roomId: string, deviceId: string): Promise<PeerDevice[]> {
  const key = `room:${roomId}:peers`;
  const raw = (await cacheGet<Record<string, PeerDevice>>(key)) ?? {};
  if (raw[deviceId]) {
    delete raw[deviceId];
    await cacheSet(key, raw, 60);
  }
  return Object.values(raw).sort((a, b) => a.name.localeCompare(b.name));
}

export async function deliverToDevice(
  deviceId: string,
  event: string,
  payload: unknown
): Promise<void> {
  const ws = wsByDeviceId.get(deviceId);
  if (ws && ws.readyState === 1) {
    try {
      ws.send(JSON.stringify({ event, payload }));
      return;
    } catch {
      // fall through to mailbox
    }
  }

  const mKey = `mailbox:${deviceId}`;
  const queue = (await cacheGet<CloudQueuedMessage[]>(mKey)) ?? [];
  queue.push({ event, payload, ts: Date.now() });
  // Keep mailbox bounded
  const trimmed = queue.slice(-100);
  await cacheSet(mKey, trimmed, 60);
}

export async function drainMailbox(deviceId: string): Promise<CloudQueuedMessage[]> {
  const mKey = `mailbox:${deviceId}`;
  const queue = (await cacheGet<CloudQueuedMessage[]>(mKey)) ?? [];
  if (queue.length > 0) {
    await cacheDelete(mKey);
  }
  return queue;
}

async function broadcastRoom(
  roomId: string,
  event: string,
  payload: unknown,
  excludeDeviceId?: string
): Promise<void> {
  const peers = await listRoomPeers(roomId);
  await Promise.all(
    peers
      .filter((p) => p.id !== excludeDeviceId)
      .map((p) => deliverToDevice(p.id, event, payload))
  );
}

export async function createSimpleCloudQr(
  origin: string,
  roomId?: string
): Promise<PairingCreateResponse> {
  const effectiveRoom = roomId || `room-${generatePairingCode().toLowerCase()}`;
  const url = `${origin}/?room=${encodeURIComponent(effectiveRoom)}`;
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
    token: effectiveRoom,
    code: effectiveRoom.toUpperCase(),
    qrDataUrl,
    url,
    expiresAt: Date.now() + 24 * 60 * 60_000,
    roomId: effectiveRoom,
  };
}

export async function createCloudPairingSession(
  origin: string,
  roomId?: string
): Promise<PairingCreateResponse> {
  const token = crypto.randomBytes(16).toString('hex');
  const code = generatePairingCode();
  const effectiveRoom = roomId || `pair-${code.toLowerCase()}`;
  const expiresAt = Date.now() + PAIRING_TTL_MS;

  const session: CloudPairingSession = {
    token,
    code,
    roomId: effectiveRoom,
    expiresAt,
  };

  await cacheSet(`pair:tok:${token}`, session, 300);
  await cacheSet(`pair:code:${code}`, session, 300);

  const url = `${origin}/?pair=${token}`;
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
    roomId: effectiveRoom,
  };
}

export async function verifyCloudPairing(params: {
  token?: string;
  code?: string;
}): Promise<{ valid: boolean; roomId?: string; reason?: string }> {
  let session: CloudPairingSession | null = null;
  if (params.token) {
    session = await cacheGet<CloudPairingSession>(`pair:tok:${params.token}`);
  } else if (params.code) {
    const norm = params.code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    session = await cacheGet<CloudPairingSession>(`pair:code:${norm}`);
  }

  if (!session || Date.now() > session.expiresAt) {
    return { valid: false, reason: 'Invalid or expired pairing token/code.' };
  }

  await cacheDelete(`pair:tok:${session.token}`);
  await cacheDelete(`pair:code:${session.code}`);

  return { valid: true, roomId: session.roomId };
}

export function normalizeGlobalRoomCode(raw?: string | null): string {
  const cleaned = (raw ?? 'GLOBAL')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  return cleaned.length >= 2 ? cleaned : 'GLOBAL';
}

export async function getGlobalChatMessages(roomCode: string): Promise<ChatMessage[]> {
  const norm = normalizeGlobalRoomCode(roomCode);
  return (await cacheGet<ChatMessage[]>(`chatroom:${norm}:messages`)) ?? [];
}

async function appendGlobalChatMessage(
  roomCode: string,
  msg: ChatMessage
): Promise<ChatMessage[]> {
  const norm = normalizeGlobalRoomCode(roomCode);
  const key = `chatroom:${norm}:messages`;
  const existing = (await cacheGet<ChatMessage[]>(key)) ?? [];
  const next = existing.some((m) => m.id === msg.id)
    ? existing
    : [...existing.slice(-99), msg];
  await cacheSet(key, next, 86_400);
  return next;
}

export async function registerGlobalChatMember(
  roomCode: string,
  deviceId?: string | null
): Promise<{ roomCode: string; memberIds: string[]; memberCount: number }> {
  const norm = normalizeGlobalRoomCode(roomCode);
  const key = `chatroom:${norm}:members`;
  const raw = (await cacheGet<Record<string, number>>(key)) ?? {};
  const now = Date.now();
  let changed = false;
  for (const [id, ts] of Object.entries(raw)) {
    if (now - ts > PEER_TTL_MS) {
      delete raw[id];
      changed = true;
    }
  }
  if (deviceId) {
    raw[deviceId] = now;
    changed = true;
  }
  if (changed) {
    await cacheSet(key, raw, 60);
  }
  const memberIds = Object.keys(raw);
  return { roomCode: norm, memberIds, memberCount: memberIds.length };
}

async function getLocalRoomChatMessages(roomId: string): Promise<ChatMessage[]> {
  return (await cacheGet<ChatMessage[]>(`roomchat:${roomId}:messages`)) ?? [];
}

async function appendLocalRoomChatMessage(
  roomId: string,
  msg: ChatMessage
): Promise<void> {
  const key = `roomchat:${roomId}:messages`;
  const existing = (await cacheGet<ChatMessage[]>(key)) ?? [];
  const next = existing.some((m) => m.id === msg.id)
    ? existing
    : [...existing.slice(-99), msg];
  await cacheSet(key, next, 3600);
}

export async function handleCloudEvent(params: {
  deviceId: string;
  roomId: string;
  event: string;
  payload: unknown;
  clientIp: string;
}): Promise<{ ack?: unknown; newRoomId?: string }> {
  const { deviceId, roomId, event, payload, clientIp } = params;

  switch (event) {
    case 'device:register': {
      const parsed = deviceRegisterSchema.safeParse(payload);
      if (!parsed.success) {
        return { ack: { ok: false, error: 'Invalid device registration payload.' } };
      }

      const now = Date.now();
      const self: PeerDevice = {
        id: parsed.data.deviceId,
        name: parsed.data.deviceName,
        type: parsed.data.deviceType as DeviceType,
        os: parsed.data.os,
        browser: parsed.data.browser,
        ip: clientIp,
        subnet: roomId,
        sameSubnet: true,
        status: 'online',
        isTrusted: false,
        connectedAt: now,
        lastSeen: now,
      };

      const peers = await upsertRoomPeer(roomId, self);
      await broadcastRoom(roomId, 'devices:list', peers, self.id);
      return { ack: { ok: true, self, devices: peers } };
    }

    case 'device:update': {
      const parsed = deviceUpdateSchema.safeParse(payload);
      if (!parsed.success) {
        return { ack: { ok: false, error: 'Invalid device update payload.' } };
      }
      const peers = await listRoomPeers(roomId);
      const current = peers.find((p) => p.id === deviceId);
      if (!current) return { ack: { ok: false, error: 'Device not registered.' } };

      const updated: PeerDevice = {
        ...current,
        name: parsed.data.deviceName ?? current.name,
        type: parsed.data.deviceType ?? current.type,
        lastSeen: Date.now(),
      };
      const nextPeers = await upsertRoomPeer(roomId, updated);
      await broadcastRoom(roomId, 'device:updated', updated);
      await broadcastRoom(roomId, 'devices:list', nextPeers);
      return { ack: { ok: true, device: updated } };
    }

    case 'room:join': {
      const nextRoom =
        typeof (payload as { roomId?: unknown })?.roomId === 'string'
          ? (payload as { roomId: string }).roomId.trim()
          : '';
      if (!nextRoom || nextRoom.length > 64) {
        return { ack: { ok: false, error: 'Invalid roomId' } };
      }
      const oldPeers = await listRoomPeers(roomId);
      const me = oldPeers.find((p) => p.id === deviceId);
      if (roomId !== nextRoom) {
        const remaining = await removeRoomPeer(roomId, deviceId);
        await broadcastRoom(roomId, 'device:offline', { deviceId });
        await broadcastRoom(roomId, 'devices:list', remaining);
      }
      if (me) {
        const updatedMe: PeerDevice = { ...me, subnet: nextRoom, lastSeen: Date.now() };
        const nextPeers = await upsertRoomPeer(nextRoom, updatedMe);
        await broadcastRoom(nextRoom, 'devices:list', nextPeers);
        return { ack: { ok: true, roomId: nextRoom, devices: nextPeers }, newRoomId: nextRoom };
      }
      return { ack: { ok: true, roomId: nextRoom }, newRoomId: nextRoom };
    }

    case 'ping:measure': {
      return { ack: typeof payload === 'number' ? payload : Date.now() };
    }

    case 'transfer:offer': {
      const parsed = transferOfferSchema.safeParse(payload);
      if (!parsed.success) {
        return { ack: { ok: false, error: 'Invalid transfer offer payload.' } };
      }

      const peers = await listRoomPeers(roomId);
      const sender = peers.find((p) => p.id === deviceId);
      if (!sender) {
        return { ack: { ok: false, error: 'Register device before sending files.' } };
      }

      const now = Date.now();
      const files: TransferFileMeta[] = parsed.data.files.map((f) => {
        const sanitizedName = sanitizeFilename(f.name);
        return {
          fileId: f.fileId,
          name: f.name,
          sanitizedName,
          size: f.size,
          mimeType: f.mimeType,
          isExecutableWarning: isPotentiallyDangerousFile(sanitizedName),
        };
      });
      const totalSize = files.reduce((acc, f) => acc + f.size, 0);

      const offerRecord: CloudOfferRecord = {
        groupId: parsed.data.groupId,
        senderId: sender.id,
        senderName: sender.name,
        roomId,
        files,
        targetDeviceIds: parsed.data.targetDeviceIds,
        createdAt: now,
      };
      await cacheSet(`offer:${parsed.data.groupId}`, offerRecord, 900);

      await Promise.all(
        parsed.data.targetDeviceIds
          .filter((id) => id !== sender.id)
          .map((targetId) =>
            deliverToDevice(targetId, 'transfer:incoming', {
              groupId: parsed.data.groupId,
              sender: {
                id: sender.id,
                name: sender.name,
                type: sender.type,
                ip: sender.ip,
                isTrusted: sender.isTrusted,
              },
              files,
              totalSize,
              transportMode: 'webrtc-p2p',
              createdAt: now,
              expiresAt: now + 15 * 60_000,
            })
          )
      );

      return { ack: { ok: true, effectiveMode: 'webrtc-p2p' } };
    }

    case 'transfer:accept': {
      const parsed = transferAcceptSchema.safeParse(payload);
      if (!parsed.success) return { ack: { ok: false, error: 'Invalid accept payload.' } };

      const offer = await cacheGet<CloudOfferRecord>(`offer:${parsed.data.groupId}`);
      if (!offer) return { ack: { ok: false, error: 'Transfer offer expired.' } };

      const acceptedFiles = offer.files.map((f) => ({
        fileId: f.fileId,
        uploadUrl: null,
        uploadToken: null,
        downloadUrl: null,
        downloadToken: null,
        transportMode: 'webrtc-p2p' as const,
      }));

      await deliverToDevice(deviceId, 'transfer:accepted-ack', {
        groupId: offer.groupId,
        receiverId: deviceId,
        files: acceptedFiles,
      });

      await deliverToDevice(offer.senderId, 'transfer:accepted', {
        groupId: offer.groupId,
        receiverId: deviceId,
        files: acceptedFiles,
      });

      return { ack: { ok: true } };
    }

    case 'transfer:reject': {
      const parsed = transferRejectSchema.safeParse(payload);
      if (!parsed.success) return {};
      const offer = await cacheGet<CloudOfferRecord>(`offer:${parsed.data.groupId}`);
      if (!offer) return {};
      await deliverToDevice(offer.senderId, 'transfer:rejected', {
        groupId: offer.groupId,
        receiverId: deviceId,
        reason: parsed.data.reason ?? 'Declined by receiver',
      });
      return {};
    }

    case 'transfer:cancel': {
      const parsed = transferCancelSchema.safeParse(payload);
      if (!parsed.success) return {};
      const offer = await cacheGet<CloudOfferRecord>(`offer:${parsed.data.groupId}`);
      if (!offer) return {};
      const targets = [offer.senderId, ...offer.targetDeviceIds].filter((id) => id !== deviceId);
      await Promise.all(
        targets.map((id) =>
          deliverToDevice(id, 'transfer:cancelled', {
            groupId: offer.groupId,
            fileId: parsed.data.fileId,
            receiverId: parsed.data.receiverId ?? deviceId,
          })
        )
      );
      return {};
    }

    case 'transfer:retry': {
      const parsed = transferRetrySchema.safeParse(payload);
      if (!parsed.success) return { ack: { ok: false, error: 'Invalid retry payload.' } };
      const offer = await cacheGet<CloudOfferRecord>(`offer:${parsed.data.groupId}`);
      if (!offer) return { ack: { ok: false, error: 'Transfer session expired.' } };

      await deliverToDevice(offer.senderId, 'transfer:retry-ready', {
        groupId: offer.groupId,
        fileId: parsed.data.fileId,
        receiverId: parsed.data.receiverId,
        transportMode: 'webrtc-p2p',
      });
      return { ack: { ok: true } };
    }

    case 'transfer:sender-checksum': {
      const parsed = transferChecksumSchema.safeParse(payload);
      if (!parsed.success) return {};
      const offer = await cacheGet<CloudOfferRecord>(`offer:${parsed.data.groupId}`);
      if (!offer) return {};
      await Promise.all(
        offer.targetDeviceIds.map((id) =>
          deliverToDevice(id, 'transfer:checksum', {
            groupId: offer.groupId,
            fileId: parsed.data.fileId,
            senderChecksum: parsed.data.checksum.toLowerCase(),
          })
        )
      );
      return {};
    }

    case 'transfer:receiver-verified': {
      const parsed = transferChecksumSchema.safeParse(payload);
      if (!parsed.success) return {};
      const offer = await cacheGet<CloudOfferRecord>(`offer:${parsed.data.groupId}`);
      if (!offer) return {};
      await deliverToDevice(offer.senderId, 'transfer:checksum', {
        groupId: offer.groupId,
        fileId: parsed.data.fileId,
        receiverId: parsed.data.receiverId ?? deviceId,
        receiverChecksum: parsed.data.checksum.toLowerCase(),
        checksumVerified: true,
      });
      await deliverToDevice(offer.senderId, 'transfer:progress', {
        groupId: offer.groupId,
        fileId: parsed.data.fileId,
        receiverId: parsed.data.receiverId ?? deviceId,
        status: 'completed',
        progress: 100,
        checksumVerified: true,
      });
      return {};
    }

    case 'webrtc:offer':
    case 'webrtc:answer':
    case 'webrtc:ice-candidate':
    case 'webrtc:fallback-notice': {
      const parsed = webrtcSignalSchema.safeParse(payload);
      if (!parsed.success) return {};
      await deliverToDevice(parsed.data.targetDeviceId, event, {
        fromDeviceId: deviceId,
        groupId: parsed.data.groupId,
        fileId: parsed.data.fileId,
        payload: parsed.data.payload,
      });
      return {};
    }

    case 'walkie:join': {
      const parsed = walkieJoinSchema.safeParse(payload);
      if (!parsed.success) return { ack: { ok: false, error: 'Invalid channel.' } };
      const channel = parsed.data.channel as WalkieChannel;
      const peers = await listRoomPeers(roomId);
      const me = peers.find((p) => p.id === deviceId);
      if (!me) return { ack: { ok: false, error: 'Device not registered.' } };

      const wKey = `walkie:${roomId}:${channel}`;
      const state = (await cacheGet<{
        members: Record<string, WalkieMember & { lastSeen: number }>;
        activeSpeaker: WalkieSpeakerState | null;
      }>(wKey)) ?? { members: {}, activeSpeaker: null };

      const now = Date.now();
      for (const [id, m] of Object.entries(state.members)) {
        if (now - m.lastSeen > PEER_TTL_MS) delete state.members[id];
      }
      state.members[deviceId] = { id: me.id, name: me.name, type: me.type, lastSeen: now };
      await cacheSet(wKey, state, 60);

      const membersList = Object.values(state.members).map(({ id, name, type }) => ({
        id,
        name,
        type,
      }));
      const broadcastPayload = {
        channel,
        members: membersList,
        activeSpeaker: state.activeSpeaker,
      };
      await Promise.all(
        membersList.map((m) => deliverToDevice(m.id, 'walkie:channel-state', broadcastPayload))
      );
      return { ack: { ok: true, ...broadcastPayload } };
    }

    case 'walkie:ptt-start': {
      const parsed = walkiePttStartSchema.safeParse(payload);
      if (!parsed.success) return { ack: { ok: false, error: 'Invalid PTT payload.' } };
      const channel = parsed.data.channel as WalkieChannel;
      const peers = await listRoomPeers(roomId);
      const me = peers.find((p) => p.id === deviceId);
      if (!me) return { ack: { ok: false, error: 'Device not registered.' } };

      const wKey = `walkie:${roomId}:${channel}`;
      const state = (await cacheGet<{
        members: Record<string, WalkieMember & { lastSeen: number }>;
        activeSpeaker: WalkieSpeakerState | null;
      }>(wKey)) ?? { members: {}, activeSpeaker: null };

      if (
        state.activeSpeaker &&
        state.activeSpeaker.deviceId !== deviceId &&
        Date.now() - state.activeSpeaker.startedAt < 30_000
      ) {
        return {
          ack: {
            ok: false,
            error: `${state.activeSpeaker.deviceName} is currently speaking.`,
          },
        };
      }

      const speaker: WalkieSpeakerState = {
        deviceId: me.id,
        deviceName: me.name,
        channel,
        targetDeviceId: parsed.data.targetDeviceId ?? null,
        startedAt: Date.now(),
      };
      state.activeSpeaker = speaker;
      await cacheSet(wKey, state, 60);

      const memberIds = Object.keys(state.members);
      await Promise.all(
        memberIds
          .filter((id) => !speaker.targetDeviceId || id === speaker.targetDeviceId || id === me.id)
          .map((id) => deliverToDevice(id, 'walkie:speaker', { channel, speaker }))
      );
      return { ack: { ok: true, speaker } };
    }

    case 'walkie:audio-chunk': {
      const parsed = walkieAudioChunkSchema.safeParse(payload);
      if (!parsed.success) return {};
      const { channel, targetDeviceId, pcmBase64, sampleRate } = parsed.data;
      const wKey = `walkie:${roomId}:${channel}`;
      const state = await cacheGet<{
        members: Record<string, WalkieMember & { lastSeen: number }>;
        activeSpeaker: WalkieSpeakerState | null;
      }>(wKey);
      if (!state) return {};

      const senderName = state.members[deviceId]?.name ?? 'Peer';
      const chunkPayload = {
        fromDeviceId: deviceId,
        fromDeviceName: senderName,
        channel,
        pcmBase64,
        sampleRate,
      };
      await Promise.all(
        Object.keys(state.members)
          .filter((id) => id !== deviceId && (!targetDeviceId || id === targetDeviceId))
          .map((id) => deliverToDevice(id, 'walkie:audio-chunk', chunkPayload))
      );
      return {};
    }

    case 'walkie:ptt-stop': {
      const parsed = walkiePttStopSchema.safeParse(payload);
      if (!parsed.success) return {};
      const channel = parsed.data.channel as WalkieChannel;
      const wKey = `walkie:${roomId}:${channel}`;
      const state = await cacheGet<{
        members: Record<string, WalkieMember & { lastSeen: number }>;
        activeSpeaker: WalkieSpeakerState | null;
      }>(wKey);
      if (!state) return {};

      if (state.activeSpeaker?.deviceId === deviceId) {
        state.activeSpeaker = null;
        await cacheSet(wKey, state, 60);
        await Promise.all(
          Object.keys(state.members).map((id) =>
            deliverToDevice(id, 'walkie:speaker', { channel, speaker: null })
          )
        );
      }
      return {};
    }

    case 'chat:join-global': {
      const parsed = chatJoinGlobalSchema.safeParse(payload);
      if (!parsed.success || !parsed.data.roomCode) {
        return { ack: { ok: false, error: 'Invalid room code.' } };
      }
      const { roomCode, memberCount } = await registerGlobalChatMember(
        parsed.data.roomCode,
        deviceId
      );
      const messages = await getGlobalChatMessages(roomCode);
      return { ack: { ok: true, roomCode, messages, memberCount } };
    }

    case 'chat:history': {
      const convId =
        typeof (payload as { conversationId?: unknown })?.conversationId === 'string'
          ? (payload as { conversationId: string }).conversationId
          : 'room:local';
      if (convId.startsWith('room:global:')) {
        const roomCode = convId.slice('room:global:'.length);
        const messages = await getGlobalChatMessages(roomCode);
        return { ack: { ok: true, messages } };
      }
      const messages = await getLocalRoomChatMessages(roomId);
      return { ack: { ok: true, messages } };
    }

    case 'chat:send': {
      const parsed = chatSendSchema.safeParse(payload);
      if (!parsed.success) {
        return { ack: { ok: false, error: 'Invalid chat message.' } };
      }
      const peers = await listRoomPeers(roomId);
      const sender = peers.find((p) => p.id === deviceId);
      const senderName = sender?.name ?? 'Peer Device';
      const senderType: DeviceType = sender?.type ?? 'desktop';
      const d = parsed.data;

      if (d.scope === 'global-room') {
        const normCode = normalizeGlobalRoomCode(d.roomCode);
        const msg: ChatMessage = {
          id: d.id || crypto.randomUUID(),
          conversationId: `room:global:${normCode}`,
          scope: 'global-room',
          roomCode: normCode,
          senderId: deviceId,
          senderName,
          senderType,
          recipientId: null,
          text: d.text,
          replyTo: d.replyTo ?? null,
          attachment: d.attachment ?? null,
          status: 'delivered',
          createdAt: Date.now(),
        };
        const { memberIds } = await registerGlobalChatMember(normCode, deviceId);
        await appendGlobalChatMessage(normCode, msg);
        await Promise.all(
          memberIds
            .filter((id) => id !== deviceId)
            .map((id) => deliverToDevice(id, 'chat:message', msg))
        );
        return { ack: { ok: true, message: msg } };
      }

      if (d.scope === 'direct') {
        if (!d.recipientId) {
          return { ack: { ok: false, error: 'recipientId is required.' } };
        }
        const msg: ChatMessage = {
          id: d.id || crypto.randomUUID(),
          conversationId: `dm:${[deviceId, d.recipientId].sort().join(':')}`,
          scope: 'direct',
          roomCode: null,
          senderId: deviceId,
          senderName,
          senderType,
          recipientId: d.recipientId,
          text: d.text,
          replyTo: d.replyTo ?? null,
          attachment: d.attachment ?? null,
          status: 'delivered',
          createdAt: Date.now(),
        };
        await deliverToDevice(d.recipientId, 'chat:message', msg);
        return { ack: { ok: true, message: msg } };
      }

      // local-room (same-network / room peers)
      const msg: ChatMessage = {
        id: d.id || crypto.randomUUID(),
        conversationId: 'room:local',
        scope: 'local-room',
        roomCode: null,
        senderId: deviceId,
        senderName,
        senderType,
        recipientId: null,
        text: d.text,
        replyTo: d.replyTo ?? null,
        attachment: d.attachment ?? null,
        status: 'delivered',
        createdAt: Date.now(),
      };
      await appendLocalRoomChatMessage(roomId, msg);
      await broadcastRoom(roomId, 'chat:message', msg, deviceId);
      return { ack: { ok: true, message: msg } };
    }

    case 'chat:typing': {
      const parsed = chatTypingSchema.safeParse(payload);
      if (!parsed.success) return {};
      const peers = await listRoomPeers(roomId);
      const senderName = peers.find((p) => p.id === deviceId)?.name ?? 'Peer';
      const d = parsed.data;
      if (d.scope === 'direct' && d.recipientId) {
        await deliverToDevice(d.recipientId, 'chat:typing', {
          conversationId: `dm:${deviceId}`,
          deviceId,
          deviceName: senderName,
          isTyping: d.isTyping,
        });
        return {};
      }
      if (d.scope === 'global-room') {
        const normCode = normalizeGlobalRoomCode(d.roomCode);
        const { memberIds } = await registerGlobalChatMember(normCode, deviceId);
        await Promise.all(
          memberIds
            .filter((id) => id !== deviceId)
            .map((id) =>
              deliverToDevice(id, 'chat:typing', {
                conversationId: `room:global:${normCode}`,
                deviceId,
                deviceName: senderName,
                isTyping: d.isTyping,
              })
            )
        );
        return {};
      }
      await broadcastRoom(
        roomId,
        'chat:typing',
        {
          conversationId: 'room:local',
          deviceId,
          deviceName: senderName,
          isTyping: d.isTyping,
        },
        deviceId
      );
      return {};
    }

    case 'chat:read': {
      const parsed = chatReadSchema.safeParse(payload);
      if (!parsed.success) return {};
      await deliverToDevice(parsed.data.senderId, 'chat:read', {
        conversationId: parsed.data.conversationId,
        readerId: deviceId,
        messageIds: parsed.data.messageIds,
      });
      return {};
    }

    default:
      return {};
  }
}
