import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export interface IncrementalSha256 {
  update(chunk: Uint8Array): void;
  digestHex(): string;
}

export function createIncrementalSha256(): IncrementalSha256 {
  const hasher = sha256.create();
  return {
    update(chunk: Uint8Array) {
      hasher.update(chunk);
    },
    digestHex(): string {
      return bytesToHex(hasher.digest());
    },
  };
}

const HASH_SLICE_BYTES = 4 * 1024 * 1024; // 4 MB slices to keep browser RAM flat

export async function hashBlobChunked(
  blob: Blob,
  onProgress?: (hashedBytes: number, totalBytes: number) => void,
  signal?: AbortSignal
): Promise<string> {
  const hasher = sha256.create();
  const total = blob.size;
  let offset = 0;

  while (offset < total) {
    if (signal?.aborted) {
      throw new DOMException('Hashing aborted', 'AbortError');
    }
    const end = Math.min(offset + HASH_SLICE_BYTES, total);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(buffer));
    offset = end;
    onProgress?.(offset, total);
  }

  return bytesToHex(hasher.digest());
}
