import { describe, it, expect } from 'vitest';
import {
  buildWidgetSnapshot,
  mergeWidgetDeltas,
  monthLabelFromKey,
  rollWidgetSnapshotToMonth,
  type WidgetSnapshot,
} from '../widgetSnapshot';
import type { BudgetCategory, Transaction } from '../../../types';

/**
 * The widget can't fetch anything — no Supabase session exists in the native
 * process — so it draws whatever this module hands it. Everything below is the
 * specification the Java renderer mirrors.
 */

const budgets = [
  { id: 'b-groceries', name: 'Groceries' },
  { id: 'b-transport', name: 'Transport' },
  { id: 'b-leisure', name: 'Leisure' },
] as BudgetCategory[];

function tx(over: Partial<Transaction> & { amount: number }): Transaction {
  return {
    id: Math.random().toString(36).slice(2),
    user_id: 'u1',
    vendor: 'Vendor',
    date: '2026-07-15',
    budget_id: 'b-groceries',
    is_projected: false,
    label: 'Manual',
    userName: 'test',
    created_at: '2026-07-15T00:00:00Z',
    ...over,
  } as Transaction;
}

const base = {
  budgets,
  remaining: 1000,
  income: 5000,
  theme: 'dark' as const,
  pendingReview: 0,
  monthKey: '2026-07',
  nowMs: 1_000_000,
};

describe('monthLabelFromKey', () => {
  it('renders the month name the header shows', () => {
    expect(monthLabelFromKey('2026-07')).toBe('July');
    expect(monthLabelFromKey('2026-01')).toBe('January');
    expect(monthLabelFromKey('2026-12')).toBe('December');
  });

  it('falls back to the raw key rather than throwing on nonsense', () => {
    expect(monthLabelFromKey('garbage')).toBe('garbage');
  });
});

describe('buildWidgetSnapshot', () => {
  it('sums by category and orders slices largest first', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [
        tx({ amount: 10, budget_id: 'b-groceries' }),
        tx({ amount: 50, budget_id: 'b-transport' }),
        tx({ amount: 15, budget_id: 'b-groceries' }),
      ],
    });
    expect(snap.slices.map((s) => [s.name, s.amount])).toEqual([
      ['Transport', 50],
      ['Groceries', 25],
    ]);
    expect(snap.totalSpent).toBe(75);
  });

  it('buckets an unknown or missing budget_id into Other', () => {
    // Matters because the total must always equal the sum of the slices —
    // a dropped transaction would make the donut disagree with its own centre.
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [
        tx({ amount: 20, budget_id: null }),
        tx({ amount: 5, budget_id: 'b-does-not-exist' }),
      ],
    });
    expect(snap.slices).toEqual([
      expect.objectContaining({ name: 'Other', amount: 25 }),
    ]);
    expect(snap.totalSpent).toBe(25);
  });

  it('keeps a refund out of the ring but inside the total', () => {
    // A negative arc is meaningless on a donut, but the money is real, so it
    // still moves totalSpent.
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [
        tx({ amount: 40, budget_id: 'b-transport' }),
        tx({ amount: -60, budget_id: 'b-groceries' }),
      ],
    });
    expect(snap.slices.map((s) => s.name)).toEqual(['Transport']);
    expect(snap.totalSpent).toBe(-20);
  });

  it('carries a negative remaining through unclamped', () => {
    const snap = buildWidgetSnapshot({ ...base, remaining: -250, currentMonthTransactions: [] });
    expect(snap.remaining).toBe(-250);
  });

  it('produces a valid snapshot for an empty month rather than null', () => {
    const snap = buildWidgetSnapshot({ ...base, currentMonthTransactions: [] });
    expect(snap.slices).toEqual([]);
    expect(snap.totalSpent).toBe(0);
    expect(snap.monthLabel).toBe('July');
  });

  it('uses the app palette for slice colours', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [tx({ amount: 10, budget_id: 'b-groceries' })],
    });
    expect(snap.slices[0].color).toBe('#6b9e6e');
  });

  it('drops zero-amount transactions without creating an empty slice', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [tx({ amount: 0, budget_id: 'b-leisure' })],
    });
    expect(snap.slices).toEqual([]);
  });
});

