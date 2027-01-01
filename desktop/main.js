const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } = require('electron');
const { fork } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');

const CLOUD_URL = 'https://local-share-ten.vercel.app';

let mainWindow = null;
let serverProcess = null;
let embeddedServerPort = null;
let embeddedLanUrl = null;
let embeddedBootPromise = null;
let activeMode = 'cloud';
let currentUrl = CLOUD_URL;
let isFallbackInProgress = false;

function getIconPath() {
  const iconName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  return path.join(__dirname, 'assets', iconName);
}

function getBundleDir() {
  const extraBundle = path.join(process.resourcesPath, 'app-bundle');
  if (fs.existsSync(path.join(extraBundle, 'server.cjs'))) {
    return extraBundle;
  }
  const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'app-bundle');
  if (fs.existsSync(path.join(unpacked, 'server.cjs'))) {
    return unpacked;
  }
  return path.join(__dirname, 'app-bundle');
}

function checkCloudOnline(timeoutMs = 3000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = https.get(`${CLOUD_URL}/api/health`, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          done(res.statusCode === 200 && json?.ok === true && json?.app === 'localshare');
        } catch {
          done(false);
        }
      });
    });

    req.on('error', () => done(false));
    req.on('timeout', () => {
      req.destroy();
      done(false);
    });
  });
}

function isPortAvailableOnHost(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', (err) => {
      if (err && (err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL')) {
        resolve(true);
      } else {
        resolve(false);
      }
    });
    srv.listen({ port, host, exclusive: true }, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function findFreePort(startPort = 3456) {
  for (let port = startPort; port < startPort + 100; port++) {
    const [v4Free, v6Free, loopbackFree] = await Promise.all([
      isPortAvailableOnHost(port, '0.0.0.0'),
      isPortAvailableOnHost(port, '::'),
      isPortAvailableOnHost(port, '127.0.0.1'),
    ]);
    if (v4Free && v6Free && loopbackFree) {
      return port;
    }
  }
  throw new Error('Could not find an available TCP port for LocalShare server.');
}

function waitForHealth(port, instanceId, childProc, getStderr, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false;

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const onExit = (code, signal) => {
      const stderr = getStderr().trim();
      finishError(
        new Error(
          `LocalShare server exited unexpectedly (code=${code}, signal=${signal}).${stderr ? `\n\n${stderr}` : ''}`
        )
      );
    };

    childProc.once('exit', onExit);

    const retry = () => {
      if (settled) return;
      if (Date.now() - started > timeoutMs) {
        childProc.removeListener('exit', onExit);
        const stderr = getStderr().trim();
        finishError(
          new Error(
            `Embedded LocalShare server timed out starting on port ${port}.${stderr ? `\n\n${stderr}` : ''}`
          )
        );
        return;
      }
      setTimeout(probe, 250);
    };

    const probe = () => {
      if (settled) return;
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if (settled) return;
          try {
            const json = JSON.parse(body);
            if (
              res.statusCode === 200 &&
              json &&
              json.ok === true &&
              json.app === 'localshare' &&
              json.instanceId === instanceId
            ) {
              settled = true;
              childProc.removeListener('exit', onExit);
              resolve();
              return;
            }
          } catch {
            // keep polling until our instance responds
          }
          retry();
        });
      });
      req.on('error', retry);
      req.setTimeout(1000, () => {
        req.destroy();
        retry();
      });
    };

    probe();
  });
}

