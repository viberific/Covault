import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A repeat of an alert that is not a purchase is reported as such.
 *
 * Brian, Dec 2026: alerts that are not purchases are rightly left out of
 * Covault, "but those notifications still show in my notifications area".
 * Android hands the listener a bank alert again whenever the bank re-posts or
 * updates it, and the listener announces it again each time. The first copy
 * was turned down and its notice taken back; the second was reported as a
 * plain duplicate, which is the one verdict the listener must NOT take a
 * notice down for (it is how a real purchase's notice stays up), so it stayed.
 */

const mockExtractWithAI = vi.fn();
vi.mock('../../../app/lib/ai/aiExtractor', () => ({
  extractWithAI: (...args: unknown[]) => mockExtractWithAI(...args),
  aiFindRefundMatch: async () => null,
}));

vi.mock('../../../app/lib/api/apiHelpers', () => ({
  restFetch: async () => ({ ok: true, status: 200, json: async () => [], text: async () => '[]' }),
  REST_BASE: 'https://example.test/rest/v1',
  getAuthHeaders: async () => ({}),
}));

const inserts: Record<string, unknown[]> = {};
const tableResults: Record<string, { data: unknown[]; error: unknown }> = {};

function tableChain(table: string) {
  const ilikes: Array<[string, string]> = [];
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'then') {
          return (resolvefn: (value: unknown) => unknown) => {
            const result = tableResults[table] ?? { data: [], error: null };
            const data = (result.data as Array<Record<string, unknown>>).filter((row) =>
              ilikes.every(([col, value]) => String(row[col] ?? '').toLowerCase() === value.toLowerCase()),
            );
            return resolvefn({ ...result, data });
          };
        }
        if (prop === 'insert') {
          return (row: unknown) => {
            (inserts[table] ||= []).push(row);
            return chain;
          };
        }
        if (prop === 'ilike') {
          return (col: string, value: string) => {
            ilikes.push([col, value]);
            return chain;
          };
        }
        return () => chain;
      },
    },
  );
  return chain;
}

vi.mock('../../../app/lib/api/supabase', () => ({
  supabase: { from: (table: string) => tableChain(table) },
  supabaseUrl: 'https://example.test',
  supabaseAnonKey: 'anon',
}));

import { processNotificationWithAI, _clearDedupCacheForTesting } from '../../../app/lib/capture/notificationProcessor';

const CATEGORIES = [
  { id: 'cat-groceries', name: 'Groceries' },
  { id: 'cat-other', name: 'Other' },
];

beforeEach(() => {
  for (const key of Object.keys(inserts)) delete inserts[key];
  for (const key of Object.keys(tableResults)) delete tableResults[key];
  _clearDedupCacheForTesting();
  if (typeof localStorage !== 'undefined') localStorage.clear();
  mockExtractWithAI.mockReset();
  mockExtractWithAI.mockResolvedValue(null);
});

const alert = (rawNotification: string) =>
  processNotificationWithAI(
    'user-1',
    { rawNotification, bankAppId: 'com.bmo.mobile', bankName: 'BMO', notificationTimestamp: 1765500000000 },
    CATEGORIES,
  );

const PAYMENT_IN =
  'Payment Received A payment in the amount of $500.00 was received on your credit card ending in 6602.';
const PURCHASE =
  'Credit Card Transaction Alert A transaction in the amount of $55.25 at SAVE ON FOODS 66 was approved on your card ending in 6602.';

describe('a bank alert seen twice', () => {
  it('says the second copy of a non-purchase was already turned down', async () => {
    const first = await alert(PAYMENT_IN);
    expect(first.skipReason).toBe('not_transaction');

    const second = await alert(PAYMENT_IN);
    expect(second.isTransaction).toBe(false);
    expect(second.alreadyRejected).toBe(true);
  });

  it('does not say so for the second copy of a real purchase', async () => {
    const first = await alert(PURCHASE);
    expect(first.isTransaction).toBe(true);

    const second = await alert(PURCHASE);
    expect(second.skipReason).toBe('duplicate_fingerprint');
    expect(second.alreadyRejected).toBeFalsy();
  });
});

describe('the listener', () => {
  it('takes its notice down for a repeat of a non-purchase too', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const listener = readFileSync(resolve(__dirname, '../../../app/hooks/useNotificationListener.ts'), 'utf8');
    // Nothing in CI posts an Android notification, so the wiring is read.
    expect(listener).toMatch(
      /result\.skipReason === 'not_transaction' \|\| result\.alreadyRejected === true\)\s*\{\s*void cancelCaptureNotification\(event\.capture_notification_id\)/,
    );
  });
});
