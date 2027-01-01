const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { fork } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

let mainWindow = null;
let serverProcess = null;

function findFreePort(startPort = 3000) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(findFreePort(startPort + 1)));
    srv.listen(startPort, '0.0.0.0', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function waitForHealth(port, timeoutMs = 25000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const probe = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
      req.setTimeout(1000, () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        reject(new Error('Embedded LocalShare server timed out starting'));
        return;
      }
      setTimeout(probe, 250);
    };
    probe();
  });
}

function getBundleDir() {
  const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'app-bundle');
  const fs = require('node:fs');
  if (fs.existsSync(unpacked)) return unpacked;
  return path.join(__dirname, 'app-bundle');
}

async function startEmbeddedServer() {
  const port = await findFreePort(3000);
  const bundleDir = getBundleDir();
  const serverScript = path.join(bundleDir, 'server.cjs');

  serverProcess = fork(serverScript, ['--prod'], {
    cwd: bundleDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: 'pipe',
  });

  serverProcess.stdout?.on('data', (d) => process.stdout.write(`[server] ${d}`));
  serverProcess.stderr?.on('data', (d) => process.stderr.write(`[server] ${d}`));

  await waitForHealth(port);
  return port;
}

async function createWindow() {
  const port = await startEmbeddedServer();

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 420,
    minHeight: 620,
    title: 'LocalShare — Offline LAN & Walkie-Talkie',
    backgroundColor: '#09090b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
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

app.whenReady().then(createWindow).catch((err) => {
  console.error('Failed to launch LocalShare Desktop:', err);
  app.quit();
});

app.on('window-all-closed', () => {
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      // ignore
    }
    serverProcess = null;
  }
  app.quit();
});
