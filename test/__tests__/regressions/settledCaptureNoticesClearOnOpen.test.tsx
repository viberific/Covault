// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from '../../../app/types';

/**
 * Opening the app clears every capture notice that is not for a purchase
 * still waiting in Review.
 *
 * Filed-automatically notices, "Seen — already on your books" for a
 * recurring charge, and "Filed as …" after a button tap all stayed in the
 * shade after the app was opened. They ask for nothing; the waiting ones are
 * the only notices still asking for something.
 *
 * Nothing in CI posts an Android notification, so the native calls are
 * replaced and their payloads read.
 */

const cancelledAppNotices: number[] = [];
const cancelledListenerNotices: number[] = [];
let sweeps = 0;

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => ({
    cancelCaptureNotification: async ({ id }: { id: number }) => {
      cancelledListenerNotices.push(id);
    },
    clearSettledCaptureNotifications: async () => {
      sweeps++;
      return { cleared: 0 };
    },
  }),
}));

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    cancel: async ({ notifications }: { notifications: Array<{ id: number }> }) => {
      for (const n of notifications) cancelledAppNotices.push(n.id);
    },
  },
}));

const { useClearSettledCaptureNotices } = await import(
  '../../../app/components/Dashboard/useClearSettledCaptureNotices'
);
const { selectSettledCaptures } = await import('../../../app/lib/capture/reviewQueue');

function row(id: string, fields: Partial<Transaction> = {}): Transaction {
  return {
    id,
    user_id: 'me',
    vendor: 'Second Cup',
    amount: 5,
    date: '2026-12-12',
    budget_id: null,
    is_projected: false,
    label: 'Automatic',
    userName: 'Me',
    ...fields,
  } as Transaction;
}

let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  cancelledAppNotices.length = 0;
  cancelledListenerNotices.length = 0;
  sweeps = 0;
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

const flush = () => act(async () => { await Promise.resolve(); });

describe('which captures count as settled', () => {
  it('is every recent capture except the ones waiting in Review', () => {
    const settled = selectSettledCaptures(
      [
        row('waiting'),
        row('filed', { caught_cleared: true }),
        row('auto', { caught_cleared: true, auto_filed: true }),
        row('refund', { amount: -5 }),
        row('manual', { label: 'Manual', caught_cleared: true }),
        row('old', { caught_cleared: true, date: '2026-11-01' }),
      ],
      '2026-12-13',
    );
    expect(settled.map((tx) => tx.id)).toEqual(['filed', 'auto', 'refund']);
  });
});

describe('opening the app', () => {
  it('takes down the notices of settled captures and leaves the waiting ones', async () => {
    // 'k' hashes to 107 and 'w' to 119; 555 is the listener's id in the marker.
    const { unmount } = renderHook(() =>
      useClearSettledCaptureNotices(
        [
          row('k', { caught_cleared: true, raw_notification: 'SECOND CUP $5.00\n<!-- covault:notif-id 555 -->' }),
          row('w', { raw_notification: 'TIM HORTONS $5.00\n<!-- covault:notif-id 666 -->' }),
        ],
        '2026-12-13',
      ),
    );
    await flush();
    expect(cancelledAppNotices).toEqual([107]);
    expect(cancelledListenerNotices).toEqual([555]);
    unmount();
  });

  it('asks the phone to clear the notices with no purchase behind them, each time the app returns', async () => {
    visibility = 'hidden';
    renderHook(() => useClearSettledCaptureNotices([], '2026-12-13'));
    await flush();
    expect(sweeps).toBe(0);

    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(sweeps).toBe(1);

    visibility = 'hidden';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(sweeps).toBe(2);
  });
});

describe('the phone recognises a notice that asks for nothing by the same words it posts', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../../..', rel), 'utf8');
  const LISTENER = read('native/android/NotificationListener.java');
  const QUICK_FILE = read('native/android/QuickFileReceiver.java');

  it('posts every "Seen" and "Filed as" line from the constant the sweep compares against', () => {
    // A notice worded by hand next to the constant would never be cleared.
    expect(LISTENER).not.toMatch(/setContentText\("Seen/);
    expect(LISTENER.match(/setContentText\(SEEN_TEXT\)/g)?.length).toBe(2);
    expect(QUICK_FILE).not.toMatch(/setContentText\("Filed as/);
    expect(QUICK_FILE).toMatch(/setContentText\(FILED_PREFIX \+ category\)/);
  });

  it('never sweeps a "tap to review" notice', () => {
    const sweep = LISTENER.slice(LISTENER.indexOf('static int clearSettledCaptureNotifications'));
    const body = sweep.slice(0, sweep.indexOf('\n    }\n'));
    expect(body).toMatch(/SEEN_TEXT\.equals\(line\) \|\| line\.startsWith\(QuickFileReceiver\.FILED_PREFIX\)/);
    expect(body).not.toMatch(/tap to review/);
  });
});
