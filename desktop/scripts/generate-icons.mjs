import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(desktopDir, '..');
const assetsDir = path.join(desktopDir, 'assets');
const svgPath = path.join(rootDir, 'public', 'favicon.svg');

const require = createRequire(path.join(rootDir, 'package.json'));
const sharp = require('sharp');

fs.mkdirSync(assetsDir, { recursive: true });
const svgBuffer = fs.readFileSync(svgPath);

// 1. 512x512 PNG for Linux, macOS, and Electron BrowserWindow
const png512 = await sharp(svgBuffer, { density: 384 })
  .resize(512, 512)
  .png()
  .toBuffer();
fs.writeFileSync(path.join(assetsDir, 'icon.png'), png512);

// 2. Multi-resolution Windows ICO (16, 24, 32, 48, 64 as 32-bit BGRA DIB + 256 as PNG)
function createDibEntry(rgba, size) {
  const headerSize = 40;
  const pixelBytes = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andBytes = andRowBytes * size;
  const buf = Buffer.alloc(headerSize + pixelBytes + andBytes);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(headerSize, 0); // biSize
  buf.writeInt32LE(size, 4); // biWidth
  buf.writeInt32LE(size * 2, 8); // biHeight (XOR + AND)
  buf.writeUInt16LE(1, 12); // biPlanes
  buf.writeUInt16LE(32, 14); // biBitCount
  buf.writeUInt32LE(0, 16); // biCompression (BI_RGB)
  buf.writeUInt32LE(pixelBytes + andBytes, 20); // biSizeImage

  // Bottom-up BGRA pixels
  let destOffset = headerSize;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const srcOffset = (y * size + x) * 4;
      buf[destOffset++] = rgba[srcOffset + 2]; // B
      buf[destOffset++] = rgba[srcOffset + 1]; // G
      buf[destOffset++] = rgba[srcOffset]; // R
      buf[destOffset++] = rgba[srcOffset + 3]; // A
    }
  }
  // AND mask remains zeroed (alpha channel handles transparency)
  return buf;
}

const dibSizes = [16, 24, 32, 48, 64];
const icoEntries = [];

for (const size of dibSizes) {
  const { data } = await sharp(svgBuffer, { density: 384 })
    .resize(size, size)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  icoEntries.push({ size, data: createDibEntry(data, size) });
}

const png256 = await sharp(svgBuffer, { density: 384 })
  .resize(256, 256)
  .png()
  .toBuffer();
icoEntries.push({ size: 256, data: png256 });

const dirHeaderSize = 6;
const dirEntrySize = 16;
let offset = dirHeaderSize + dirEntrySize * icoEntries.length;

const icoHeader = Buffer.alloc(dirHeaderSize);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type = 1 (ICO)
icoHeader.writeUInt16LE(icoEntries.length, 4); // count

const dirBuffers = [];
const dataBuffers = [];

for (const entry of icoEntries) {
  const dir = Buffer.alloc(dirEntrySize);
  dir.writeUInt8(entry.size === 256 ? 0 : entry.size, 0); // bWidth
  dir.writeUInt8(entry.size === 256 ? 0 : entry.size, 1); // bHeight
  dir.writeUInt8(0, 2); // bColorCount
  dir.writeUInt8(0, 3); // bReserved
  dir.writeUInt16LE(1, 4); // wPlanes
  dir.writeUInt16LE(32, 6); // wBitCount
  dir.writeUInt32LE(entry.data.length, 8); // dwBytesInRes
  dir.writeUInt32LE(offset, 12); // dwImageOffset

  dirBuffers.push(dir);
  dataBuffers.push(entry.data);
  offset += entry.data.length;
}

const icoBuffer = Buffer.concat([icoHeader, ...dirBuffers, ...dataBuffers]);
fs.writeFileSync(path.join(assetsDir, 'icon.ico'), icoBuffer);

console.log('Generated desktop/assets/icon.png and desktop/assets/icon.ico');
