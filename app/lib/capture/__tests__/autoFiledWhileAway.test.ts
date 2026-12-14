import { describe, it, expect } from 'vitest';
import {
  MIN_AWAY_MS,
  awaySince,
  selectAutoFiledSince,
} from '../autoFiledWhileAway';
import type { Transaction } from '../../../types';

const LEFT = Date.parse('2026-12-13T15:00:00Z');

function tx(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx',
    user_id: 'me',
    vendor: 'Safeway',
    amount: 36.52,
    date: '2026-12-13',
    budget_id: 'budget:groceries',
    label: 'Automatic',
    is_projected: false,
    auto_filed: true,
    created_at: '2026-12-13T15:30:00Z',
    ...overrides,
  };
}

describe('when coming back counts as having been gone', () => {
  it('a quick trip to another app is not an absence', () => {
    expect(awaySince(LEFT, LEFT + 30_000)).toBeNull();
  });

  it('a minute or more is', () => {
    expect(awaySince(LEFT, LEFT + MIN_AWAY_MS)).toBe(LEFT);
  });

  it('never having left says nothing', () => {
    expect(awaySince(null, LEFT)).toBeNull();
  });
});

describe('which purchases filed themselves while away', () => {
  it('lists only this person’s auto-filed purchases saved after leaving, newest first', () => {
    const rows = selectAutoFiledSince([
      tx({ id: 'older', vendor: 'Safeway', created_at: '2026-12-13T15:10:00Z' }),
      tx({ id: 'newer', vendor: "McDonald's", created_at: '2026-12-13T15:40:00Z' }),
      tx({ id: 'before-leaving', created_at: '2026-12-13T14:59:00Z' }),
      tx({ id: 'reviewed-by-hand', auto_filed: false }),
      tx({ id: 'partner', user_id: 'partner' }),
      tx({ id: 'refund', amount: -12 }),
      tx({ id: 'typed-in', label: 'Manual' }),
    ], 'me', LEFT);

    expect(rows.map((r) => r.id)).toEqual(['newer', 'older']);
  });
});
