'use client';

import * as React from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ExternalLink,
  History,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { HistoryRecord } from '@/types';
import { getAndroidBridge, openReceivedFile } from '@/lib/networking/androidBridge';
import { clearBrowserHistory, getBrowserHistory } from '@/lib/storage/browserPersistence';
import { formatBytes } from '@/lib/utils';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

export default function HistoryPage() {
  const pushToast = useLocalShareStore((s) => s.pushToast);
  const serverMode = useLocalShareStore((s) => s.serverMode);

  const [records, setRecords] = React.useState<HistoryRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [direction, setDirection] = React.useState<'all' | 'sent' | 'received'>('all');
  const [search, setSearch] = React.useState('');
  const [confirmClear, setConfirmClear] = React.useState(false);

  const loadHistory = React.useCallback(async () => {
    setLoading(true);
    try {
      if (serverMode === 'vercel-cloud') {
        setRecords(getBrowserHistory({ direction, search, limit: 200 }));
        return;
      }
      const qs = new URLSearchParams({
        direction,
        search,
        limit: '200',
      });
      const res = await fetch(`/api/history?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { records: HistoryRecord[] };
        setRecords(data.records);
      }
    } finally {
      setLoading(false);
    }
  }, [direction, search, serverMode]);

  React.useEffect(() => {
    const t = setTimeout(loadHistory, 150);
    return () => clearTimeout(t);
  }, [loadHistory]);

  const handleClearHistory = async () => {
    if (serverMode === 'vercel-cloud') {
      clearBrowserHistory();
      setRecords([]);
      setConfirmClear(false);
      pushToast({ title: 'Transfer history cleared', variant: 'success' });
      return;
    }
    const res = await fetch('/api/history', { method: 'DELETE' });
    if (res.ok) {
      setRecords([]);
      setConfirmClear(false);
      pushToast({ title: 'Transfer history cleared', variant: 'success' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">
            Transfer History
          </h1>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
            {serverMode === 'vercel-cloud'
              ? 'Local browser history of sent and received files.'
              : 'Persistent local SQLite log of sent and received files on this LAN host.'}
          </p>
        </div>

        {records.length > 0 ? (
          confirmClear ? (
            <div className="flex items-center gap-2">
              <Button variant="destructive" size="sm" onClick={handleClearHistory}>
                Confirm Clear All
              </Button>
              <Button variant="outline" size="sm" onClick={() => setConfirmClear(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirmClear(true)}>
              <Trash2 className="h-3.5 w-3.5" />
              Clear History
            </Button>
          )
        ) : null}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-xl border border-slate-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-900">
          {(['all', 'sent', 'received'] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              onClick={() => setDirection(dir)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors cursor-pointer ${
                direction === dir
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              {dir}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search filename or device…"
            className="pl-9"
          />
        </div>
      </div>

      <Card className="overflow-hidden">
        {loading ? (
          <p className="p-8 text-center text-sm text-slate-500">Loading history…</p>
        ) : records.length === 0 ? (
          <div className="p-10 text-center">
            <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
              <History className="h-4 w-4" />
            </div>
            <p className="text-sm text-slate-500 dark:text-zinc-400">
              No transfer records found.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                <tr>
                  <th className="px-4 py-3">File</th>
                  <th className="px-4 py-3">Size</th>
                  <th className="px-4 py-3">Direction</th>
                  <th className="px-4 py-3">Sender → Receiver</th>
                  <th className="px-4 py-3">Date & Time</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {records.map((rec) => (
                  <tr
                    key={rec.id}
                    className="hover:bg-slate-50/60 dark:hover:bg-zinc-900/60"
                  >
                    <td className="px-4 py-3 font-medium text-slate-900 dark:text-zinc-100 max-w-xs truncate">
                      <div className="flex items-center gap-2">
                        <span className="truncate">{rec.fileName}</span>
                        {rec.checksumVerified ? (
                          <span title={rec.checksum ?? 'SHA-256 Verified'}>
                            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-zinc-300 tabular-nums whitespace-nowrap">
                      {formatBytes(rec.fileSize)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-medium ${
                          rec.direction === 'sent'
                            ? 'text-blue-600 dark:text-blue-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {rec.direction === 'sent' ? (
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowDownLeft className="h-3.5 w-3.5" />
                        )}
                        {rec.direction === 'sent' ? 'Sent' : 'Received'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-zinc-300 whitespace-nowrap">
                      {rec.senderName} → {rec.receiverName}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap">
                      {new Date(rec.startedAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={
                            rec.status === 'completed'
                              ? 'success'
                              : rec.status === 'cancelled'
                              ? 'default'
                              : 'danger'
                          }
                        >
                          {rec.status}
                        </Badge>
                        {rec.direction === 'received' &&
                        rec.status === 'completed' &&
                        (rec.savedUri || (rec.savedFileName && getAndroidBridge())) ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            onClick={() =>
                              openReceivedFile({
                                uri: rec.savedUri,
                                savedName: rec.savedFileName ?? rec.fileName,
                                mimeType: rec.mimeType,
                              })
                            }
                          >
                            <ExternalLink className="h-3 w-3" />
                            Open
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
