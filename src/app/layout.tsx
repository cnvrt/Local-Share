import type { Metadata } from 'next';
import './globals.css';
import { AppShell } from '@/components/layout/AppShell';

export const metadata: Metadata = {
  title: 'LocalShare — Private Local Network File Sharing',
  description:
    'Fast, private, zero-cloud file sharing across devices on your local network.',
  icons: {
    icon: '/favicon.svg',
  },
};

const themeInitScript = `
(function() {
  try {
    var raw = localStorage.getItem('localshare_settings_v1');
    var theme = raw ? (JSON.parse(raw).theme || 'system') : 'system';
    var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (theme === 'dark' || (theme === 'system' && prefersDark)) {
      document.documentElement.classList.add('dark');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
