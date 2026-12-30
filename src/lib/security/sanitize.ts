import path from 'node:path';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

const DANGEROUS_EXTENSIONS = new Set([
  '.exe',
  '.msi',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.scr',
  '.pif',
  '.sh',
  '.command',
  '.apk',
  '.dmg',
  '.pkg',
  '.appimage',
  '.deb',
  '.rpm',
]);

export function sanitizeFilename(rawName: string): string {
  if (!rawName || typeof rawName !== 'string') {
    return 'unnamed-file';
  }

  // Normalize slashes and take only the final path segment
  const normalized = rawName.replace(/\\/g, '/');
  const baseSegment = normalized.split('/').pop() ?? '';

  // Remove null bytes, control chars (0x00-0x1F, 0x7F), and forbidden Windows chars
  let cleaned = baseSegment
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\.\.+/g, '.')
    .trim();

  // Strip leading/trailing dots and spaces
  cleaned = cleaned.replace(/^[.\s]+|[.\s]+$/g, '');

  if (!cleaned) {
    return 'unnamed-file';
  }

  // Guard Windows reserved device names (e.g. CON.txt or NUL)
  const dotIdx = cleaned.indexOf('.');
  const stem = dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned;
  const ext = dotIdx >= 0 ? cleaned.slice(dotIdx) : '';

  if (WINDOWS_RESERVED_NAMES.has(stem.toUpperCase())) {
    cleaned = `_${stem}${ext}`;
  }

  // Limit length to 200 chars preserving extension
  if (cleaned.length > 200) {
    const extSafe = ext.slice(0, 32);
    const stemLimit = 200 - extSafe.length;
    cleaned = `${cleaned.slice(0, stemLimit)}${extSafe}`;
  }

  return cleaned || 'unnamed-file';
}

export function isPotentiallyDangerousFile(filename: string): boolean {
  const safe = sanitizeFilename(filename).toLowerCase();
  const lastDot = safe.lastIndexOf('.');
  if (lastDot < 0) return false;
  return DANGEROUS_EXTENSIONS.has(safe.slice(lastDot));
}

export function encodeContentDisposition(filename: string): string {
  const safe = sanitizeFilename(filename);
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const rfc5987 = encodeURIComponent(safe).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987}`;
}

export function isSafeSubpath(baseDir: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedBase) return false;
  const prefix = resolvedBase.endsWith(path.sep)
    ? resolvedBase
    : `${resolvedBase}${path.sep}`;
  return resolvedTarget.startsWith(prefix);
}
