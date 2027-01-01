import type { DeviceType, NetworkInfoResponse } from '@/types';
import { getAndroidBridge } from '@/lib/networking/androidBridge';

export interface DetectedDeviceInfo {
  os: string;
  browser: string;
  deviceType: DeviceType;
  defaultName: string;
}

const GENERIC_NAMES = new Set([
  'local device',
  'windows pc',
  'linux pc',
  'mac',
  'android phone',
  'android tablet',
  'ios phone',
  'ipados tablet',
]);

export function isGenericDefaultDeviceName(name: string): boolean {
  return GENERIC_NAMES.has((name || '').trim().toLowerCase());
}

function parseAndroidModelFromUa(ua: string): string | null {
  const match = /Android\s+[^;)]+;\s*([^;)]+?)(?:\s+Build\/|\))/i.exec(ua);
  if (!match) return null;
  const raw = match[1].trim();
  if (!raw || /^(wv|k|linux|u)$/i.test(raw)) return null;
  return raw
    .split(/\s+/)
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
}

export function detectClientDevice(): DetectedDeviceInfo {
  if (typeof navigator === 'undefined') {
    return {
      os: 'Unknown',
      browser: 'Browser',
      deviceType: 'desktop',
      defaultName: 'Local Device',
    };
  }

  const ua = navigator.userAgent || '';
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
      ?.platform ||
    navigator.platform ||
    '';

  let os = 'Unknown OS';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Win/i.test(platform) || /Windows/i.test(ua)) os = 'Windows';
  else if (/Mac/i.test(platform) || /Macintosh/i.test(ua)) {
    os = navigator.maxTouchPoints > 1 ? 'iPadOS' : 'macOS';
  } else if (/Linux/i.test(platform) || /Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let deviceType: DeviceType = 'desktop';
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || os === 'iPadOS') {
    deviceType = 'tablet';
  } else if (/Android/i.test(ua) && !/Mobile/i.test(ua)) {
    deviceType = 'tablet';
  } else if (/Mobi|iPhone|iPod|Android.*Mobile/i.test(ua)) {
    deviceType = 'mobile';
  } else if (os === 'macOS' || /Laptop|Notebook/i.test(ua)) {
    deviceType = 'laptop';
  }

  const baseName =
    deviceType === 'mobile'
      ? `${os} Phone`
      : deviceType === 'tablet'
      ? `${os} Tablet`
      : os === 'macOS'
      ? 'Mac'
      : `${os} PC`;

  const androidBridge = getAndroidBridge();
  const nativeModel = androidBridge?.getDeviceModelName?.()?.trim();
  const uaModel = os === 'Android' ? parseAndroidModelFromUa(ua) : null;
  const model = nativeModel || uaModel;

  const defaultName = model ? `${model} - ${baseName}` : baseName;

  return { os, browser, deviceType, defaultName };
}

export async function detectEnhancedDeviceName(
  networkInfo?: NetworkInfoResponse | null
): Promise<string | null> {
  const base = detectClientDevice();
  const androidBridge = getAndroidBridge();
  const nativeModel = androidBridge?.getDeviceModelName?.()?.trim();
  if (nativeModel) {
    const suffix = base.deviceType === 'tablet' ? 'Android Tablet' : 'Android Phone';
    return `${nativeModel} - ${suffix}`;
  }

  // Chromium high-entropy model hint (works on Android Chrome over HTTPS)
  if (typeof navigator !== 'undefined') {
    const uad = (
      navigator as Navigator & {
        userAgentData?: {
          getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string }>;
        };
      }
    ).userAgentData;
    if (uad && typeof uad.getHighEntropyValues === 'function') {
      try {
        const vals = await uad.getHighEntropyValues(['model']);
        if (vals.model && vals.model.trim()) {
          const model = vals.model.trim();
          const suffix = base.deviceType === 'tablet' ? `${base.os} Tablet` : `${base.os} Phone`;
          return `${model} - ${suffix}`;
        }
      } catch {
        // ignore
      }
    }
  }

  // In LAN Host mode, if this browser is running on the host machine, include hostName (e.g. DESKTOP-HG31HM0 - Windows PC)
  if (
    networkInfo &&
    networkInfo.mode === 'lan-host' &&
    networkInfo.hostName &&
    (networkInfo.clientIp === '127.0.0.1' || networkInfo.clientIp === networkInfo.activeLanIp)
  ) {
    const cleanHost = networkInfo.hostName.trim();
    if (cleanHost && !base.defaultName.toLowerCase().includes(cleanHost.toLowerCase())) {
      return `${cleanHost} - ${base.defaultName}`;
    }
  }

  if (!isGenericDefaultDeviceName(base.defaultName)) {
    return base.defaultName;
  }

  return null;
}
