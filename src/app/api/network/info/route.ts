import { NextRequest, NextResponse } from 'next/server';
import {
  computePublicRoomId,
  extractRequestClientIp,
  extractRequestOrigin,
  getLanServicesOrNull,
} from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const services = getLanServicesOrNull();
  const clientIp = extractRequestClientIp(req);

  if (!services) {
    const origin = extractRequestOrigin(req);
    const roomId = computePublicRoomId(clientIp);
    return NextResponse.json({
      mode: 'vercel-cloud',
      roomId,
      hostId: 'vercel-cloud-signaling',
      hostName: 'LocalShare Cloud Signaling',
      port: 443,
      activeLanIp: clientIp,
      activeLanUrl: origin,
      interfaces: [],
      mdnsStatus: 'unavailable',
      mdnsError: 'Cloud P2P mode uses router public-IP auto-discovery and QR rooms instead of mDNS.',
      mdnsPeers: [],
      clientIp,
      clientSameSubnet: true,
      maxFileSizeBytes: 10 * 1024 * 1024 * 1024,
      warnings: [],
      firewallTips: {
        windows: 'WebRTC P2P works directly in the browser. For offline LAN HTTP streaming, clone and run `npm run start` locally.',
        macos: 'WebRTC P2P works directly in the browser.',
        linux: 'WebRTC P2P works directly in the browser.',
      },
    });
  }

  const interfaces = services.networkManager.listInterfaces();
  const activeLanIp = services.networkManager.getActiveLanIp();
  const activeLanUrl = services.networkManager.getActiveLanUrl();
  const mdnsStatus = services.mdns.getStatus();
  const { warnings, clientSameSubnet } =
    services.networkManager.getDiagnosticsWarnings(clientIp);

  return NextResponse.json({
    mode: 'lan-host',
    hostId: services.hostId,
    hostName: services.hostName,
    port: services.port,
    activeLanIp,
    activeLanUrl,
    interfaces,
    mdnsStatus: mdnsStatus.status,
    mdnsError: mdnsStatus.error,
    mdnsPeers: services.mdns.getPeers(),
    clientIp,
    clientSameSubnet,
    maxFileSizeBytes: services.transferManager.maxFileSizeBytes,
    warnings,
    firewallTips: services.networkManager.getFirewallTips(),
  });
}
