'use client';

import * as React from 'react';
import {
  Apple,
  Download,
  ExternalLink,
  Laptop,
  Monitor,
  Smartphone,
  Terminal,
} from 'lucide-react';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';

const GITHUB_RELEASE_BASE =
  'https://github.com/cnvrt/Local-Share/releases/download/latest';

interface OsDownloadItem {
  name: string;
  subtitle: string;
  badge: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
  links: Array<{ label: string; href: string; download?: boolean }>;
}

const OS_DOWNLOADS: OsDownloadItem[] = [
  {
    name: 'Android (APK)',
    subtitle: 'Native Kotlin · ~1.6 MB · Offline Mesh + Cloud P2P + Walkie',
    badge: 'Native',
    icon: Smartphone,
    accent: 'from-emerald-600 to-teal-500',
    links: [
      { label: 'Download .apk', href: '/LocalShare.apk', download: true },
      { label: 'GitHub Mirror', href: `${GITHUB_RELEASE_BASE}/LocalShare.apk` },
    ],
  },
  {
    name: 'Windows (64-bit)',
    subtitle: 'Native C++ / WebView2 · ~0.3 MB Setup / ~0.5 MB Portable',
    badge: 'Native',
    icon: Monitor,
    accent: 'from-blue-600 to-sky-500',
    links: [
      { label: 'Installer (.exe)', href: `${GITHUB_RELEASE_BASE}/LocalShare-Windows-Setup.exe` },
      { label: 'Portable (.exe)', href: `${GITHUB_RELEASE_BASE}/LocalShare-Windows.exe` },
    ],
  },
  {
    name: 'Linux (AppImage & .deb)',
    subtitle: 'Native C++ / WebKitGTK · ~0.1 MB .deb / ~1 MB AppImage',
    badge: 'Native',
    icon: Terminal,
    accent: 'from-amber-600 to-orange-500',
    links: [
      { label: '.AppImage', href: `${GITHUB_RELEASE_BASE}/LocalShare-Linux.AppImage` },
      { label: '.deb', href: `${GITHUB_RELEASE_BASE}/LocalShare-Linux.deb` },
    ],
  },
  {
    name: 'macOS (.dmg)',
    subtitle: 'Native Swift / WKWebView · ~0.4 MB · Universal .dmg',
    badge: 'Native',
    icon: Laptop,
    accent: 'from-zinc-700 to-zinc-900',
    links: [
      { label: 'Download .dmg', href: `${GITHUB_RELEASE_BASE}/LocalShare-macOS.dmg` },
    ],
  },
  {
    name: 'iOS (iPhone & iPad)',
    subtitle: 'Native SwiftUI · Unsigned .ipa (Sideloadly/AltStore), Xcode Source, or Safari Web App',
    badge: 'SwiftUI',
    icon: Apple,
    accent: 'from-violet-600 to-purple-500',
    links: [
      { label: 'Download .ipa', href: `${GITHUB_RELEASE_BASE}/LocalShare-iOS.ipa` },
      { label: 'Xcode Source', href: `${GITHUB_RELEASE_BASE}/LocalShare-iOS-Source.zip` },
    ],
  },
];

export function DownloadAppsModal() {
  const open = useLocalShareStore((s) => s.downloadAppsModalOpen);
  const setOpen = useLocalShareStore((s) => s.setDownloadAppsModalOpen);

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title="Download LocalShare Apps"
      description="Install LocalShare on Android, Windows, Linux, macOS, or iOS for offline & online sharing."
      className="max-w-xl"
    >
      <div className="space-y-3">
        {OS_DOWNLOADS.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.name}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-slate-200 p-3.5 transition-colors hover:border-slate-300 dark:border-zinc-800 dark:hover:border-zinc-700"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${item.accent} text-white`}
                >
                  <Icon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      {item.name}
                    </p>
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                      {item.badge}
                    </Badge>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    {item.subtitle}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {item.links.map((link, idx) => (
                  <a
                    key={link.label}
                    href={link.href}
                    {...(link.download ? { download: true } : { target: '_blank', rel: 'noopener noreferrer' })}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                      idx === 0
                        ? 'bg-blue-600 text-white hover:bg-blue-700'
                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5" />
                    {link.label}
                  </a>
                ))}
              </div>
            </div>
          );
        })}

        <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-500 dark:bg-zinc-950 dark:text-zinc-400">
          <span>All builds are published automatically via GitHub Actions.</span>
          <a
            href="https://github.com/cnvrt/Local-Share/releases"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline dark:text-blue-400 shrink-0"
          >
            All Releases
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </Dialog>
  );
}
