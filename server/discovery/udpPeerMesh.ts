import dgram from 'node:dgram';
import os from 'node:os';
import type { DeviceType, PeerDevice } from '@/types';
import {
  getSubnetPrefix,
  isSameSubnet,
  normalizeIp,
  type NetworkInterfaceManager,
} from './networkInterfaces';

export const MESH_DISCOVERY_PORT = 53317;
export const MESH_MULTICAST_ADDR = '224.0.0.167';
export const MESH_WALKIE_PORT = 53319;
const PEER_EXPIRE_MS = 8500;
const BEACON_INTERVAL_MS = 2000;

interface MeshBeaconPayload {
  app: 'localshare';
  v: 2;
  kind: 'hello' | 'bye';
  deviceId: string;
  name: string;
  type: DeviceType;
  os: string;
  httpPort: number;
  walkiePort: number;
  walkieChannel?: string;
}

export interface MeshPeer extends PeerDevice {
  isMeshPeer: true;
  httpPort: number;
  walkiePort: number;
  walkieChannel: string;
}

function detectHostOsLabel(): { osLabel: string; deviceType: DeviceType } {
  switch (process.platform) {
    case 'win32':
      return { osLabel: 'Windows', deviceType: 'desktop' };
    case 'darwin':
      return { osLabel: 'macOS', deviceType: 'laptop' };
    default:
      return { osLabel: 'Linux', deviceType: 'desktop' };
  }
}

function computeDirectedBroadcast(ip: string, netmask: string): string | null {
  const ipParts = ip.split('.').map(Number);
  const maskParts = netmask.split('.').map(Number);
  if (ipParts.length !== 4 || maskParts.length !== 4) return null;
  const bcast = ipParts.map((b, i) => (b | (~maskParts[i] & 255)) & 255);
  return bcast.join('.');
}

export class UdpPeerMesh {
  private socket: dgram.Socket | null = null;
  private peers = new Map<string, MeshPeer>();
  private beaconTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private hostId: string;
  private hostName: string;
  private httpPort: number;
  private networkManager: NetworkInterfaceManager;
  private onPeersChanged: () => void;

  constructor(params: {
    hostId: string;
    hostName: string;
    httpPort: number;
    networkManager: NetworkInterfaceManager;
    onPeersChanged: () => void;
  }) {
    this.hostId = params.hostId;
    this.hostName = params.hostName;
    this.httpPort = params.httpPort;
    this.networkManager = params.networkManager;
    this.onPeersChanged = params.onPeersChanged;
  }

