// @vitest-environment happy-dom
/**
 * Correcting an amount says nothing about where a shop belongs.
 *
 * A purchase loaded from the database and the edit form name one budget by two
 * different ids, so any edit read as a change of category. Fixing the total on
 * one Costco purchase rewrote the household's Costco rule.
 */
import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AppState, Transaction } from '../../../app/types';

const api = vi.hoisted(() => ({ restFetch: vi.fn(), taught: vi.fn() }));
vi.mock('../../../app/lib/api/supabase', () => ({ supabase: { auth: {} } }));
vi.mock('../../../app/lib/api/apiHelpers', () => ({ restFetch: api.restFetch, getAuthHeaders: async () => ({}) }));
vi.mock('../../../app/lib/vendors/vendorOverrideWrite', () => ({ persistVendorOverride: api.taught }));

import { useTransactionOps } from '../../../app/data/useTransactionOps';
import { resolveBudgetIdFromRow } from '../../../app/lib/api/transactionMappers';
import { getVendorMapEntry } from '../../../app/lib/capture/localNotificationMemory';
import { DEFAULT_SETTINGS } from '../../../app/lib/settings/defaultSettings';

const stored: Transaction = {
  id: 'tx-1', user_id: 'me', vendor: 'Costco', amount: 184.22, date: '2026-10-01',
  budget_id: resolveBudgetIdFromRow({ budget: 'Groceries' })!,
  label: 'Automatic', recurrence: 'One-time', is_projected: false, created_at: '2026-10-01T12:00:00.000Z',
} as Transaction;
const inTheForm = { ...stored, budget_id: 'budget:groceries' };

async function edit(edited: Transaction) {
  const { result } = renderHook(() => {
    const [appState, setAppState] = useState<AppState>({
      user: { id: 'me', name: 'Me', email: 'me@example.test', hasJointAccounts: false, budgetingSolo: true, monthlyIncome: 1 },
      budgets: ['Groceries', 'Transport', 'Other'].map((name) => ({ id: `budget:${name.toLowerCase()}`, name, totalLimit: 500 })),
      transactions: [stored],
      settings: { ...DEFAULT_SETTINGS },
    } as AppState);
    return useTransactionOps({ appState, setAppState, setDbError: vi.fn(), categoriesLoaded: true });
  });
  let saved = false;
  await act(async () => { saved = await result.current.handleUpdateTransaction(edited); });
  expect(saved).toBe(true);
}

beforeEach(() => {
  localStorage.clear();
  api.taught.mockReset().mockResolvedValue(undefined);
  api.restFetch.mockReset().mockResolvedValue({ ok: true, status: 200, text: async () => '[{"id":"tx-1"}]' });
});

it('leaves the rule and the phone’s memory alone when only the amount changes', async () => {
  await edit({ ...inTheForm, amount: 148.22 });
  expect(api.taught).not.toHaveBeenCalled();
  expect(getVendorMapEntry('costco')).toBeNull();
});

it('teaches the new category when that is what changed', async () => {
  await edit({ ...inTheForm, budget_id: 'budget:transport' });
  expect(api.taught).toHaveBeenCalledWith(expect.objectContaining({ categoryName: 'Transport', matchKey: 'costco' }));
  expect(getVendorMapEntry('costco')?.budget).toBe('Transport');
});

it('teaches nothing from a purchase split across two categories', async () => {
  await edit({ ...inTheForm, vendor: 'Costco Run', split: { budget_id: 'budget:transport', amount: 40 } } as Transaction);
  expect(api.taught).not.toHaveBeenCalled();
});
