'use client';

import { Copy, QrCode, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { DeviceCard } from './DeviceCard';

export function DeviceGrid() {
  const devices = useLocalShareStore((s) => s.devices);
  const networkInfo = useLocalShareStore((s) => s.networkInfo);
  const setQrModalOpen = useLocalShareStore((s) => s.setQrModalOpen);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const nearbyDevices = devices.filter((d) => !d.isSelf);

  const copyLanUrl = async () => {
    if (!networkInfo?.activeLanUrl) return;
    try {
      await navigator.clipboard.writeText(networkInfo.activeLanUrl);
      pushToast({
        title: 'LAN URL copied',
        description: `Open ${networkInfo.activeLanUrl} on your other device.`,
        variant: 'success',
      });
    } catch {
      // ignore clipboard errors
    }
  };

  if (nearbyDevices.length === 0) {
    return (
      <Card className="relative overflow-hidden p-8 text-center">
        <div className="mx-auto flex max-w-md flex-col items-center">
          <div className="relative mb-5 flex h-20 w-20 items-center justify-center">
            <span className="animate-radar absolute inset-0 rounded-full border-2 border-blue-500/40" />
            <span
              className="animate-radar absolute inset-0 rounded-full border-2 border-sky-400/30"
              style={{ animationDelay: '1.1s' }}
            />
            <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
              <Radio className="h-7 w-7" />
            </div>
          </div>

          <h3 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
            Waiting for nearby devices on your LAN
          </h3>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-zinc-400">
            Open the local address below on your phone, tablet, or another computer connected
            to the same router (Ethernet or Wi-Fi).
          </p>

          {networkInfo?.activeLanUrl ? (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <code className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm font-medium text-slate-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
                {networkInfo.activeLanUrl}
              </code>
              <Button variant="outline" size="sm" onClick={copyLanUrl}>
                <Copy className="h-3.5 w-3.5" />
                Copy
              </Button>
              <Button size="sm" onClick={() => setQrModalOpen(true)}>
                <QrCode className="h-3.5 w-3.5" />
                Show QR Code
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {nearbyDevices.map((device, idx) => (
        <DeviceCard key={device.id} device={device} index={idx} />
      ))}
    </div>
  );
}
