import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import next from 'next';
import { enforceLanGuard } from './middleware/lanGuard';
import { initServerServices } from './services';
import { createHttpStreamHandler } from './transfer/httpStreamHandler';
import { createPeerTransferHandler } from './transfer/peerTransferHandler';
import { attachSocketServer } from './websocket/socketServer';

const isProd =
  process.argv.includes('--prod') || process.env.NODE_ENV === 'production';
const dev = !isProd;
const hostname = '0.0.0.0';
const port = Number(process.env.PORT) || 3000;

async function main() {
  const services = initServerServices(port);

  let standaloneConfig: Record<string, unknown> | undefined;
  if (isProd && !process.env.__NEXT_PRIVATE_STANDALONE_CONFIG) {
    const rsfPath = path.join(process.cwd(), '.next', 'required-server-files.json');
    if (fs.existsSync(rsfPath)) {
      try {
        const rsf = JSON.parse(fs.readFileSync(rsfPath, 'utf8')) as {
          config?: Record<string, unknown>;
        };
        if (rsf?.config && rsf.config.output === 'standalone') {
          standaloneConfig = rsf.config;
          process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(rsf.config);
        }
      } catch {
        // fallback to default next config loading
      }
    }
  }

  const app = next({
    dev,
    hostname,
    port,
    dir: process.cwd(),
    ...(standaloneConfig ? { conf: standaloneConfig as never } : {}),
  });
  const handle = app.getRequestHandler();

  await app.prepare();

  const streamHandler = createHttpStreamHandler(
    services.transferManager,
    services.tokenManager
  );
  const peerHandler = createPeerTransferHandler({
    hostId: services.hostId,
    hostName: services.hostName,
    port,
    db: services.db,
    udpMesh: services.udpMesh,
    getIo: () => services.io,
  });

  const httpServer = http.createServer((req, res) => {
    if (!enforceLanGuard(req, res)) {
      return;
    }

    // Intercept binary streaming routes BEFORE Next.js so zero body buffering occurs
    if (streamHandler(req, res)) {
      return;
    }
    if (peerHandler(req, res)) {
      return;
    }

    handle(req, res);
  });

  // Allow large, long-lived local network file transfers without premature socket timeouts
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 60_000;

  const io = attachSocketServer({
    httpServer,
    db: services.db,
    registry: services.registry,
    transferManager: services.transferManager,
    rateLimiter: services.rateLimiter,
    udpMesh: services.udpMesh,
    udpWalkie: services.udpWalkie,
  });
  services.io = io;

  httpServer.listen(port, hostname, () => {
    const activeUrl = services.networkManager.getActiveLanUrl();
    const mdnsState = services.mdns.getStatus();
    const interfaces = services.networkManager.listInterfaces();

    console.log('');
    console.log('  ╔══════════════════════════════════════════════════════════╗');
    console.log('  ║               LocalShare LAN Server Ready                ║');
    console.log('  ╚══════════════════════════════════════════════════════════╝');
    console.log(`  Mode:        ${dev ? 'Development' : 'Production'} (LAN Host)`);
    console.log(`  Local URL:   http://localhost:${port}`);
    console.log(`  LAN URL:     ${activeUrl}`);
    if (interfaces.length > 1) {
      console.log('  All NICs:');
      for (const iface of interfaces) {
        const tag = iface.isPreferred ? '[ACTIVE]' : iface.isVirtual ? '[VIRTUAL]' : '[LAN]';
        console.log(`    - ${tag} ${iface.name}: ${iface.url}`);
      }
    }
    console.log(
      `  mDNS:        ${mdnsState.status === 'active' ? 'Active (_localshare._tcp)' : `Unavailable (${mdnsState.error})`}`
    );
    console.log('');
  });

  const shutdown = () => {
    console.log('\nShutting down LocalShare server...');
    services.mdns.shutdown();
    services.udpMesh.shutdown();
    services.udpWalkie.shutdown();
    services.transferManager.shutdown();
    services.pairingManager.shutdown();
    services.tokenManager.shutdown();
    services.rateLimiter.shutdown();
    io.close();
    httpServer.close(() => {
      services.db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 4000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start LocalShare server:', err);
  process.exit(1);
});
