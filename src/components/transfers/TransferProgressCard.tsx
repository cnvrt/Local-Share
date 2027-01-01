'use client';

import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Download,
  ExternalLink,
  RotateCcw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { TransferFileState } from '@/types';
import {
  getAndroidBridge,
  getDesktopBridge,
  openReceivedFile,
} from '@/lib/networking/androidBridge';
import { formatBytes, formatEta, formatSpeed } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { cancelTransferLeg, retryTransferLeg } from '@/hooks/useLocalShareEngine';

function StatusBadge({ status }: { status: TransferFileState['status'] }) {
  switch (status) {
    case 'completed':
      return <Badge variant="success">Completed</Badge>;
    case 'transferring':
      return <Badge variant="primary">Transferring</Badge>;
    case 'accepted':
      return <Badge variant="primary">Connecting…</Badge>;
    case 'pending_acceptance':
      return <Badge variant="warning">Waiting Acceptance</Badge>;
    case 'rejected':
      return <Badge variant="danger">Declined</Badge>;
    case 'cancelled':
      return <Badge variant="default">Cancelled</Badge>;
    case 'failed':
      return <Badge variant="danger">Failed</Badge>;
    default:
      return <Badge>{status}</Badge>;
  }
}

function transportLabel(mode: TransferFileState['transportMode']): string {
  switch (mode) {
    case 'lan-direct':
      return 'Direct Stream (0 Disk)';
    case 'lan-spool':
      return 'Chunked LAN Stream';
    case 'webrtc-p2p':
      return 'WebRTC P2P';
  }
}

export function TransferProgressCard({ transfer }: { transfer: TransferFileState }) {
  const isSent = transfer.direction === 'sent';
  const isActive =
    transfer.status === 'pending_acceptance' ||
    transfer.status === 'accepted' ||
    transfer.status === 'transferring';
  const canRetry =
    transfer.status === 'failed' || transfer.status === 'cancelled';

  const checksumDisplay =
    transfer.serverChecksum ?? transfer.senderChecksum ?? transfer.receiverChecksum;
  const displayName = transfer.savedFileName ?? transfer.sanitizedName;
  const canOpenReceived =
    !isSent &&
    transfer.status === 'completed' &&
    Boolean(
      transfer.savedUri ||
        (transfer.savedPath && getDesktopBridge()) ||
        transfer.previewUrl ||
        (transfer.savedFileName && getAndroidBridge()) ||
        getAndroidBridge()
    );

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              isSent
                ? 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400'
                : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
            }`}
          >
            {isSent ? (
              <ArrowUpRight className="h-4 w-4" />
            ) : (
              <ArrowDownLeft className="h-4 w-4" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {displayName}
              </p>
              <StatusBadge status={transfer.status} />
              <Badge variant="outline" className="text-[11px]">
                {transportLabel(transfer.transportMode)}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
              {isSent
                ? `To ${transfer.receiverName}`
                : `From ${transfer.senderName}`}{' '}
              · <span className="tabular-nums">{formatBytes(transfer.fileSize)}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canOpenReceived ? (
            <Button
              variant="success"
              size="sm"
              className="h-8 gap-1.5"
              onClick={() =>
                openReceivedFile({
                  uri: transfer.savedUri,
                  savedName: displayName,
                  savedPath: transfer.savedPath,
                  mimeType: transfer.mimeType,
                  previewUrl: transfer.previewUrl,
                })
              }
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open
            </Button>
          ) : null}

          {!isSent &&
          transfer.downloadUrl &&
          (transfer.status === 'transferring' || transfer.status === 'completed') ? (
            <a
              href={transfer.downloadUrl}
              download={transfer.sanitizedName}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Download className="h-3.5 w-3.5" />
              Save
            </a>
          ) : null}

          {isActive ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/40"
              onClick={() =>
                cancelTransferLeg(transfer.groupId, transfer.fileId, transfer.receiverId)
              }
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </Button>
          ) : null}

          {canRetry ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                className="h-8"
                onClick={() =>
                  retryTransferLeg(transfer.groupId, transfer.fileId, transfer.receiverId)
                }
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry
              </Button>
              {transfer.transportMode === 'webrtc-p2p' ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={() =>
                    retryTransferLeg(
                      transfer.groupId,
                      transfer.fileId,
                      transfer.receiverId,
                      'lan-spool'
                    )
                  }
                >
                  Retry via LAN Stream
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      <div className="mt-3 space-y-1.5">
        <Progress
          value={transfer.progress}
          barClassName={
            transfer.status === 'completed'
              ? 'from-emerald-500 to-teal-500'
              : transfer.status === 'failed' || transfer.status === 'rejected'
              ? 'from-red-500 to-rose-500'
              : undefined
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
          <span>
            {formatBytes(transfer.bytesTransferred)} / {formatBytes(transfer.totalBytes)} (
            {Math.round(transfer.progress)}%)
          </span>

          {transfer.status === 'transferring' ? (
            <span>
              {formatSpeed(transfer.speedBps)} · ETA {formatEta(transfer.etaSeconds)}
            </span>
          ) : transfer.status === 'completed' ? (
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
              {transfer.checksumVerified ? (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  SHA-256 Verified
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Transfer complete
                </>
              )}
            </span>
          ) : transfer.errorMessage ? (
            <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400">
              <XCircle className="h-3.5 w-3.5" />
              {transfer.errorMessage}
            </span>
          ) : null}
        </div>

        {checksumDisplay ? (
          <p className="truncate font-mono text-[11px] text-slate-400 dark:text-zinc-500">
            SHA-256: {checksumDisplay}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
