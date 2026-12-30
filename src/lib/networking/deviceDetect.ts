import type { DeviceType } from '@/types';

export interface DetectedDeviceInfo {
  os: string;
  browser: string;
  deviceType: DeviceType;
  defaultName: string;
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
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (os === 'iPadOS')) {
    deviceType = 'tablet';
  } else if (/Android/i.test(ua) && !/Mobile/i.test(ua)) {
    deviceType = 'tablet';
  } else if (/Mobi|iPhone|iPod|Android.*Mobile/i.test(ua)) {
    deviceType = 'mobile';
  } else if (os === 'macOS' || /Laptop|Notebook/i.test(ua)) {
    deviceType = 'laptop';
  }

  const defaultName =
    deviceType === 'mobile'
      ? `${os} Phone`
      : deviceType === 'tablet'
      ? `${os} Tablet`
      : os === 'macOS'
      ? 'Mac'
      : `${os} PC`;

  return { os, browser, deviceType, defaultName };
}
