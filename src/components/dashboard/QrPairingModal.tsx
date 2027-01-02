'use client';

import * as React from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  Check,
  Copy,
  Image as ImageIcon,
  KeyRound,
  RefreshCw,
  ScanLine,
  StopCircle,
} from 'lucide-react';
import type { PairingCreateResponse } from '@/types';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { joinCloudRoom } from '@/hooks/useLocalShareEngine';
import { getAndroidBridge, getDesktopBridge } from '@/lib/networking/androidBridge';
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

  const [tab, setTab] = React.useState<'show' | 'scan'>('show');
  const [session, setSession] = React.useState<PairingCreateResponse | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [secondsLeft, setSecondsLeft] = React.useState(0);
  const [manualCode, setManualCode] = React.useState('');
  const [verifying, setVerifying] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [cameraActive, setCameraActive] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const scanTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  const stopCameraScanner = React.useCallback(() => {
    if (scanTimerRef.current) {
      clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  React.useEffect(() => {
    if (!open || tab !== 'scan') {
      stopCameraScanner();
    }
  }, [open, tab, stopCameraScanner]);

  React.useEffect(() => () => stopCameraScanner(), [stopCameraScanner]);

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
      void generateSession();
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

  const verifyPayload = React.useCallback(
    async (payload: { token?: string; code?: string }) => {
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
        stopCameraScanner();
        setOpen(false);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Pairing failed');
      } finally {
        setVerifying(false);
      }
    },
    [
      settings.deviceId,
      settings.deviceName,
      settings.deviceType,
      serverMode,
      pushToast,
      stopCameraScanner,
      setOpen,
    ]
  );

  const handleDecodedQrText = React.useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed) return;
      stopCameraScanner();
      setErrorMsg(null);

      try {
        const scannedUrl = new URL(trimmed);
        const token = scannedUrl.searchParams.get('pair');
        const room = scannedUrl.searchParams.get('room');

        if (token) {
          await verifyPayload({ token });
          return;
        }
        if (room) {
          joinCloudRoom(room);
          pushToast({
            title: `Joined Room ${room}`,
            description: 'Connected to shared LocalShare room.',
            variant: 'success',
          });
          setOpen(false);
          return;
        }

        if (scannedUrl.protocol === 'http:' || scannedUrl.protocol === 'https:') {
          const android = getAndroidBridge();
          const desktop = getDesktopBridge();
          if (android?.connectToServerUrl) {
            android.connectToServerUrl(scannedUrl.toString());
            setOpen(false);
            return;
          }
          if (desktop?.switchServer) {
            await desktop.switchServer({
              mode: 'custom',
              customUrl: scannedUrl.toString(),
            });
            setOpen(false);
            return;
          }
          window.location.href = scannedUrl.toString();
          return;
        }
      } catch {
        // Not a URL — check if it's a 6-char pairing code
        const norm = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (norm.length === 6) {
          await verifyPayload({ code: norm });
          return;
        }
      }

      setErrorMsg('QR code does not contain a valid LocalShare link or pairing code.');
    },
    [stopCameraScanner, verifyPayload, pushToast, setOpen]
  );

  const startCameraScanner = async () => {
    setErrorMsg(null);
    const android = getAndroidBridge();
    if (android?.hasCameraPermission && !android.hasCameraPermission()) {
      android.requestCameraPermission?.();
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg(
        'Live camera preview requires HTTPS or app mode. Use "Scan QR from Photo" below.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      requestAnimationFrame(async () => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => {});

        scanTimerRef.current = setInterval(() => {
          const v = videoRef.current;
          const canvas = canvasRef.current;
          if (!v || !canvas || v.readyState < 2 || v.videoWidth === 0) return;

          canvas.width = v.videoWidth;
          canvas.height = v.videoHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = jsQR(imgData.data, imgData.width, imgData.height);
          if (decoded?.data) {
            void handleDecodedQrText(decoded.data);
          }
        }, 160);
      });
    } catch {
      stopCameraScanner();
      setErrorMsg(
        'Camera permission denied or unavailable. Use "Scan QR from Photo" below.'
      );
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
          setErrorMsg('No QR code detected in that image.');
          return;
        }
        void handleDecodedQrText(decoded.data);
      } catch {
        setErrorMsg('Unable to decode QR photo.');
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
      onClose={() => {
        stopCameraScanner();
        setOpen(false);
      }}
      title={securityEnabled ? 'QR Code Device Pairing' : 'QR Connect & Scanner'}
      description={
        securityEnabled
          ? 'Connect and trust another device using a temporary single-use token.'
          : 'Show your QR code or scan another device QR to connect instantly.'
      }
    >
      <div className="space-y-4">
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
            Show QR
          </button>
          <button
            type="button"
            onClick={() => setTab('scan')}
            className={`rounded-lg py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              tab === 'scan'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-100'
                : 'text-slate-600 dark:text-zinc-400'
            }`}
          >
            Scan QR
          </button>
        </div>

        {tab === 'show' ? (
          <div className="flex flex-col items-center space-y-4">
            {session?.qrDataUrl ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs">
                <img
                  src={session.qrDataUrl}
                  alt="LocalShare QR Code"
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
            {/* Live Camera Scanner */}
            <div className="space-y-2.5">
              {cameraActive ? (
                <div className="relative overflow-hidden rounded-2xl border border-blue-500/40 bg-black">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="h-60 w-full object-cover"
                  />
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="h-40 w-40 rounded-2xl border-2 border-sky-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
                  </div>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={stopCameraScanner}
                    className="absolute bottom-3 right-3"
                  >
                    <StopCircle className="h-3.5 w-3.5" />
                    Stop
                  </Button>
                </div>
              ) : (
                <Button
                  className="w-full"
                  onClick={() => void startCameraScanner()}
                  disabled={verifying}
                >
                  <ScanLine className="h-4 w-4" />
                  Start Live Camera QR Scanner
                </Button>
              )}
              <canvas ref={canvasRef} className="hidden" />
            </div>

            {/* Photo / Gallery Fallback */}
            <div>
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
                <ImageIcon className="h-4 w-4" />
                Scan QR from Camera Photo / Gallery
              </Button>
            </div>

            {securityEnabled ? (
              <div className="space-y-2 pt-1 border-t border-slate-200 dark:border-zinc-800">
                <label className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                  Or enter 6-character pairing code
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
                    onClick={() => void verifyPayload({ code: manualCode })}
                    disabled={verifying || manualCode.replace(/[^A-Z0-9]/gi, '').length < 6}
                  >
                    <Check className="h-4 w-4" />
                    Verify
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                <Camera className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                Point camera at another LocalShare QR code to join its room or LAN server.
              </p>
            )}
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
