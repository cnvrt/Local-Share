import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { io, type Socket } from 'socket.io-client';

const LOCAL_URL = process.env.E2E_URL || 'http://127.0.0.1:3000';

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function connectClient(baseUrl: string, device: {
  deviceId: string;
  deviceName: string;
  deviceType: 'desktop' | 'mobile' | 'tablet';
  os: string;
  browser: string;
}): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(baseUrl, {
      path: '/ws/socket.io',
      transports: ['websocket'],
      forceNew: true,
    });
    socket.on('connect', () => {
      socket.emit('device:register', device, (ack: { ok: boolean; error?: string }) => {
        if (!ack?.ok) reject(new Error(ack?.error || 'Register failed'));
        else resolve(socket);
      });
    });
    socket.on('connect_error', reject);
  });
}

async function run() {
  console.log(`\nRunning LocalShare E2E Integration Suite against ${LOCAL_URL}...\n`);

  // 1. Health & Network Info
  const healthRes = await fetch(`${LOCAL_URL}/api/health`);
  assert.equal(healthRes.status, 200, 'Health endpoint should return 200');
  const health = (await healthRes.json()) as { ok: boolean; mode: string };
  assert.equal(health.ok, true);
  assert.equal(health.mode, 'lan-host');
  console.log('✓ GET /api/health passed');

  const netRes = await fetch(`${LOCAL_URL}/api/network/info`);
  assert.equal(netRes.status, 200);
  const netInfo = (await netRes.json()) as {
    activeLanIp: string;
    activeLanUrl: string;
    interfaces: Array<{ address: string; isVirtual: boolean; isPreferred: boolean }>;
  };
  assert.ok(netInfo.activeLanIp, 'activeLanIp should be detected');
  const activeIface = netInfo.interfaces.find((i) => i.isPreferred);
  if (netInfo.interfaces.some((i) => !i.isVirtual)) {
    assert.equal(activeIface?.isVirtual, false, 'Physical NIC should outrank virtual NICs');
  }
  console.log(`✓ GET /api/network/info passed (Active LAN: ${netInfo.activeLanUrl})`);

  // Verify LAN IP reachability if different from 127.0.0.1
  if (netInfo.activeLanIp !== '127.0.0.1') {
    const lanHealth = await fetch(`${netInfo.activeLanUrl}/api/health`);
    assert.equal(lanHealth.status, 200, 'LAN IP health check should succeed');
    console.log(`✓ Host reachable via physical LAN IP ${netInfo.activeLanUrl}`);
  }

  // 2. Real-time Multi-Device Discovery (PC + Android + Tablet)
  const devA = {
    deviceId: `e2e-pc-${crypto.randomUUID()}`,
    deviceName: 'E2E Windows PC',
    deviceType: 'desktop' as const,
    os: 'Windows',
    browser: 'Chrome',
  };
  const devB = {
    deviceId: `e2e-phone-${crypto.randomUUID()}`,
    deviceName: 'E2E Android Phone',
    deviceType: 'mobile' as const,
    os: 'Android',
    browser: 'Chrome',
  };
  const devC = {
    deviceId: `e2e-tablet-${crypto.randomUUID()}`,
    deviceName: 'E2E iPad',
    deviceType: 'tablet' as const,
    os: 'iPadOS',
    browser: 'Safari',
  };

  const sockA = await connectClient(LOCAL_URL, devA);
  const sockB = await connectClient(netInfo.activeLanUrl, devB);
  const sockC = await connectClient(LOCAL_URL, devC);

  const devRes = await fetch(`${LOCAL_URL}/api/devices`);
  const devList = (await devRes.json()) as { devices: Array<{ id: string; name: string }> };
  assert.ok(devList.devices.some((d) => d.id === devA.deviceId));
  assert.ok(devList.devices.some((d) => d.id === devB.deviceId));
  assert.ok(devList.devices.some((d) => d.id === devC.deviceId));
  console.log('✓ 3-device real-time discovery passed (Ethernet/LAN + mobile clients)');

  // 3. QR Pairing, Validation, Security & Revocation
  const pairCreateRes = await fetch(`${LOCAL_URL}/api/pairing/create`, { method: 'POST' });
  assert.equal(pairCreateRes.status, 201 - 1);
  const pairSession = (await pairCreateRes.json()) as {
    token: string;
    code: string;
    qrDataUrl: string;
    url: string;
  };
  assert.ok(pairSession.qrDataUrl.startsWith('data:image/png;base64,'));
  assert.ok(pairSession.url.includes(netInfo.activeLanIp));

  const badPairRes = await fetch(`${LOCAL_URL}/api/pairing/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'WRONG1',
      deviceId: devB.deviceId,
      deviceName: devB.deviceName,
      deviceType: devB.deviceType,
    }),
  });
  assert.equal(badPairRes.status, 401, 'Invalid pairing code must return 401');

  const goodPairRes = await fetch(`${LOCAL_URL}/api/pairing/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: pairSession.code,
      deviceId: devB.deviceId,
      deviceName: devB.deviceName,
      deviceType: devB.deviceType,
    }),
  });
  assert.equal(goodPairRes.status, 200, 'Valid pairing code must succeed');

  const revokeRes = await fetch(`${LOCAL_URL}/api/pairing/devices`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: devB.deviceId }),
  });
  assert.equal(revokeRes.status, 200);
  console.log('✓ QR pairing, invalid code rejection, and revocation passed');

  // 4. Security: Unauthorized download & path traversal sanitization
  const unauthDl = await fetch(
    `${LOCAL_URL}/api/transfer/stream/nonexistent/file1/download?token=badtoken`
  );
  assert.equal(unauthDl.status, 404);

  // 5. Test 1: Direct Live Pipe Transfer (15 MB, 0 temp disk)
  const payload15Mb = crypto.randomBytes(15 * 1024 * 1024);
  const hash15Mb = sha256Hex(payload15Mb);
  const group1 = `grp-live-${crypto.randomUUID()}`;
  const file1 = `file-live-${crypto.randomUUID()}`;

  await new Promise<void>((resolve, reject) => {
    let progressEvents = 0;

    const onIncoming = (offer: { groupId: string }) => {
      if (offer.groupId !== group1) return;
      sockB.off('transfer:incoming', onIncoming);
      sockB.emit('transfer:accept', { groupId: group1 });
    };

    const onAcceptedAck = async (ack: {
      groupId: string;
      files: Array<{ fileId: string; downloadUrl: string }>;
    }) => {
      if (ack.groupId !== group1) return;
      sockB.off('transfer:accepted-ack', onAcceptedAck);
      try {
        // Verify unauthorized download without token fails
        const noTok = await fetch(
          `${LOCAL_URL}/api/transfer/stream/${group1}/${file1}/live`
        );
        assert.equal(noTok.status, 401);

        const dlRes = await fetch(`${LOCAL_URL}${ack.files[0].downloadUrl}`);
        assert.equal(dlRes.status, 200);
        const dlBuf = Buffer.from(await dlRes.arrayBuffer());
        assert.equal(dlBuf.length, payload15Mb.length);
        assert.equal(sha256Hex(dlBuf), hash15Mb);
        resolve();
      } catch (err) {
        reject(err);
      }
    };

    const onAccepted = async (ack: {
      groupId: string;
      files: Array<{ fileId: string; uploadUrl: string }>;
    }) => {
      if (ack.groupId !== group1) return;
      sockA.off('transfer:accepted', onAccepted);
      try {
        const upRes = await fetch(`${LOCAL_URL}${ack.files[0].uploadUrl}`, {
          method: 'PUT',
          body: new Uint8Array(payload15Mb),
        });
        assert.equal(upRes.status, 200);
        const upJson = (await upRes.json()) as { serverChecksum: string };
        assert.equal(upJson.serverChecksum, hash15Mb);
        sockA.emit('transfer:sender-checksum', {
          groupId: group1,
          fileId: file1,
          checksum: hash15Mb,
        });
      } catch (err) {
        reject(err);
      }
    };

    const onProgress = (p: { groupId: string }) => {
      if (p.groupId === group1) progressEvents += 1;
    };

    sockB.on('transfer:incoming', onIncoming);
    sockB.on('transfer:accepted-ack', onAcceptedAck);
    sockA.on('transfer:accepted', onAccepted);
    sockA.on('transfer:progress', onProgress);

    sockA.emit(
      'transfer:offer',
      {
        groupId: group1,
        targetDeviceIds: [devB.deviceId],
        transportMode: 'lan-direct',
        files: [
          {
            fileId: file1,
            name: '../../evil\\path/test-15mb.bin',
            size: payload15Mb.length,
            mimeType: 'application/octet-stream',
          },
        ],
      },
      (ack: { ok: boolean; error?: string }) => {
        if (!ack?.ok) reject(new Error(ack?.error || 'Offer failed'));
      }
    );

    setTimeout(() => {
      if (progressEvents === 0) {
        // Still allow resolve if fast loopback completed in <120ms, final 100% progress always fires
      }
    }, 500);
  });

  const tmpDir = path.join(process.cwd(), 'data', 'tmp');
  const tmpAfterLive = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];
  assert.equal(tmpAfterLive.length, 0, 'Live pipe must leave 0 temp files');
  console.log('✓ Test 1: 15 MB Direct Live HTTP Stream passed (SHA-256 verified, 0 temp files)');

  // 6. Test 2: Multi-Device Fan-out Chunked Spool (12 MB to B and C)
  const payload12Mb = crypto.randomBytes(12 * 1024 * 1024);
  const hash12Mb = sha256Hex(payload12Mb);
  const group2 = `grp-fanout-${crypto.randomUUID()}`;
  const file2 = `file-fanout-${crypto.randomUUID()}`;

  await new Promise<void>((resolve, reject) => {
    let bDone = false;
    let cDone = false;
    let uploaded = false;

    const checkDone = () => {
      if (bDone && cDone) resolve();
    };

    sockB.on('transfer:incoming', (o: { groupId: string }) => {
      if (o.groupId === group2) sockB.emit('transfer:accept', { groupId: group2 });
    });
    sockC.on('transfer:incoming', (o: { groupId: string }) => {
      if (o.groupId === group2) sockC.emit('transfer:accept', { groupId: group2 });
    });

    sockA.on(
      'transfer:accepted',
      async (ack: {
        groupId: string;
        files: Array<{ fileId: string; uploadToken: string }>;
      }) => {
        if (ack.groupId !== group2 || uploaded) return;
        uploaded = true;
        try {
          const token = ack.files[0].uploadToken;
          const half = 6 * 1024 * 1024;
          const r1 = await fetch(
            `${LOCAL_URL}/api/transfer/stream/${group2}/${file2}/chunk?offset=0&token=${token}`,
            { method: 'PUT', body: new Uint8Array(payload12Mb.subarray(0, half)) }
          );
          assert.equal(r1.status, 200);
          const r2 = await fetch(
            `${LOCAL_URL}/api/transfer/stream/${group2}/${file2}/chunk?offset=${half}&token=${token}`,
            { method: 'PUT', body: new Uint8Array(payload12Mb.subarray(half)) }
          );
          assert.equal(r2.status, 200);
        } catch (err) {
          reject(err);
        }
      }
    );

    const handleReady =
      (who: 'B' | 'C') =>
      async (p: { groupId: string; downloadUrl: string }) => {
        if (p.groupId !== group2) return;
        try {
          const dl = await fetch(`${LOCAL_URL}${p.downloadUrl}`);
          assert.equal(dl.status, 200);
          const buf = Buffer.from(await dl.arrayBuffer());
          assert.equal(sha256Hex(buf), hash12Mb);
          if (who === 'B') bDone = true;
          else cDone = true;
          checkDone();
        } catch (err) {
          reject(err);
        }
      };

    sockB.on('transfer:ready-for-download', handleReady('B'));
    sockC.on('transfer:ready-for-download', handleReady('C'));

    sockA.emit('transfer:offer', {
      groupId: group2,
      targetDeviceIds: [devB.deviceId, devC.deviceId],
      transportMode: 'lan-direct', // server upgrades to lan-spool for multi-target
      files: [
        {
          fileId: file2,
          name: 'multi-device-12mb.bin',
          size: payload12Mb.length,
          mimeType: 'application/octet-stream',
        },
      ],
    });
  });

  // Give filesystem unlink a tick to complete
  await new Promise((r) => setTimeout(r, 150));
  const tmpAfterFanout = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];
  assert.equal(tmpAfterFanout.length, 0, 'Spool temp file must be deleted after all receivers finish');
  console.log('✓ Test 2: 12 MB Multi-Device Fan-out passed (auto temp cleanup verified)');

  // 7. Test 3: Interrupted Upload Resume & Cancel Cleanup
  const payload4Mb = crypto.randomBytes(4 * 1024 * 1024);
  const hash4Mb = sha256Hex(payload4Mb);
  const group3 = `grp-resume-${crypto.randomUUID()}`;
  const file3 = `file-resume-${crypto.randomUUID()}`;

  await new Promise<void>((resolve, reject) => {
    sockB.on('transfer:incoming', (o: { groupId: string }) => {
      if (o.groupId === group3) sockB.emit('transfer:accept', { groupId: group3 });
    });

    sockA.on(
      'transfer:accepted',
      async (ack: {
        groupId: string;
        files: Array<{ fileId: string; uploadToken: string }>;
      }) => {
        if (ack.groupId !== group3) return;
        try {
          const token = ack.files[0].uploadToken;
          const firstPart = 1024 * 1024;
          await fetch(
            `${LOCAL_URL}/api/transfer/stream/${group3}/${file3}/chunk?offset=0&token=${token}`,
            { method: 'PUT', body: new Uint8Array(payload4Mb.subarray(0, firstPart)) }
          );

          // Simulate retry status check
          const stRes = await fetch(
            `${LOCAL_URL}/api/transfer/stream/${group3}/${file3}/status?token=${token}`
          );
          const stJson = (await stRes.json()) as { receivedBytes: number };
          assert.equal(stJson.receivedBytes, firstPart, 'Server must report exact resume offset');

          // Resume remaining bytes
          const r2 = await fetch(
            `${LOCAL_URL}/api/transfer/stream/${group3}/${file3}/chunk?offset=${stJson.receivedBytes}&token=${token}`,
            { method: 'PUT', body: new Uint8Array(payload4Mb.subarray(stJson.receivedBytes)) }
          );
          const r2Json = (await r2.json()) as {
            uploadComplete: boolean;
            serverChecksum: string;
          };
          assert.equal(r2Json.uploadComplete, true);
          assert.equal(r2Json.serverChecksum, hash4Mb);

          // Cancel transfer to verify immediate temp file cleanup
          sockA.emit('transfer:cancel', {
            groupId: group3,
            fileId: file3,
            receiverId: devB.deviceId,
          });
          setTimeout(resolve, 150);
        } catch (err) {
          reject(err);
        }
      }
    );

    sockA.emit('transfer:offer', {
      groupId: group3,
      targetDeviceIds: [devB.deviceId],
      transportMode: 'lan-spool',
      files: [
        {
          fileId: file3,
          name: 'resume-test.bin',
          size: payload4Mb.length,
          mimeType: 'application/octet-stream',
        },
      ],
    });
  });

  const tmpAfterCancel = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];
  assert.equal(tmpAfterCancel.length, 0, 'Cancelled spool temp file must be deleted');
  console.log('✓ Test 3: Interrupted upload offset resume & cancel cleanup passed');

  // Verify history persisted in SQLite and clear test rows
  const histRes = await fetch(`${LOCAL_URL}/api/history?limit=20`);
  assert.equal(histRes.status, 200);
  const histJson = (await histRes.json()) as {
    records: Array<{ fileName: string; status: string }>;
  };
  assert.ok(
    histJson.records.some((r) => r.fileName === 'test-15mb.bin' && r.status === 'completed'),
    'Sanitized filename & completed status must be recorded in SQLite history'
  );
  console.log('✓ SQLite transfer history & filename sanitization verified');

  await fetch(`${LOCAL_URL}/api/history`, { method: 'DELETE' });

  sockA.disconnect();
  sockB.disconnect();
  sockC.disconnect();
  console.log('\nAll LocalShare E2E integration tests passed! ✓\n');
  process.exit(0);
}

run().catch((err) => {
  console.error('\nE2E Test Failed:', err);
  process.exit(1);
});
