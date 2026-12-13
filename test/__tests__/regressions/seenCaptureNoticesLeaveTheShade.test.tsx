// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from '../../../app/types';

/**
 * A capture notice leaves the Android shade once the purchase has been shown
 * on the Review page, not only once it has been filed.
 *
 * The household opened the app, read Review, and still had every purchase's
 * "Expense captured!" sitting in the shade, because a notice came down only
 * when its purchase was filed, cleared or deleted. Seeing it is what the
 * notice asked for.
 *
 * Nothing in CI posts an Android notification, so the two native calls are
 * replaced and their payloads read: the app's own notice is cancelled by an id
 * hashed from the row, the listener's by the id in the row's marker.
 */

const cancelledAppNotices: number[] = [];
const cancelledListenerNotices: number[] = [];
const scheduled: number[] = [];

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => ({
    cancelCaptureNotification: async ({ id }: { id: number }) => {
      cancelledListenerNotices.push(id);
    },
  }),
}));

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    cancel: async ({ notifications }: { notifications: Array<{ id: number }> }) => {
      for (const n of notifications) cancelledAppNotices.push(n.id);
    },
    checkPermissions: async () => ({ display: 'granted' }),
    requestPermissions: async () => ({ display: 'granted' }),
    schedule: async ({ notifications }: { notifications: Array<{ id: number }> }) => {
      for (const n of notifications) scheduled.push(n.id);
    },
  },
}));

const { useClearSeenCaptureNotices } = await import(
  '../../../app/components/review/useClearSeenCaptureNotices'
);
const { sendExpenseCapturedNotification } = await import('../../../app/lib/native/appNotifications');

function capture(id: string, raw?: string): Transaction {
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
    raw_notification: raw ?? null,
  } as Transaction;
}

let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  cancelledAppNotices.length = 0;
  cancelledListenerNotices.length = 0;
  scheduled.length = 0;
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const flush = () => act(async () => { await Promise.resolve(); });

describe('opening Review', () => {
  it('takes down both notices for every purchase it shows', async () => {
    // 'a' and 'b' hash to 97 and 98; 4242 is the listener's id in the marker.
    renderHook(() =>
      useClearSeenCaptureNotices([
        capture('a', 'TIM HORTONS $5.00\n<!-- covault:notif-id 4242 -->'),
        capture('b'),
      ]),
    );
    await flush();
    expect(cancelledAppNotices.sort()).toEqual([97, 98]);
    expect(cancelledListenerNotices).toEqual([4242]);
  });

  it('leaves them alone while the phone is put down with Review open, and clears them on return', async () => {
    visibility = 'hidden';
    renderHook(() => useClearSeenCaptureNotices([capture('c')]));
    await flush();
    expect(cancelledAppNotices).toEqual([]);

    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(cancelledAppNotices).toEqual([99]);
  });

  it('reaches the listener notice when a purchase that arrived on screen gains its marker on reload', async () => {
    const { rerender } = renderHook(({ rows }) => useClearSeenCaptureNotices(rows), {
      initialProps: { rows: [capture('d')] },
    });
    await flush();
    rerender({ rows: [capture('d', 'SECOND CUP $5.00\n<!-- covault:notif-id 777 -->')] });
    await flush();
    expect(cancelledListenerNotices).toEqual([777]);
  });
});

describe('a purchase seen in Review before its notice went up', () => {
  it('gets no notice at all', async () => {
    renderHook(() => useClearSeenCaptureNotices([capture('e')]));
    await flush();
    const posted = await sendExpenseCapturedNotification('e', 'Second Cup', 5, null, {
      app_notifications_enabled: true,
    } as Parameters<typeof sendExpenseCapturedNotification>[4]);
    expect(posted).toBe(false);
    expect(scheduled).toEqual([]);

    // A purchase nobody has looked at yet is still announced.
    expect(await sendExpenseCapturedNotification('f', 'Second Cup', 5, null, {
      app_notifications_enabled: true,
    } as Parameters<typeof sendExpenseCapturedNotification>[4])).toBe(true);
    expect(scheduled).toEqual([102]);
  });
});
