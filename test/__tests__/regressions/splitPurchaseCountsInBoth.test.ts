// @vitest-environment happy-dom
/**
 * A split purchase is stored whole and counted in two places.
 *
 * The database keeps one row — the full charge, the first category, and the
 * second category's share beside it — so every duplicate check still sees the
 * amount the bank announced. The dashboard draws that row as two parts, so
 * each vial counts only its own share. These tests hold both halves: the row
 * that is read and written, and the totals that come out of it.
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  toSupabaseTransaction,
  useFromSupabaseTransaction,
} from '../../../app/lib/api/transactionMappers';
import { normalizeTransactions } from '../../../app/components/Dashboard/useNormalizedTransactions';
import { computeBudgetTotals } from '../../../app/lib/budgets/discretionaryShield';
import { generateProjectedTransactions } from '../../../app/lib/transactions/projectedTransactions';
import { buildUndoPayload } from '../../../app/lib/transactions/caughtTransactionOps';
import { buildPersistedUpdateTransaction } from '../../../app/data/useTransactionOps';
import { joinSplit } from '../../../app/lib/transactions/splitPurchase';
import type { BudgetCategory, Transaction } from '../../../app/types';

// The ids a loaded vault actually carries for these two categories.
const GROCERIES = '22222222-2222-2222-2222-222222222222';
const SHOPPING = '88888888-8888-8888-8888-888888888888';
const budgets: BudgetCategory[] = [
  { id: GROCERIES, name: 'Groceries', totalLimit: 500 },
  { id: SHOPPING, name: 'Shopping', totalLimit: 200 },
];

const storedRow = {
  id: 'tx-1',
  user_id: 'person-1',
  vendor: 'Real Canadian Superstore',
  amount: '67.50',
  date: '2026-12-05',
  budget: 'Groceries',
  type: 'Manual',
  recur: 'One-time',
  is_projected: false,
  caught_cleared: true,
  created_at: '2026-12-05T12:00:00Z',
  split_budget: 'Shopping',
  split_amount: '27.50',
};

function readRow(row: Record<string, unknown>): Transaction {
  const { result } = renderHook(() => useFromSupabaseTransaction());
  return result.current(row);
}

describe('reading a split purchase', () => {
  it('keeps the full charge on the row and the second share beside it', () => {
    expect(readRow(storedRow)).toMatchObject({
      amount: 67.5,
      budget_id: GROCERIES,
      split: { budget_id: SHOPPING, amount: 27.5 },
    });
  });

  it('says nothing about a split on an ordinary row', () => {
    const { split_budget: _b, split_amount: _a, ...plain } = storedRow;

    expect(readRow(plain)).not.toHaveProperty('split');
  });
});

describe('writing a purchase', () => {
  const whole = () => readRow(storedRow);

  it('names the split columns only when there is something to say about them', () => {
    const plain = { ...whole(), split: undefined };

    expect(toSupabaseTransaction(plain, budgets)).not.toHaveProperty('split_budget');
    expect(toSupabaseTransaction(whole(), budgets)).toMatchObject({
      amount: 67.5,
      budget: 'Groceries',
      split_budget: 'Shopping',
      split_amount: 27.5,
    });
    expect(toSupabaseTransaction({ ...whole(), split: null }, budgets)).toMatchObject({
      split_budget: null,
      split_amount: null,
    });
  });

  it('refuses to write one share as though it were the purchase', () => {
    const [firstShare] = normalizeTransactions([whole()], budgets);

    expect(() => toSupabaseTransaction(firstShare, budgets)).toThrow(/split purchase/);
    expect(toSupabaseTransaction(joinSplit(firstShare), budgets)).toMatchObject({ amount: 67.5 });
  });

  it('keeps the split through an edit that did not touch it', () => {
    const renamed = buildPersistedUpdateTransaction(
      { ...whole(), vendor: 'Superstore', split: undefined },
      whole(),
    );

    expect(renamed.split).toEqual({ budget_id: SHOPPING, amount: 27.5 });
  });

  it('empties the split columns when Review puts a split back', () => {
    expect(buildUndoPayload('Groceries', { unsplit: true })).toEqual({
      caught_cleared: false,
      budget: 'Groceries',
      split_budget: null,
      split_amount: null,
    });
    expect(buildUndoPayload('Groceries')).not.toHaveProperty('split_budget');
  });
});

describe('the totals', () => {
  it('count each share in its own vial', () => {
    const drawn = normalizeTransactions([readRow(storedRow)], budgets);

    expect(computeBudgetTotals(GROCERIES, drawn).spent).toBe(40);
    expect(computeBudgetTotals(SHOPPING, drawn).spent).toBe(27.5);
  });

  it('count nothing in either vial once the purchase is refunded', () => {
    const drawn = normalizeTransactions([readRow({ ...storedRow, refunded: true })], budgets);

    expect(computeBudgetTotals(GROCERIES, drawn).spent).toBe(0);
    expect(computeBudgetTotals(SHOPPING, drawn).spent).toBe(0);
  });
});

describe('a split purchase that is also the expected charge of a recurring series', () => {
  it('still cancels that expected charge, because it is compared whole', () => {
    const series: Transaction = {
      id: 'membership-nov',
      user_id: 'person-1',
      vendor: 'Costco',
      amount: 67.5,
      date: '2026-11-05',
      budget_id: GROCERIES,
      recurrence: 'Monthly',
      is_projected: false,
      created_at: '2026-11-05T12:00:00Z',
    };
    const splitCharge: Transaction = {
      ...series,
      id: 'membership-dec',
      date: '2026-12-05',
      recurrence: 'One-time',
      split: { budget_id: SHOPPING, amount: 27.5 },
    };

    const projected = generateProjectedTransactions(
      normalizeTransactions([series, splitCharge], budgets),
      '2026-12-06',
    );

    expect(projected.map((tx) => tx.date.slice(0, 10))).not.toContain('2026-12-05');
  });
});
