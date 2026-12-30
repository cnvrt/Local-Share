import { io, type Socket } from 'socket.io-client';

let sharedSocket: Socket | null = null;

export function getSocketClient(): Socket {
  if (!sharedSocket) {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    sharedSocket = io(origin, {
      path: '/ws/socket.io',
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5000,
      timeout: 15000,
    });
  }
  return sharedSocket;
}

export function disconnectSocketClient(): void {
  if (sharedSocket) {
    sharedSocket.disconnect();
    sharedSocket = null;
  }
}
