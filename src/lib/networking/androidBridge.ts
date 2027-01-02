import { guessMimeType } from '@/lib/utils';

export interface LocalShareAndroidBridge {
  isAndroidApp(): boolean;
  getDeviceModelName?(): string;
  hasMicPermission(): boolean;
  requestMicPermission(): void;
  hasCameraPermission?(): boolean;
  requestCameraPermission?(): void;
  connectToServerUrl?(url: string): void;
  startMicCapture(): boolean;
  stopMicCapture(): void;
  beginFileSave?(filename: string, mimeType: string): string;
  writeFileChunk?(saveId: string, base64Chunk: string): boolean;
  finishFileSave?(saveId: string): string;
  abortFileSave?(saveId: string): void;
  saveBase64File(filename: string, mimeType: string, base64Data: string): string | boolean;
  openSavedFile?(uriOrName: string, mimeType: string): boolean;
  vibrate(durationMs: number): void;
  setHardwarePttEnabled(enabled: boolean): void;
  openServerSwitcher(): void;
}

export interface SavedFileResult {
  savedName: string;
  savedUri: string | null;
  mimeType: string;
  previewUrl: string | null;
}

export interface DesktopServerState {
  activeMode: 'cloud' | 'local' | 'custom';
  currentUrl: string;
  cloudUrl: string;
  localUrl: string | null;
  lanUrl: string | null;
  online: boolean;
}

export interface LocalShareDesktopBridge {
  isDesktopApp(): boolean;
  getPlatform?(): string;
  getServerState?(): Promise<DesktopServerState>;
  switchServer?(opts: {
    mode: 'cloud' | 'local' | 'custom';
    customUrl?: string;
  }): Promise<{ ok: boolean; error?: string; mode?: string; url?: string; lanUrl?: string }>;
  openFile(filePath: string): Promise<boolean>;
  showInFolder?(filePath: string): void;
}

declare global {
  interface Window {
    LocalShareAndroid?: LocalShareAndroidBridge;
    LocalShareDesktop?: LocalShareDesktopBridge;
    __onAndroidMicChunk?: (pcmBase64: string, level: number) => void;
    __onHardwarePtt?: (pressed: boolean) => void;
    __onAndroidDownloadSaved?: (savedName: string, uri: string, mimeType: string) => void;
  }
}

export function getDesktopBridge(): LocalShareDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.LocalShareDesktop;
  if (bridge && typeof bridge.isDesktopApp === 'function' && bridge.isDesktopApp()) {
    return bridge;
  }
  return null;
}

export function getAndroidBridge(): LocalShareAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.LocalShareAndroid;
  if (bridge && typeof bridge.isAndroidApp === 'function' && bridge.isAndroidApp()) {
    return bridge;
  }
  return null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const ANDROID_STREAM_CHUNK_BYTES = 1024 * 1024; // 1 MB base64 chunks to avoid WebView OOM

export async function saveBlobWithAndroidFallback(
  blob: Blob,
  safeFilename: string,
  mimeType?: string
): Promise<SavedFileResult> {
  const resolvedMime = guessMimeType(safeFilename, mimeType);
  const bridge = getAndroidBridge();

  if (bridge) {
    if (
      typeof bridge.beginFileSave === 'function' &&
      typeof bridge.writeFileChunk === 'function' &&
      typeof bridge.finishFileSave === 'function'
    ) {
      const saveId = bridge.beginFileSave(safeFilename, resolvedMime);
      if (saveId) {
        let offset = 0;
        let writeFailed = false;
        while (offset < blob.size) {
          const end = Math.min(offset + ANDROID_STREAM_CHUNK_BYTES, blob.size);
          const buf = await blob.slice(offset, end).arrayBuffer();
          const ok = bridge.writeFileChunk(saveId, arrayBufferToBase64(buf));
          if (!ok) {
            writeFailed = true;
            break;
          }
          offset = end;
        }

        if (writeFailed) {
          bridge.abortFileSave?.(saveId);
        } else {
          const rawRes = bridge.finishFileSave(saveId);
          try {
            const parsed = JSON.parse(rawRes) as {
              ok?: boolean;
              savedName?: string;
              uri?: string;
              mimeType?: string;
            };
            if (parsed.ok) {
              return {
                savedName: parsed.savedName || safeFilename,
                savedUri: parsed.uri || null,
                mimeType: parsed.mimeType || resolvedMime,
                previewUrl: null,
              };
            }
          } catch {
            // fallback below
          }
        }
      }
    }

    if (typeof bridge.saveBase64File === 'function') {
      const buffer = await blob.arrayBuffer();
      const raw = bridge.saveBase64File(safeFilename, resolvedMime, arrayBufferToBase64(buffer));
      if (typeof raw === 'string') {
        try {
          const parsed = JSON.parse(raw) as {
            ok?: boolean;
            savedName?: string;
            uri?: string;
            mimeType?: string;
          };
          if (parsed.ok) {
            return {
              savedName: parsed.savedName || safeFilename,
              savedUri: parsed.uri || null,
              mimeType: parsed.mimeType || resolvedMime,
              previewUrl: null,
            };
          }
        } catch {
          // ignore
        }
      } else if (raw === true) {
        return {
          savedName: safeFilename,
          savedUri: null,
          mimeType: resolvedMime,
          previewUrl: null,
        };
      }
    }
  }

  const typedBlob =
    blob.type === resolvedMime ? blob : new Blob([blob], { type: resolvedMime });
  const objectUrl = URL.createObjectURL(typedBlob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = safeFilename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Keep previewUrl alive for 5 minutes so the user can click "Open" in-session
  setTimeout(() => URL.revokeObjectURL(objectUrl), 5 * 60_000);

  return {
    savedName: safeFilename,
    savedUri: null,
    mimeType: resolvedMime,
    previewUrl: objectUrl,
  };
}

export function openReceivedFile(params: {
  uri?: string | null;
  savedName?: string | null;
  savedPath?: string | null;
  mimeType?: string | null;
  previewUrl?: string | null;
}): boolean {
  const desktop = getDesktopBridge();
  if (desktop && params.savedPath) {
    void desktop.openFile(params.savedPath);
    return true;
  }

  const bridge = getAndroidBridge();
  const resolvedMime = guessMimeType(params.savedName || '', params.mimeType || undefined);

  if (bridge && typeof bridge.openSavedFile === 'function') {
    const target = params.uri || params.savedName || '';
    if (target) {
      return bridge.openSavedFile(target, resolvedMime);
    }
  }

  if (params.previewUrl && typeof window !== 'undefined') {
    window.open(params.previewUrl, '_blank', 'noopener,noreferrer');
    return true;
  }

  return false;
}
