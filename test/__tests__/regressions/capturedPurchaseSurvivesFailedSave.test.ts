import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A captured purchase whose save fails must be tried again, not dropped.
 *
 * By the time the pipeline saves a capture, the bank's own alert may already be
 * gone from the tray and the phone's native queue already emptied, so the copy
 * parked in pendingCaptureQueue.ts is the only one left. The pipeline used to
 * answer a failed save — no signal, a token rotating mid-request, a database
 * hiccup — with an ordinary result, which the queue read as "handled" and
 * released. The purchase was gone, with Covault's own "captured" notification
 * still promising it.
 */

vi.mock('../../../app/lib/ai/aiExtractor', () => ({
  extractWithAI: async () => null,
  aiFindRefundMatch: async () => null,
}));

vi.mock('../../../app/lib/api/apiHelpers', () => ({
  restFetch: async () => ({ ok: true, status: 200, json: async () => [], text: async () => '[]' }),
  REST_BASE: 'https://example.test/rest/v1',
  getAuthHeaders: async () => ({}),
}));

const inserts: unknown[] = [];
let insertError: { message: string } | null = null;

function tableChain(table: string) {
  let isInsert = false;
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'then') {
          return (resolvefn: (value: unknown) => unknown) =>
            resolvefn(
              isInsert && table === 'transactions' && insertError
                ? { data: null, error: insertError }
                : { data: [], error: null },
            );
        }
        if (prop === 'insert') {
          return (row: unknown) => {
            isInsert = true;
            if (table === 'transactions' && !insertError) inserts.push(row);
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
import { CaptureNotSavedError } from '../../../app/lib/capture/captureNotSavedError';

const CATEGORIES = [
  { id: 'cat-groceries', name: 'Groceries' },
  { id: 'cat-other', name: 'Other' },
];

const timestamp = Date.now();
function capture() {
  return processNotificationWithAI(
    'user-1',
    {
      rawNotification: 'BMO: A purchase of $42.10 was made at SAFEWAY #4410 with your card.',
      bankAppId: 'com.bmo.mobile',
      bankName: 'BMO',
      notificationTimestamp: timestamp,
    },
    CATEGORIES,
  );
}

beforeEach(() => {
  inserts.length = 0;
  insertError = null;
  _clearDedupCacheForTesting();
});

describe('a captured purchase whose save fails', () => {
  it('is reported as not saved, so the queue keeps it', async () => {
    insertError = { message: 'TypeError: Failed to fetch' };
    await expect(capture()).rejects.toBeInstanceOf(CaptureNotSavedError);
  });

  it('is saved on the next try rather than skipped as a duplicate of the failed one', async () => {
    // Twice, in the same session: a resume drain retries without the module
    // being reloaded, so nothing from the failed attempt may linger.
    insertError = { message: 'TypeError: Failed to fetch' };
    await expect(capture()).rejects.toBeInstanceOf(CaptureNotSavedError);
    await expect(capture()).rejects.toBeInstanceOf(CaptureNotSavedError);

    insertError = null;
    const result = await capture();
    expect(result.transactionId).toBeTruthy();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ amount: 42.1 });
  });
});