function fetchLanUrl(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/network/info`, { timeout: 2500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve(json?.activeLanUrl || `http://127.0.0.1:${port}`);
        } catch {
          resolve(`http://127.0.0.1:${port}`);
        }
      });
    });
    req.on('error', () => resolve(`http://127.0.0.1:${port}`));
    req.on('timeout', () => {
      req.destroy();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function buildSplashDataUrl(subtitle = 'Starting LocalShare…') {
  const isDark = nativeTheme.shouldUseDarkColors;
  const bg = isDark ? '#09090b' : '#f8fafc';
  const fg = isDark ? '#f4f4f5' : '#0f172a';
  const muted = isDark ? '#a1a1aa' : '#64748b';

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>LocalShare</title>
<style>
  html, body {
    margin: 0;
    height: 100%;
    background: ${bg};
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    text-align: center;
  }
  .title { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
  .sub { font-size: 13px; color: ${muted}; }
</style>
</head>
<body>
  <div class="wrap">
    <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">
      <defs>
        <linearGradient id="ls-grad" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#2563EB"/>
          <stop offset="100%" stop-color="#0EA5E9"/>
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#ls-grad)"/>
      <circle cx="32" cy="32" r="20" stroke="white" stroke-opacity="0.25" stroke-width="2.5"/>
      <circle cx="32" cy="32" r="12" stroke="white" stroke-opacity="0.55" stroke-width="2.5"/>
      <path d="M32 22V42M32 22L25 29M32 22L39 29" stroke="white" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <div class="title">LocalShare</div>
    <div class="sub">${subtitle}</div>
  </div>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function ensureEmbeddedServerRunning() {
  if (serverProcess && embeddedServerPort) {
    return {
      port: embeddedServerPort,
      localUrl: `http://127.0.0.1:${embeddedServerPort}`,
      lanUrl: embeddedLanUrl || `http://127.0.0.1:${embeddedServerPort}`,
    };
  }
  if (embeddedBootPromise) {
    return embeddedBootPromise;
  }

  embeddedBootPromise = (async () => {
    const port = await findFreePort(3456);
    const bundleDir = getBundleDir();
    const serverScript = path.join(bundleDir, 'server.cjs');
    const instanceId = crypto.randomUUID();
    const dataDir = app.getPath('userData');

    let stderrBuffer = '';
    const appendStderr = (text) => {
      stderrBuffer = (stderrBuffer + text).slice(-6000);
    };

    const proc = fork(serverScript, ['--prod'], {
      cwd: bundleDir,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        ELECTRON_RUN_AS_NODE: '1',
        LOCALSHARE_INSTANCE_ID: instanceId,
        LOCALSHARE_DATA_DIR: dataDir,
      },
      stdio: 'pipe',
    });

    serverProcess = proc;
    proc.stdout?.on('data', (d) => process.stdout.write(`[server] ${d}`));
    proc.stderr?.on('data', (d) => {
      const str = d.toString();
      appendStderr(str);
      process.stderr.write(`[server] ${str}`);
    });
    proc.once('exit', () => {
      if (serverProcess === proc) {
        serverProcess = null;
        embeddedServerPort = null;
        embeddedLanUrl = null;
      }
    });

    await waitForHealth(port, instanceId, proc, () => stderrBuffer);
    const lanUrl = await fetchLanUrl(port);
    embeddedServerPort = port;
    embeddedLanUrl = lanUrl;

    return {
      port,
      localUrl: `http://127.0.0.1:${port}`,
      lanUrl,
    };
  })();

  try {
    return await embeddedBootPromise;
  } finally {
    embeddedBootPromise = null;
  }
}

function stopEmbeddedServer() {
  if (!serverProcess) return;
  try {
    serverProcess.kill();
  } catch {
    // ignore
  }
  serverProcess = null;
  embeddedServerPort = null;
  embeddedLanUrl = null;
}

async function createWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 420,
    minHeight: 620,
    title: 'LocalShare',
    icon: getIconPath(),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#09090b' : '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const allowedLocal =
      embeddedServerPort && url.startsWith(`http://127.0.0.1:${embeddedServerPort}`);
    if (url.startsWith(CLOUD_URL) || allowedLocal) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-fail-load', async (_event, errorCode, _desc, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || isFallbackInProgress) return;
    if (activeMode === 'cloud' && mainWindow && !mainWindow.isDestroyed()) {
      isFallbackInProgress = true;
      try {
        await mainWindow.loadURL(
          buildSplashDataUrl('Internet unavailable · Switching to Local LAN Host…')
        );
        const info = await ensureEmbeddedServerRunning();
        activeMode = 'local';
        currentUrl = info.localUrl;
        if (mainWindow && !mainWindow.isDestroyed()) {
          await mainWindow.loadURL(info.localUrl);
        }
      } catch (err) {
        console.error('Fallback to local server failed:', err);
      } finally {
        isFallbackInProgress = false;
      }
    }
  });

  await mainWindow.loadURL(buildSplashDataUrl('Checking Cloud & LAN availability…'));

  const online = await checkCloudOnline(3000);
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (online) {
    activeMode = 'cloud';
    currentUrl = CLOUD_URL;
    await mainWindow.loadURL(CLOUD_URL);
  } else {
    await mainWindow.loadURL(
      buildSplashDataUrl('No internet detected · Starting Local LAN Host…')
    );
    const info = await ensureEmbeddedServerRunning();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    activeMode = 'local';
    currentUrl = info.localUrl;
    await mainWindow.loadURL(info.localUrl);
  }
}

