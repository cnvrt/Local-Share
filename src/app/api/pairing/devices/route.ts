import { NextRequest, NextResponse } from 'next/server';
import { getLanServicesOrNull } from '@/lib/server/runtimeServices';
import { pairingRevokeSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET() {
  const services = getLanServicesOrNull();
  if (!services) {
    return NextResponse.json({
      devices: [],
      storage: 'browser-local',
    });
  }

  return NextResponse.json({
    devices: services.db.getPairedDevices(),
  });
}

export async function DELETE(req: NextRequest) {
  const services = getLanServicesOrNull();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = pairingRevokeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid deviceId' }, { status: 400 });
  }

  if (!services) {
    return NextResponse.json({ ok: true, removed: true });
  }

  const removed = services.db.revokePairedDevice(parsed.data.deviceId);
  const updatedDevice = services.registry.refreshTrustStatus(parsed.data.deviceId);
  if (updatedDevice && services.io) {
    services.io.emit('device:updated', updatedDevice);
    services.io.emit('devices:list', services.registry.listDevices());
  }

  return NextResponse.json({ ok: true, removed });
}
