import { createIncrementalSha256, hashBlobChunked } from '@/lib/security/sha256';
import { sanitizeFilename } from '@/lib/security/sanitize';
import { saveBlobWithAndroidFallback } from '@/lib/networking/androidBridge';
import { writeStreamToDirectory } from '@/lib/networking/fileSystemAccess';
import { guessMimeType } from '@/lib/utils';

const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB chunks for resumable spool transfers
const MAX_IN_MEMORY_BLOB_BYTES = 250 * 1024 * 1024; // 250 MB threshold for browser Blob download

export interface UploadResult {
  serverChecksum: string | null;
  senderChecksum: string;
}

export interface DownloadResult {
  receiverChecksum: string | null;
  usedNativeBrowserDownload: boolean;
  savedName?: string;
  savedUri?: string | null;
  previewUrl?: string | null;
  mimeType?: string;
}

function sendXhrPut(
  url: string,
  body: Blob,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ status: number; responseText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    xhr.timeout = 0;

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Transfer aborted', 'AbortError'));
    };

    if (signal?.aborted) {
      reject(new DOMException('Transfer aborted', 'AbortError'));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress?.(ev.loaded, ev.total);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ status: xhr.status, responseText: xhr.responseText });
      } else {
        let msg = `Upload failed (HTTP ${xhr.status})`;
        try {
          const parsed = JSON.parse(xhr.responseText);
          if (parsed?.error) msg = parsed.error;
        } catch {
          // ignore
        }
        reject(new Error(msg));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Network error during file upload'));
    };

    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Transfer aborted', 'AbortError'));
    };

    xhr.send(body);
  });
}

export async function uploadFileLivePipe(
  file: File,
  uploadUrl: string,
  onProgress?: (bytesSent: number, totalBytes: number) => void,
  signal?: AbortSignal
): Promise<UploadResult> {
  // Run streaming XHR upload and incremental 4 MB-slice SHA-256 hashing concurrently
  const [xhrRes, senderChecksum] = await Promise.all([
    sendXhrPut(
      uploadUrl,
      file,
      (loaded, total) => onProgress?.(loaded, total || file.size),
      signal
    ),
    hashBlobChunked(file, undefined, signal),
  ]);

  let serverChecksum: string | null = null;
  try {
    const json = JSON.parse(xhrRes.responseText);
    serverChecksum = json?.serverChecksum ?? null;
  } catch {
    // ignore
  }

  return { serverChecksum, senderChecksum };
}

export async function uploadFileChunkedSpool(
  file: File,
  groupId: string,
  fileId: string,
  uploadToken: string,
  onProgress?: (bytesSent: number, totalBytes: number, speedBps: number, etaSec: number | null) => void,
  signal?: AbortSignal
): Promise<UploadResult> {
  // Query server for current offset to support seamless resume on Retry
  const statusUrl = `/api/transfer/stream/${encodeURIComponent(groupId)}/${encodeURIComponent(
    fileId
  )}/status?token=${encodeURIComponent(uploadToken)}`;

  const statusResp = await fetch(statusUrl, { signal, cache: 'no-store' });
  if (!statusResp.ok) {
    throw new Error(`Unable to check upload status (HTTP ${statusResp.status})`);
  }
  const statusData = (await statusResp.json()) as {
    receivedBytes: number;
    uploadComplete: boolean;
    serverChecksum: string | null;
  };

  if (statusData.uploadComplete) {
    const senderChecksum = await hashBlobChunked(file, undefined, signal);
    onProgress?.(file.size, file.size, 0, 0);
    return { serverChecksum: statusData.serverChecksum, senderChecksum };
  }

  const total = file.size;
  let offset = Math.min(statusData.receivedBytes || 0, total);
  const hasher = createIncrementalSha256();

  // If resuming from a non-zero offset, hash the prefix in 4 MB slices first
  if (offset > 0) {
    let hashOffset = 0;
    while (hashOffset < offset) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const end = Math.min(hashOffset + 4 * 1024 * 1024, offset);
      const buf = await file.slice(hashOffset, end).arrayBuffer();
      hasher.update(new Uint8Array(buf));
      hashOffset = end;
    }
  }

  const startTime = Date.now();
  const startOffset = offset;
  let serverChecksum: string | null = null;

  if (total === 0) {
    const chunkUrl = `/api/transfer/stream/${encodeURIComponent(groupId)}/${encodeURIComponent(
      fileId
    )}/chunk?offset=0&token=${encodeURIComponent(uploadToken)}`;
    const res = await sendXhrPut(chunkUrl, new Blob([]), undefined, signal);
    try {
      serverChecksum = JSON.parse(res.responseText)?.serverChecksum ?? null;
    } catch {
      // ignore
    }
    return { serverChecksum, senderChecksum: hasher.digestHex() };
  }

  while (offset < total) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const end = Math.min(offset + CHUNK_SIZE_BYTES, total);
    const slice = file.slice(offset, end);
    const sliceBuf = await slice.arrayBuffer();
    hasher.update(new Uint8Array(sliceBuf));

    const chunkUrl = `/api/transfer/stream/${encodeURIComponent(groupId)}/${encodeURIComponent(
      fileId
    )}/chunk?offset=${offset}&token=${encodeURIComponent(uploadToken)}`;

    let attempt = 0;
    let chunkDone = false;
    while (!chunkDone) {
      try {
        const res = await sendXhrPut(
          chunkUrl,
          slice,
          (loaded) => {
            const sentNow = offset + loaded;
            const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
            const speedBps = (sentNow - startOffset) / elapsedSec;
            const eta = speedBps > 0 ? (total - sentNow) / speedBps : null;
            onProgress?.(sentNow, total, speedBps, eta);
          },
          signal
        );
        const parsed = JSON.parse(res.responseText);
        if (parsed?.serverChecksum) {
          serverChecksum = parsed.serverChecksum;
        }
        chunkDone = true;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        attempt += 1;
        if (attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }

    offset = end;
  }

  return {
    serverChecksum,
    senderChecksum: hasher.digestHex(),
  };
}

