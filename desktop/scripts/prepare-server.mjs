import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(desktopDir, '..');
const bundleDir = path.join(desktopDir, 'app-bundle');

console.log('1. Building Next.js standalone production bundle...');
execSync('npm run build', {
  cwd: rootDir,
  stdio: 'inherit',
  env: { ...process.env, BUILD_DESKTOP: '1' },
});

console.log('2. Preparing desktop/app-bundle...');
fs.rmSync(bundleDir, { recursive: true, force: true });
fs.mkdirSync(bundleDir, { recursive: true });

const standaloneDir = path.join(rootDir, '.next', 'standalone');
if (!fs.existsSync(standaloneDir)) {
  throw new Error('Missing .next/standalone output. Ensure BUILD_DESKTOP=1 was set.');
}

fs.cpSync(standaloneDir, bundleDir, { recursive: true });

const nextPkgPath = path.join(bundleDir, 'node_modules', 'next', 'package.json');
if (!fs.existsSync(nextPkgPath)) {
  throw new Error(`Missing Next.js runtime in ${bundleDir}/node_modules/next`);
}

// Strip sharp/@img since LocalShare does not use next/image optimization
for (const unused of ['sharp', '@img']) {
  fs.rmSync(path.join(bundleDir, 'node_modules', unused), { recursive: true, force: true });
}

const staticSrc = path.join(rootDir, '.next', 'static');
const staticDest = path.join(bundleDir, '.next', 'static');
if (fs.existsSync(staticSrc)) {
  fs.mkdirSync(path.dirname(staticDest), { recursive: true });
  fs.cpSync(staticSrc, staticDest, { recursive: true });
}

const publicSrc = path.join(rootDir, 'public');
const publicDest = path.join(bundleDir, 'public');
if (fs.existsSync(publicSrc)) {
  fs.cpSync(publicSrc, publicDest, {
    recursive: true,
    filter: (src) => path.basename(src) !== 'LocalShare.apk',
  });
}

console.log('3. Bundling LocalShare LAN & UDP Mesh server...');
await esbuild.build({
  entryPoints: [path.join(rootDir, 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: path.join(bundleDir, 'server.cjs'),
  external: ['next', 'node:sqlite'],
  alias: {
    '@': path.join(rootDir, 'src'),
  },
});

console.log('Desktop app-bundle ready!');
