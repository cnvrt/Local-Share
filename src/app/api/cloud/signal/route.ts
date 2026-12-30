import { NextRequest, NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import { handleCloudEvent } from '@/lib/cloud/cloudSignalingStore';
import {
  computePublicRoomId,
  extractRequestClientIp,
} from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      deviceId?: string;
      roomId?: string;
      event?: string;
      payload?: unknown;
    };

    if (!body.deviceId || !body.event) {
      return NextResponse.json(
        { error: 'deviceId and event are required' },
        { status: 400 }
      );
    }

    const clientIp = extractRequestClientIp(req);
    const roomId = body.roomId || computePublicRoomId(clientIp);
    const result = await handleCloudEvent({
      deviceId: body.deviceId,
      roomId,
      event: body.event,
      payload: body.payload,
      clientIp,
    });

    metric('cloud.signal.sent', 1, { event: body.event });

    return NextResponse.json({
      ok: true,
      ack: result.ack,
      roomId: result.newRoomId ?? roomId,
    });
  } catch (err) {
    console.error('Cloud signal error:', err);
    return NextResponse.json({ error: 'Invalid signal request' }, { status: 400 });
  }
}
