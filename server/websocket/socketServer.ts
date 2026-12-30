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
  webrtcSignalSchema,
} from '@/lib/validation/schemas';
import type { DeviceRegistry } from '../discovery/deviceRegistry';
import { isLanAddress } from '../middleware/lanGuard';
import type { SlidingWindowRateLimiter } from '../middleware/rateLimit';
import type { TransferManager } from '../transfer/transferManager';

export function attachSocketServer(params: {
  httpServer: HttpServer;
  registry: DeviceRegistry;
  transferManager: TransferManager;
  rateLimiter: SlidingWindowRateLimiter;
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

      ack?.({ ok: true, self: device, devices: params.registry.listDevices() });
      io.emit('devices:list', params.registry.listDevices());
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

    socket.on('disconnect', () => {
      const result = params.registry.disconnectSocket(socket.id);
      if (result?.removed) {
        io.emit('device:offline', { deviceId: result.deviceId });
        io.emit('devices:list', params.registry.listDevices());
      }
    });
  });

  return io;
}
