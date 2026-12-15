import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMinimumEntryDelay } from './useMinimumEntryDelay';

afterEach(() => vi.useRealTimers());

describe('useMinimumEntryDelay', () => {
  it('holds the entry for the full minimum duration', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useMinimumEntryDelay(true, 5000));

    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(4999));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it('releases immediately when the gate is disabled', () => {
    const { result } = renderHook(() => useMinimumEntryDelay(false, 5000));
    expect(result.current).toBe(true);
  });

  it('starts a fresh hold when the gate is re-enabled', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ enabled }) => useMinimumEntryDelay(enabled, 5000), {
      initialProps: { enabled: false },
    });
    expect(result.current).toBe(true);

    rerender({ enabled: true });
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(5000));
    expect(result.current).toBe(true);
  });
});
