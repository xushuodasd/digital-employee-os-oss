import { useEffect, useRef, useState } from 'react';

/**
 * Holds an entry screen for at least `delayMs` before it is allowed to reveal
 * the next view. Disabling the gate releases it immediately.
 */
export function useMinimumEntryDelay(enabled: boolean, delayMs: number) {
  const [ready, setReady] = useState(!enabled);
  const previousEnabled = useRef(enabled);

  if (previousEnabled.current !== enabled) {
    previousEnabled.current = enabled;
    if (enabled && ready) {
      setReady(false);
    } else if (!enabled && !ready) {
      setReady(true);
    }
  }

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const timer = window.setTimeout(() => setReady(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [enabled, delayMs]);

  return ready;
}
