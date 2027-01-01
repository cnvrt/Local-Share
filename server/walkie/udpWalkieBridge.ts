import dgram from 'node:dgram';
import type { Server as SocketIOServer } from 'socket.io';
import type { WalkieChannel } from '@/types';
import {
  MESH_MULTICAST_ADDR,
  MESH_WALKIE_PORT,
  type UdpPeerMesh,
} from '../discovery/udpPeerMesh';

const MAGIC = Buffer.from('LSWK', 'ascii');
const TYPE_START = 1;
const TYPE_PCM = 2;
const TYPE_STOP = 3;
const MAX_UDP_PCM_BYTES = 1024; // 32ms @ 16kHz Int16 mono

function channelToByte(channel: string): number {
  const n = Number(channel.replace('ch-', ''));
  return Number.isInteger(n) && n >= 1 && n <= 8 ? n : 1;
}

function byteToChannel(b: number): WalkieChannel {
  const clamped = b >= 1 && b <= 8 ? b : 1;
  return `ch-${clamped}` as WalkieChannel;
}

export class UdpWalkieBridge {
  private socket: dgram.Socket | null = null;
  private hostId: string;
  private udpMesh: UdpPeerMesh;
  private getIo: () => SocketIOServer | null;
  private seq = 0;

  constructor(params: {
    hostId: string;
    udpMesh: UdpPeerMesh;
    getIo: () => SocketIOServer | null;
  }) {
    this.hostId = params.hostId;
    this.udpMesh = params.udpMesh;
    this.getIo = params.getIo;
  }

  public start(): void {
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = sock;

      sock.on('error', (err) => {
        console.warn('[UdpWalkieBridge] UDP socket warning:', err.message);
      });

      sock.on('message', (msg, rinfo) => {
        this.handleIncomingDatagram(msg, rinfo.address);
      });

      sock.bind(MESH_WALKIE_PORT, '0.0.0.0', () => {
        try {
          sock.setBroadcast(true);
          sock.setMulticastTTL(1);
          sock.addMembership(MESH_MULTICAST_ADDR);
        } catch {
          // ignore
        }
      });
    } catch (err) {
      console.warn(
        '[UdpWalkieBridge] Failed to bind UDP 53319:',
        err instanceof Error ? err.message : err
      );
    }
  }

  private buildPacket(
    type: number,
    channel: string,
    senderName: string,
    pcmSlice?: Buffer
  ): Buffer {
    const nameBuf = Buffer.from(senderName.slice(0, 64), 'utf8');
    const pcmLen = pcmSlice?.length ?? 0;
    const packet = Buffer.allocUnsafe(9 + nameBuf.length + pcmLen);
    MAGIC.copy(packet, 0);
    packet[4] = type;
    packet[5] = channelToByte(channel);
    this.seq = (this.seq + 1) & 0xffff;
    packet.writeUInt16BE(this.seq, 6);
    packet[8] = nameBuf.length;
    nameBuf.copy(packet, 9);
    if (pcmSlice && pcmLen > 0) {
      pcmSlice.copy(packet, 9 + nameBuf.length);
    }
    return packet;
  }

  private sendToPeers(packet: Buffer): void {
    if (!this.socket) return;
    const targets = new Set<string>([MESH_MULTICAST_ADDR]);
    for (const peer of this.udpMesh.getPeers()) {
      targets.add(peer.ip);
    }
    for (const ip of targets) {
      try {
        this.socket.send(packet, MESH_WALKIE_PORT, ip);
      } catch {
        // ignore
      }
    }
  }

  public broadcastStart(channel: string, senderName: string): void {
    this.sendToPeers(this.buildPacket(TYPE_START, channel, senderName));
  }

  public broadcastPcmBase64(channel: string, senderName: string, pcmBase64: string): void {
    const raw = Buffer.from(pcmBase64, 'base64');
    for (let offset = 0; offset < raw.length; offset += MAX_UDP_PCM_BYTES) {
      const slice = raw.subarray(offset, Math.min(offset + MAX_UDP_PCM_BYTES, raw.length));
      this.sendToPeers(this.buildPacket(TYPE_PCM, channel, senderName, slice));
    }
  }

  public broadcastStop(channel: string, senderName: string): void {
    this.sendToPeers(this.buildPacket(TYPE_STOP, channel, senderName));
  }

  private handleIncomingDatagram(msg: Buffer, sourceIp: string): void {
    if (msg.length < 9 || !msg.subarray(0, 4).equals(MAGIC)) return;
    const type = msg[4];
    const channel = byteToChannel(msg[5]);
    const nameLen = msg[8];
    if (9 + nameLen > msg.length) return;

    const senderName = msg.subarray(9, 9 + nameLen).toString('utf8') || 'Peer';
    // Ignore packets echoed back from our own host peers
    const matchingPeer = this.udpMesh.getPeers().find((p) => p.ip === sourceIp);
    if (!matchingPeer && senderName.includes(this.hostId.slice(0, 6))) return;

    const io = this.getIo();
    if (!io) return;

    const fromId = matchingPeer?.id ?? `udp-${sourceIp}`;

    if (type === TYPE_START) {
      io.emit('walkie:speaker', {
        channel,
        speaker: {
          deviceId: fromId,
          deviceName: senderName,
          channel,
          startedAt: Date.now(),
        },
      });
    } else if (type === TYPE_STOP) {
      io.emit('walkie:speaker', { channel, speaker: null });
    } else if (type === TYPE_PCM) {
      const pcm = msg.subarray(9 + nameLen);
      if (pcm.length === 0) return;
      io.emit('walkie:audio-chunk', {
        fromDeviceId: fromId,
        fromDeviceName: senderName,
        channel,
        pcmBase64: pcm.toString('base64'),
        sampleRate: 16000,
      });
    }
  }

  public shutdown(): void {
    try {
      this.socket?.close();
    } catch {
      // ignore
    }
    this.socket = null;
  }
}
