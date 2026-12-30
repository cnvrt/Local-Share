import { NextRequest, NextResponse } from 'next/server';
import { drainMailbox, listRoomPeers } from '@/lib/cloud/cloudSignalingStore';
import {
  computePublicRoomId,
  extractRequestClientIp,
} from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const deviceId = req.nextUrl.searchParams.get('deviceId');
  if (!deviceId) {
    return NextResponse.json({ error: 'deviceId is required' }, { status: 400 });
  }

  const clientIp = extractRequestClientIp(req);
  const roomId = req.nextUrl.searchParams.get('roomId') || computePublicRoomId(clientIp);

  const [messages, devices] = await Promise.all([
    drainMailbox(deviceId),
    listRoomPeers(roomId),
  ]);

  return NextResponse.json({
    roomId,
    messages,
    devices,
  });
}
