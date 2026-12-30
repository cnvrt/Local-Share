'use client';

import { AlertTriangle, Check, ShieldCheck, X } from 'lucide-react';
import { formatBytes } from '@/lib/utils';
import { acceptIncomingOffer, rejectIncomingOffer } from '@/hooks/useLocalShareEngine';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DeviceIcon } from '@/components/devices/DeviceIcon';

export function IncomingTransferModal() {
  const incomingOffers = useLocalShareStore((s) => s.incomingOffers);
  const current = incomingOffers[0] ?? null;

  if (!current) return null;

  const hasExecutable = current.files.some((f) => f.isExecutableWarning);

  return (
    <Dialog
      open={Boolean(current)}
      onClose={() => rejectIncomingOffer(current.groupId)}
      title="Incoming File Transfer"
      description="Review the sender and files before accepting."
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-100 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
              <DeviceIcon type={current.sender.type} className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {current.sender.name}
                </p>
                {current.sender.isTrusted ? (
                  <Badge variant="success" className="px-1.5 py-0 text-[10px]">
                    <ShieldCheck className="h-3 w-3" />
                    Paired
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                {current.sender.ip} · {current.files.length} file
                {current.files.length > 1 ? 's' : ''} ({formatBytes(current.totalSize)})
              </p>
            </div>
          </div>
        </div>

        {hasExecutable ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              One or more files are executable installers or scripts. Only accept files
              from devices you trust.
            </span>
          </div>
        ) : null}

        <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
          {current.files.map((f) => (
            <div
              key={f.fileId}
              className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 bg-white px-3 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-900"
            >
              <span className="truncate font-medium text-slate-800 dark:text-zinc-200">
                {f.sanitizedName}
              </span>
              <span className="shrink-0 text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                {formatBytes(f.size)}
              </span>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button
            variant="outline"
            onClick={() => rejectIncomingOffer(current.groupId)}
          >
            <X className="h-4 w-4" />
            Reject
          </Button>
          <Button
            variant="success"
            onClick={() => acceptIncomingOffer(current)}
          >
            <Check className="h-4 w-4" />
            Accept & Download
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