ipcMain.handle('localshare:get-server-state', async () => {
  const online = await checkCloudOnline(2000);
  return {
    activeMode,
    currentUrl,
    cloudUrl: CLOUD_URL,
    localUrl: embeddedServerPort ? `http://127.0.0.1:${embeddedServerPort}` : null,
    lanUrl: embeddedLanUrl,
    online,
  };
});

ipcMain.handle('localshare:switch-server', async (_event, opts) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: 'Window unavailable' };
  }

  const mode = opts?.mode;
  if (mode === 'cloud') {
    const online = await checkCloudOnline(3500);
    if (!online) {
      return {
        ok: false,
        error: 'No internet connection. Staying in Local LAN mode.',
      };
    }
    activeMode = 'cloud';
    currentUrl = CLOUD_URL;
    await mainWindow.loadURL(CLOUD_URL);
    return { ok: true, mode: 'cloud', url: CLOUD_URL };
  }

  if (mode === 'local') {
    if (!embeddedServerPort) {
      await mainWindow.loadURL(buildSplashDataUrl('Starting embedded Local LAN Host…'));
    }
    const info = await ensureEmbeddedServerRunning();
    activeMode = 'local';
    currentUrl = info.localUrl;
    await mainWindow.loadURL(info.localUrl);
    return { ok: true, mode: 'local', url: info.localUrl, lanUrl: info.lanUrl };
  }

  if (mode === 'custom') {
    const raw = String(opts?.customUrl || '').trim();
    if (!raw) return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
    const normalized = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
    let parsed;
    try {
      parsed = new URL(normalized);
    } catch {
      return { ok: false, error: 'Invalid URL format.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// and https:// URLs are supported.' };
    }
    activeMode = 'custom';
    currentUrl = parsed.toString();
    await mainWindow.loadURL(currentUrl);
    return { ok: true, mode: 'custom', url: currentUrl };
  }

  return { ok: false, error: 'Unknown server mode.' };
});

ipcMain.handle('localshare:open-file', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return false;
  const err = await shell.openPath(filePath);
  return err === '';
});

ipcMain.handle('localshare:show-in-folder', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return false;
  shell.showItemInFolder(filePath);
  return true;
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady()
    .then(createWindow)
    .catch((err) => {
      console.error('Failed to launch LocalShare Desktop:', err);
      stopEmbeddedServer();
      dialog.showErrorBox(
        'LocalShare Failed to Start',
        err instanceof Error ? err.message : String(err)
      );
      app.quit();
    });
}

app.on('before-quit', () => {
  stopEmbeddedServer();
});

app.on('window-all-closed', () => {
  stopEmbeddedServer();
  app.quit();
});
