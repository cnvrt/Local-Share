'use client';

import { Check, Download, X } from 'lucide-react';
import { formatBytes } from '@/lib/utils';
import { acceptIncomingOffer, rejectIncomingOffer } from '@/hooks/useLocalShareEngine';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { TransferProgressCard } from './TransferProgressCard';

export function ReceivePanel() {
  const incomingOffers = useLocalShareStore((s) => s.incomingOffers);
  const transfers = useLocalShareStore((s) => s.transfers);
  const autoAccept = useLocalShareStore((s) => s.settings.autoAccept);
  const updateSettings = useLocalShareStore((s) => s.updateSettings);

  const incomingTransfers = Object.values(transfers)
    .filter((t) => t.direction === 'received')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 5);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <div className="flex items-center gap-2">
          <Download className="h-4 w-4 text-emerald-500" />
          <CardTitle>Receive Files</CardTitle>
          {incomingOffers.length > 0 ? (
            <Badge variant="warning">{incomingOffers.length} pending</Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500 dark:text-zinc-400">Auto-accept</span>
          <Switch
            checked={autoAccept}
            onCheckedChange={(checked) => updateSettings({ autoAccept: checked })}
            aria-label="Toggle automatic file acceptance"
          />
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {incomingOffers.map((offer) => (
          <div
            key={offer.groupId}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-500/30 dark:bg-amber-500/10"
          >
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {offer.sender.name} wants to send {offer.files.length} file
                {offer.files.length > 1 ? 's' : ''}
              </p>
              <p className="text-xs text-slate-600 dark:text-zinc-300 tabular-nums">
                {offer.files.map((f) => f.sanitizedName).join(', ')} ·{' '}
                {formatBytes(offer.totalSize)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => rejectIncomingOffer(offer.groupId)}
              >
                <X className="h-3.5 w-3.5" />
                Reject
              </Button>
              <Button
                size="sm"
                variant="success"
                onClick={() => acceptIncomingOffer(offer)}
              >
                <Check className="h-3.5 w-3.5" />
                Accept
              </Button>
            </div>
          </div>
        ))}

        {incomingTransfers.length > 0 ? (
          <div className="space-y-2.5">
            {incomingTransfers.map((t) => (
              <TransferProgressCard
                key={`${t.groupId}:${t.fileId}:${t.receiverId}`}
                transfer={t}
              />
            ))}
          </div>
        ) : incomingOffers.length === 0 ? (
          <div className="py-6 text-center">
            <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-500">
              <Download className="h-4 w-4" />
            </div>
            <p className="text-sm text-slate-500 dark:text-zinc-400">
              Ready to receive. Incoming file requests from nearby devices will appear here.
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
