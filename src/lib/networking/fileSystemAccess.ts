import { sanitizeFilename } from '@/lib/security/sanitize';

export interface DirectoryPickerSupport {
  isSupported: boolean;
  reasonIfUnsupported: string | null;
}

export function getDirectoryPickerSupport(): DirectoryPickerSupport {
  if (typeof window === 'undefined') {
    return { isSupported: false, reasonIfUnsupported: 'Server-side rendering' };
  }

  const win = window as Window & { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> };
  if (typeof win.showDirectoryPicker === 'function' && window.isSecureContext) {
    return { isSupported: true, reasonIfUnsupported: null };
  }

  if (!window.isSecureContext) {
    return {
      isSupported: false,
      reasonIfUnsupported:
        'Custom folder selection requires a secure context (localhost or HTTPS). Over plain HTTP LAN URLs (e.g. http://192.168.x.x:3000), browsers automatically save files to your default Downloads folder.',
    };
  }

  return {
    isSupported: false,
    reasonIfUnsupported:
      'Your browser (such as Safari, Firefox, or mobile browsers) does not support the File System Access directory picker. Incoming files are saved directly to your browser’s default Downloads folder.',
  };
}

export async function pickDownloadDirectory(): Promise<FileSystemDirectoryHandle | null> {
  const win = window as Window & {
    showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  };
  if (typeof win.showDirectoryPicker !== 'function') {
    return null;
  }
  return await win.showDirectoryPicker({ mode: 'readwrite' });
}

export async function writeStreamToDirectory(
  dirHandle: FileSystemDirectoryHandle,
  rawFilename: string,
  stream: ReadableStream<Uint8Array>
): Promise<string> {
  const safeName = sanitizeFilename(rawFilename);
  const fileHandle = await dirHandle.getFileHandle(safeName, { create: true });
  const writable = await fileHandle.createWritable();
  await stream.pipeTo(writable);
  return safeName;
}
