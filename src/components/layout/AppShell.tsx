'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeftRight,
  Download,
  LayoutDashboard,
  MessageCircle,
  Moon,
  QrCode,
  Radio,
  Server,
  Settings,
  Shield,
  Sun,
  X,
} from 'lucide-react';
import { useLocalShareEngine } from '@/hooks/useLocalShareEngine';
import { useTheme } from '@/hooks/useTheme';
import { getAndroidBridge, getDesktopBridge } from '@/lib/networking/androidBridge';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Button } from '@/components/ui/button';
import { IncomingTransferModal } from '@/components/transfers/IncomingTransferModal';
import { NetworkDiagnosticsModal } from '@/components/dashboard/NetworkDiagnosticsModal';
import { QrPairingModal } from '@/components/dashboard/QrPairingModal';
import { DownloadAppsModal } from './DownloadAppsModal';
import { Logo } from './Logo';
import { ServerSwitcherModal } from './ServerSwitcherModal';

const NAV_ITEMS = [
  { href: '/', label: 'Home', icon: LayoutDashboard },
  { href: '/transfers', label: 'Files', icon: ArrowLeftRight },
  { href: '/chat', label: 'Chat', icon: MessageCircle },
  { href: '/walkie', label: 'Walkie', icon: Radio },
  { href: '/settings', label: 'Settings', icon: Settings },
];

function getPageTitle(pathname: string): string {
  if (pathname === '/' || pathname === '/dashboard') return 'Dashboard';
  if (pathname.startsWith('/transfers')) return 'File Transfer Studio';
  if (pathname.startsWith('/chat')) return 'Chat';
  if (pathname.startsWith('/walkie')) return 'Walkie-Talkie';
  if (pathname.startsWith('/history')) return 'Transfer History';
  if (pathname.startsWith('/settings')) return 'Settings';
  return 'LocalShare';
}

