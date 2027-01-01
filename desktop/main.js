const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } = require('electron');
const { fork } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

let mainWindow = null;
let serverProcess = null;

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

function buildSplashDataUrl() {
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
    <div class="sub">Starting offline LAN &amp; Walkie-Talkie engine...</div>
  </div>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function startEmbeddedServer() {
  const port = await findFreePort(3456);
  const bundleDir = getBundleDir();
  const serverScript = path.join(bundleDir, 'server.cjs');
  const instanceId = crypto.randomUUID();
  const dataDir = app.getPath('userData');

  let stderrBuffer = '';
  const appendStderr = (text) => {
    stderrBuffer = (stderrBuffer + text).slice(-6000);
  };

  serverProcess = fork(serverScript, ['--prod'], {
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

  serverProcess.stdout?.on('data', (d) => process.stdout.write(`[server] ${d}`));
  serverProcess.stderr?.on('data', (d) => {
    const str = d.toString();
    appendStderr(str);
    process.stderr.write(`[server] ${str}`);
  });

  await waitForHealth(port, instanceId, serverProcess, () => stderrBuffer);
  return port;
}

function stopEmbeddedServer() {
  if (!serverProcess) return;
  try {
    serverProcess.kill();
  } catch {
    // ignore
  }
  serverProcess = null;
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

  await mainWindow.loadURL(buildSplashDataUrl());

  const port = await startEmbeddedServer();
  if (!mainWindow || mainWindow.isDestroyed()) return;

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`http://127.0.0.1:${port}`)) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
}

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
