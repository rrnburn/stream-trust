import { useEffect } from 'react';
import { useTheme } from 'next-themes';
import { syncStatusBarTheme } from '@/lib/statusBar';

export default function ThemeSync() {
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    if (!resolvedTheme) return;
    const isLight = resolvedTheme === 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isLight ? '#faf9fd' : '#0a0812');
    void syncStatusBarTheme(isLight ? 'light' : 'dark');
  }, [resolvedTheme]);

  return null;
}
