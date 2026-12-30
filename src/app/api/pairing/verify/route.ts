import { NextRequest, NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import { verifyCloudPairing } from '@/lib/cloud/cloudSignalingStore';
import {
  extractRequestClientIp,
  getLanServicesOrNull,
} from '@/lib/server/runtimeServices';
import { pairingVerifySchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const services = getLanServicesOrNull();
  const clientIp = extractRequestClientIp(req);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = pairingVerifySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid pairing payload' },
      { status: 400 }
    );
  }

  if (!services) {
    const res = await verifyCloudPairing({
      token: parsed.data.token,
      code: parsed.data.code,
    });
    if (!res.valid) {
      metric('pairing.verified', 1, { outcome: 'invalid', mode: 'vercel-cloud' });
      return NextResponse.json(
        { error: res.reason ?? 'Invalid or expired pairing credentials.' },
        { status: 401 }
      );
    }

    metric('pairing.verified', 1, { outcome: 'success', mode: 'vercel-cloud' });
    return NextResponse.json({
      ok: true,
      pairedDeviceId: parsed.data.deviceId,
      roomId: res.roomId,
    });
  }

  const rate = services.rateLimiter.check(`pair-verify:${clientIp}`, 12, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Too many pairing attempts. Please wait ${rate.retryAfterSec}s before trying again.`,
      },
      { status: 429 }
    );
  }

  const result = services.pairingManager.verifyAndPair({
    token: parsed.data.token,
    code: parsed.data.code,
    deviceId: parsed.data.deviceId,
    deviceName: parsed.data.deviceName,
    deviceType: parsed.data.deviceType,
    ip: clientIp,
  });

  if (!result.valid) {
    metric('pairing.verified', 1, { outcome: 'invalid', mode: 'lan-host' });
    return NextResponse.json(
      { error: result.reason ?? 'Invalid or expired pairing credentials.' },
      { status: 401 }
    );
  }

  const updatedDevice = services.registry.refreshTrustStatus(parsed.data.deviceId);
  if (updatedDevice && services.io) {
    services.io.emit('device:updated', updatedDevice);
    services.io.emit('devices:list', services.registry.listDevices());
  }

  metric('pairing.verified', 1, { outcome: 'success', mode: 'lan-host' });
  return NextResponse.json({
    ok: true,
    pairedDeviceId: parsed.data.deviceId,
  });
}
