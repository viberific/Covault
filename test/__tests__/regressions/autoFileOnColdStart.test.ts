import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A purchase drained on a cold start files itself when auto-filing is on.
 *
 * Opening the app drains the purchases made while it was closed, and the first
 * of them used to be handed to the pipeline before the household's settings
 * had loaded. The capture hook's copy still said "auto-filing off", so a Save
 * On Foods run under a rule the household had taught sat in Review with
 * "Needs a look", while a Cobs and a Petro-Canada drained a second later filed
 * themselves. The pipeline now reads the saved setting itself.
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

// The household's real rule: taught back when the parser cut the name to
// "Save", so its key no longer matches and the shop is found by its name.
const SAVE_ON_FOODS_RULE = {
  category_id: 'Groceries',
  proper_name: 'Save On Foods',
  match_key: 'save',
  match_type: 'exact',
  updated_at: '2026-09-01T01:26:32Z',
};

beforeEach(() => {
  for (const key of Object.keys(inserts)) delete inserts[key];
  for (const key of Object.keys(tableResults)) delete tableResults[key];
  _clearDedupCacheForTesting();
  mockExtractWithAI.mockReset();
  mockExtractWithAI.mockResolvedValue(null);
  tableResults.overrides = { data: [SAVE_ON_FOODS_RULE], error: null };
});

// What the hook sends on a cold start: its settings are still the defaults.
async function captureBeforeSettingsLoaded() {
  return processNotificationWithAI(
    'user-1',
    {
      rawNotification:
        'Credit Card Transaction Alert A transaction in the amount of $55.25 at SAVE ON FOODS 66 was approved on your card ending in 6602.',
      bankAppId: 'com.bmo.mobile',
      bankName: 'BMO',
      notificationTimestamp: Date.now(),
      autoAcceptKnownVendors: false,
    },
    CATEGORIES,
  );
}

describe('the first purchase drained on a cold start', () => {
  it('files itself when the saved setting says auto-filing is on', async () => {
    tableResults.settings = { data: [{ auto_accept_known_vendors: true }], error: null };

    const result = await captureBeforeSettingsLoaded();

    expect(result.autoAccepted).toBe(true);
    expect(inserts.transactions?.[0]).toMatchObject({
      vendor: 'Save On Foods',
      caught_cleared: true,
      auto_filed: true,
    });
  });

  it('still goes to Review when the saved setting says auto-filing is off', async () => {
    tableResults.settings = { data: [{ auto_accept_known_vendors: false }], error: null };

    const result = await processNotificationWithAI(
      'user-1',
      {
        rawNotification:
          'Credit Card Transaction Alert A transaction in the amount of $55.25 at SAVE ON FOODS 66 was approved on your card ending in 6602.',
        bankAppId: 'com.bmo.mobile',
        bankName: 'BMO',
        notificationTimestamp: Date.now(),
        // A stale copy saying "on" does not override what is saved.
        autoAcceptKnownVendors: true,
      },
      CATEGORIES,
    );

    expect(result.autoAccepted).toBe(false);
    expect(inserts.transactions?.[0]).not.toHaveProperty('caught_cleared');
  });

  it('falls back to the copy it was handed when the setting cannot be read', async () => {
    tableResults.settings = { data: [], error: { message: 'unavailable' } };

    const result = await captureBeforeSettingsLoaded();

    expect(result.autoAccepted).toBe(false);
  });
});
