'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  FolderOpen,
  History,
  Info,
  QrCode,
  Shield,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { DeviceType, PairedDeviceRecord, ThemePreference, TransportMode } from '@/types';
import {
  clearBrowserHistory,
  getBrowserPairedDevices,
  revokeBrowserPairedDevice,
} from '@/lib/storage/browserPersistence';
import {
  getDirectoryPickerSupport,
  pickDownloadDirectory,
} from '@/lib/networking/fileSystemAccess';
import { refreshNetworkInfo, updateDeviceIdentity } from '@/hooks/useLocalShareEngine';
import { useTheme } from '@/hooks/useTheme';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

export default function SettingsPage() {
  const settings = useLocalShareStore((s) => s.settings);
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const updateSettings = useLocalShareStore((s) => s.updateSettings);
  const networkInfo = useLocalShareStore((s) => s.networkInfo);
  const directoryName = useLocalShareStore((s) => s.directoryName);
  const setDirectoryHandle = useLocalShareStore((s) => s.setDirectoryHandle);
  const setQrModalOpen = useLocalShareStore((s) => s.setQrModalOpen);
  const setDownloadAppsModalOpen = useLocalShareStore((s) => s.setDownloadAppsModalOpen);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const { theme, setTheme } = useTheme();

  const [nameInput, setNameInput] = React.useState(settings.deviceName);
  const [typeInput, setTypeInput] = React.useState<DeviceType>(settings.deviceType);
  const [pairedDevices, setPairedDevices] = React.useState<PairedDeviceRecord[]>([]);
  const [pickerSupport, setPickerSupport] = React.useState<{
    isSupported: boolean;
    reasonIfUnsupported: string | null;
  }>({ isSupported: false, reasonIfUnsupported: null });

  React.useEffect(() => {
    setNameInput(settings.deviceName);
    setTypeInput(settings.deviceType);
  }, [settings.deviceName, settings.deviceType]);

  React.useEffect(() => {
    setPickerSupport(getDirectoryPickerSupport());
  }, []);

  const loadPairedDevices = React.useCallback(async () => {
    if (serverMode === 'vercel-cloud') {
      setPairedDevices(getBrowserPairedDevices());
      return;
    }
    try {
      const res = await fetch('/api/pairing/devices', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { devices: PairedDeviceRecord[] };
        setPairedDevices(data.devices);
      }
    } catch {
      // ignore
    }
  }, [serverMode]);

  React.useEffect(() => {
    loadPairedDevices();
  }, [loadPairedDevices]);

  const handleSaveIdentity = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed) return;
    updateDeviceIdentity(trimmed, typeInput);
    pushToast({
      title: 'Device identity updated',
      description: `Now visible on LAN as "${trimmed}".`,
      variant: 'success',
    });
  };

  const handlePickFolder = async () => {
    try {
      const handle = await pickDownloadDirectory();
      if (handle) {
        setDirectoryHandle(handle);
        pushToast({
          title: 'Download folder selected',
          description: `Incoming files will stream into "${handle.name}".`,
          variant: 'success',
        });
      }
    } catch {
      // user cancelled picker
    }
  };

  const handleRevokePaired = async (deviceId: string) => {
    if (serverMode === 'vercel-cloud') {
      revokeBrowserPairedDevice(deviceId);
      setPairedDevices((prev) => prev.filter((d) => d.deviceId !== deviceId));
      pushToast({ title: 'Paired room removed', variant: 'default' });
      return;
    }
    const res = await fetch('/api/pairing/devices', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    });
    if (res.ok) {
      setPairedDevices((prev) => prev.filter((d) => d.deviceId !== deviceId));
      pushToast({ title: 'Paired device revoked', variant: 'default' });
    }
  };

  const handleSwitchInterface = async (address: string) => {
    const res = await fetch('/api/network/interface', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address }),
    });
    if (res.ok) {
      await refreshNetworkInfo();
      pushToast({
        title: 'Preferred LAN adapter updated',
        description: `Active address set to ${address}`,
        variant: 'success',
      });
    }
  };

  const handleClearHistory = async () => {
    if (serverMode === 'vercel-cloud') {
      clearBrowserHistory();
      pushToast({ title: 'Transfer history cleared', variant: 'success' });
      return;
    }
    const res = await fetch('/api/history', { method: 'DELETE' });
    if (res.ok) {
      pushToast({ title: 'Transfer history cleared', variant: 'success' });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">
          Settings
        </h1>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
          Configure device identity, transfer behavior, theme, and trusted LAN pairings.
        </p>
      </div>

      {/* Security Mode Toggle */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-blue-500" />
            Security &amp; Pairing Mode
          </CardTitle>
          <CardDescription>
            Turn Security OFF for instant open sharing (no 6-character pairing code needed), or ON to require device pairing and manual file acceptance.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
              {settings.securityEnabled ? 'Security Mode: ON' : 'Security Mode: OFF (Simple Mode)'}
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              {settings.securityEnabled
                ? 'Requires 6-character QR pairing code and manual confirmation for incoming files.'
                : 'Anyone on your room/LAN can connect via direct QR link with zero pairing code prompts.'}
            </p>
          </div>
          <Switch
            checked={settings.securityEnabled}
            onCheckedChange={(checked) =>
              updateSettings({
                securityEnabled: checked,
                autoAccept: !checked,
              })
            }
            aria-label="Toggle Security Mode"
          />
        </CardContent>
      </Card>

      {/* Android & Cross-Platform Apps */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Card className="p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold">Offline Apps (All Platforms)</p>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Android APK · Windows · Linux · macOS · iOS
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <a href="/LocalShare.apk" download="LocalShare.apk">
              <Button size="sm" variant="outline">Android</Button>
            </a>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setDownloadAppsModalOpen(true)}
            >
              All OS
            </Button>
          </div>
        </Card>

        <Card className="p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
              <History className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold">Transfer History</p>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                View sent &amp; received file logs
              </p>
            </div>
          </div>
          <Link href="/history">
            <Button size="sm" variant="outline">Open</Button>
          </Link>
        </Card>
      </div>

      {/* Device Identity */}
      <Card>
        <CardHeader>
          <CardTitle>Device Identity</CardTitle>
          <CardDescription>
            Customize how this device appears to others on your local network.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveIdentity} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2 space-y-1.5">
              <label className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                Device Name
              </label>
              <Input
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                maxLength={64}
                placeholder="e.g. Office Desktop"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                Device Type
              </label>
              <select
                value={typeInput}
                onChange={(e) => setTypeInput(e.target.value as DeviceType)}
                className="flex h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="desktop">Desktop</option>
                <option value="laptop">Laptop</option>
                <option value="mobile">Mobile</option>
                <option value="tablet">Tablet</option>
                <option value="server">Server</option>
              </select>
            </div>

            <div className="sm:col-span-3 flex items-center justify-between pt-1">
              <span className="font-mono text-xs text-slate-400">
                ID: {settings.deviceId}
              </span>
              <Button type="submit" size="sm">
                Save Identity
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Transfer Preferences & Download Location */}
      <Card>
        <CardHeader>
          <CardTitle>Transfer Preferences</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
                Automatic Acceptance
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Automatically accept and download incoming files without showing a prompt.
              </p>
            </div>
            <Switch
              checked={settings.autoAccept}
              onCheckedChange={(checked) => updateSettings({ autoAccept: checked })}
              aria-label="Automatic Acceptance"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4 dark:border-zinc-800">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
                Maximum Simultaneous Transfers
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Limit concurrent uploads/downloads to keep mobile browsers responsive.
              </p>
            </div>
            <select
              value={settings.maxSimultaneousTransfers}
              onChange={(e) =>
                updateSettings({ maxSimultaneousTransfers: Number(e.target.value) })
              }
              className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-zinc-800 dark:bg-zinc-950"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n} concurrent
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4 dark:border-zinc-800">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
                Default Transport Mode
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                LAN Direct Stream uses zero temp disk for 1-to-1 transfers.
              </p>
            </div>
            <select
              value={settings.defaultTransportMode}
              onChange={(e) =>
                updateSettings({ defaultTransportMode: e.target.value as TransportMode })
              }
              className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-zinc-800 dark:bg-zinc-950"
            >
              <option value="lan-direct">LAN Direct Stream (Recommended)</option>
              <option value="lan-spool">LAN Chunked Stream</option>
              <option value="webrtc-p2p">WebRTC P2P DataChannel</option>
            </select>
          </div>

          <div className="border-t border-slate-100 pt-4 dark:border-zinc-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
                  Download Location
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {directoryName
                    ? `Streaming directly to folder: "${directoryName}"`
                    : 'Using browser default Downloads folder'}
                </p>
              </div>
              {pickerSupport.isSupported ? (
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" onClick={handlePickFolder}>
                    <FolderOpen className="h-3.5 w-3.5" />
                    Choose Folder
                  </Button>
                  {directoryName ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDirectoryHandle(null)}
                    >
                      Reset
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {pickerSupport.reasonIfUnsupported ? (
              <div className="flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600 dark:bg-zinc-950 dark:text-zinc-400">
                <Info className="h-4 w-4 shrink-0 text-blue-500 mt-0.5" />
                <span>{pickerSupport.reasonIfUnsupported}</span>
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {/* Appearance */}
      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {(['light', 'dark', 'system'] as ThemePreference[]).map((opt) => (
            <Button
              key={opt}
              variant={theme === opt ? 'default' : 'outline'}
              size="sm"
              className="capitalize"
              onClick={() => setTheme(opt)}
            >
              {opt}
            </Button>
          ))}
        </CardContent>
      </Card>

      {/* Local Server & Interfaces */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-blue-500" />
            Local Server & Network Interfaces
          </CardTitle>
          <CardDescription>
            Choose which host network interface is advertised in QR codes and mDNS.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {networkInfo ? (
            <>
              <div className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-zinc-950 space-y-1">
                <p>
                  <strong>Active LAN URL:</strong> {networkInfo.activeLanUrl}
                </p>
                <p>
                  <strong>mDNS Discovery:</strong>{' '}
                  {networkInfo.mdnsStatus === 'active'
                    ? 'Active (_localshare._tcp)'
                    : `Unavailable (${networkInfo.mdnsError})`}
                </p>
              </div>
              <div className="space-y-2">
                {networkInfo.interfaces.map((iface) => (
                  <div
                    key={`${iface.name}-${iface.address}`}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-zinc-800"
                  >
                    <div>
                      <span className="font-semibold">{iface.name}</span> ·{' '}
                      <span className="tabular-nums">{iface.address}</span>
                      {iface.isVirtual ? (
                        <Badge variant="warning" className="ml-2">
                          Virtual
                        </Badge>
                      ) : (
                        <Badge variant="primary" className="ml-2">
                          Physical
                        </Badge>
                      )}
                    </div>
                    {iface.isPreferred ? (
                      <Badge variant="success">Active</Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleSwitchInterface(iface.address)}
                      >
                        Select
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-500">Loading server network info…</p>
          )}
        </CardContent>
      </Card>

      {/* Paired Devices (only shown when Security Mode is ON) */}
      {settings.securityEnabled ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-500" />
                Paired Devices
              </CardTitle>
              <CardDescription>
                Devices paired via QR code or 6-character pairing code.
              </CardDescription>
            </div>
            <Button size="sm" variant="outline" onClick={() => setQrModalOpen(true)}>
              <QrCode className="h-3.5 w-3.5" />
              Pair New
            </Button>
          </CardHeader>
          <CardContent>
            {pairedDevices.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-zinc-400">
                No paired devices yet.
              </p>
            ) : (
              <div className="space-y-2">
                {pairedDevices.map((d) => (
                  <div
                    key={d.deviceId}
                    className="flex items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm dark:border-zinc-800"
                  >
                    <div>
                      <p className="font-medium text-slate-900 dark:text-zinc-100">
                        {d.deviceName}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 capitalize">
                        {d.deviceType} · {d.ip} · Paired {new Date(d.pairedAt).toLocaleDateString()}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                      onClick={() => handleRevokePaired(d.deviceId)}
                    >
                      Revoke
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Danger / Data Management */}
      <Card>
        <CardHeader>
          <CardTitle>Data Management</CardTitle>
        </CardHeader>
        <CardContent className="flex items-center justify-between">
          <p className="text-sm text-slate-600 dark:text-zinc-300">
            {serverMode === 'vercel-cloud'
              ? 'Clear all recorded transfer history from local browser storage.'
              : 'Clear all recorded transfer history from the local SQLite database.'}
          </p>
          <Button variant="destructive" size="sm" onClick={handleClearHistory}>
            <Trash2 className="h-3.5 w-3.5" />
            Clear History
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
