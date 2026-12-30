import { NextRequest, NextResponse } from 'next/server';
import { getLanServicesOrNull } from '@/lib/server/runtimeServices';
import { historyQuerySchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const services = getLanServicesOrNull();
  if (!services) {
    return NextResponse.json({
      records: [],
      storage: 'browser-local',
    });
  }

  const sp = req.nextUrl.searchParams;
  const parsed = historyQuerySchema.safeParse({
    direction: sp.get('direction') ?? 'all',
    status: sp.get('status') ?? 'all',
    search: sp.get('search') ?? '',
    limit: sp.get('limit') ?? '100',
  });

  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid history query' }, { status: 400 });
  }

  const records = services.db.getTransferHistory(parsed.data);
  return NextResponse.json({ records });
}

export async function DELETE() {
  const services = getLanServicesOrNull();
  if (!services) {
    return NextResponse.json({ ok: true });
  }
  services.db.clearTransferHistory();
  return NextResponse.json({ ok: true });
}
