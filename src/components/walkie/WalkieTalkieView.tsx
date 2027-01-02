'use client';

import * as React from 'react';
import { motion } from 'framer-motion';
import {
  Lock,
  Mic,
  MicOff,
  Radio,
  Smartphone,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { WalkieChannel } from '@/types';
import { getAndroidBridge } from '@/lib/networking/androidBridge';
import { walkieAudioEngine } from '@/lib/walkie/walkieAudio';
import {
  joinWalkieChannel,
  startWalkiePtt,
  stopWalkiePtt,
} from '@/hooks/useLocalShareEngine';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

const CHANNELS: WalkieChannel[] = [
  'ch-1',
  'ch-2',
  'ch-3',
  'ch-4',
  'ch-5',
  'ch-6',
  'ch-7',
  'ch-8',
];

export function WalkieTalkieView() {
  const walkieChannel = useLocalShareStore((s) => s.walkieChannel);
  const walkieTargetDeviceId = useLocalShareStore((s) => s.walkieTargetDeviceId);
  const walkieMembers = useLocalShareStore((s) => s.walkieMembers);
  const walkieActiveSpeaker = useLocalShareStore((s) => s.walkieActiveSpeaker);
  const walkieIsTalking = useLocalShareStore((s) => s.walkieIsTalking);
  const walkieMuted = useLocalShareStore((s) => s.walkieMuted);
  const walkieRogerBeep = useLocalShareStore((s) => s.walkieRogerBeep);
  const walkieInputLevel = useLocalShareStore((s) => s.walkieInputLevel);
  const walkieOutputLevel = useLocalShareStore((s) => s.walkieOutputLevel);
  const myId = useLocalShareStore((s) => s.settings.deviceId);
  const setWalkieTargetDeviceId = useLocalShareStore((s) => s.setWalkieTargetDeviceId);
  const setWalkieMuted = useLocalShareStore((s) => s.setWalkieMuted);
  const setWalkieRogerBeep = useLocalShareStore((s) => s.setWalkieRogerBeep);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const [handsFreeLock, setHandsFreeLock] = React.useState(false);
  const [micBlockedBanner, setMicBlockedBanner] = React.useState(false);
  const [audioUnlocked, setAudioUnlocked] = React.useState(false);

  const otherSpeaking =
    Boolean(walkieActiveSpeaker) && walkieActiveSpeaker?.deviceId !== myId;

  const beginTalk = React.useCallback(async () => {
    setAudioUnlocked(true);
    setMicBlockedBanner(false);
    const res = await startWalkiePtt(walkieTargetDeviceId);
    if (!res.ok) {
      if (res.error === 'NEEDS_HTTPS_OR_APP') {
        setMicBlockedBanner(true);
      } else if (res.error === 'ANDROID_MIC_PERMISSION_REQUESTED') {
        pushToast({
          title: 'Allow Microphone Permission',
          description: 'Grant mic access on the Android prompt, then press Talk again.',
          variant: 'warning',
        });
      } else if (res.error) {
        pushToast({
          title: 'Cannot transmit',
          description: res.error,
          variant: 'warning',
        });
      }
    }
  }, [walkieTargetDeviceId, pushToast]);

  const endTalk = React.useCallback(() => {
    stopWalkiePtt();
  }, []);

  // Spacebar PTT + Android Hardware Volume-Down PTT
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !e.repeat &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        void beginTalk();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        if (!handsFreeLock) endTalk();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    const android = getAndroidBridge();
    android?.setHardwarePttEnabled(true);
    window.__onHardwarePtt = (pressed: boolean) => {
      if (pressed) void beginTalk();
      else endTalk();
    };

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      android?.setHardwarePttEnabled(false);
      window.__onHardwarePtt = undefined;
      stopWalkiePtt();
    };
  }, [beginTalk, endTalk, handsFreeLock]);

  const handleUnlockAudio = async () => {
    await walkieAudioEngine.unlockAudio();
    setAudioUnlocked(true);
    pushToast({ title: 'Walkie audio enabled', variant: 'success' });
  };

  const activeLevel = walkieIsTalking ? walkieInputLevel : walkieOutputLevel;
  const otherMembers = walkieMembers.filter((m) => m.id !== myId);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">
            Walkie-Talkie
          </h1>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
            Instant push-to-talk voice across your devices — hold button or Spacebar to speak.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!audioUnlocked ? (
            <Button size="sm" variant="outline" onClick={handleUnlockAudio}>
              <Volume2 className="h-3.5 w-3.5" />
              Enable Audio
            </Button>
          ) : null}
          <Button
            size="sm"
            variant={walkieMuted ? 'destructive' : 'outline'}
            onClick={() => setWalkieMuted(!walkieMuted)}
          >
            {walkieMuted ? (
              <>
                <VolumeX className="h-3.5 w-3.5" />
                Muted
              </>
            ) : (
              <>
                <Volume2 className="h-3.5 w-3.5" />
                Speaker On
              </>
            )}
          </Button>
        </div>
      </div>

      {micBlockedBanner ? (
        <Card className="border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <p className="font-semibold text-sm">
            Microphone blocked by browser on plain HTTP
          </p>
          <p className="mt-1">
            Mobile browsers block microphone access on non-HTTPS LAN URLs (<code>http://192.168.x.x</code>).
            You can still listen here, OR use our <strong>Android App</strong> (native mic works on LAN!)
            or open the HTTPS Vercel link.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <a href="/LocalShare.apk" download="LocalShare.apk">
              <Button size="sm">
                <Smartphone className="h-3.5 w-3.5" />
                Download Android App (.apk)
              </Button>
            </a>
          </div>
        </Card>
      ) : null}

      {/* Channel Selector */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Radio className="h-4 w-4 text-blue-500" />
              Channel
            </CardTitle>
            <Badge variant="primary" className="tabular-nums">
              <Users className="h-3 w-3" />
              {walkieMembers.length} tuned in
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
            {CHANNELS.map((ch, idx) => {
              const active = walkieChannel === ch;
              return (
                <button
                  key={ch}
                  type="button"
                  onClick={() => joinWalkieChannel(ch)}
                  className={`rounded-xl py-2 text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-500/30'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700'
                  }`}
                >
                  CH {idx + 1}
                </button>
              );
            })}
          </div>

          {otherMembers.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-xs text-slate-500 dark:text-zinc-400 mr-1">
                Talk to:
              </span>
              <button
                type="button"
                onClick={() => setWalkieTargetDeviceId(null)}
                className={`rounded-full px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  walkieTargetDeviceId === null
                    ? 'bg-slate-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                    : 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300'
                }`}
              >
                All ({otherMembers.length})
              </button>
              {otherMembers.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setWalkieTargetDeviceId(m.id)}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    walkieTargetDeviceId === m.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300'
                  }`}
                >
                  {m.name}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              No other devices on {walkieChannel.toUpperCase()} yet. Open Walkie on another device!
            </p>
          )}
        </CardContent>
      </Card>

      {/* Main Push-to-Talk Console */}
      <Card className="relative overflow-hidden p-8 flex flex-col items-center text-center">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-1/2 h-56 w-80 -translate-x-1/2 rounded-full bg-blue-500/10 blur-3xl dark:bg-blue-500/15"
        />
        <div className="mb-6 min-h-6">
          {walkieIsTalking ? (
            <Badge variant="danger" className="px-3 py-1 text-xs animate-pulse">
              ON AIR · Transmitting
            </Badge>
          ) : otherSpeaking ? (
            <Badge variant="success" className="px-3 py-1 text-xs animate-pulse">
              {walkieActiveSpeaker?.deviceName} is speaking…
            </Badge>
          ) : (
            <Badge variant="outline" className="px-3 py-1 text-xs">
              Channel Idle · Ready
            </Badge>
          )}
        </div>

        <div className="relative flex items-center justify-center">
          <motion.div
            animate={{
              scale: walkieIsTalking || otherSpeaking ? 1 + activeLevel * 0.35 : 1,
              opacity: walkieIsTalking || otherSpeaking ? 0.35 + activeLevel * 0.4 : 0.15,
            }}
            transition={{ duration: 0.08 }}
            className={`absolute h-52 w-52 rounded-full ${
              walkieIsTalking
                ? 'bg-red-500'
                : otherSpeaking
                ? 'bg-emerald-500'
                : 'bg-blue-500'
            }`}
          />

          <button
            type="button"
            disabled={otherSpeaking}
            onPointerDown={(e) => {
              if (handsFreeLock) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              void beginTalk();
            }}
            onPointerUp={() => {
              if (!handsFreeLock) endTalk();
            }}
            onPointerCancel={() => {
              if (!handsFreeLock) endTalk();
            }}
            onClick={() => {
              if (!handsFreeLock) return;
              if (walkieIsTalking) endTalk();
              else void beginTalk();
            }}
            className={`relative z-10 flex h-44 w-44 flex-col items-center justify-center rounded-full text-white shadow-xl transition-transform select-none touch-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 ${
              walkieIsTalking
                ? 'bg-gradient-to-br from-red-600 to-rose-500 ring-4 ring-red-400/50'
                : otherSpeaking
                ? 'bg-gradient-to-br from-emerald-600 to-teal-500'
                : 'bg-gradient-to-br from-blue-600 to-sky-500 hover:from-blue-500 hover:to-sky-400'
            }`}
          >
            {walkieIsTalking ? (
              <Mic className="h-12 w-12 mb-2" />
            ) : otherSpeaking ? (
              <Volume2 className="h-12 w-12 mb-2" />
            ) : (
              <MicOff className="h-11 w-11 mb-2 opacity-90" />
            )}
            <span className="text-sm font-bold tracking-wide uppercase">
              {walkieIsTalking
                ? handsFreeLock
                  ? 'Tap to Stop'
                  : 'Transmitting'
                : otherSpeaking
                ? 'Listening'
                : handsFreeLock
                ? 'Tap to Talk'
                : 'Hold to Talk'}
            </span>
          </button>
        </div>

        {/* Equalizer / Level Bars */}
        <div className="mt-7 flex h-7 items-end justify-center gap-1.5">
          {[0.25, 0.5, 0.85, 1, 0.85, 0.5, 0.25].map((weight, idx) => {
            const h = Math.max(
              4,
              Math.round(
                (walkieIsTalking || otherSpeaking ? activeLevel * weight : 0.05) * 26
              )
            );
            return (
              <span
                key={idx}
                style={{ height: `${h}px` }}
                className={`w-1.5 rounded-full transition-[height] duration-75 ${
                  walkieIsTalking
                    ? 'bg-red-500'
                    : otherSpeaking
                    ? 'bg-emerald-500'
                    : 'bg-slate-300 dark:bg-zinc-700'
                }`}
              />
            );
          })}
        </div>

        {/* Controls */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-6 border-t border-slate-100 pt-5 w-full dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Lock className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
              Hands-Free Lock
            </span>
            <Switch
              checked={handsFreeLock}
              onCheckedChange={(v) => {
                setHandsFreeLock(v);
                if (!v && walkieIsTalking) endTalk();
              }}
              aria-label="Hands-Free Lock"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
              Roger Beep
            </span>
            <Switch
              checked={walkieRogerBeep}
              onCheckedChange={setWalkieRogerBeep}
              aria-label="Roger Beep"
            />
          </div>
        </div>

        <p className="mt-4 text-[11px] text-slate-400 dark:text-zinc-500">
          Hold <kbd className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] dark:border-zinc-700 dark:bg-zinc-800">Space</kbd> on desktop · Volume Down on Android app
        </p>
      </Card>
    </div>
  );
}
