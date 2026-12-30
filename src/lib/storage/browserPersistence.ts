import type { HistoryRecord, PairedDeviceRecord } from '@/types';

const HISTORY_KEY = 'localshare_cloud_history_v1';
const PAIRED_KEY = 'localshare_cloud_paired_v1';
const MAX_HISTORY_ITEMS = 200;

export function getBrowserHistory(params?: {
  direction?: 'all' | 'sent' | 'received';
  search?: string;
  limit?: number;
}): HistoryRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    let items = raw ? (JSON.parse(raw) as HistoryRecord[]) : [];
    if (params?.direction && params.direction !== 'all') {
      items = items.filter((r) => r.direction === params.direction);
    }
    if (params?.search && params.search.trim().length > 0) {
      const q = params.search.trim().toLowerCase();
      items = items.filter(
        (r) =>
          r.fileName.toLowerCase().includes(q) ||
          r.senderName.toLowerCase().includes(q) ||
          r.receiverName.toLowerCase().includes(q)
      );
    }
    const limit = params?.limit ?? 100;
    return items.slice(0, limit);
  } catch {
    return [];
  }
}

export function upsertBrowserHistory(record: HistoryRecord): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getBrowserHistory({ limit: MAX_HISTORY_ITEMS });
    const filtered = existing.filter((r) => r.id !== record.id);
    const next = [record, ...filtered].slice(0, MAX_HISTORY_ITEMS);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function clearBrowserHistory(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    // ignore
  }
}

export function getBrowserPairedDevices(): PairedDeviceRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PAIRED_KEY);
    return raw ? (JSON.parse(raw) as PairedDeviceRecord[]) : [];
  } catch {
    return [];
  }
}

export function upsertBrowserPairedDevice(device: PairedDeviceRecord): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getBrowserPairedDevices().filter(
      (d) => d.deviceId !== device.deviceId
    );
    const next = [device, ...existing];
    window.localStorage.setItem(PAIRED_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function revokeBrowserPairedDevice(deviceId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const next = getBrowserPairedDevices().filter((d) => d.deviceId !== deviceId);
    window.localStorage.setItem(PAIRED_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}
