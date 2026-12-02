import { useEffect, useState } from 'react';

export const STARTUP_TIMEOUT_MS = 5000;

// Startup is a one-time gate, never a screen shown during source refreshes.
export function useStartupReady(ready: boolean) {
  const [finished, setFinished] = useState(false);

  useEffect(() => {
    if (finished) return;
    if (ready) {
      setFinished(true);
      return;
    }
    const timer = window.setTimeout(() => setFinished(true), STARTUP_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [ready, finished]);

  return finished;
}