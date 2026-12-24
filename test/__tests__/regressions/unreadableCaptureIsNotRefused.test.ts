// @vitest-environment happy-dom
/**
 * Nothing short of a real "this is not a purchase" may throw a capture away.
 *
 * Four things used to: the on-device model not being downloaded yet, the model
 * doubting an alert the parser had read perfectly well, the budgets not having
 * loaded, and a refund whose lookup or update failed on a bad connection. The
 * first two remembered the alert as refused for a week. The refund was worse:
 * it was written down as a new purchase, so money coming back counted as
 * money spent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const extractWithAI = vi.fn();
vi.mock('../../../app/lib/ai/aiExtractor', () => ({
  extractWithAI: (...args: unknown[]) => extractWithAI(...args),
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

import { failing, ledger, resetLedger } from '../../captureLedger';
import {
  processNotificationWithAI,
  _clearDedupCacheForTesting,
} from '../../../app/lib/capture/notificationProcessor';
import { CaptureNotSavedError } from '../../../app/lib/capture/captureNotSavedError';

const CATEGORIES = ['Groceries', 'Leisure', 'Other'].map((name) => ({ id: name, name }));
const DAY = 24 * 60 * 60_000;
const POSTED = new Date(2026, 9, 14, 14, 0).getTime();
/** Read by the parser at half confidence, so the model is asked about it. */
const UNCLEAR = 'BMO: $100.00 pending, $250.00 available';

const capture = (rawNotification: string, postedAt = POSTED, categories = CATEGORIES) =>
  processNotificationWithAI(
    'user-1',
    { rawNotification, bankAppId: 'com.bmo.mobile', bankName: 'BMO', notificationTimestamp: postedAt },
    categories,
  );

beforeEach(() => {
  resetLedger();
  localStorage.clear();
  _clearDedupCacheForTesting();
  extractWithAI.mockReset();
  extractWithAI.mockRejectedValue(new Error('model not on this phone'));
});

describe('the on-device model', () => {
  it('not being on the phone yet leaves the purchase waiting in Review', async () => {
    const result = await capture(UNCLEAR);
    expect(result.transactionId).toBeTruthy();
    expect(result.autoAccepted).toBeFalsy();
    expect(ledger.transactions).toHaveLength(1);
    expect(ledger.transactions[0].amount).toBe(100);
  });

  it('doubting an alert with a shop and an amount leaves it in Review', async () => {
    extractWithAI.mockResolvedValue({
      isTransaction: false, vendor: null, amount: 100, suggestedCategory: null,
      rejectionReason: 'Not a purchase', confidence: 0.9, confidenceLabel: 'high',
    });
    const result = await capture(UNCLEAR);
    expect(result.isTransaction).toBe(true);
    expect(result.autoAccepted).toBeFalsy();
    expect(ledger.transactions).toHaveLength(1);
  });

  it('never replaces the amount the parser read', async () => {
    extractWithAI.mockResolvedValue({
      isTransaction: true, vendor: 'Blue Door Cafe', amount: 250, suggestedCategory: null,
      rejectionReason: null, confidence: 0.9, confidenceLabel: 'high',
    });
    await capture(UNCLEAR);
    expect(ledger.transactions[0]).toMatchObject({ vendor: 'Blue Door Cafe', amount: 100 });
  });
});

describe('a capture that arrives before the budgets have loaded', () => {
  it('is kept for another try and saved once they are there', async () => {
    const alert = 'You spent $42.10 at SAFEWAY #4410 with your credit card.';
    await expect(capture(alert, POSTED, [])).rejects.toBeInstanceOf(CaptureNotSavedError);
    expect(ledger.transactions).toHaveLength(0);

    await capture(alert);
    expect(ledger.transactions).toHaveLength(1);
  });
});

describe('a refund on a bad connection', () => {
  const refund = 'Refund of $57.74 from CANADIAN TIRE';
  beforeEach(async () => {
    await capture('You spent $57.74 at CANADIAN TIRE with your credit card.', POSTED - 5 * DAY);
  });

  it.each(['transactions:update', 'transactions:select'])(
    'is kept for another try when %s fails, and never recorded as spending',
    async (request) => {
      expect(ledger.transactions).toHaveLength(1);
      failing.add(request);
      await expect(capture(refund)).rejects.toBeInstanceOf(CaptureNotSavedError);
      expect(ledger.transactions).toHaveLength(1);
      expect(ledger.transactions[0].refunded).toBe(false);

      failing.clear();
      const retried = await capture(refund);
      expect(retried.refundMatched?.vendor).toBe('Canadian Tire');
      expect(ledger.transactions).toHaveLength(1);
      expect(ledger.transactions[0].refunded).toBe(true);
    },
  );
});
