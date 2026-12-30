import { metric, upgradeWebSocket, type WebSocketData } from '@vercel/functions';
import {
  drainMailbox,
  handleCloudEvent,
  listRoomPeers,
  registerCloudSocket,
  removeRoomPeer,
  unregisterCloudSocket,
} from '@/lib/cloud/cloudSignalingStore';
import {
  computePublicRoomId,
  extractRequestClientIp,
} from '@/lib/server/runtimeServices';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const clientIp = extractRequestClientIp(req);
  const initialRoom = url.searchParams.get('room') || computePublicRoomId(clientIp);
  let activeDeviceId: string | null = url.searchParams.get('deviceId');
  let activeRoomId = initialRoom;

  try {
    return await upgradeWebSocket((ws) => {
      metric('cloud.ws.connected', 1, { outcome: 'connected' });

      if (activeDeviceId) {
        registerCloudSocket(activeDeviceId, ws, activeRoomId);
      }

      const mailboxTimer = setInterval(async () => {
        if (!activeDeviceId || ws.readyState !== 1) return;
        try {
          const msgs = await drainMailbox(activeDeviceId);
          for (const m of msgs) {
            ws.send(JSON.stringify({ event: m.event, payload: m.payload }));
          }
        } catch {
          // ignore transient poll errors
        }
      }, 1000);

      ws.on('message', async (raw: WebSocketData) => {
        try {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8');
          const frame = JSON.parse(text) as {
            event?: string;
            payload?: unknown;
            ackId?: string;
          };
          if (!frame.event) return;

          if (
            frame.event === 'device:register' &&
            typeof (frame.payload as { deviceId?: unknown })?.deviceId === 'string'
          ) {
            activeDeviceId = (frame.payload as { deviceId: string }).deviceId;
            registerCloudSocket(activeDeviceId, ws, activeRoomId);
          }

          if (!activeDeviceId) return;

          const result = await handleCloudEvent({
            deviceId: activeDeviceId,
            roomId: activeRoomId,
            event: frame.event,
            payload: frame.payload,
            clientIp,
          });

          if (result.newRoomId) {
            activeRoomId = result.newRoomId;
            registerCloudSocket(activeDeviceId, ws, activeRoomId);
          }

          if (frame.ackId && result.ack !== undefined && ws.readyState === 1) {
            ws.send(JSON.stringify({ ackId: frame.ackId, payload: result.ack }));
          }
        } catch (err) {
          console.error('Cloud WS message error:', err);
        }
      });

      ws.on('close', async () => {
        clearInterval(mailboxTimer);
        if (activeDeviceId) {
          unregisterCloudSocket(activeDeviceId, ws);
          await removeRoomPeer(activeRoomId, activeDeviceId);
          await listRoomPeers(activeRoomId);
        }
      });
    });
  } catch {
    return new Response(
      JSON.stringify({
        error: 'WebSocket upgrade requires a WebSocket-capable runtime; use /api/cloud/poll.',
      }),
      { status: 426, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
