import os from 'node:os';
import type { NetworkInterfaceInfo } from '@/types';
import type { LocalShareDatabase } from '../db/sqlite';

const VIRTUAL_ADAPTER_REGEX =
  /(vethernet|hyper-v|wsl|docker|vmware|virtualbox|vbox|tailscale|zerotier|hamachi|wireguard|tun|tap|utun|bridge|br-|loopback|pseudo|isatap|teredo)/i;

const PHYSICAL_ADAPTER_REGEX =
  /(ethernet|wi-?fi|wlan|wireless|en0|en1|eth0|eth1|enp|wlp|lan)/i;

const PREFERRED_IP_SETTING_KEY = 'preferred_lan_ip';

export function normalizeIp(rawIp: string | undefined | null): string {
  if (!rawIp) return '127.0.0.1';
  const trimmed = rawIp.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  if (trimmed === '::1') return '127.0.0.1';
  return trimmed;
}

export function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    result = (result << 8) | n;
  }
  return result >>> 0;
}

export function getSubnetPrefix(ip: string, netmask = '255.255.255.0'): string {
  const ipInt = ipv4ToInt(ip);
  const maskInt = ipv4ToInt(netmask);
  if (ipInt === null || maskInt === null) return ip;
  const net = (ipInt & maskInt) >>> 0;
  return [
    (net >>> 24) & 255,
    (net >>> 16) & 255,
    (net >>> 8) & 255,
    net & 255,
  ].join('.');
}

export function isSameSubnet(
  ipA: string,
  ipB: string,
  netmask = '255.255.255.0'
): boolean {
  const normA = normalizeIp(ipA);
  const normB = normalizeIp(ipB);
  if (normA === '127.0.0.1' || normB === '127.0.0.1') return true;
  if (normA === normB) return true;
  const intA = ipv4ToInt(normA);
  const intB = ipv4ToInt(normB);
  const maskInt = ipv4ToInt(netmask);
  if (intA === null || intB === null || maskInt === null) return false;
  return (intA & maskInt) === (intB & maskInt);
}

function scoreInterface(name: string, address: string): {
  isVirtual: boolean;
  score: number;
} {
  const isVirtual = VIRTUAL_ADAPTER_REGEX.test(name);
  let score = 0;

  if (!isVirtual) score += 100;
  else score -= 120;

  if (PHYSICAL_ADAPTER_REGEX.test(name)) score += 60;

  if (address.startsWith('192.168.')) score += 50;
  else if (address.startsWith('10.')) score += 35;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) {
    // Hyper-V / Docker default switches often use 172.16-31.x.x
    score += isVirtual ? -20 : 15;
  } else if (address.startsWith('169.254.')) {
    score -= 90; // Link-local APIPA
  }

  return { isVirtual, score };
}

export class NetworkInterfaceManager {
  private db: LocalShareDatabase;
  private port: number;

  constructor(db: LocalShareDatabase, port: number) {
    this.db = db;
    this.port = port;
  }

  public getPreferredIp(): string | null {
    return this.db.getHostSetting(PREFERRED_IP_SETTING_KEY);
  }

  public setPreferredIp(ip: string): boolean {
    const interfaces = this.listInterfaces();
    const exists = interfaces.some((iface) => iface.address === ip);
    if (!exists) return false;
    this.db.setHostSetting(PREFERRED_IP_SETTING_KEY, ip);
    return true;
  }

  public listInterfaces(): NetworkInterfaceInfo[] {
    const raw = os.networkInterfaces();
    const preferredStored = this.getPreferredIp();
    const results: NetworkInterfaceInfo[] = [];

    for (const [name, addrs] of Object.entries(raw)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (addr.family !== 'IPv4' || addr.internal) continue;
        const { isVirtual, score } = scoreInterface(name, addr.address);
        results.push({
          name,
          address: addr.address,
          netmask: addr.netmask || '255.255.255.0',
          cidr: addr.cidr ?? null,
          mac: addr.mac || '00:00:00:00:00:00',
          isVirtual,
          isPreferred: false,
          score,
          url: `http://${addr.address}:${this.port}`,
        });
      }
    }

    results.sort((a, b) => b.score - a.score);

    const matchedStored = preferredStored
      ? results.find((i) => i.address === preferredStored)
      : undefined;

    if (matchedStored) {
      matchedStored.isPreferred = true;
    } else if (results.length > 0) {
      results[0].isPreferred = true;
    }

    return results;
  }

  public getActiveInterface(): NetworkInterfaceInfo | null {
    const all = this.listInterfaces();
    return all.find((i) => i.isPreferred) ?? all[0] ?? null;
  }

  public getActiveLanIp(): string {
    return this.getActiveInterface()?.address ?? '127.0.0.1';
  }

  public getActiveLanUrl(): string {
    const ip = this.getActiveLanIp();
    return `http://${ip}:${this.port}`;
  }

  public getDiagnosticsWarnings(clientIp: string): {
    warnings: string[];
    clientSameSubnet: boolean;
  } {
    const interfaces = this.listInterfaces();
    const active = this.getActiveInterface();
    const warnings: string[] = [];

    if (interfaces.length === 0) {
      warnings.push(
        'No active IPv4 LAN network adapter detected. Connect to Ethernet or Wi-Fi so other devices can reach this host.'
      );
    } else if (active?.isVirtual) {
      warnings.push(
        `Active interface "${active.name}" (${active.address}) looks like a virtual adapter (e.g. Hyper-V/WSL/VPN). Switch to a physical Ethernet or Wi-Fi adapter in Settings if other devices cannot connect.`
      );
    }

    const normClient = normalizeIp(clientIp);
    const clientSameSubnet = active
      ? isSameSubnet(normClient, active.address, active.netmask)
      : normClient === '127.0.0.1';

    if (!clientSameSubnet && active) {
      warnings.push(
        `Your device (${normClient}) is on a different subnet than the active host adapter (${active.address}/${active.netmask}). Ensure both devices are on the same router/VLAN and not on Guest Wi-Fi.`
      );
    }

    return { warnings, clientSameSubnet };
  }

  public getFirewallTips() {
    return {
      windows: `netsh advfirewall firewall add rule name="LocalShare Port ${this.port}" dir=in action=allow protocol=TCP localport=${this.port}`,
      macos:
        'System Settings → Network → Firewall → Options → Allow incoming connections for Node',
      linux: `sudo ufw allow ${this.port}/tcp && sudo ufw allow 5353/udp`,
    };
  }
}
