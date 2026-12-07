/**
 * One purchase, two categories: the shares the slider can give, and how the
 * stored row becomes two parts on the dashboard and back again.
 */
import { describe, expect, it } from 'vitest';
import type { Transaction } from '../../../types';
import {
  canSplitTransaction,
  collapseSplits,
  evenFirstShare,
  expandSplit,
  joinSplit,
  splitRange,
  splitShares,
  storedIdOf,
  withSplit,
} from '../splitPurchase';

const superstore: Transaction = {
  id: 'tx-1',
  user_id: 'person-1',
  vendor: 'Real Canadian Superstore',
  amount: 67.5,
  date: '2026-12-05',
  created_at: '2026-12-05T12:00:00Z',
  budget_id: 'budget:groceries',
  is_projected: false,
  recurrence: 'One-time',
  split: { budget_id: 'budget:shopping', amount: 27.5 },
};

describe('the shares the slider offers', () => {
  it('moves the first share in whole dollars and gives the cents to the second', () => {
    expect(splitRange(67.5)).toEqual({ min: 1, max: 67 });
    expect(splitShares(67.5, 40)).toEqual({ first: 40, second: 27.5 });
    expect(splitShares(67.5, 67)).toEqual({ first: 67, second: 0.5 });
  });

  it('keeps both shares above nothing at either end', () => {
    expect(splitShares(60, 0)).toEqual({ first: 1, second: 59 });
    expect(splitShares(60, 60)).toEqual({ first: 59, second: 1 });
  });

  it('starts as close to half and half as whole dollars allow', () => {
    expect(evenFirstShare(67.5)).toBe(34);
    expect(evenFirstShare(60)).toBe(30);
    expect(evenFirstShare(1.5)).toBe(1);
  });

  it('has nothing to offer for a charge of a dollar or less', () => {
    expect(splitRange(1)).toBeNull();
    expect(splitRange(0.99)).toBeNull();
    expect(splitShares(1, 1)).toBeNull();
  });
});

describe('what can be split', () => {
  it('allows an ordinary purchase', () => {
    expect(canSplitTransaction({ amount: 67.5, recurrence: 'One-time' })).toBe(true);
  });

  it('refuses a recurring entry, a refund, a tiny charge and a fuel hold', () => {
    expect(canSplitTransaction({ amount: 67.5, recurrence: 'Monthly' })).toBe(false);
    expect(canSplitTransaction({ amount: -67.5, recurrence: 'One-time' })).toBe(false);
    expect(canSplitTransaction({ amount: 1, recurrence: 'One-time' })).toBe(false);
    expect(canSplitTransaction({ amount: 100, recurrence: 'One-time' }, { isFuelHold: true })).toBe(false);
  });
});

describe('a split purchase on the dashboard', () => {
  it('is drawn as two parts that add up to the charge', () => {
    const parts = expandSplit(superstore);

    expect(parts.map((p) => [p.id, p.budget_id, p.amount])).toEqual([
      ['tx-1', 'budget:groceries', 40],
      ['tx-1::split', 'budget:shopping', 27.5],
    ]);
  });

  it('opens and saves as the whole purchase from either part', () => {
    const [first, second] = expandSplit(superstore);

    for (const part of [first, second]) {
      const whole = joinSplit(part);
      expect(whole).toMatchObject({
        id: 'tx-1',
        amount: 67.5,
        budget_id: 'budget:groceries',
        split: { budget_id: 'budget:shopping', amount: 27.5 },
      });
      expect(whole.splitOf).toBeUndefined();
    }
    expect(storedIdOf(second.id)).toBe('tx-1');
    expect(storedIdOf('tx-9')).toBe('tx-9');
  });

  it('carries a refund to both parts', () => {
    const parts = expandSplit({ ...superstore, refunded: true });

    expect(parts.map((p) => p.refunded)).toEqual([true, true]);
  });

  it('is drawn whole when both shares ended up in one category', () => {
    const parts = expandSplit({ ...superstore, split: { budget_id: 'budget:groceries', amount: 27.5 } });

    expect(parts.map((p) => [p.id, p.amount])).toEqual([['tx-1', 67.5]]);
  });

  it('is whole again for questions about the charge itself', () => {
    const other = { ...superstore, id: 'tx-2', split: undefined, amount: 12 };

    expect(collapseSplits([...expandSplit(superstore), other]).map((t) => [t.id, t.amount])).toEqual([
      ['tx-1', 67.5],
      ['tx-2', 12],
    ]);
  });
});

describe('making a split', () => {
  it('stores the first category on the row and the second share beside it', () => {
    const plain = { ...superstore, split: undefined };

    expect(withSplit(plain, ['budget:groceries', 'budget:shopping'], 40)).toMatchObject({
      amount: 67.5,
      budget_id: 'budget:groceries',
      split: { budget_id: 'budget:shopping', amount: 27.5 },
    });
  });
});
