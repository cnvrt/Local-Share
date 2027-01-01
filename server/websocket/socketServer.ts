import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import {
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
import type { WalkieChannel, WalkieMember, WalkieSpeakerState } from '@/types';
import type { DeviceRegistry } from '../discovery/deviceRegistry';
import type { UdpPeerMesh } from '../discovery/udpPeerMesh';
import { isLanAddress } from '../middleware/lanGuard';
import type { SlidingWindowRateLimiter } from '../middleware/rateLimit';
import type { TransferManager } from '../transfer/transferManager';
import type { UdpWalkieBridge } from '../walkie/udpWalkieBridge';

export function attachSocketServer(params: {
  httpServer: HttpServer;
  registry: DeviceRegistry;
  transferManager: TransferManager;
  rateLimiter: SlidingWindowRateLimiter;
  udpMesh?: UdpPeerMesh;
  udpWalkie?: UdpWalkieBridge;
}): SocketIOServer {
  const io = new SocketIOServer(params.httpServer, {
    path: '/ws/socket.io',
    destroyUpgrade: false,
    maxHttpBufferSize: 1e6,
    cors: {
      origin: true,
      credentials: true,
    },
  });

  params.transferManager.attachSocketServer(io);

  // Walkie-Talkie in-memory channel membership & floor lock
  const walkieChannels = new Map<WalkieChannel, Set<string>>();
  const deviceWalkieChannel = new Map<string, WalkieChannel>();
  const walkieSpeakers = new Map<WalkieChannel, WalkieSpeakerState>();

  const buildChannelMembers = (channel: WalkieChannel): WalkieMember[] => {
    const ids = walkieChannels.get(channel);
    if (!ids) return [];
    const list: WalkieMember[] = [];
    for (const id of ids) {
      const dev = params.registry.getDevice(id);
      if (dev) list.push({ id: dev.id, name: dev.name, type: dev.type });
    }
    return list;
  };

  const broadcastWalkieState = (channel: WalkieChannel) => {
    const ids = walkieChannels.get(channel);
    if (!ids) return;
    const state = {
      channel,
      members: buildChannelMembers(channel),
      activeSpeaker: walkieSpeakers.get(channel) ?? null,
    };
    for (const id of ids) {
      for (const sid of params.registry.getSocketIds(id)) {
        io.to(sid).emit('walkie:channel-state', state);
      }
    }
  };

  io.use((socket, next) => {
    const remoteIp = socket.handshake.address;
    if (!isLanAddress(remoteIp)) {
      next(new Error('Forbidden: LocalShare only allows LAN connections.'));
      return;
    }
    next();
  });

  io.on('connection', (socket: Socket) => {
    const remoteIp = socket.handshake.address || '127.0.0.1';

    socket.on('device:register', (raw, ack?: (resp: unknown) => void) => {
      const parsed = deviceRegisterSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid device registration payload.' });
        return;
      }

      const device = params.registry.registerSocket({
        socketId: socket.id,
        deviceId: parsed.data.deviceId,
        deviceName: parsed.data.deviceName,
        deviceType: parsed.data.deviceType,
        os: parsed.data.os,
        browser: parsed.data.browser,
        remoteIp,
      });

      const allDevices = [
        ...params.registry.listDevices(),
        ...(params.udpMesh?.getPeers() ?? []),
      ];
      ack?.({ ok: true, self: device, devices: allDevices });
      io.emit('devices:list', allDevices);
      void params.registry.tryResolvePeerHostname(device.id, (updated) => {
        io.emit('device:updated', updated);
        io.emit('devices:list', [
          ...params.registry.listDevices(),
          ...(params.udpMesh?.getPeers() ?? []),
        ]);
      });
    });

    socket.on('device:update', (raw, ack?: (resp: unknown) => void) => {
      const current = params.registry.getDeviceBySocketId(socket.id);
      if (!current) {
        ack?.({ ok: false, error: 'Device not registered.' });
        return;
      }
      const parsed = deviceUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid device update payload.' });
        return;
      }
      const updated = params.registry.updateDevice(current.id, parsed.data);
      if (updated) {
        io.emit('device:updated', updated);
        io.emit('devices:list', params.registry.listDevices());
      }
      ack?.({ ok: true, device: updated });
    });

    socket.on('ping:measure', (clientTs: number, ack?: (serverTs: number) => void) => {
      if (typeof ack === 'function') {
        ack(typeof clientTs === 'number' ? clientTs : Date.now());
      }
    });

    socket.on('transfer:offer', (raw, ack?: (resp: unknown) => void) => {
      const sender = params.registry.getDeviceBySocketId(socket.id);
      if (!sender) {
        ack?.({ ok: false, error: 'Register device before sending files.' });
        return;
      }

      const rate = params.rateLimiter.check(`offer:${remoteIp}`, 30, 60_000);
      if (!rate.allowed) {
        ack?.({ ok: false, error: 'Too many transfer offers. Please wait a moment.' });
        return;
      }

      const parsed = transferOfferSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid transfer offer payload.' });
        return;
      }

      const result = params.transferManager.createOffer({
        groupId: parsed.data.groupId,
        senderId: sender.id,
        targetDeviceIds: parsed.data.targetDeviceIds,
        files: parsed.data.files,
        requestedMode: parsed.data.transportMode,
      });

      ack?.({
        ok: result.ok,
        error: result.error,
        effectiveMode: result.effectiveMode,
      });
    });

    socket.on('transfer:accept', (raw, ack?: (resp: unknown) => void) => {
      const receiver = params.registry.getDeviceBySocketId(socket.id);
      if (!receiver) {
        ack?.({ ok: false, error: 'Device not registered.' });
        return;
      }
      const parsed = transferAcceptSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid accept payload.' });
        return;
      }
      const result = params.transferManager.acceptOffer({
        groupId: parsed.data.groupId,
        receiverId: receiver.id,
        fileIds: parsed.data.fileIds,
      });
      ack?.(result);
    });

    socket.on('transfer:reject', (raw) => {
      const receiver = params.registry.getDeviceBySocketId(socket.id);
      if (!receiver) return;
      const parsed = transferRejectSchema.safeParse(raw);
      if (!parsed.success) return;
      params.transferManager.rejectOffer({
        groupId: parsed.data.groupId,
        receiverId: receiver.id,
        reason: parsed.data.reason,
      });
    });

    socket.on('transfer:cancel', (raw) => {
      const actor = params.registry.getDeviceBySocketId(socket.id);
      if (!actor) return;
      const parsed = transferCancelSchema.safeParse(raw);
      if (!parsed.success) return;
      params.transferManager.cancelTransfer({
        groupId: parsed.data.groupId,
        actorId: actor.id,
        fileId: parsed.data.fileId,
        receiverId: parsed.data.receiverId,
      });
    });

    socket.on('transfer:retry', (raw, ack?: (resp: unknown) => void) => {
      const actor = params.registry.getDeviceBySocketId(socket.id);
      if (!actor) {
        ack?.({ ok: false, error: 'Device not registered.' });
        return;
      }
      const parsed = transferRetrySchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid retry payload.' });
        return;
      }
      const result = params.transferManager.retryTransfer({
        groupId: parsed.data.groupId,
        fileId: parsed.data.fileId,
        receiverId: parsed.data.receiverId,
        actorId: actor.id,
        transportMode: parsed.data.transportMode,
      });
      ack?.(result);
    });

    socket.on('transfer:sender-checksum', (raw) => {
      const parsed = transferChecksumSchema.safeParse(raw);
      if (!parsed.success) return;
      params.transferManager.setSenderChecksum({
        groupId: parsed.data.groupId,
        fileId: parsed.data.fileId,
        checksum: parsed.data.checksum,
      });
    });

    socket.on('transfer:receiver-verified', (raw) => {
      const receiver = params.registry.getDeviceBySocketId(socket.id);
      const parsed = transferChecksumSchema.safeParse(raw);
      if (!parsed.success) return;
      const receiverId = parsed.data.receiverId ?? receiver?.id;
      if (!receiverId) return;
      params.transferManager.setReceiverVerified({
        groupId: parsed.data.groupId,
        fileId: parsed.data.fileId,
        receiverId,
        checksum: parsed.data.checksum,
      });
    });

    // Pure LAN WebRTC signaling relay (Mode B)
    for (const signalEvent of [
      'webrtc:offer',
      'webrtc:answer',
      'webrtc:ice-candidate',
      'webrtc:fallback-notice',
    ] as const) {
      socket.on(signalEvent, (raw) => {
        const sender = params.registry.getDeviceBySocketId(socket.id);
        if (!sender) return;
        const parsed = webrtcSignalSchema.safeParse(raw);
        if (!parsed.success) return;
        const targetSockets = params.registry.getSocketIds(parsed.data.targetDeviceId);
        for (const sid of targetSockets) {
          io.to(sid).emit(signalEvent, {
            fromDeviceId: sender.id,
            groupId: parsed.data.groupId,
            fileId: parsed.data.fileId,
            payload: parsed.data.payload,
          });
        }
      });
    }

    // Walkie-Talkie real-time push-to-talk signaling & PCM relay
    socket.on('walkie:join', (raw, ack?: (resp: unknown) => void) => {
      const dev = params.registry.getDeviceBySocketId(socket.id);
      if (!dev) {
        ack?.({ ok: false, error: 'Device not registered.' });
        return;
      }
      const parsed = walkieJoinSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid channel.' });
        return;
      }

      const nextChannel = parsed.data.channel;
      const prevChannel = deviceWalkieChannel.get(dev.id);
      if (prevChannel && prevChannel !== nextChannel) {
        walkieChannels.get(prevChannel)?.delete(dev.id);
        const prevSpeaker = walkieSpeakers.get(prevChannel);
        if (prevSpeaker?.deviceId === dev.id) {
          walkieSpeakers.delete(prevChannel);
        }
        broadcastWalkieState(prevChannel);
      }

      let membersSet = walkieChannels.get(nextChannel);
      if (!membersSet) {
        membersSet = new Set();
        walkieChannels.set(nextChannel, membersSet);
      }
      membersSet.add(dev.id);
      deviceWalkieChannel.set(dev.id, nextChannel);

      broadcastWalkieState(nextChannel);
      ack?.({
        ok: true,
        channel: nextChannel,
        members: buildChannelMembers(nextChannel),
        activeSpeaker: walkieSpeakers.get(nextChannel) ?? null,
      });
    });

    socket.on('walkie:ptt-start', (raw, ack?: (resp: unknown) => void) => {
      const dev = params.registry.getDeviceBySocketId(socket.id);
      if (!dev) {
        ack?.({ ok: false, error: 'Device not registered.' });
        return;
      }
      const parsed = walkiePttStartSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid PTT payload.' });
        return;
      }

      const channel = parsed.data.channel;
      const existing = walkieSpeakers.get(channel);
      if (
        existing &&
        existing.deviceId !== dev.id &&
        Date.now() - existing.startedAt < 30_000
      ) {
        ack?.({
          ok: false,
          error: `${existing.deviceName} is currently speaking on ${channel.toUpperCase()}.`,
        });
        return;
      }

      const speaker: WalkieSpeakerState = {
        deviceId: dev.id,
        deviceName: dev.name,
        channel,
        targetDeviceId: parsed.data.targetDeviceId ?? null,
        startedAt: Date.now(),
      };
      walkieSpeakers.set(channel, speaker);

      const ids = walkieChannels.get(channel) ?? new Set<string>();
      for (const id of ids) {
        if (speaker.targetDeviceId && id !== speaker.targetDeviceId && id !== dev.id) {
          continue;
        }
        for (const sid of params.registry.getSocketIds(id)) {
          io.to(sid).emit('walkie:speaker', { channel, speaker });
        }
      }
      params.udpWalkie?.broadcastStart(channel, dev.name);
      ack?.({ ok: true, speaker });
    });

    socket.on('walkie:audio-chunk', (raw) => {
      const dev = params.registry.getDeviceBySocketId(socket.id);
      if (!dev) return;
      const parsed = walkieAudioChunkSchema.safeParse(raw);
      if (!parsed.success) return;

      const { channel, targetDeviceId, pcmBase64, sampleRate } = parsed.data;
      const currentSpeaker = walkieSpeakers.get(channel);
      if (currentSpeaker && currentSpeaker.deviceId !== dev.id) return;

      const ids = walkieChannels.get(channel);
      if (!ids) return;

      const payload = {
        fromDeviceId: dev.id,
        fromDeviceName: dev.name,
        channel,
        pcmBase64,
        sampleRate,
      };

      for (const id of ids) {
        if (id === dev.id) continue;
        if (targetDeviceId && id !== targetDeviceId) continue;
        for (const sid of params.registry.getSocketIds(id)) {
          io.to(sid).emit('walkie:audio-chunk', payload);
        }
      }
      params.udpWalkie?.broadcastPcmBase64(channel, dev.name, pcmBase64);
    });

    socket.on('walkie:ptt-stop', (raw) => {
      const dev = params.registry.getDeviceBySocketId(socket.id);
      if (!dev) return;
      const parsed = walkiePttStopSchema.safeParse(raw);
      if (!parsed.success) return;

      const channel = parsed.data.channel;
      const currentSpeaker = walkieSpeakers.get(channel);
      if (currentSpeaker && currentSpeaker.deviceId === dev.id) {
        walkieSpeakers.delete(channel);
        const ids = walkieChannels.get(channel) ?? new Set<string>();
        for (const id of ids) {
          for (const sid of params.registry.getSocketIds(id)) {
            io.to(sid).emit('walkie:speaker', { channel, speaker: null });
          }
        }
        params.udpWalkie?.broadcastStop(channel, dev.name);
      }
    });

    socket.on('disconnect', () => {
      const leaving = params.registry.getDeviceBySocketId(socket.id);
      const result = params.registry.disconnectSocket(socket.id);
      if (result?.removed) {
        const ch = leaving ? deviceWalkieChannel.get(leaving.id) : undefined;
        if (leaving && ch) {
          deviceWalkieChannel.delete(leaving.id);
          walkieChannels.get(ch)?.delete(leaving.id);
          const sp = walkieSpeakers.get(ch);
          if (sp?.deviceId === leaving.id) {
            walkieSpeakers.delete(ch);
          }
          broadcastWalkieState(ch);
        }
        io.emit('device:offline', { deviceId: result.deviceId });
        io.emit('devices:list', [
          ...params.registry.listDevices(),
          ...(params.udpMesh?.getPeers() ?? []),
        ]);
      }
    });
  });

  return io;
}
