import assert from 'node:assert/strict';
import http from 'node:http';
import { io } from 'socket.io-client';
import { LocalShareDatabase } from '../server/db/sqlite';
import { DeviceRegistry } from '../server/discovery/deviceRegistry';
import { NetworkInterfaceManager } from '../server/discovery/networkInterfaces';
import { SlidingWindowRateLimiter } from '../server/middleware/rateLimit';
import { TransferTokenManager } from '../server/security/tokens';
import { TransferManager } from '../server/transfer/transferManager';
import { createPeerTransferHandler } from '../server/transfer/peerTransferHandler';
import { attachSocketServer } from '../server/websocket/socketServer';
import type { ChatMessage } from '../src/types';

async function main() {
  const port = 43222;
  const db = new LocalShareDatabase();
  db.clearChatMessages();

  const networkManager = new NetworkInterfaceManager(db, port);
  const registry = new DeviceRegistry(db, networkManager);
  const tokenManager = new TransferTokenManager();
  const transferManager = new TransferManager(db, registry, tokenManager);
  const rateLimiter = new SlidingWindowRateLimiter();

  let ioServer: ReturnType<typeof attachSocketServer> | null = null;
  const peerHandler = createPeerTransferHandler({
    hostId: 'test-host',
    hostName: 'TestHost',
    port,
    db,
    udpMesh: { getPeer: () => undefined, getPeers: () => [] } as never,
    getIo: () => ioServer,
  });

  const httpServer = http.createServer((req, res) => {
    if (peerHandler(req, res)) return;
    res.statusCode = 404;
    res.end();
  });

  ioServer = attachSocketServer({
    httpServer,
    db,
    registry,
    transferManager,
    rateLimiter,
  });

  await new Promise<void>((resolve) => httpServer.listen(port, '127.0.0.1', resolve));

  const c1 = io(`http://127.0.0.1:${port}`, { path: '/ws/socket.io', transports: ['websocket'] });
  const c2 = io(`http://127.0.0.1:${port}`, { path: '/ws/socket.io', transports: ['websocket'] });

  await Promise.all([
    new Promise<void>((res) => c1.on('connect', () => res())),
    new Promise<void>((res) => c2.on('connect', () => res())),
  ]);

  await new Promise<void>((res) => {
    c1.emit(
      'device:register',
      { deviceId: 'dev-chat-1', deviceName: 'Phone A', deviceType: 'mobile', os: 'Android', browser: 'App' },
      () => res()
    );
  });
  await new Promise<void>((res) => {
    c2.emit(
      'device:register',
      { deviceId: 'dev-chat-2', deviceName: 'PC B', deviceType: 'desktop', os: 'Windows', browser: 'App' },
      () => res()
    );
  });

  // 1. Local room message
  const localMsgPromise = new Promise<ChatMessage>((res) => {
    c2.once('chat:message', (m: ChatMessage) => res(m));
  });
  const localAck = await new Promise<{ ok: boolean; message?: ChatMessage }>((res) => {
    c1.emit('chat:send', { scope: 'local-room', text: 'Hello LAN!' }, (a: { ok: boolean; message?: ChatMessage }) => res(a));
  });
  assert.equal(localAck.ok, true);
  const rxLocal = await localMsgPromise;
  assert.equal(rxLocal.text, 'Hello LAN!');
  assert.equal(rxLocal.conversationId, 'room:local');

  // 2. Direct DM + Read receipt
  const dmPromise = new Promise<ChatMessage>((res) => {
    c2.once('chat:message', (m: ChatMessage) => res(m));
  });
  const dmAck = await new Promise<{ ok: boolean; message?: ChatMessage }>((res) => {
    c1.emit(
      'chat:send',
      { scope: 'direct', recipientId: 'dev-chat-2', text: 'Private ping' },
      (a: { ok: boolean; message?: ChatMessage }) => res(a)
    );
  });
  assert.equal(dmAck.ok, true);
  const rxDm = await dmPromise;
  assert.equal(rxDm.text, 'Private ping');

  const readPromise = new Promise<{ messageIds: string[] }>((res) => {
    c1.once('chat:read', (ev: { messageIds: string[] }) => res(ev));
  });
  c2.emit('chat:read', {
    conversationId: 'dm:dev-chat-2',
    messageIds: [rxDm.id],
    senderId: 'dev-chat-1',
  });
  const rxRead = await readPromise;
  assert.deepEqual(rxRead.messageIds, [rxDm.id]);

  // 3. SQLite persistence via chat:history
  const histAck = await new Promise<{ ok: boolean; messages: ChatMessage[] }>((res) => {
    c2.emit('chat:history', { limit: 50 }, (a: { ok: boolean; messages: ChatMessage[] }) => res(a));
  });
  assert.equal(histAck.ok, true);
  assert.ok(histAck.messages.some((m) => m.id === rxDm.id && m.status === 'read'));

  // 4. Offline peer /api/peer/chat endpoint
  const peerRes = await fetch(`http://127.0.0.1:${port}/api/peer/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      senderId: 'offline-vivo',
      senderName: 'Vivo 1901',
      text: 'Offline peer hello',
    }),
  });
  assert.equal(peerRes.status, 200);

  c1.disconnect();
  c2.disconnect();
  ioServer.close();
  httpServer.close();
  db.clearChatMessages();
  db.close();
  console.log('CHAT E2E TEST PASSED!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
