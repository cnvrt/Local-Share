import { NextRequest, NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import QRCode from 'qrcode';
import {
  createCloudPairingSession,
  createSimpleCloudQr,
} from '@/lib/cloud/cloudSignalingStore';
import {
  extractRequestOrigin,
  getLanServicesOrNull,
} from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const services = getLanServicesOrNull();
  const isSimple = req.nextUrl.searchParams.get('simple') === '1';

  if (!services) {
    const origin = extractRequestOrigin(req);
    const roomId = req.nextUrl.searchParams.get('roomId') ?? undefined;
    const session = isSimple
      ? await createSimpleCloudQr(origin, roomId)
      : await createCloudPairingSession(origin, roomId);
    metric('pairing.created', 1, { mode: 'vercel-cloud' });
    return NextResponse.json(session);
  }

  if (isSimple) {
    const lanUrl = services.networkManager.getActiveLanUrl();
    const qrDataUrl = await QRCode.toDataURL(lanUrl, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    });
    return NextResponse.json({
      token: 'open-lan',
      code: 'OPEN',
      qrDataUrl,
      url: lanUrl,
      expiresAt: Date.now() + 24 * 60 * 60_000,
    });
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
