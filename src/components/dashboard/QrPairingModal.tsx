'use client';

import * as React from 'react';
import jsQR from 'jsqr';
import { Camera, Check, Copy, KeyRound, RefreshCw } from 'lucide-react';
import type { PairingCreateResponse } from '@/types';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { joinCloudRoom } from '@/hooks/useLocalShareEngine';
import { upsertBrowserPairedDevice } from '@/lib/storage/browserPersistence';
import { useLocalShareStore } from '@/store/useLocalShareStore';

export function QrPairingModal() {
  const open = useLocalShareStore((s) => s.qrModalOpen);
  const setOpen = useLocalShareStore((s) => s.setQrModalOpen);
  const settings = useLocalShareStore((s) => s.settings);
  const securityEnabled = settings.securityEnabled;
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const activeRoomId = useLocalShareStore((s) => s.activeRoomId);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const [tab, setTab] = React.useState<'show' | 'enter'>('show');
  const [session, setSession] = React.useState<PairingCreateResponse | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [secondsLeft, setSecondsLeft] = React.useState(0);
  const [manualCode, setManualCode] = React.useState('');
  const [verifying, setVerifying] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const generateSession = React.useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (activeRoomId) params.set('roomId', activeRoomId);
      if (!securityEnabled) params.set('simple', '1');
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await fetch(`/api/pairing/create${qs}`, { method: 'POST' });
      if (!res.ok) throw new Error('Failed to generate QR code');
      const data = (await res.json()) as PairingCreateResponse;
      setSession(data);
      if (data.roomId && serverMode === 'vercel-cloud') {
        joinCloudRoom(data.roomId);
      }
      setSecondsLeft(Math.max(0, Math.floor((data.expiresAt - Date.now()) / 1000)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create QR session');
    } finally {
      setLoading(false);
    }
  }, [activeRoomId, securityEnabled, serverMode]);

  React.useEffect(() => {
    if (open && tab === 'show') {
      generateSession();
    }
  }, [open, tab, generateSession]);

  React.useEffect(() => {
    if (!open || !session) return;
    const timer = setInterval(() => {
      const rem = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
    }, 1000);
    return () => clearInterval(timer);
  }, [open, session]);

  const verifyPayload = async (payload: { token?: string; code?: string }) => {
    setVerifying(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/pairing/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          deviceId: settings.deviceId,
          deviceName: settings.deviceName,
          deviceType: settings.deviceType,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Pairing verification failed');
      }
      if (data.roomId && serverMode === 'vercel-cloud') {
        joinCloudRoom(data.roomId);
        upsertBrowserPairedDevice({
          deviceId: data.roomId,
          deviceName: `Room ${data.roomId}`,
          deviceType: 'desktop',
          ip: 'Cloud P2P',
          pairedAt: Date.now(),
          lastSeen: Date.now(),
        });
      }
      pushToast({
        title: 'Device paired successfully',
        description:
          serverMode === 'vercel-cloud'
            ? 'Joined shared room for direct WebRTC P2P transfer.'
            : 'This device is now marked as trusted.',
        variant: 'success',
      });
      setManualCode('');
      setOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Pairing failed');
    } finally {
      setVerifying(false);
    }
  };

  const handleQrPhotoScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable');
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imageData.data, imageData.width, imageData.height);
        if (!decoded?.data) {
          setErrorMsg('No QR code detected in that photo. Try entering the 6-character code.');
          return;
        }
        const scannedUrl = new URL(decoded.data);
        const token = scannedUrl.searchParams.get('pair');
        if (!token) {
          setErrorMsg('QR code does not contain a LocalShare pairing token.');
          return;
        }
        verifyPayload({ token });
      } catch {
        setErrorMsg('Unable to decode QR photo. Enter the 6-character code manually.');
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.src = objectUrl;
  };

  const copyCode = async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText(session.code);
      pushToast({ title: 'Pairing code copied', variant: 'success' });
    } catch {
      // ignore
    }
  };

  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title={securityEnabled ? 'QR Code Device Pairing' : 'Open on Phone / Share Link'}
      description={
        securityEnabled
          ? 'Connect and trust another device using a temporary single-use token.'
          : 'Scan this QR code or open the link on another device — no pairing code needed.'
      }
    >
      <div className="space-y-4">
        {securityEnabled ? (
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-zinc-800">
            <button
              type="button"
              onClick={() => setTab('show')}
              className={`rounded-lg py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                tab === 'show'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-100'
                  : 'text-slate-600 dark:text-zinc-400'
              }`}
            >
              Show QR Code
            </button>
            <button
              type="button"
              onClick={() => setTab('enter')}
              className={`rounded-lg py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                tab === 'enter'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-100'
                  : 'text-slate-600 dark:text-zinc-400'
              }`}
            >
              Pair This Device
            </button>
          </div>
        ) : null}

        {!securityEnabled || tab === 'show' ? (
          <div className="flex flex-col items-center space-y-4">
            {session?.qrDataUrl ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs">
                <img
                  src={session.qrDataUrl}
                  alt="LocalShare QR Pairing Code"
                  className="h-52 w-52"
                />
              </div>
            ) : (
              <div className="flex h-56 w-56 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50 text-xs text-slate-400 dark:border-zinc-800 dark:bg-zinc-950">
                {loading ? 'Generating QR…' : 'QR unavailable'}
              </div>
            )}

            {session ? (
              <div className="w-full space-y-2 text-center">
                {securityEnabled ? (
                  <div className="flex items-center justify-center gap-2">
                    <span className="font-mono text-xl font-bold tracking-widest text-slate-900 dark:text-zinc-100">
                      {session.code}
                    </span>
                    <Button variant="ghost" size="icon" onClick={copyCode} aria-label="Copy code">
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                ) : null}
                <p className="text-xs text-slate-500 dark:text-zinc-400 break-all">
                  {session.url}
                </p>
                <div className="flex items-center justify-center gap-3 pt-1">
                  {securityEnabled ? (
                    <>
                      <span className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                        {secondsLeft > 0
                          ? `Expires in ${mins}:${String(secs).padStart(2, '0')}`
                          : 'Expired'}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={generateSession}
                        disabled={loading}
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                        Regenerate
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(session.url);
                          pushToast({ title: 'Link copied', variant: 'success' });
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copy Link
                    </Button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                Enter 6-character pairing code
              </label>
              <div className="flex gap-2">
                <Input
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value.toUpperCase())}
                  placeholder="e.g. ABC-123"
                  maxLength={7}
                  className="font-mono uppercase tracking-wider"
                />
                <Button
                  onClick={() => verifyPayload({ code: manualCode })}
                  disabled={verifying || manualCode.replace(/[^A-Z0-9]/gi, '').length < 6}
                >
                  <Check className="h-4 w-4" />
                  Verify
                </Button>
              </div>
            </div>

            <div className="relative flex items-center py-1">
              <div className="flex-grow border-t border-slate-200 dark:border-zinc-800" />
              <span className="mx-3 text-xs text-slate-400">or</span>
              <div className="flex-grow border-t border-slate-200 dark:border-zinc-800" />
            </div>

            <div className="space-y-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={handleQrPhotoScan}
              />
              <Button
                variant="outline"
                className="w-full"
                onClick={() => fileInputRef.current?.click()}
                disabled={verifying}
              >
                <Camera className="h-4 w-4" />
                Scan QR Code via Camera / Photo
              </Button>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                Works on both HTTPS and plain HTTP LAN connections without requiring live
                camera streaming permissions.
              </p>
            </div>
          </div>
        )}

        {errorMsg ? (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
            {errorMsg}
          </div>
        ) : null}

        {securityEnabled ? (
          <div className="flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500 dark:bg-zinc-950 dark:text-zinc-400">
            <KeyRound className="h-4 w-4 shrink-0 text-blue-500" />
            <span>
              QR codes contain only your address and a 5-minute single-use token. You can
              turn Security Mode off anytime in Settings.
            </span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
