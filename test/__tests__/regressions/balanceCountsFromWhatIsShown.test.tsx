// @vitest-environment happy-dom
/**
 * The balance counts on from the figure it is showing.
 *
 * It took its starting point from the last render that had changed the total,
 * one change behind. After 100 had counted down to 50, adding a $10 purchase
 * made it leap to 95 and fall to 40.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAnimatedNumber } from '../../../app/hooks/useAnimatedNumber';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
});
afterEach(() => vi.useRealTimers());

function mount() {
  const shown: number[] = [];
  const hook = renderHook(({ target }) => {
    const value = useAnimatedNumber(target);
    shown.push(value);
    return value;
  }, { initialProps: { target: 100 } });
  const change = (target: number, ms: number) => {
    shown.length = 0;
    hook.rerender({ target });
    act(() => { vi.advanceTimersByTime(ms); });
    return [...shown];
  };
  return { hook, change };
}

it('never rises on the way down to a second, lower total', () => {
  const { hook, change } = mount();
  change(50, 1000);
  expect(hook.result.current).toBe(50);
  const second = change(40, 1000);
  expect(Math.max(...second)).toBe(50);
  expect(hook.result.current).toBe(40);
});

it('carries on from mid-count when a change interrupts it', () => {
  const { hook, change } = mount();
  change(50, 120);
  const midway = hook.result.current;
  expect(midway).toBeLessThan(100);
  expect(midway).toBeGreaterThan(50);
  expect(Math.max(...change(40, 1000))).toBeLessThanOrEqual(midway);
});
