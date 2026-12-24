// @vitest-environment happy-dom
/**
 * A capture puts its own row on screen, and nothing more is fetched.
 *
 * Every alert used to reload the household's whole history: the ones turned
 * down, and the same alerts again each time the shade was re-read.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCaptureRefresh } from '../../../app/hooks/useCaptureRefresh';
import type { AIProcessingResult } from '../../../app/lib/capture/notificationProcessor';

const saved = (id: string): AIProcessingResult => ({ processed: true, isTransaction: true, transactionId: id });
const mount = () => {
  const load = vi.fn(async () => undefined);
  const hook = renderHook(({ user }) => useCaptureRefresh(user, load), { initialProps: { user: 'me' as string | undefined } });
  return { load, hook, report: (...results: AIProcessingResult[]) => act(() => { results.forEach((r) => hook.result.current(r)); }) };
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('fetches nothing for an alert that saved nothing', () => {
  const { load, report } = mount();
  report(
    { processed: true, isTransaction: false, skipReason: 'not_transaction' },
    { processed: false, isTransaction: false, skipReason: 'duplicate_fingerprint' },
    { processed: true, isTransaction: true, skipReason: 'duplicate_recurring' },
  );
  act(() => { vi.advanceTimersByTime(5000); });
  expect(load).not.toHaveBeenCalled();
});

it('fetches a day’s queued purchases in one request', () => {
  const { load, report } = mount();
  report(saved('a'), saved('b'), {
    processed: true, isTransaction: true, refundMatched: { id: 'returned', vendor: 'Gap', amount: 20, date: '2026-12-01' },
  });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(load).toHaveBeenCalledExactlyOnceWith('me', { ids: ['a', 'b', 'returned'] });
});

it('reads everything when a purchase was already saved and may not be on screen', () => {
  const { load, report } = mount();
  report(saved('a'), { processed: true, isTransaction: true, skipReason: 'duplicate_ai' });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(load).toHaveBeenCalledExactlyOnceWith('me', undefined);
});

it('drops a waiting fetch when the person signs out', () => {
  const { load, hook, report } = mount();
  report(saved('a'));
  hook.rerender({ user: undefined });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(load).not.toHaveBeenCalled();
});