export function AppShell({ children }: { children: React.ReactNode }) {
  useLocalShareEngine();
  const pathname = usePathname();
  const { toggleTheme } = useTheme();

  const deviceName = useLocalShareStore((s) => s.settings.deviceName);
  const securityEnabled = useLocalShareStore((s) => s.settings.securityEnabled);
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const connectionState = useLocalShareStore((s) => s.connectionState);
  const walkieActiveSpeaker = useLocalShareStore((s) => s.walkieActiveSpeaker);
  const setQrModalOpen = useLocalShareStore((s) => s.setQrModalOpen);
  const setServerSwitcherModalOpen = useLocalShareStore((s) => s.setServerSwitcherModalOpen);
  const setDownloadAppsModalOpen = useLocalShareStore((s) => s.setDownloadAppsModalOpen);
  const toasts = useLocalShareStore((s) => s.toasts);
  const dismissToast = useLocalShareStore((s) => s.dismissToast);
  const transfers = useLocalShareStore((s) => s.transfers);
  const chatUnreadByConv = useLocalShareStore((s) => s.chatUnreadByConv);

  const [isDesktopApp, setIsDesktopApp] = React.useState(false);
  const [isAndroidApp, setIsAndroidApp] = React.useState(false);

  React.useEffect(() => {
    setIsDesktopApp(Boolean(getDesktopBridge()));
    setIsAndroidApp(Boolean(getAndroidBridge()));
  }, []);

  const totalUnreadChat = Object.values(chatUnreadByConv).reduce((a, b) => a + b, 0);

  const activeTransferCount = Object.values(transfers).filter(
    (t) => t.status === 'transferring' || t.status === 'accepted' || t.status === 'pending_acceptance'
  ).length;

  const isNavActive = (href: string) => {
    if (href === '/') return pathname === '/' || pathname === '/dashboard';
    return pathname.startsWith(href);
  };

  return (
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex flex-col md:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 border-r border-slate-200/80 bg-white/80 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-950/80">
        <div className="flex h-16 items-center px-5 border-b border-slate-200/70 dark:border-zinc-800/70">
          <Link href="/">
            <Logo />
          </Link>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isNavActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? 'border-blue-200/70 bg-blue-50/90 text-blue-700 shadow-2xs dark:border-blue-500/25 dark:bg-blue-500/15 dark:text-blue-300'
                    : 'border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.href === '/transfers' && activeTransferCount > 0 ? (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-blue-600 px-1.5 text-[11px] font-semibold text-white">
                    {activeTransferCount}
                  </span>
                ) : null}
                {item.href === '/chat' && totalUnreadChat > 0 ? (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-[11px] font-semibold text-white">
                    {totalUnreadChat}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-200/70 p-4 space-y-2.5 dark:border-zinc-800/70">
          <button
            type="button"
            onClick={() => setDownloadAppsModalOpen(true)}
            className="w-full flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-slate-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-blue-500/40 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Download className="h-3.5 w-3.5 text-blue-500" />
              Download Apps
            </span>
            <span className="rounded-md bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-blue-600 dark:text-blue-400">
              5 OS
            </span>
          </button>

          <div className="rounded-xl bg-slate-50 p-3 dark:bg-zinc-900">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              This Device
            </p>
            <p className="mt-0.5 truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
              {deviceName}
            </p>
            <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400">
              <span
                className={`h-2 w-2 rounded-full ${
                  connectionState === 'connected'
                    ? 'bg-emerald-500'
                    : connectionState === 'connecting'
                    ? 'bg-amber-500'
                    : 'bg-red-500'
                }`}
              />
              <span className="capitalize">{connectionState}</span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 md:pl-64 flex flex-col min-h-screen pb-20 md:pb-0">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200/80 bg-white/80 px-4 sm:px-6 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-950/80">
          <div className="flex items-center gap-3 md:hidden">
            <Link href="/">
              <Logo className="h-8 w-8" />
            </Link>
          </div>

          <div className="hidden md:flex items-center gap-3">
            <span className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              {getPageTitle(pathname)}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connectionState === 'connected'
                    ? 'bg-emerald-500'
                    : connectionState === 'connecting'
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-red-500'
                }`}
              />
              {serverMode === 'vercel-cloud' ? 'Cloud P2P · WebRTC' : 'Local LAN Host'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {isDesktopApp || isAndroidApp ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (isDesktopApp) setServerSwitcherModalOpen(true);
                  else getAndroidBridge()?.openServerSwitcher();
                }}
              >
                <Server className="h-3.5 w-3.5 text-blue-500" />
                <span>{serverMode === 'vercel-cloud' ? 'Cloud' : 'Local LAN'}</span>
              </Button>
            ) : null}

            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDownloadAppsModalOpen(true)}
              className="md:hidden"
              aria-label="Download Apps"
            >
              <Download className="h-4 w-4" />
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setQrModalOpen(true)}
            >
              {securityEnabled ? (
                <Shield className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <QrCode className="h-3.5 w-3.5" />
              )}
              <span>{securityEnabled ? 'Pair / QR' : 'QR'}</span>
            </Button>

            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label="Toggle dark or light theme"
            >
              <Sun className="h-4 w-4 hidden dark:block" />
              <Moon className="h-4 w-4 block dark:hidden" />
            </Button>
          </div>
        </header>

        {walkieActiveSpeaker ? (
          <Link
            href="/walkie"
            className="mx-auto mt-3 flex w-[calc(100%-2rem)] max-w-6xl items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
          >
            <span className="flex items-center gap-2">
              <Radio className="h-3.5 w-3.5 animate-pulse" />
              <strong>{walkieActiveSpeaker.deviceName}</strong> is speaking on{' '}
              {walkieActiveSpeaker.channel.toUpperCase()}
            </span>
            <span className="underline">Open Walkie</span>
          </Link>
        ) : null}

        <main className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">{children}</main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="fixed bottom-0 inset-x-0 z-30 flex h-16 items-center justify-around border-t border-slate-200 bg-white/95 backdrop-blur-md md:hidden dark:border-zinc-800 dark:bg-zinc-950/95">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`relative flex flex-col items-center gap-1 px-3 py-1 text-[11px] font-medium ${
                active
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              {active ? (
                <span className="absolute -top-2 h-0.5 w-8 rounded-full bg-blue-500" />
              ) : null}
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
              {item.href === '/transfers' && activeTransferCount > 0 ? (
                <span className="absolute top-0.5 right-2 h-2 w-2 rounded-full bg-blue-600" />
              ) : null}
              {item.href === '/chat' && totalUnreadChat > 0 ? (
                <span className="absolute top-0.5 right-2 h-2 w-2 rounded-full bg-emerald-600" />
              ) : null}
            </Link>
          );
        })}
      </nav>

      {/* Global Modals & Toasts */}
      <IncomingTransferModal />
      <QrPairingModal />
      <NetworkDiagnosticsModal />
      <ServerSwitcherModal />
      <DownloadAppsModal />

      <div className="fixed bottom-20 right-4 z-50 flex flex-col gap-2 md:bottom-5 max-w-sm w-full pointer-events-none px-4 sm:px-0">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              className="pointer-events-auto flex items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {t.title}
                </p>
                {t.description ? (
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                    {t.description}
                  </p>
                ) : null}
              </div>
              {t.actionLabel && t.onAction ? (
                <Button
                  size="sm"
                  variant="success"
                  className="h-7 shrink-0 px-2.5 text-xs"
                  onClick={() => {
                    t.onAction?.();
                    dismissToast(t.id);
                  }}
                >
                  {t.actionLabel}
                </Button>
              ) : null}
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                className="rounded p-1 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
