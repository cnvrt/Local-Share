'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ExternalLink,
  History,
  MessageCircle,
  Pencil,
  Radio,
  Send,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { HistoryRecord } from '@/types';
import { getAndroidBridge, openReceivedFile } from '@/lib/networking/androidBridge';
import { getBrowserHistory } from '@/lib/storage/browserPersistence';
import { formatBytes, formatRelativeTime } from '@/lib/utils';
import { updateDeviceIdentity } from '@/hooks/useLocalShareEngine';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { DeviceGrid } from '@/components/devices/DeviceGrid';
import { ReceivePanel } from '@/components/transfers/ReceivePanel';
import { TransferProgressCard } from '@/components/transfers/TransferProgressCard';
import { NetworkStatusBar } from './NetworkStatusBar';

export function DashboardView() {
  const devices = useLocalShareStore((s) => s.devices);
  const transfers = useLocalShareStore((s) => s.transfers);
  const selfDevice = useLocalShareStore((s) => s.selfDevice);
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const deviceName = useLocalShareStore((s) => s.settings.deviceName);
  const deviceType = useLocalShareStore((s) => s.settings.deviceType);

  const [recentHistory, setRecentHistory] = React.useState<HistoryRecord[]>([]);
  const [editingName, setEditingName] = React.useState(false);
  const [nameDraft, setNameDraft] = React.useState(deviceName);

  React.useEffect(() => {
    setNameDraft(deviceName);
  }, [deviceName]);

  const activeTransfers = Object.values(transfers)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 4);

  const fetchHistory = React.useCallback(async () => {
    if (serverMode === 'vercel-cloud') {
      setRecentHistory(getBrowserHistory({ limit: 5 }));
      return;
    }
    try {
      const res = await fetch('/api/history?limit=5', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { records: HistoryRecord[] };
        setRecentHistory(data.records);
      }
    } catch {
      // ignore
    }
  }, [serverMode]);

  React.useEffect(() => {
    fetchHistory();
  }, [fetchHistory, Object.keys(transfers).length]);

  const nearbyCount = devices.filter((d) => !d.isSelf).length;

  return (
    <div className="space-y-6">
      {/* Hero Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          {editingName ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = nameDraft.trim();
                if (trimmed) updateDeviceIdentity(trimmed, deviceType);
                setEditingName(false);
              }}
              className="flex items-center gap-2"
            >
              <Input
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                maxLength={64}
                autoFocus
                className="h-9 max-w-xs"
              />
              <Button type="submit" size="icon" className="h-9 w-9" aria-label="Save name">
                <Check className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-9 w-9"
                onClick={() => setEditingName(false)}
                aria-label="Cancel rename"
              >
                <X className="h-4 w-4" />
              </Button>
            </form>
          ) : (
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">
                Welcome, {selfDevice?.name ?? deviceName}
              </h1>
              <button
                type="button"
                onClick={() => setEditingName(true)}
                aria-label="Rename this device"
                title="Rename this device"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
            {nearbyCount > 0
              ? `${nearbyCount} nearby device${nearbyCount > 1 ? 's' : ''} discovered on your local network.`
              : 'Ready to discover devices on your router (Ethernet & Wi-Fi).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href="/transfers">
            <Button>
              <Send className="h-4 w-4" />
              Send Files
            </Button>
          </Link>
          <Link href="/chat">
            <Button variant="secondary">
              <MessageCircle className="h-4 w-4 text-emerald-500" />
              Chat
            </Button>
          </Link>
          <Link href="/walkie">
            <Button variant="secondary">
              <Radio className="h-4 w-4 text-blue-500" />
              Walkie-Talkie
            </Button>
          </Link>
          <Link href="/settings">
            <Button variant="outline" size="icon" aria-label="Settings">
              <Settings className="h-4 w-4" />
            </Button>
          </Link>
        </div>
      </div>

      {/* Network Status Bar */}
      <NetworkStatusBar />

      {/* Nearby Devices */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
            Nearby Devices
          </h2>
          <span className="text-xs text-slate-500 dark:text-zinc-400">
            Real-time LAN presence
          </span>
        </div>
        <DeviceGrid />
      </section>

      {/* Receive Files & Active Transfers */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ReceivePanel />

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
            <CardTitle>Active & Recent Session Transfers</CardTitle>
            <Link
              href="/transfers"
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Open Transfer Studio
              <ArrowRight className="h-3 w-3" />
            </Link>
          </CardHeader>
          <CardContent>
            {activeTransfers.length > 0 ? (
              <div className="space-y-3">
                {activeTransfers.map((t) => (
                  <TransferProgressCard
                    key={`${t.groupId}:${t.fileId}:${t.receiverId}`}
                    transfer={t}
                  />
                ))}
              </div>
            ) : (
              <div className="py-6 text-center">
                <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10 text-blue-500">
                  <Send className="h-4 w-4" />
                </div>
                <p className="text-sm text-slate-500 dark:text-zinc-400">
                  No active transfers in this session.
                </p>
                <Link href="/transfers" className="mt-3 inline-block">
                  <Button size="sm" variant="secondary">
                    <Send className="h-3.5 w-3.5" />
                    Start a Transfer
                  </Button>
                </Link>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Persistent History */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-blue-500" />
            <CardTitle>Recent Transfer History</CardTitle>
          </div>
          <Link
            href="/history"
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            View All
            <ArrowRight className="h-3 w-3" />
          </Link>
        </CardHeader>
        <CardContent>
          {recentHistory.length === 0 ? (
            <div className="py-6 text-center">
              <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                <History className="h-4 w-4" />
              </div>
              <p className="text-sm text-slate-500 dark:text-zinc-400">
                No completed transfers recorded yet.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {recentHistory.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                        item.direction === 'sent'
                          ? 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400'
                          : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
                      }`}
                    >
                      {item.direction === 'sent' ? (
                        <ArrowUpRight className="h-4 w-4" />
                      ) : (
                        <ArrowDownLeft className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-zinc-100">
                        {item.fileName}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        {item.direction === 'sent'
                          ? `To ${item.receiverName}`
                          : `From ${item.senderName}`}{' '}
                        · {formatBytes(item.fileSize)} · {formatRelativeTime(item.startedAt)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {item.direction === 'received' &&
                    item.status === 'completed' &&
                    (item.savedUri || (item.savedFileName && getAndroidBridge())) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() =>
                          openReceivedFile({
                            uri: item.savedUri,
                            savedName: item.savedFileName ?? item.fileName,
                            mimeType: item.mimeType,
                          })
                        }
                      >
                        <ExternalLink className="h-3 w-3" />
                        Open
                      </Button>
                    ) : null}
                    {item.checksumVerified ? (
                      <ShieldCheck className="h-4 w-4 text-emerald-500" />
                    ) : null}
                    <Badge
                      variant={
                        item.status === 'completed'
                          ? 'success'
                          : item.status === 'cancelled'
                          ? 'default'
                          : 'danger'
                      }
                    >
                      {item.status}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
