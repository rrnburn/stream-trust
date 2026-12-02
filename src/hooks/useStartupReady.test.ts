import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStartupReady } from './useStartupReady';

describe('startup gate', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits for initial data and releases as soon as it is ready', () => {
    const { result, rerender } = renderHook(({ ready }) => useStartupReady(ready), {
      initialProps: { ready: false },
    });
    expect(result.current).toBe(false);
    rerender({ ready: true });
    expect(result.current).toBe(true);
  });

  it('releases after five seconds even if initialization never settles', () => {
    const { result } = renderHook(() => useStartupReady(false));
    act(() => vi.advanceTimersByTime(4999));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it('does not return to startup when sources refresh later', () => {
    const { result, rerender } = renderHook(({ ready }) => useStartupReady(ready), {
      initialProps: { ready: true },
    });
    expect(result.current).toBe(true);
    rerender({ ready: false });
    expect(result.current).toBe(true);
  });

  it('clears the watchdog when unmounted', () => {
    const { unmount } = renderHook(() => useStartupReady(false));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});