import { NextRequest, NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import { createCloudPairingSession } from '@/lib/cloud/cloudSignalingStore';
import {
  extractRequestOrigin,
  getLanServicesOrNull,
} from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const services = getLanServicesOrNull();
  if (!services) {
    const origin = extractRequestOrigin(req);
    const roomId = req.nextUrl.searchParams.get('roomId') ?? undefined;
    const session = await createCloudPairingSession(origin, roomId);
    metric('pairing.created', 1, { mode: 'vercel-cloud' });
    return NextResponse.json(session);
  }

  const key = req.headers.get('x-forwarded-for') ?? 'local';
  const rate = services.rateLimiter.check(`pair-create:${key}`, 30, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'Too many pairing requests. Try again shortly.' },
      { status: 429 }
    );
  }

  const session = await services.pairingManager.createPairingSession();
  metric('pairing.created', 1, { mode: 'lan-host' });
  return NextResponse.json(session);
}
