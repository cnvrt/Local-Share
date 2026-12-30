export interface LocalShareAndroidBridge {
  isAndroidApp(): boolean;
  hasMicPermission(): boolean;
  requestMicPermission(): void;
  startMicCapture(): boolean;
  stopMicCapture(): void;
  saveBase64File(filename: string, mimeType: string, base64Data: string): boolean;
  vibrate(durationMs: number): void;
  setHardwarePttEnabled(enabled: boolean): void;
  openServerSwitcher(): void;
}

declare global {
  interface Window {
    LocalShareAndroid?: LocalShareAndroidBridge;
    __onAndroidMicChunk?: (pcmBase64: string, level: number) => void;
    __onHardwarePtt?: (pressed: boolean) => void;
  }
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

export async function saveBlobWithAndroidFallback(
  blob: Blob,
  safeFilename: string,
  mimeType = 'application/octet-stream'
): Promise<void> {
  const bridge = getAndroidBridge();
  if (bridge && typeof bridge.saveBase64File === 'function') {
    const buffer = await blob.arrayBuffer();
    const base64 = arrayBufferToBase64(buffer);
    const saved = bridge.saveBase64File(safeFilename, mimeType, base64);
    if (saved) return;
  }

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = safeFilename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}
