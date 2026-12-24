// @vitest-environment happy-dom
/**
 * The same coffee on two days is two coffees.
 *
 * A bank writes both alerts in the same words, and the pipeline used to treat
 * any purchase at the same shop for the same amount within three days as the
 * first one announced again. A daily bus fare or coffee was recorded once and
 * then dropped, with nothing in Review to say so.
 *
 * The one difference between a repeat and a second purchase is when the alert
 * was posted, so that is what the rule now reads.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../app/lib/ai/aiExtractor', () => ({
  extractWithAI: async () => null,
  aiFindRefundMatch: async () => null,
}));
vi.mock('../../../app/lib/api/apiHelpers', () => ({
  restFetch: async () => ({ ok: true, status: 200, json: async () => [], text: async () => '[]' }),
  REST_BASE: 'https://example.test/rest/v1',
  getAuthHeaders: async () => ({}),
}));
vi.mock('../../../app/lib/api/supabase', async () => ({
  supabase: (await import('../../captureLedger')).fakeSupabase,
  supabaseUrl: 'https://example.test',
  supabaseAnonKey: 'anon',
}));

import { ledger, resetLedger } from '../../captureLedger';
import {
  processNotificationWithAI,
  _clearDedupCacheForTesting,
} from '../../../app/lib/capture/notificationProcessor';

const CATEGORIES = ['Groceries', 'Transport', 'Leisure', 'Other'].map((name) => ({ id: name, name }));
const COFFEE = 'You spent $2.35 at TIM HORTONS #1234 with your credit card.';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Two in the afternoon, so a few hours either way stays on the same day. */
const AFTERNOON = new Date(2026, 9, 14, 14, 0).getTime();

const capture = (postedAt: number, extra: Record<string, unknown> = {}) =>
  processNotificationWithAI(
    'user-1',
    {
      rawNotification: COFFEE,
      bankAppId: 'com.bmo.mobile',
      bankName: 'BMO',
      notificationTimestamp: postedAt,
      ...extra,
    },
    CATEGORIES,
  );

beforeEach(() => {
  resetLedger();
  localStorage.clear();
  _clearDedupCacheForTesting();
});

describe('the same shop and amount again', () => {
  it('is recorded each day it happens, under the day it happened', async () => {
    for (const daysAgo of [3, 2, 1, 0]) await capture(AFTERNOON - daysAgo * DAY);
    expect(ledger.transactions.map((row) => row.date)).toEqual([
      '2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14',
    ]);
  });

  it('is recorded each day after the app has been restarted in between', async () => {
    for (const daysAgo of [2, 1, 0]) {
      _clearDedupCacheForTesting();
      await capture(AFTERNOON - daysAgo * DAY);
    }
    expect(ledger.transactions).toHaveLength(3);
  });

  it('is recorded twice when the two are hours apart on one day', async () => {
    await capture(AFTERNOON - 5 * HOUR);
    await capture(AFTERNOON);
    expect(ledger.transactions).toHaveLength(2);
  });

  it('is recorded twice when a whole day arrives together, from a queue drained later', async () => {
    await capture(AFTERNOON);
    _clearDedupCacheForTesting();
    await capture(AFTERNOON - 5 * HOUR);
    expect(ledger.transactions).toHaveLength(2);
  });
});

describe('one purchase announced more than once', () => {
  it('is recorded once when the bank re-posts it within minutes', async () => {
    await capture(AFTERNOON);
    await capture(AFTERNOON + 4 * MINUTE);
    expect(ledger.transactions).toHaveLength(1);
  });

  it('is recorded once when the same alert is read again after a restart', async () => {
    await capture(AFTERNOON);
    _clearDedupCacheForTesting();
    await capture(AFTERNOON);
    expect(ledger.transactions).toHaveLength(1);
  });

  it('is recorded once when a rescan finds it still in the shade', async () => {
    await capture(AFTERNOON, { fallbackVendor: 'TIM HORTONS', fallbackAmount: 2.35 });
    const again = await capture(AFTERNOON, { fallbackVendor: 'TIM HORTONS', fallbackAmount: 2.35 });
    expect(again.transactionId).toBeUndefined();
    expect(ledger.transactions).toHaveLength(1);
  });

  it('is recorded once when it was already typed in by hand that day', async () => {
    ledger.transactions.push({
      id: 'typed', user_id: 'user-1', vendor: 'Tim Hortons', amount: 2.35, date: '2026-10-14',
      refunded: false, raw_notification: null,
    });
    await capture(AFTERNOON);
    expect(ledger.transactions).toHaveLength(1);
  });
});
