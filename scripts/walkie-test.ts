import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { io, type Socket } from 'socket.io-client';

const URL = process.env.E2E_URL || 'http://127.0.0.1:3004';

function connect(deviceId: string, deviceName: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = io(URL, {
      path: '/ws/socket.io',
      transports: ['websocket'],
      forceNew: true,
    });
    s.on('connect', () => {
      s.emit(
        'device:register',
        { deviceId, deviceName, deviceType: 'desktop', os: 'Windows', browser: 'Chrome' },
        (ack: { ok: boolean }) => (ack?.ok ? resolve(s) : reject(new Error('Register failed')))
      );
    });
    s.on('connect_error', reject);
  });
}

async function run() {
  console.log(`\nRunning Walkie-Talkie E2E test against ${URL}...\n`);

  const idA = `walkie-a-${crypto.randomUUID()}`;
  const idB = `walkie-b-${crypto.randomUUID()}`;
  const sA = await connect(idA, 'Walkie PC');
  const sB = await connect(idB, 'Walkie Phone');

  await new Promise<void>((resolve, reject) => {
    sA.emit('walkie:join', { channel: 'ch-2' }, (ackA: { ok: boolean }) => {
      if (!ackA?.ok) return reject(new Error('A join failed'));
      sB.emit('walkie:join', { channel: 'ch-2' }, (ackB: { ok: boolean; members: unknown[] }) => {
        if (!ackB?.ok || ackB.members.length < 2) return reject(new Error('B join failed'));
        resolve();
      });
    });
  });
  console.log('✓ Both devices joined CH 2');

  const samplePcm = Buffer.alloc(4096, 42).toString('base64');

  await new Promise<void>((resolve, reject) => {
    let gotSpeaker = false;
    let gotChunk = false;
    let gotStop = false;

    sB.on('walkie:speaker', (p: { channel: string; speaker: { deviceId: string } | null }) => {
      if (p.channel !== 'ch-2') return;
      if (p.speaker && p.speaker.deviceId === idA) gotSpeaker = true;
      if (p.speaker === null && gotChunk) {
        gotStop = true;
        if (gotSpeaker && gotChunk && gotStop) resolve();
      }
    });

    sB.on('walkie:audio-chunk', (p: { fromDeviceId: string; pcmBase64: string }) => {
      if (p.fromDeviceId === idA && p.pcmBase64 === samplePcm) {
        gotChunk = true;
        sA.emit('walkie:ptt-stop', { channel: 'ch-2' });
      }
    });

    sA.emit('walkie:ptt-start', { channel: 'ch-2' }, (ack: { ok: boolean }) => {
      if (!ack?.ok) return reject(new Error('PTT start failed'));
      sA.emit('walkie:audio-chunk', {
        channel: 'ch-2',
        pcmBase64: samplePcm,
        sampleRate: 16000,
      });
    });

    setTimeout(() => reject(new Error('Walkie E2E timed out')), 5000);
  });

  console.log('✓ Walkie-Talkie PTT floor lock, PCM relay, and stop passed');
  sA.disconnect();
  sB.disconnect();
  process.exit(0);
}

run().catch((err) => {
  console.error('Walkie test failed:', err);
  process.exit(1);
});