  public start(): void {
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = sock;

      sock.on('error', (err) => {
        console.warn('[UdpPeerMesh] UDP socket warning:', err.message);
      });

      sock.on('message', (msg, rinfo) => {
        this.handlePacket(msg, normalizeIp(rinfo.address));
      });

      sock.bind(MESH_DISCOVERY_PORT, '0.0.0.0', () => {
        try {
          sock.setBroadcast(true);
        } catch {
          // ignore
        }
        try {
          sock.setMulticastTTL(1);
          sock.addMembership(MESH_MULTICAST_ADDR);
        } catch {
          // multicast membership may fail on restricted interfaces; broadcast still works
        }

        this.sendBeacon('hello');
        this.beaconTimer = setInterval(() => this.sendBeacon('hello'), BEACON_INTERVAL_MS);
        this.beaconTimer.unref();

        this.pruneTimer = setInterval(() => this.pruneExpired(), 3000);
        this.pruneTimer.unref();
      });
    } catch (err) {
      console.warn(
        '[UdpPeerMesh] Failed to bind UDP 53317:',
        err instanceof Error ? err.message : err
      );
    }
  }

  private getSelfDisplayName(): string {
    const { osLabel } = detectHostOsLabel();
    const cleanHost = (this.hostName || os.hostname() || 'PC').trim();
    return `${cleanHost} - ${osLabel} PC`;
  }

  private sendBeacon(kind: 'hello' | 'bye'): void {
    if (!this.socket) return;
    const { osLabel, deviceType } = detectHostOsLabel();
    const payload: MeshBeaconPayload = {
      app: 'localshare',
      v: 2,
      kind,
      deviceId: this.hostId,
      name: this.getSelfDisplayName(),
      type: deviceType,
      os: osLabel,
      httpPort: this.httpPort,
      walkiePort: MESH_WALKIE_PORT,
      walkieChannel: 'ch-1',
    };
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');

    const targets = new Set<string>([MESH_MULTICAST_ADDR, '255.255.255.255']);
    for (const iface of this.networkManager.listInterfaces()) {
      if (!iface.isVirtual) {
        const bcast = computeDirectedBroadcast(iface.address, iface.netmask);
        if (bcast) targets.add(bcast);
      }
    }

    for (const target of targets) {
      try {
        this.socket.send(buf, MESH_DISCOVERY_PORT, target);
      } catch {
        // ignore send errors on transient NICs
      }
    }
  }

  private handlePacket(buf: Buffer, sourceIp: string): void {
    if (buf.length > 4096) return;
    let parsed: Partial<MeshBeaconPayload>;
    try {
      parsed = JSON.parse(buf.toString('utf8')) as Partial<MeshBeaconPayload>;
    } catch {
      return;
    }

    if (
      parsed.app !== 'localshare' ||
      parsed.v !== 2 ||
      !parsed.deviceId ||
      parsed.deviceId === this.hostId
    ) {
      return;
    }

    // Ignore packets from our own local NICs if deviceId differs only by port
    const localIps = new Set(this.networkManager.listInterfaces().map((i) => i.address));
    if (localIps.has(sourceIp) && parsed.httpPort === this.httpPort) {
      return;
    }

    if (parsed.kind === 'bye') {
      if (this.peers.delete(parsed.deviceId)) {
        this.onPeersChanged();
      }
      return;
    }

    const activeIface = this.networkManager.getActiveInterface();
    const netmask = activeIface?.netmask ?? '255.255.255.0';
    const hostIp = activeIface?.address ?? '127.0.0.1';
    const now = Date.now();
    const prev = this.peers.get(parsed.deviceId);

    const peer: MeshPeer = {
      id: parsed.deviceId,
      name: String(parsed.name || 'Peer Device').slice(0, 64),
      type: parsed.type || 'desktop',
      os: String(parsed.os || 'Unknown'),
      browser: 'Offline App',
      ip: sourceIp,
      subnet: getSubnetPrefix(sourceIp, netmask),
      sameSubnet: isSameSubnet(sourceIp, hostIp, netmask),
      status: 'online',
      isTrusted: true,
      connectedAt: prev?.connectedAt ?? now,
      lastSeen: now,
      isMeshPeer: true,
      httpPort: Number(parsed.httpPort) || 53318,
      walkiePort: Number(parsed.walkiePort) || MESH_WALKIE_PORT,
      walkieChannel: String(parsed.walkieChannel || 'ch-1'),
    };

    const changed =
      !prev ||
      prev.name !== peer.name ||
      prev.ip !== peer.ip ||
      prev.httpPort !== peer.httpPort;

    this.peers.set(peer.id, peer);
    if (changed) {
      this.onPeersChanged();
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, peer] of this.peers.entries()) {
      if (now - peer.lastSeen > PEER_EXPIRE_MS) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.onPeersChanged();
    }
  }

  public getPeers(): MeshPeer[] {
    return Array.from(this.peers.values());
  }

  public getPeer(deviceId: string): MeshPeer | null {
    return this.peers.get(deviceId) ?? null;
  }

  public shutdown(): void {
    if (this.beaconTimer) clearInterval(this.beaconTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.sendBeacon('bye');
    try {
      this.socket?.close();
    } catch {
      // ignore
    }
    this.socket = null;
    this.peers.clear();
  }
}
