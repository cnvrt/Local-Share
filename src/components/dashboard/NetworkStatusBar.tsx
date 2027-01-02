'use client';

import * as React from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  QrCode,
  Users,
  Wifi,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useLocalShareStore } from '@/store/useLocalShareStore';

export function NetworkStatusBar() {
  const networkInfo = useLocalShareStore((s) => s.networkInfo);
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const activeRoomId = useLocalShareStore((s) => s.activeRoomId);
  const devices = useLocalShareStore((s) => s.devices);
  const connectionState = useLocalShareStore((s) => s.connectionState);
  const latencyMs = useLocalShareStore((s) => s.latencyMs);
  const setQrModalOpen = useLocalShareStore((s) => s.setQrModalOpen);
  const setDiagnosticsModalOpen = useLocalShareStore((s) => s.setDiagnosticsModalOpen);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const [isLocalhostView, setIsLocalhostView] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (typeof window !== 'undefined') {
      const h = window.location.hostname;
      setIsLocalhostView(h === 'localhost' || h === '127.0.0.1');
    }
  }, []);

  const connectedCount = devices.length;
  const hasWarnings = (networkInfo?.warnings.length ?? 0) > 0;

  const copyUrl = async () => {
    if (!networkInfo?.activeLanUrl) return;
    try {
      await navigator.clipboard.writeText(networkInfo.activeLanUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      pushToast({
        title: 'LAN Address Copied',
        description: `Open ${networkInfo.activeLanUrl} on any device on your Wi-Fi or Ethernet.`,
        variant: 'success',
      });
    } catch {
      // ignore
    }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                connectionState === 'connected'
                  ? 'bg-emerald-500'
                  : connectionState === 'connecting'
                  ? 'bg-amber-500 animate-pulse'
                  : 'bg-red-500'
              }`}
            />
            <span className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              {connectionState === 'connected'
                ? serverMode === 'vercel-cloud'
                  ? 'Cloud P2P Active'
                  : 'LAN Active'
                : connectionState === 'connecting'
                ? 'Connecting…'
                : 'Disconnected'}
            </span>
          </div>

          <Badge variant="primary" className="tabular-nums">
            <Users className="h-3 w-3" />
            {connectedCount} device{connectedCount === 1 ? '' : 's'} online
          </Badge>

          {latencyMs !== null ? (
            <Badge variant="outline" className="tabular-nums">
              <Activity className="h-3 w-3 text-emerald-500" />
              {latencyMs} ms RTT
            </Badge>
          ) : null}

          {serverMode === 'vercel-cloud' ? (
            <Badge variant="success">WebRTC P2P</Badge>
          ) : networkInfo?.mdnsStatus === 'active' ? (
            <Badge variant="success">mDNS Active</Badge>
          ) : null}

          {serverMode === 'vercel-cloud' && activeRoomId ? (
            <Badge variant="outline" className="font-mono text-[11px]">
              Room {activeRoomId}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {networkInfo?.activeLanUrl ? (
            <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 dark:border-zinc-800 dark:bg-zinc-950">
              <Wifi className="h-3.5 w-3.5 text-blue-500" />
              <code className="text-xs font-medium text-slate-800 dark:text-zinc-200 tabular-nums">
                {networkInfo.activeLanUrl}
              </code>
              <button
                type="button"
                onClick={copyUrl}
                aria-label="Copy LAN URL"
                className="ml-1 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          ) : null}

          <Button variant="outline" size="sm" onClick={() => setQrModalOpen(true)}>
            <QrCode className="h-3.5 w-3.5" />
            QR
          </Button>

          <Button
            variant={hasWarnings ? 'destructive' : 'ghost'}
            size="sm"
            onClick={() => setDiagnosticsModalOpen(true)}
          >
            {hasWarnings ? (
              <AlertTriangle className="h-3.5 w-3.5" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            Diagnostics
          </Button>
        </div>
      </div>

      {isLocalhostView && networkInfo?.activeLanUrl ? (
        <p className="mt-2.5 text-xs text-slate-500 dark:text-zinc-400">
          Other devices on your router (phones, tablets, laptops) should open{' '}
          <span className="font-medium text-slate-700 dark:text-zinc-200">
            {networkInfo.activeLanUrl}
          </span>{' '}
          or scan the QR code.
        </p>
      ) : null}
    </Card>
  );
}
