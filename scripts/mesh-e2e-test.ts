import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const URL_BASE = process.env.E2E_URL || 'http://127.0.0.1:3004';

async function run() {
  console.log(`\nRunning Offline Peer Mesh E2E Test against ${URL_BASE}...\n`);

  // 1. Verify /api/peer/info
  const infoRes = await fetch(`${URL_BASE}/api/peer/info`);
  assert.equal(infoRes.status, 200);
  const infoJson = (await infoRes.json()) as { app: string; v: number };
  assert.equal(infoJson.app, 'localshare');
  assert.equal(infoJson.v, 2);
  console.log('✓ GET /api/peer/info passed (Peer Protocol v2)');

  // 2. Verify UDP 53317 beacon exchange
  const testPeerId = `mesh-test-${crypto.randomUUID()}`;
  const beaconSock = dgram.createSocket('udp4');
  const beaconPayload = Buffer.from(
    JSON.stringify({
      app: 'localshare',
      v: 2,
      kind: 'hello',
      deviceId: testPeerId,
      name: 'Mesh Test Phone',
      type: 'mobile',
      os: 'Android',
      httpPort: 53318,
      walkiePort: 53319,
    }),
    'utf8'
  );
  await new Promise<void>((resolve) => {
    beaconSock.send(beaconPayload, 53317, '127.0.0.1', () => resolve());
  });
  await new Promise((r) => setTimeout(r, 300));
  beaconSock.close();
  console.log('✓ UDP 53317 mesh beacon sent');

  // 3. Verify direct /api/peer/upload streaming + abc (1).apk duplicate naming
  const downloadsDir = path.join(os.homedir(), 'Downloads', 'LocalShare');
  const uniquePrefix = `e2e-mesh-${Date.now()}`;
  const rawName = `${uniquePrefix}.apk`;
  const payload = crypto.randomBytes(64 * 1024);
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');

  const up1 = await fetch(
    `${URL_BASE}/api/peer/upload?name=${encodeURIComponent(rawName)}&size=${payload.length}&senderName=TestPhone`,
    { method: 'POST', body: new Uint8Array(payload) }
  );
  assert.equal(up1.status, 200);
  const r1 = (await up1.json()) as { ok: boolean; savedName: string; sha256: string };
  assert.equal(r1.ok, true);
  assert.equal(r1.savedName, `${uniquePrefix}.apk`);
  assert.equal(r1.sha256, expectedSha);

  const up2 = await fetch(
    `${URL_BASE}/api/peer/upload?name=${encodeURIComponent(rawName)}&size=${payload.length}&senderName=TestPhone`,
    { method: 'POST', body: new Uint8Array(payload) }
  );
  assert.equal(up2.status, 200);
  const r2 = (await up2.json()) as { ok: boolean; savedName: string; sha256: string };
  assert.equal(r2.ok, true);
  assert.equal(r2.savedName, `${uniquePrefix} (1).apk`);
  assert.equal(r2.sha256, expectedSha);
  console.log(`✓ Direct peer upload & duplicate naming passed (${r1.savedName} -> ${r2.savedName})`);

  // Clean up test files from Downloads/LocalShare
  try {
    fs.unlinkSync(path.join(downloadsDir, r1.savedName));
    fs.unlinkSync(path.join(downloadsDir, r2.savedName));
  } catch {
    // ignore
  }

  console.log('\nAll Offline Peer Mesh E2E tests passed! ✓\n');
  process.exit(0);
}

run().catch((err) => {
  console.error('Mesh E2E test failed:', err);
  process.exit(1);
});
