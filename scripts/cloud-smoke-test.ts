import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const CLOUD_URL = process.env.CLOUD_E2E_URL || 'http://127.0.0.1:3005';

async function run() {
  console.log(`\nRunning LocalShare Vercel-Cloud Mode Smoke Test against ${CLOUD_URL}...\n`);

  const healthRes = await fetch(`${CLOUD_URL}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { ok: boolean; mode: string };
  assert.equal(health.ok, true);
  assert.equal(health.mode, 'vercel-cloud');
  console.log('✓ GET /api/health returned mode: vercel-cloud');

  const netRes = await fetch(`${CLOUD_URL}/api/network/info`);
  assert.equal(netRes.status, 200);
  const netInfo = (await netRes.json()) as { mode: string; roomId: string };
  assert.equal(netInfo.mode, 'vercel-cloud');
  assert.ok(netInfo.roomId.startsWith('net-'));
  console.log(`✓ GET /api/network/info returned roomId: ${netInfo.roomId}`);

  // Pairing create + verify
  const createRes = await fetch(`${CLOUD_URL}/api/pairing/create`, { method: 'POST' });
  assert.equal(createRes.status, 200);
  const pair = (await createRes.json()) as {
    token: string;
    code: string;
    roomId: string;
    qrDataUrl: string;
  };
  assert.ok(pair.qrDataUrl.startsWith('data:image/png;base64,'));
  assert.ok(pair.roomId);

  const devA = `cloud-a-${crypto.randomUUID()}`;
  const devB = `cloud-b-${crypto.randomUUID()}`;

  const verifyRes = await fetch(`${CLOUD_URL}/api/pairing/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: pair.code,
      deviceId: devB,
      deviceName: 'Cloud Phone',
      deviceType: 'mobile',
    }),
  });
  assert.equal(verifyRes.status, 200);
  const verifyJson = (await verifyRes.json()) as { ok: boolean; roomId: string };
  assert.equal(verifyJson.ok, true);
  assert.equal(verifyJson.roomId, pair.roomId);
  console.log('✓ QR/Code pairing create & verify passed in vercel-cloud mode');

  // Cloud signaling + poll discovery between two peers
  await fetch(`${CLOUD_URL}/api/cloud/signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: devA,
      roomId: pair.roomId,
      event: 'device:register',
      payload: {
        deviceId: devA,
        deviceName: 'Cloud PC',
        deviceType: 'desktop',
        os: 'Windows',
        browser: 'Chrome',
      },
    }),
  });

  await fetch(`${CLOUD_URL}/api/cloud/signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: devB,
      roomId: pair.roomId,
      event: 'device:register',
      payload: {
        deviceId: devB,
        deviceName: 'Cloud Phone',
        deviceType: 'mobile',
        os: 'Android',
        browser: 'Chrome',
      },
    }),
  });

  const pollRes = await fetch(
    `${CLOUD_URL}/api/cloud/poll?deviceId=${encodeURIComponent(devA)}&roomId=${encodeURIComponent(pair.roomId)}`
  );
  assert.equal(pollRes.status, 200);
  const pollJson = (await pollRes.json()) as {
    devices: Array<{ id: string }>;
    messages: Array<{ event: string }>;
  };
  assert.ok(pollJson.devices.some((d) => d.id === devA));
  assert.ok(pollJson.devices.some((d) => d.id === devB));
  console.log('✓ Cloud signaling discovery & mailbox polling passed');

  const histRes = await fetch(`${CLOUD_URL}/api/history`);
  assert.equal(histRes.status, 200);
  console.log('✓ GET /api/history returned 200 in vercel-cloud mode');

  console.log('\nAll Vercel-Cloud Mode smoke tests passed! ✓\n');
  process.exit(0);
}

run().catch((err) => {
  console.error('Cloud Smoke Test Failed:', err);
  process.exit(1);
});
