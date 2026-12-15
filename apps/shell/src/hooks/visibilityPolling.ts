/**
 * Shared polling cadence. Hidden tabs never poll, and returning to the tab
 * refreshes immediately so users do not wait for the next tick.
 */
export const POLL_INTERVALS = {
  /** Live runs and streams that need near real-time progress. */
  live: 800,
  /** Configuration and health screens. */
  standard: 10_000,
  /** Ambient desktop surfaces. */
  relaxed: 30_000,
} as const;

export type VisibilityPollingOptions = {
  refreshOnVisible?: boolean;
};

/**
 * Starts a visibility-aware interval and returns its cleanup function.
 * The callback runs every intervalMs while the page is visible, and once when
 * the page becomes visible again (unless refreshOnVisible is false).
 */
export function startVisibilityPolling(
  intervalMs: number,
  onTick: () => void,
  { refreshOnVisible = true }: VisibilityPollingOptions = {},
): () => void {
  const timer = window.setInterval(() => {
    if (document.visibilityState === 'hidden') {
      return;
    }
    onTick();
  }, intervalMs);

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      return;
    }
    onTick();
  };
  if (refreshOnVisible) {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return () => {
    window.clearInterval(timer);
    if (refreshOnVisible) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}
