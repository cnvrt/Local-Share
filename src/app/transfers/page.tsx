'use client';

import * as React from 'react';
import { ArrowLeftRight, Send, Users, Zap } from 'lucide-react';
import type { TransportMode } from '@/types';
import { sendFilesToDevices } from '@/hooks/useLocalShareEngine';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DeviceCard } from '@/components/devices/DeviceCard';
import { DropZone } from '@/components/file-sharing/DropZone';
import { SelectedFilesList } from '@/components/file-sharing/SelectedFilesList';
import { TransferProgressCard } from '@/components/transfers/TransferProgressCard';

const TRANSPORT_OPTIONS: Array<{
  id: TransportMode;
  title: string;
  desc: string;
}> = [
  {
    id: 'lan-direct',
    title: 'LAN Direct Stream',
    desc: 'Zero temp disk on server (1-to-1). Fastest & cleanest.',
  },
  {
    id: 'lan-spool',
    title: 'LAN Chunked Stream',
    desc: 'Resumable 8 MB chunks & multi-device fan-out.',
  },
  {
    id: 'webrtc-p2p',
    title: 'WebRTC P2P',
    desc: 'Browser-to-browser DataChannel over LAN (no internet).',
  },
];

export default function TransfersPage() {
  const devices = useLocalShareStore((s) => s.devices);
  const selectedFiles = useLocalShareStore((s) => s.selectedFiles);
  const selectedTargetIds = useLocalShareStore((s) => s.selectedTargetIds);
  const setSelectedTargetIds = useLocalShareStore((s) => s.setSelectedTargetIds);
  const toggleTargetDevice = useLocalShareStore((s) => s.toggleTargetDevice);
  const defaultMode = useLocalShareStore((s) => s.settings.defaultTransportMode);
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const transfers = useLocalShareStore((s) => s.transfers);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const [transportMode, setTransportMode] = React.useState<TransportMode>(defaultMode);
  const [sending, setSending] = React.useState(false);

  React.useEffect(() => {
    setTransportMode(serverMode === 'vercel-cloud' ? 'webrtc-p2p' : defaultMode);
  }, [defaultMode, serverMode]);

  // Pre-select destination device if ?to=<deviceId> is present
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const to = new URLSearchParams(window.location.search).get('to');
    if (to && !selectedTargetIds.includes(to)) {
      setSelectedTargetIds([to]);
    }
  }, [setSelectedTargetIds]);

  const nearbyDevices = devices.filter((d) => !d.isSelf);
  const transferList = Object.values(transfers).sort((a, b) => b.createdAt - a.createdAt);

  const handleSend = async () => {
    setSending(true);
    const res = await sendFilesToDevices({
      files: selectedFiles,
      targetDeviceIds: selectedTargetIds,
      transportMode,
    });
    setSending(false);

    if (!res.ok) {
      pushToast({
        title: 'Cannot start transfer',
        description: res.error,
        variant: 'error',
      });
    } else {
      pushToast({
        title: 'Transfer request sent',
        description: 'Waiting for the destination device to accept.',
        variant: 'success',
      });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">
          File Transfer Studio
        </h1>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
          {serverMode === 'vercel-cloud'
            ? 'Select files, pick one or multiple devices, and transfer directly via encrypted WebRTC P2P.'
            : 'Select files, pick one or multiple destination devices, and stream directly over your LAN.'}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: File Picker & Selected Queue */}
        <div className="space-y-4 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle>1. Select Files</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <DropZone />
              <SelectedFilesList />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-blue-500" />
                2. Transport Mode
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {TRANSPORT_OPTIONS.map((opt) => {
                const isCloudRestricted =
                  serverMode === 'vercel-cloud' && opt.id !== 'webrtc-p2p';
                const active = transportMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isCloudRestricted}
                    onClick={() => setTransportMode(opt.id)}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      isCloudRestricted
                        ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-zinc-800'
                        : 'cursor-pointer'
                    } ${
                      active
                        ? 'border-blue-500 bg-blue-50/70 ring-2 ring-blue-500/20 dark:border-blue-400 dark:bg-blue-500/10'
                        : !isCloudRestricted
                        ? 'border-slate-200 hover:border-slate-300 dark:border-zinc-800 dark:hover:border-zinc-700'
                        : ''
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                      {opt.title}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                      {isCloudRestricted ? 'Local LAN Host Mode only' : opt.desc}
                    </p>
                  </button>
                );
              })}
            </CardContent>
          </Card>
        </div>

        {/* Right: Destination Devices & Send Button */}
        <div className="space-y-4 lg:col-span-5">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle className="flex items-center gap-2">
                <Users className="h-4 w-4 text-blue-500" />
                3. Destination Devices
              </CardTitle>
              {nearbyDevices.length > 1 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() =>
                    setSelectedTargetIds(
                      selectedTargetIds.length === nearbyDevices.length
                        ? []
                        : nearbyDevices.map((d) => d.id)
                    )
                  }
                >
                  {selectedTargetIds.length === nearbyDevices.length
                    ? 'Deselect all'
                    : 'Select all'}
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-3">
              {nearbyDevices.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500 dark:text-zinc-400">
                  No other devices are currently online. Open LocalShare on another device
                  on your LAN to send files.
                </p>
              ) : (
                <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                  {nearbyDevices.map((device, i) => (
                    <DeviceCard
                      key={device.id}
                      device={device}
                      index={i}
                      selectable
                      selected={selectedTargetIds.includes(device.id)}
                      onToggleSelect={toggleTargetDevice}
                    />
                  ))}
                </div>
              )}

              <Button
                size="lg"
                className="w-full"
                disabled={
                  sending ||
                  selectedFiles.length === 0 ||
                  selectedTargetIds.length === 0
                }
                onClick={handleSend}
              >
                <Send className="h-4 w-4" />
                {sending
                  ? 'Sending Offer…'
                  : selectedFiles.length === 0
                  ? 'Select Files to Send'
                  : selectedTargetIds.length === 0
                  ? 'Select Destination Device'
                  : `Send ${selectedFiles.length} File${
                      selectedFiles.length === 1 ? '' : 's'
                    } to ${selectedTargetIds.length} Device${
                      selectedTargetIds.length === 1 ? '' : 's'
                    }`}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Live Transfers Queue */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
          Transfer Progress ({transferList.length})
        </h2>
        {transferList.length === 0 ? (
          <Card className="p-8 text-center">
            <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10 text-blue-500">
              <ArrowLeftRight className="h-4 w-4" />
            </div>
            <p className="text-sm text-slate-500 dark:text-zinc-400">
              Active and completed transfers for this session will appear here with real-time
              speed, ETA, and SHA-256 verification.
            </p>
          </Card>
        ) : (
          <div className="space-y-3">
            {transferList.map((t) => (
              <TransferProgressCard
                key={`${t.groupId}:${t.fileId}:${t.receiverId}`}
                transfer={t}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
