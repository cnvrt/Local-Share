import { NextRequest, NextResponse } from 'next/server';
import { listRoomPeers } from '@/lib/cloud/cloudSignalingStore';
import {
  computePublicRoomId,
  extractRequestClientIp,
  getLanServicesOrNull,
} from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const services = getLanServicesOrNull();
  if (!services) {
    const clientIp = extractRequestClientIp(req);
    const roomId = req.nextUrl.searchParams.get('roomId') || computePublicRoomId(clientIp);
    const devices = await listRoomPeers(roomId);
    return NextResponse.json({ devices, roomId });
  }

  return NextResponse.json({
    devices: services.registry.listDevices(),
  });
}
