'use client';

import * as React from 'react';
import { CheckCircle2, Globe, Laptop, Loader2, Server, Wifi } from 'lucide-react';
import {
  getDesktopBridge,
  type DesktopServerState,
} from '@/lib/networking/androidBridge';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export function ServerSwitcherModal() {
  const open = useLocalShareStore((s) => s.serverSwitcherModalOpen);
  const setOpen = useLocalShareStore((s) => s.setServerSwitcherModalOpen);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const [state, setState] = React.useState<DesktopServerState | null>(null);
  const [customUrl, setCustomUrl] = React.useState('');
  const [switching, setSwitching] = React.useState<'cloud' | 'local' | 'custom' | null>(null);

  const refreshState = React.useCallback(async () => {
    const desktop = getDesktopBridge();
    if (!desktop?.getServerState) return;
    try {
      const s = await desktop.getServerState();
      setState(s);
    } catch {
      // ignore
    }
  }, []);

  React.useEffect(() => {
    if (open) {
      void refreshState();
    }
  }, [open, refreshState]);

  const handleSwitch = async (mode: 'cloud' | 'local' | 'custom') => {
    const desktop = getDesktopBridge();
    if (!desktop?.switchServer) return;
    if (mode === 'custom' && !customUrl.trim()) {
      pushToast({
        title: 'Enter a LAN URL',
        description: 'Example: http://192.168.1.10:3456',
        variant: 'warning',
      });
      return;
    }

    setSwitching(mode);
    try {
      const res = await desktop.switchServer({
        mode,
        customUrl: mode === 'custom' ? customUrl.trim() : undefined,
      });
      if (!res.ok) {
        pushToast({
          title: 'Could not switch server',
          description: res.error || 'Connection unavailable.',
          variant: 'warning',
        });
      } else {
        setOpen(false);
      }
    } finally {
      setSwitching(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title="Switch LocalShare Server"
      description="Cloud mode is default when online. Local LAN Host runs offline over Wi-Fi / Ethernet."
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950">
          <span className="flex items-center gap-2 text-slate-600 dark:text-zinc-300">
            <span
              className={`h-2 w-2 rounded-full ${
                state?.online ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            {state?.online ? 'Internet Connected' : 'Offline / No Internet'}
          </span>
          <Badge variant="outline" className="text-[11px] capitalize">
            Active: {state?.activeMode || 'loading'}
          </Badge>
        </div>

        {/* Cloud Online Card */}
        <button
          type="button"
          onClick={() => handleSwitch('cloud')}
          disabled={switching !== null}
          className={`w-full flex items-center justify-between gap-3 rounded-2xl border p-4 text-left transition-all cursor-pointer ${
            state?.activeMode === 'cloud'
              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-500/10'
              : 'border-slate-200 hover:border-blue-300 dark:border-zinc-800 dark:hover:border-zinc-700'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-sky-500 text-white">
              <Globe className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Cloud Online (Default)
                </p>
                {state?.activeMode === 'cloud' ? (
                  <CheckCircle2 className="h-4 w-4 text-blue-500 shrink-0" />
                ) : null}
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-zinc-400">
                local-share-ten.vercel.app · Global Chat &amp; WebRTC P2P
              </p>
            </div>
          </div>
          {switching === 'cloud' ? (
            <Loader2 className="h-4 w-4 animate-spin text-blue-500 shrink-0" />
          ) : null}
        </button>

        {/* Local LAN Host Card */}
        <button
          type="button"
          onClick={() => handleSwitch('local')}
          disabled={switching !== null}
          className={`w-full flex items-center justify-between gap-3 rounded-2xl border p-4 text-left transition-all cursor-pointer ${
            state?.activeMode === 'local'
              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-500/10'
              : 'border-slate-200 hover:border-emerald-300 dark:border-zinc-800 dark:hover:border-zinc-700'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-600 to-teal-500 text-white">
              <Wifi className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Host Local LAN Server
                </p>
                {state?.activeMode === 'local' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                ) : null}
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-zinc-400">
                {state?.lanUrl
                  ? `${state.lanUrl} · Offline & Direct Streaming`
                  : 'Zero Internet · Fast Wi-Fi / Ethernet HTTP Streaming'}
              </p>
            </div>
          </div>
          {switching === 'local' ? (
            <Loader2 className="h-4 w-4 animate-spin text-emerald-500 shrink-0" />
          ) : null}
        </button>

        {/* Custom LAN URL */}
        <div className="rounded-2xl border border-slate-200 p-3.5 space-y-2.5 dark:border-zinc-800">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-zinc-200">
            <Server className="h-3.5 w-3.5 text-violet-500" />
            Connect to Another PC / Custom LAN URL
          </div>
          <div className="flex gap-2">
            <Input
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="http://192.168.1.6:3456"
              className="h-9 text-xs"
            />
            <Button
              size="sm"
              onClick={() => handleSwitch('custom')}
              disabled={switching !== null || !customUrl.trim()}
              className="h-9 shrink-0"
            >
              {switching === 'custom' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Laptop className="h-3.5 w-3.5" />
              )}
              Connect
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