/** Deltas land in July unless the test says otherwise. */
const julyMonth = (atMs: number) => (atMs >= 9_000_000 ? '2026-08' : '2026-07');

function snapshotWith(slices: WidgetSnapshot['slices'], totalSpent: number): WidgetSnapshot {
  return {
    ...buildWidgetSnapshot({ ...base, currentMonthTransactions: [] }),
    slices,
    totalSpent,
  };
}

describe('mergeWidgetDeltas', () => {
  const snapshot = snapshotWith(
    [{ name: 'Groceries', amount: 25, color: '#6b9e6e' }],
    25,
  );

  it('adds a delta captured after the snapshot', () => {
    const merged = mergeWidgetDeltas(
      snapshot,
      [{ amount: 30, category: 'Transport', atMs: 2_000_000 }],
      julyMonth,
    );
    expect(merged.totalSpent).toBe(55);
    expect(merged.slices.map((s) => s.name)).toEqual(['Transport', 'Groceries']);
  });

  it('ignores a delta the snapshot already accounts for', () => {
    // The self-healing rule. Once the app writes an authoritative snapshot,
    // every optimistic guess before it is discarded — including ones the JS
    // pipeline rejected as not-a-transaction or deduped away.
    const merged = mergeWidgetDeltas(
      snapshot,
      [{ amount: 30, category: 'Transport', atMs: 999_999 }],
      julyMonth,
    );
    expect(merged).toBe(snapshot);
  });

  it('ignores a delta from a different month', () => {
    // A purchase captured at 00:05 on the 1st must not land on last month's donut.
    const merged = mergeWidgetDeltas(
      snapshot,
      [{ amount: 30, category: 'Transport', atMs: 9_500_000, pending: false }],
      julyMonth,
    );
    expect(merged).toBe(snapshot);
  });

  it('counts a waiting capture from another month on the review badge, but not in the money', () => {
    // Review is not a monthly list: a purchase from the 31st still waits there
    // on the 1st, so the badge must still count it.
    const merged = mergeWidgetDeltas(
      snapshot,
      [{ amount: 30, category: 'Transport', atMs: 9_500_000, pending: true }],
      julyMonth,
    );
    expect(merged.pendingReview).toBe(1);
    expect(merged.totalSpent).toBe(25);
    expect(merged.remaining).toBe(1000);
    expect(merged.slices.map((s) => [s.name, s.amount])).toEqual([['Groceries', 25]]);
  });

  it('returns the snapshot untouched when there are no deltas', () => {
    expect(mergeWidgetDeltas(snapshot, [], julyMonth)).toBe(snapshot);
  });

  it('merges a delta into an existing category rather than duplicating it', () => {
    const merged = mergeWidgetDeltas(
      snapshot,
      [{ amount: 5, category: 'Groceries', atMs: 2_000_000 }],
      julyMonth,
    );
    expect(merged.slices).toHaveLength(1);
    expect(merged.slices[0]).toMatchObject({ name: 'Groceries', amount: 30, color: '#6b9e6e' });
  });

  it('reduces remaining by exactly what it added', () => {
    const merged = mergeWidgetDeltas(
      snapshot,
      [{ amount: 30, category: 'Transport', atMs: 2_000_000 }],
      julyMonth,
    );
    expect(merged.remaining).toBe(snapshot.remaining - 30);
  });

  it('colours a category the snapshot had never seen', () => {
    const merged = mergeWidgetDeltas(
      snapshot,
      [{ amount: 40, category: 'Leisure', atMs: 2_000_000 }],
      julyMonth,
    );
    expect(merged.slices.find((s) => s.name === 'Leisure')?.color).toBe('#9a7bbf');
  });

  it('applies several deltas at once', () => {
    const merged = mergeWidgetDeltas(
      snapshot,
      [
        { amount: 10, category: 'Transport', atMs: 2_000_000 },
        { amount: 20, category: 'Transport', atMs: 3_000_000 },
        { amount: 1, category: 'Groceries', atMs: 4_000_000 },
      ],
      julyMonth,
    );
    expect(merged.totalSpent).toBe(56);
    expect(merged.slices.map((s) => [s.name, s.amount])).toEqual([
      ['Transport', 30],
      ['Groceries', 26],
    ]);
  });
});

