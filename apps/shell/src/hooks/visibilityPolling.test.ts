import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startVisibilityPolling } from './visibilityPolling';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

describe('startVisibilityPolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility('visible');
  });

  afterEach(() => {
    vi.useRealTimers();
    setVisibility('visible');
  });

  it('ticks on the interval while the page is visible', () => {
    const tick = vi.fn();
    const stop = startVisibilityPolling(1_000, tick);

    vi.advanceTimersByTime(3_000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
  });

  it('skips ticks while the page is hidden', () => {
    const tick = vi.fn();
    const stop = startVisibilityPolling(1_000, tick);

    setVisibility('hidden');
    vi.advanceTimersByTime(5_000);
    expect(tick).not.toHaveBeenCalled();
    stop();
  });

  it('refreshes once when the page becomes visible again', () => {
    const tick = vi.fn();
    const stop = startVisibilityPolling(1_000, tick);

    setVisibility('hidden');
    vi.advanceTimersByTime(1_000);
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not listen for visibility changes when refreshOnVisible is false', () => {
    const tick = vi.fn();
    const stop = startVisibilityPolling(1_000, tick, { refreshOnVisible: false });

    document.dispatchEvent(new Event('visibilitychange'));
    expect(tick).not.toHaveBeenCalled();
    stop();
  });

  it('stops the interval and listener on cleanup', () => {
    const tick = vi.fn();
    const stop = startVisibilityPolling(1_000, tick);
    stop();

    vi.advanceTimersByTime(2_000);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(tick).not.toHaveBeenCalled();
  });
});
