'use client';

import Link from 'next/link';
import { motion } from 'framer-motion';
import { MessageCircle, Send, ShieldCheck, Wifi } from 'lucide-react';
import type { PeerDevice } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DeviceIcon } from './DeviceIcon';

export function DeviceCard({
  device,
  index = 0,
  selectable = false,
  selected = false,
  onToggleSelect,
}: {
  device: PeerDevice;
  index?: number;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
}) {
  const isBusy = device.status === 'busy';

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, delay: Math.min(index * 0.04, 0.25) }}
    >
      <Card
        onClick={selectable && onToggleSelect ? () => onToggleSelect(device.id) : undefined}
        className={`group relative overflow-hidden p-4 transition-all duration-200 ${
          selectable ? 'cursor-pointer hover:border-blue-400 dark:hover:border-blue-500/60' : ''
        } ${
          selected
            ? 'border-blue-500 ring-2 ring-blue-500/20 dark:border-blue-400'
            : 'hover:-translate-y-0.5 hover:border-blue-400/50 hover:shadow-md dark:hover:border-blue-500/40'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
              <DeviceIcon type={device.type} className="h-5 w-5" />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white dark:border-zinc-900 ${
                  isBusy ? 'bg-amber-500' : 'bg-emerald-500'
                }`}
              />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {device.name}
                </p>
                {device.isTrusted ? (
                  <span title="Paired & Trusted Device">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />
                  </span>
                ) : null}
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-zinc-400 capitalize">
                {device.type} · {device.os} · {device.browser}
              </p>
            </div>
          </div>

          <Badge variant={isBusy ? 'warning' : 'success'} className="shrink-0">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isBusy ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
            />
            {isBusy ? 'Transferring' : 'Online'}
          </Badge>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-zinc-800/80">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
            <Wifi className="h-3.5 w-3.5" />
            <span>{device.ip}</span>
            {!device.sameSubnet ? (
              <Badge variant="warning" className="ml-1 px-1.5 py-0 text-[10px]">
                Diff Subnet
              </Badge>
            ) : null}
          </div>

          {selectable ? (
            <span
              className={`text-xs font-medium ${
                selected
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              {selected ? 'Selected' : 'Select'}
            </span>
          ) : (
            <div className="flex items-center gap-1.5">
              <Link href={`/chat?dm=${encodeURIComponent(device.id)}`}>
                <Button size="sm" variant="ghost" className="h-8 px-2.5 gap-1.5">
                  <MessageCircle className="h-3.5 w-3.5 text-emerald-500" />
                  Chat
                </Button>
              </Link>
              <Link href={`/transfers?to=${encodeURIComponent(device.id)}`}>
                <Button size="sm" variant="secondary" className="h-8 gap-1.5">
                  <Send className="h-3.5 w-3.5" />
                  Send Files
                </Button>
              </Link>
            </div>
          )}
        </div>
      </Card>
    </motion.div>
  );
}
