import { isNativePlatform } from '@/lib/platform';

/**
 * Configure the native status bar so the WebView does not draw underneath it.
 * Combined with CSS env(safe-area-inset-*) this prevents content overlap on Android.
 */
export async function syncStatusBarTheme(theme: 'light' | 'dark'): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    await StatusBar.setStyle({ style: theme === 'light' ? Style.Dark : Style.Light });
    await StatusBar.setBackgroundColor({ color: theme === 'light' ? '#faf9fd' : '#0a0812' });
  } catch {
    // Plugin not available (web preview) — safe to ignore
  }
}

export async function initStatusBar(): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    const { StatusBar } = await import('@capacitor/status-bar');
    // Don't let the WebView render behind the status bar
    await StatusBar.setOverlaysWebView({ overlay: false });
    await syncStatusBarTheme('dark');
  } catch {
    // Plugin not available (web preview) — safe to ignore
  }
}
