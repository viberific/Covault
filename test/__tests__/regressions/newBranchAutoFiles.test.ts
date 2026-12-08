import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A new location of a shop the household has settled files itself.
 *
 * Rules match on the name the bank sends, and a store announces each location
 * under its own name. With a market filed as Groceries at two locations, a
 * third still arrived in Review asking, even with auto-filing switched on.
 * And Real Canadian Superstore, which banks spell several ways, is one shop
 * under its own name. This runs the real capture pipeline.
 */

// ── The on-device model, forced to be unsure ──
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

// ── Supabase ──
// Every builder method returns the same object and awaiting it yields the
// canned result for that table, which is all this pipeline asks of it.
const inserts: Record<string, unknown[]> = {};
const tableResults: Record<string, { data: unknown[]; error: unknown }> = {};

// Honours `.ilike(column, value)`, because the pipeline's name lookup relies on
// it: a stand-in that returned every rule would answer for any name at all.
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
  { id: 'cat-household', name: 'Household' },
  { id: 'cat-other', name: 'Other' },
];

const rule = (properName: string, matchKey: string, category = 'Groceries') => ({
  category_id: category,
  proper_name: properName,
  match_key: matchKey,
  match_type: 'exact',
  updated_at: '2026-01-01T00:00:00Z',
});

beforeEach(() => {
  for (const key of Object.keys(inserts)) delete inserts[key];
  for (const key of Object.keys(tableResults)) delete tableResults[key];
  _clearDedupCacheForTesting();
  mockExtractWithAI.mockReset();
  mockExtractWithAI.mockResolvedValue(null);
});

async function capture(merchant: string) {
  return processNotificationWithAI(
    'user-1',
    {
      rawNotification: `BMO: Purchase of $88.15 at ${merchant}`,
      bankAppId: 'com.bmo.mobile',
      bankName: 'BMO',
      notificationTimestamp: Date.now(),
      autoAcceptKnownVendors: true,
    },
    CATEGORIES,
  );
}

describe('a new location of a shop filed the same way at two others', () => {
  it('is filed under that shop without going to Review', async () => {
    tableResults.overrides = {
      data: [
        rule('Bow Valley Market', 'bowvalleymarket'),
        rule('Bow Valley Market', 'bowvalleymarketcochrane'),
      ],
      error: null,
    };

    const result = await capture('BOW VALLEY MARKET CANMORE');

    expect(result.autoAccepted).toBe(true);
    expect(inserts.transactions?.[0]).toMatchObject({ vendor: 'Bow Valley Market', caught_cleared: true });
  });

  it('still goes to Review when the shop has been filed two different ways', async () => {
    tableResults.overrides = {
      data: [
        rule('Bow Valley Market', 'bowvalleymarket'),
        rule('Bow Valley Market', 'bowvalleymarketcochrane', 'Household'),
      ],
      error: null,
    };

    const result = await capture('BOW VALLEY MARKET CANMORE');

    expect(result.autoAccepted).toBe(false);
    expect(inserts.transactions?.[0]).not.toHaveProperty('caught_cleared');
  });
});

describe('Real Canadian Superstore under any of its spellings', () => {
  it('files under the one rule taught for its full name', async () => {
    tableResults.overrides = {
      data: [rule('Real Canadian Superstore', 'realcanadiansuperstore')],
      error: null,
    };

    const result = await capture('RCSS #1580 CALGARY AB');

    expect(result.autoAccepted).toBe(true);
    expect(inserts.transactions?.[0]).toMatchObject({ vendor: 'Real Canadian Superstore' });
  });
});

describe('A&W at a location the household has not filed before', () => {
  it('files itself under the one A&W rule, named A&W', async () => {
    tableResults.overrides = {
      data: [rule('A&W', 'aw', 'Leisure')],
      error: null,
    };

    const result = await processNotificationWithAI(
      'user-1',
      {
        rawNotification: 'BMO: Purchase of $12.89 at A&W NORTH HILL',
        bankAppId: 'com.bmo.mobile',
        bankName: 'BMO',
        notificationTimestamp: Date.now(),
        autoAcceptKnownVendors: true,
      },
      [...CATEGORIES, { id: 'cat-leisure', name: 'Leisure' }],
    );

    expect(result.autoAccepted).toBe(true);
    expect(inserts.transactions?.[0]).toMatchObject({ vendor: 'A&W', caught_cleared: true });
  });
});
