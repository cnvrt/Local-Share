'use client';

import { useEffect } from 'react';
import type { ThemePreference } from '@/types';
import { useLocalShareStore } from '@/store/useLocalShareStore';

export function applyThemeToDocument(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
  root.classList.toggle('dark', isDark);
}

export function useTheme() {
  const theme = useLocalShareStore((s) => s.settings.theme);
  const updateSettings = useLocalShareStore((s) => s.updateSettings);

  useEffect(() => {
    applyThemeToDocument(theme);
    if (theme !== 'system' || typeof window === 'undefined') return;

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyThemeToDocument('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);

  const setTheme = (next: ThemePreference) => {
    updateSettings({ theme: next });
    applyThemeToDocument(next);
  };

  const toggleTheme = () => {
    const isCurrentlyDark =
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('dark');
    setTheme(isCurrentlyDark ? 'light' : 'dark');
  };

  return { theme, setTheme, toggleTheme };
}
