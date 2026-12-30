import { io, type Socket } from 'socket.io-client';
import { generateId } from '@/lib/security/random';
import type { PeerDevice } from '@/types';

export type RealtimeHandler = (payload: any) => void;

export interface RealtimeClient {
  readonly kind: 'socketio' | 'cloud';
  connect(): void;
  disconnect(): void;
  isConnected(): boolean;
  emit(event: string, payload?: unknown, ack?: (resp: any) => void): void;
  on(event: string, handler: RealtimeHandler): void;
  off(event: string, handler: RealtimeHandler): void;
  setRoomId?(roomId: string): void;
}

export function createSocketIoRealtimeClient(): RealtimeClient {
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const socket: Socket = io(origin, {
    path: '/ws/socket.io',
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 800,
    reconnectionDelayMax: 5000,
    timeout: 15000,
  });

  return {
    kind: 'socketio',
    connect() {
      if (!socket.connected) socket.connect();
    },
    disconnect() {
      socket.disconnect();
    },
    isConnected() {
      return socket.connected;
    },
    emit(event, payload, ack) {
      if (ack) socket.emit(event, payload, ack);
      else socket.emit(event, payload);
    },
    on(event, handler) {
      socket.on(event, handler);
    },
    off(event, handler) {
      socket.off(event, handler);
    },
  };
}

export function createCloudRealtimeClient(
  deviceId: string,
  initialRoomId?: string
): RealtimeClient {
  const listeners = new Map<string, Set<RealtimeHandler>>();
  const pendingAcks = new Map<string, (resp: any) => void>();
  let ws: WebSocket | null = null;
  let roomId = initialRoomId || '';
  let connected = false;
  let closedManually = false;
  let useHttpPolling = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelay = 1000;
  let lastRegisterPayload: unknown = null;

  const dispatch = (event: string, payload?: unknown) => {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`Realtime handler error for ${event}:`, err);
      }
    }
  };

  const sendViaHttpSignal = async (
    event: string,
    payload: unknown,
    ack?: (resp: any) => void
  ) => {
    try {
      const res = await fetch('/api/cloud/signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, roomId: roomId || undefined, event, payload }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ack?: unknown; roomId?: string };
        if (data.roomId) roomId = data.roomId;
        ack?.(data.ack);
      } else {
        ack?.({ ok: false, error: `HTTP ${res.status}` });
      }
    } catch (err) {
      ack?.({ ok: false, error: err instanceof Error ? err.message : 'Signal failed' });
    }
  };

  const startHttpPolling = () => {
    if (pollTimer) return;
    useHttpPolling = true;
    if (!connected) {
      connected = true;
      dispatch('connect');
    }

    const pollOnce = async () => {
      if (closedManually) return;
      try {
        const qs = new URLSearchParams({ deviceId });
        if (roomId) qs.set('roomId', roomId);
        const res = await fetch(`/api/cloud/poll?${qs.toString()}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          roomId: string;
          messages: Array<{ event: string; payload: unknown }>;
          devices: PeerDevice[];
        };
        if (data.roomId) roomId = data.roomId;
        if (Array.isArray(data.devices)) {
          dispatch('devices:list', data.devices);
        }
        for (const msg of data.messages ?? []) {
          dispatch(msg.event, msg.payload);
        }
      } catch {
        // ignore transient poll errors
      }
    };

    pollOnce();
    pollTimer = setInterval(pollOnce, 1200);

    // Keep presence fresh in Runtime Cache
    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        if (lastRegisterPayload) {
          sendViaHttpSignal('device:register', lastRegisterPayload);
        }
      }, 20_000);
    }
  };

  const stopHttpPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const connectWebSocket = () => {
    if (closedManually || typeof window === 'undefined') return;
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({ deviceId });
    if (roomId) qs.set('room', roomId);
    const wsUrl = `${scheme}//${window.location.host}/api/ws?${qs.toString()}`;

    let opened = false;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      startHttpPolling();
      return;
    }

    const fallbackTimer = setTimeout(() => {
      if (!opened && !closedManually) {
        try {
          ws?.close();
        } catch {
          // ignore
        }
        startHttpPolling();
      }
    }, 3000);

    ws.onopen = () => {
      opened = true;
      clearTimeout(fallbackTimer);
      useHttpPolling = false;
      stopHttpPolling();
      reconnectDelay = 1000;
      connected = true;
      dispatch('connect');

      if (!heartbeatTimer) {
        heartbeatTimer = setInterval(() => {
          if (lastRegisterPayload && ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'device:register', payload: lastRegisterPayload }));
          }
        }, 20_000);
      }
    };

    ws.onmessage = (ev) => {
      try {
        const frame = JSON.parse(String(ev.data)) as {
          event?: string;
          payload?: unknown;
          ackId?: string;
        };
        if (frame.ackId && pendingAcks.has(frame.ackId)) {
          const cb = pendingAcks.get(frame.ackId)!;
          pendingAcks.delete(frame.ackId);
          cb(frame.payload);
          return;
        }
        if (frame.event) {
          dispatch(frame.event, frame.payload);
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      clearTimeout(fallbackTimer);
      if (!opened) {
        startHttpPolling();
      }
    };

    ws.onclose = () => {
      clearTimeout(fallbackTimer);
      if (closedManually) return;
      if (!opened) {
        startHttpPolling();
        return;
      }
      connected = false;
      dispatch('disconnect');
      reconnectTimer = setTimeout(() => {
        reconnectDelay = Math.min(reconnectDelay * 2, 15_000);
        connectWebSocket();
      }, reconnectDelay);
    };
  };

  return {
    kind: 'cloud',
    connect() {
      closedManually = false;
      connectWebSocket();
    },
    disconnect() {
      closedManually = true;
      connected = false;
      stopHttpPolling();
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      try {
        ws?.close();
      } catch {
        // ignore
      }
    },
    isConnected() {
      return connected;
    },
    setRoomId(nextRoomId: string) {
      roomId = nextRoomId;
    },
    emit(event, payload, ack) {
      if (event === 'device:register') {
        lastRegisterPayload = payload;
      }
      if (event === 'room:join' && typeof (payload as { roomId?: unknown })?.roomId === 'string') {
        roomId = (payload as { roomId: string }).roomId;
      }

      if (!useHttpPolling && ws && ws.readyState === WebSocket.OPEN) {
        const ackId = ack ? generateId() : undefined;
        if (ackId && ack) {
          pendingAcks.set(ackId, ack);
          setTimeout(() => {
            if (pendingAcks.has(ackId)) {
              pendingAcks.delete(ackId);
              ack({ ok: false, error: 'Signaling acknowledgment timed out' });
            }
          }, 10_000);
        }
        ws.send(JSON.stringify({ event, payload, ackId }));
        return;
      }

      void sendViaHttpSignal(event, payload, ack);
    },
    on(event, handler) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(handler);
    },
    off(event, handler) {
      listeners.get(event)?.delete(handler);
    },
  };
}
