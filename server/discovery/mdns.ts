import Bonjour, { type Service } from 'bonjour-service';
import type { MdnsPeerInfo } from '@/types';

export class MdnsDiscoveryService {
  private bonjour: Bonjour | null = null;
  private publishedService: Service | null = null;
  private browser: ReturnType<Bonjour['find']> | null = null;
  private peers = new Map<string, MdnsPeerInfo>();
  private status: 'active' | 'unavailable' = 'unavailable';
  private errorMessage: string | null = null;
  private hostId: string;
  private port: number;
  private onPeersChanged?: (peers: MdnsPeerInfo[]) => void;

  constructor(
    hostId: string,
    port: number,
    onPeersChanged?: (peers: MdnsPeerInfo[]) => void
  ) {
    this.hostId = hostId;
    this.port = port;
    this.onPeersChanged = onPeersChanged;
  }

  public start(hostName: string, activeLanIp: string): void {
    try {
      this.bonjour = new Bonjour();

      this.publishedService = this.bonjour.publish({
        name: `LocalShare-${hostName}-${this.hostId.slice(0, 6)}`,
        type: 'localshare',
        port: this.port,
        txt: {
          hostId: this.hostId,
          version: '1.0.0',
          hostIp: activeLanIp,
          name: hostName,
        },
      });

      this.publishedService.on('error', (err: Error) => {
        this.status = 'unavailable';
        this.errorMessage = err.message;
      });

      this.browser = this.bonjour.find({ type: 'localshare' }, (service) => {
        this.handleServiceUp(service);
      });

      this.browser.on('down', (service: Service) => {
        const peerHostId = String(service.txt?.hostId ?? service.fqdn ?? service.name);
        if (this.peers.delete(peerHostId)) {
          this.onPeersChanged?.(this.getPeers());
        }
      });

      this.status = 'active';
      this.errorMessage = null;
    } catch (err) {
      this.status = 'unavailable';
      this.errorMessage =
        err instanceof Error ? err.message : 'mDNS initialization failed';
    }
  }

  private handleServiceUp(service: Service): void {
    const txt = (service.txt ?? {}) as Record<string, string>;
    const peerHostId = String(txt.hostId ?? service.fqdn ?? service.name);
    if (peerHostId === this.hostId) return;

    const ipv4s = (service.addresses ?? []).filter(
      (addr) => !addr.includes(':') && addr !== '127.0.0.1'
    );
    const primaryAddr = txt.hostIp || ipv4s[0] || service.host;
    const peer: MdnsPeerInfo = {
      hostId: peerHostId,
      name: txt.name || service.name,
      host: service.host,
      port: service.port || this.port,
      addresses: ipv4s.length > 0 ? ipv4s : [primaryAddr],
      url: `http://${primaryAddr}:${service.port || this.port}`,
      discoveredAt: Date.now(),
    };

    this.peers.set(peerHostId, peer);
    this.onPeersChanged?.(this.getPeers());
  }

  public getStatus(): { status: 'active' | 'unavailable'; error: string | null } {
    return { status: this.status, error: this.errorMessage };
  }

  public getPeers(): MdnsPeerInfo[] {
    return Array.from(this.peers.values());
  }

  public shutdown(): void {
    try {
      this.browser?.stop?.();
    } catch {
      // ignore cleanup errors
    }
    try {
      this.publishedService?.stop?.();
    } catch {
      // ignore cleanup errors
    }
    try {
      this.bonjour?.destroy();
    } catch {
      // ignore cleanup errors
    }
    this.peers.clear();
  }
}