/**
 * The purchases the widget lists when a category is opened on it.
 *
 * Bucketed by the same rule the donut's slices use, so a category the ring can
 * show always has a list behind it — a slice that opened onto "Nothing yet"
 * would look broken rather than empty.
 */
describe('buildWidgetSnapshot — recent purchases per category', () => {
  it('lists a category\'s purchases newest first', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [
        tx({ amount: 10, vendor: 'Older', date: '2026-07-02', budget_id: 'b-groceries' }),
        tx({ amount: 20, vendor: 'Newer', date: '2026-07-20', budget_id: 'b-groceries' }),
      ],
    });
    expect(snap.recent.Groceries.map((r) => r.vendor)).toEqual(['Newer', 'Older']);
  });

  it('keeps only what the column can show', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: Array.from({ length: 9 }, (_, i) =>
        tx({ amount: 5, vendor: `V${i}`, date: `2026-07-0${i + 1}`, budget_id: 'b-groceries' }),
      ),
    });
    expect(snap.recent.Groceries).toHaveLength(4);
    // The four newest, not the first four found.
    expect(snap.recent.Groceries[0].vendor).toBe('V8');
  });

  it('carries the day without the year, which the column has no room for', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [tx({ amount: 8, date: '2026-07-04', budget_id: 'b-groceries' })],
    });
    expect(snap.recent.Groceries[0].day).toBe('07-04');
  });

  it('buckets an unknown budget into Other, exactly as the slices do', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [tx({ amount: 12, vendor: 'Mystery', budget_id: 'gone' })],
    });
    expect(snap.slices.map((s) => s.name)).toContain('Other');
    expect(snap.recent.Other.map((r) => r.vendor)).toEqual(['Mystery']);
  });

  it('leaves refunds out — the list is what you spent', () => {
    const snap = buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [
        tx({ amount: 30, vendor: 'Bought', budget_id: 'b-groceries' }),
        tx({ amount: -30, vendor: 'Returned', budget_id: 'b-groceries' }),
      ],
    });
    expect(snap.recent.Groceries.map((r) => r.vendor)).toEqual(['Bought']);
  });
});

/**
 * The widget on the 1st, before the app has been opened in the new month.
 *
 * It used to go blank: $0 left, no review badge, the phone's theme instead of
 * the app's, and every purchase since midnight ignored until the app opened.
 */
describe('rollWidgetSnapshotToMonth', () => {
  const july: WidgetSnapshot = {
    ...buildWidgetSnapshot({
      ...base,
      currentMonthTransactions: [tx({ amount: 400, vendor: 'Costco', date: '2026-07-20' })],
      remaining: 600,
      income: 5000,
      pendingReview: 2,
    }),
  };

  it('starts the new month from the income, keeping the theme and the review badge', () => {
    const august = rollWidgetSnapshotToMonth(july, '2026-08');
    expect(august).toMatchObject({
      monthKey: '2026-08',
      monthLabel: 'August',
      totalSpent: 0,
      remaining: 5000,
      slices: [],
      recent: {},
      theme: 'dark',
      pendingReview: 2,
      updatedAtMs: 1_000_000,
    });
  });

  it('leaves a snapshot for the month it already describes alone', () => {
    expect(rollWidgetSnapshotToMonth(july, '2026-07').remaining).toBe(600);
    expect(rollWidgetSnapshotToMonth(july, '2026-07').totalSpent).toBe(400);
  });

  it('lets a purchase captured after midnight on the 1st show on the new month', () => {
    // Rolled first, then merged — the order the native widget now uses.
    const august = mergeWidgetDeltas(
      rollWidgetSnapshotToMonth(july, '2026-08'),
      [
        { amount: 12.5, category: 'Groceries', atMs: 9_100_000, pending: false },
        // Still July: belongs to the month that has ended, not this one.
        { amount: 99, category: 'Leisure', atMs: 2_000_000, pending: false },
      ],
      julyMonth,
    );
    expect(august.totalSpent).toBe(12.5);
    expect(august.remaining).toBe(4987.5);
    expect(august.slices.map((s) => [s.name, s.amount])).toEqual([['Groceries', 12.5]]);
  });
});
