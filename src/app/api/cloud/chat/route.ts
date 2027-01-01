import { NextRequest, NextResponse } from 'next/server';
import {
  getGlobalChatMessages,
  normalizeGlobalRoomCode,
  registerGlobalChatMember,
} from '@/lib/cloud/cloudSignalingStore';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const roomCode = normalizeGlobalRoomCode(req.nextUrl.searchParams.get('roomCode'));
  const deviceId = req.nextUrl.searchParams.get('deviceId');
  const since = Number(req.nextUrl.searchParams.get('since') || '0');

  const [{ memberCount }, allMessages] = await Promise.all([
    registerGlobalChatMember(roomCode, deviceId),
    getGlobalChatMessages(roomCode),
  ]);

  const messages = Number.isFinite(since) && since > 0
    ? allMessages.filter((m) => m.createdAt > since)
    : allMessages;

  return NextResponse.json({
    roomCode,
    memberCount,
    messages,
  });
}
