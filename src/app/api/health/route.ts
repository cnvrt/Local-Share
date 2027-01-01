import { NextResponse } from 'next/server';
import { getLanServicesOrNull } from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';

export async function GET() {
  const services = getLanServicesOrNull();
  if (!services) {
    return NextResponse.json({
      ok: true,
      app: 'localshare',
      instanceId: process.env.LOCALSHARE_INSTANCE_ID || null,
      mode: 'vercel-cloud',
      version: '1.0.0',
      uptimeMs: Math.round(process.uptime() * 1000),
      connectedDevices: 0,
    });
  }

  return NextResponse.json({
    ok: true,
    app: 'localshare',
    instanceId: process.env.LOCALSHARE_INSTANCE_ID || null,
    mode: 'lan-host',
    version: '1.0.0',
    uptimeMs: Date.now() - services.startedAt,
    connectedDevices: services.registry.listDevices().length,
  });
}
