import crypto from 'node:crypto';
import os from 'node:os';
import type { Server as SocketIOServer } from 'socket.io';
import { LocalShareDatabase } from './db/sqlite';
import { DeviceRegistry } from './discovery/deviceRegistry';
import { MdnsDiscoveryService } from './discovery/mdns';
import { NetworkInterfaceManager } from './discovery/networkInterfaces';
import { UdpPeerMesh } from './discovery/udpPeerMesh';
import { SlidingWindowRateLimiter } from './middleware/rateLimit';
import { PairingManager } from './security/pairing';
import { TransferTokenManager } from './security/tokens';
import { TransferManager } from './transfer/transferManager';
import { UdpWalkieBridge } from './walkie/udpWalkieBridge';

export interface ServerServices {
  hostId: string;
  hostName: string;
  port: number;
  startedAt: number;
  db: LocalShareDatabase;
  networkManager: NetworkInterfaceManager;
  mdns: MdnsDiscoveryService;
  registry: DeviceRegistry;
  rateLimiter: SlidingWindowRateLimiter;
  tokenManager: TransferTokenManager;
  pairingManager: PairingManager;
  transferManager: TransferManager;
  udpMesh: UdpPeerMesh;
  udpWalkie: UdpWalkieBridge;
  io: SocketIOServer | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __localShareServices: ServerServices | undefined;
}

export function initServerServices(port: number): ServerServices {
  if (globalThis.__localShareServices) {
    return globalThis.__localShareServices;
  }

  const db = new LocalShareDatabase();
  let hostId = db.getHostSetting('host_id');
  if (!hostId) {
    hostId = crypto.randomUUID();
    db.setHostSetting('host_id', hostId);
  }

  const hostName = os.hostname() || 'LocalShare-Host';
  const networkManager = new NetworkInterfaceManager(db, port);
  const registry = new DeviceRegistry(db, networkManager);
  const rateLimiter = new SlidingWindowRateLimiter();
  const tokenManager = new TransferTokenManager();
  const pairingManager = new PairingManager(db, networkManager);
  const transferManager = new TransferManager(db, registry, tokenManager);
  const mdns = new MdnsDiscoveryService(hostId, port);

  mdns.start(hostName, networkManager.getActiveLanIp());

  let servicesRef: ServerServices;
  const udpMesh = new UdpPeerMesh({
    hostId,
    hostName,
    httpPort: port,
    networkManager,
    onPeersChanged: () => {
      if (servicesRef?.io) {
        servicesRef.io.emit('devices:list', [
          ...registry.listDevices(),
          ...udpMesh.getPeers(),
        ]);
      }
    },
  });
  const udpWalkie = new UdpWalkieBridge({
    hostId,
    udpMesh,
    getIo: () => servicesRef?.io ?? null,
  });

  udpMesh.start();
  udpWalkie.start();

  const services: ServerServices = {
    hostId,
    hostName,
    port,
    startedAt: Date.now(),
    db,
    networkManager,
    mdns,
    registry,
    rateLimiter,
    tokenManager,
    pairingManager,
    transferManager,
    udpMesh,
    udpWalkie,
    io: null,
  };
  servicesRef = services;

  globalThis.__localShareServices = services;
  return services;
}

export function getServerServices(): ServerServices {
  if (!globalThis.__localShareServices) {
    throw new Error(
      'LocalShare server services are not initialized. Start the app with `npm run dev` or `npm run start` (server/index.ts).'
    );
  }
  return globalThis.__localShareServices;
}
