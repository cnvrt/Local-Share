import { NextRequest, NextResponse } from 'next/server';
import { getLanServicesOrNull } from '@/lib/server/runtimeServices';
import { interfaceSelectSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function PATCH(req: NextRequest) {
  const services = getLanServicesOrNull();
  if (!services) {
    return NextResponse.json(
      { error: 'Network interface selection is only available in Local LAN Host Mode.' },
      { status: 400 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = interfaceSelectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid IPv4 interface address' },
      { status: 400 }
    );
  }

  const ok = services.networkManager.setPreferredIp(parsed.data.address);
  if (!ok) {
    return NextResponse.json(
      { error: 'Requested interface address was not found on this host.' },
      { status: 404 }
    );
  }

  return NextResponse.json({
    ok: true,
    activeLanIp: services.networkManager.getActiveLanIp(),
    activeLanUrl: services.networkManager.getActiveLanUrl(),
    interfaces: services.networkManager.listInterfaces(),
  });
}
