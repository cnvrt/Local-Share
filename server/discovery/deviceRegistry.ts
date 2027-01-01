import dns from 'node:dns/promises';
import os from 'node:os';
import type { DeviceStatus, DeviceType, PeerDevice } from '@/types';
import type { LocalShareDatabase } from '../db/sqlite';
import {
  getSubnetPrefix,
  isSameSubnet,
  normalizeIp,
  type NetworkInterfaceManager,
} from './networkInterfaces';

interface RegistryEntry {
  device: PeerDevice;
  socketIds: Set<string>;
}

export class DeviceRegistry {
  private entries = new Map<string, RegistryEntry>();
  private socketToDevice = new Map<string, string>();
  private db: LocalShareDatabase;
  private networkManager: NetworkInterfaceManager;
  private hostName: string;

  constructor(db: LocalShareDatabase, networkManager: NetworkInterfaceManager) {
    this.db = db;
    this.networkManager = networkManager;
    this.hostName = os.hostname() || '';
  }

  private enrichGenericName(rawName: string, cleanIp: string, hostIp: string): string {
    const genericNames = new Set([
      'windows pc',
      'linux pc',
      'mac',
      'android phone',
      'android tablet',
      'local device',
    ]);
    if (!genericNames.has(rawName.trim().toLowerCase())) {
      return rawName;
    }
    if (this.hostName && (cleanIp === '127.0.0.1' || cleanIp === hostIp)) {
      return `${this.hostName} - ${rawName}`;
    }
    return rawName;
  }

  public async tryResolvePeerHostname(
    deviceId: string,
    onResolved: (updated: PeerDevice) => void
  ): Promise<void> {
    const entry = this.entries.get(deviceId);
    if (!entry) return;
    const ip = entry.device.ip;
    if (ip === '127.0.0.1') return;
    try {
      const hosts = await dns.reverse(ip);
      const first = hosts[0]?.split('.')[0]?.trim();
      if (first && !entry.device.name.toLowerCase().includes(first.toLowerCase())) {
        const generic = /^(Windows PC|Linux PC|Mac|Android Phone|Android Tablet)$/i.test(
          entry.device.name
        );
        if (generic) {
          entry.device.name = `${first} - ${entry.device.name}`;
          onResolved(entry.device);
        }
      }
    } catch {
      // reverse DNS not available on all routers; ignore
    }
  }

  public registerSocket(params: {
    socketId: string;
    deviceId: string;
    deviceName: string;
    deviceType: DeviceType;
    os: string;
    browser: string;
    remoteIp: string;
  }): PeerDevice {
    const cleanIp = normalizeIp(params.remoteIp);
    const activeIface = this.networkManager.getActiveInterface();
    const netmask = activeIface?.netmask ?? '255.255.255.0';
    const hostIp = activeIface?.address ?? '127.0.0.1';
    const sameSubnet = isSameSubnet(cleanIp, hostIp, netmask);
    const subnet = getSubnetPrefix(cleanIp, netmask);
    const isTrusted = this.db.isPairedDevice(params.deviceId);
    const enrichedName = this.enrichGenericName(params.deviceName, cleanIp, hostIp);
    const now = Date.now();

    const existing = this.entries.get(params.deviceId);
    if (existing) {
      existing.socketIds.add(params.socketId);
      existing.device = {
        ...existing.device,
        name: enrichedName,
        type: params.deviceType,
        os: params.os,
        browser: params.browser,
        ip: cleanIp,
        subnet,
        sameSubnet,
        isTrusted,
        status: existing.device.status === 'offline' ? 'online' : existing.device.status,
        lastSeen: now,
      };
      this.socketToDevice.set(params.socketId, params.deviceId);
      return existing.device;
    }

    const device: PeerDevice = {
      id: params.deviceId,
      name: enrichedName,
      type: params.deviceType,
      os: params.os,
      browser: params.browser,
      ip: cleanIp,
      subnet,
      sameSubnet,
      status: 'online',
      isTrusted,
      connectedAt: now,
      lastSeen: now,
    };

    this.entries.set(params.deviceId, {
      device,
      socketIds: new Set([params.socketId]),
    });
    this.socketToDevice.set(params.socketId, params.deviceId);
    return device;
  }

  public updateDevice(
    deviceId: string,
    updates: { deviceName?: string; deviceType?: DeviceType }
  ): PeerDevice | null {
    const entry = this.entries.get(deviceId);
    if (!entry) return null;

    if (updates.deviceName !== undefined) {
      entry.device.name = updates.deviceName;
    }
    if (updates.deviceType !== undefined) {
      entry.device.type = updates.deviceType;
    }
    entry.device.lastSeen = Date.now();
    return entry.device;
  }

  public setDeviceStatus(deviceId: string, status: DeviceStatus): PeerDevice | null {
    const entry = this.entries.get(deviceId);
    if (!entry) return null;
    entry.device.status = status;
    entry.device.lastSeen = Date.now();
    return entry.device;
  }

  public refreshTrustStatus(deviceId: string): PeerDevice | null {
    const entry = this.entries.get(deviceId);
    if (!entry) return null;
    entry.device.isTrusted = this.db.isPairedDevice(deviceId);
    return entry.device;
  }

  public disconnectSocket(socketId: string): {
    deviceId: string;
    removed: boolean;
  } | null {
    const deviceId = this.socketToDevice.get(socketId);
    if (!deviceId) return null;
    this.socketToDevice.delete(socketId);

    const entry = this.entries.get(deviceId);
    if (!entry) return { deviceId, removed: false };

    entry.socketIds.delete(socketId);
    if (entry.socketIds.size === 0) {
      this.entries.delete(deviceId);
      return { deviceId, removed: true };
    }

    return { deviceId, removed: false };
  }

  public getDevice(deviceId: string): PeerDevice | null {
    return this.entries.get(deviceId)?.device ?? null;
  }

  public getDeviceBySocketId(socketId: string): PeerDevice | null {
    const deviceId = this.socketToDevice.get(socketId);
    if (!deviceId) return null;
    return this.getDevice(deviceId);
  }

  public getSocketIds(deviceId: string): string[] {
    const entry = this.entries.get(deviceId);
    return entry ? Array.from(entry.socketIds) : [];
  }

  public listDevices(): PeerDevice[] {
    return Array.from(this.entries.values())
      .map((e) => e.device)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