export async function downloadFileStream(params: {
  downloadUrl: string;
  fileName: string;
  fileSize: number;
  directoryHandle?: FileSystemDirectoryHandle | null;
  onProgress?: (received: number, total: number, speedBps: number, etaSec: number | null) => void;
  signal?: AbortSignal;
}): Promise<DownloadResult> {
  const safeName = sanitizeFilename(params.fileName);

  // If user configured a File System Access directory handle (Chromium secure context),
  // stream directly to disk with zero RAM buffering and compute SHA-256 on the fly.
  if (params.directoryHandle) {
    const resp = await fetch(params.downloadUrl, {
      signal: params.signal,
      cache: 'no-store',
    });
    if (!resp.ok || !resp.body) {
      throw new Error(`Download failed (HTTP ${resp.status})`);
    }

    const hasher = createIncrementalSha256();
    const total = Number(resp.headers.get('Content-Length')) || params.fileSize;
    let received = 0;
    const startTime = Date.now();

    const meteredStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const reader = resp.body!.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              controller.close();
              break;
            }
            if (value) {
              hasher.update(value);
              received += value.byteLength;
              const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
              const speedBps = received / elapsedSec;
              const eta = speedBps > 0 ? Math.max(0, total - received) / speedBps : null;
              params.onProgress?.(received, total, speedBps, eta);
              controller.enqueue(value);
            }
          }
        } catch (err) {
          controller.error(err);
        }
      },
    });

    await writeStreamToDirectory(params.directoryHandle, safeName, meteredStream);
    return {
      receiverChecksum: hasher.digestHex(),
      usedNativeBrowserDownload: false,
    };
  }

  // For huge files (>250 MB) without File System Access, trigger native browser
  // streaming download so the browser writes directly to OS disk with zero RAM spike.
  if (params.fileSize > MAX_IN_MEMORY_BLOB_BYTES) {
    const a = document.createElement('a');
    a.href = params.downloadUrl;
    a.download = safeName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return {
      receiverChecksum: null,
      usedNativeBrowserDownload: true,
    };
  }

  // Standard files (<= 250 MB): stream via fetch, compute SHA-256 incrementally, save Blob.
  const resp = await fetch(params.downloadUrl, {
    signal: params.signal,
    cache: 'no-store',
  });
  if (!resp.ok) {
    throw new Error(`Download failed (HTTP ${resp.status})`);
  }

  const total = Number(resp.headers.get('Content-Length')) || params.fileSize;
  const hasher = createIncrementalSha256();
  const chunks: Uint8Array[] = [];
  let received = 0;
  const startTime = Date.now();

  if (resp.body) {
    const reader = resp.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        hasher.update(value);
        received += value.byteLength;
        const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
        const speedBps = received / elapsedSec;
        const eta = speedBps > 0 ? Math.max(0, total - received) / speedBps : null;
        params.onProgress?.(received, total, speedBps, eta);
      }
    }
  }

  const resolvedMime = guessMimeType(safeName);
  const blob = new Blob(chunks as BlobPart[], { type: resolvedMime });
  const saved = await saveBlobWithAndroidFallback(blob, safeName, resolvedMime);

  return {
    receiverChecksum: hasher.digestHex(),
    usedNativeBrowserDownload: false,
    savedName: saved.savedName,
    savedUri: saved.savedUri,
    previewUrl: saved.previewUrl,
    mimeType: saved.mimeType,
  };
}
