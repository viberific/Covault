/**
 * A subscription is counted once a month, however it was saved.
 *
 * It used to be counted twice after a price rise, after a fortnightly payment
 * had been saved on two dates, and after a monthly one had billed a day late.
 * Each saved copy started a tail of expected charges of its own.
 */
import { describe, expect, it } from 'vitest';
import { generateProjectedTransactions } from '../../../app/lib/transactions/projectedTransactions';
import {
  applyRecurringDeletePlan,
  planRecurringDelete,
} from '../../../app/lib/transactions/recurringDelete';
import type { Transaction } from '../../../app/types';

const charge = (id: string, date: string, over: Partial<Transaction> = {}): Transaction => ({
  id, user_id: 'u1', vendor: 'Netflix', amount: 16.49, date, budget_id: 'b1', recurrence: 'Monthly',
  label: 'Manual', is_projected: false, created_at: `${date}T12:00:00.000Z`, ...over,
} as Transaction);
const once = { recurrence: 'One-time' } as Partial<Transaction>;

const expected = (rows: Transaction[], today: string) =>
  generateProjectedTransactions(rows, today).map((tx) => [tx.date, tx.amount]);
const dates = (rows: Transaction[], today: string) => expected(rows, today).map(([date]) => date);

describe('a price rise', () => {
  it('replaces the old price from the month it lands', () => {
    const rows = [
      charge('old', '2026-07-05'),
      charge('new', '2026-09-05', { amount: 18.99 }),
    ];
    expect(expected(rows, '2026-10-10')).toEqual([
      ['2026-08-05', 16.49],
      ['2026-10-05', 18.99], ['2026-11-05', 18.99], ['2026-12-05', 18.99], ['2027-01-05', 18.99],
    ]);
  });

  it('is counted once in its own month even when the bank did not call it recurring', () => {
    const rows = [
      charge('old', '2026-07-05'),
      charge('raised', '2026-08-06', { amount: 18.99, ...once }),
    ];
    expect(dates(rows, '2026-08-20')).not.toContain('2026-08-05');
  });

  it('is not assumed when the old price is still being charged', () => {
    const rows = [
      charge('line-1', '2026-07-05', { vendor: 'Fizz', amount: 26.2 }),
      charge('line-1b', '2026-08-05', { vendor: 'Fizz', amount: 26.2, ...once }),
      charge('line-2', '2026-08-06', { vendor: 'Fizz', amount: 30 }),
    ];
    expect(dates(rows, '2026-08-20')).toEqual(expect.arrayContaining(['2026-09-05', '2026-09-06']));
  });

  it('is not assumed at a shop that also sells other things', () => {
    const rows = [
      charge('prime', '2026-07-15', { vendor: 'Amazon', amount: 9.99 }),
      charge('order', '2026-08-02', { vendor: 'Amazon', amount: 41.1, ...once }),
      charge('order-2', '2026-08-16', { vendor: 'Amazon', amount: 11.2, ...once }),
    ];
    expect(dates(rows, '2026-08-20')).toContain('2026-08-15');
  });
});

describe('a charge saved more than once', () => {
  it('is expected every fortnight, not every fortnight per copy', () => {
    const rows = [
      charge('a', '2026-09-04', { vendor: 'GoodLife', recurrence: 'Biweekly' as Transaction['recurrence'] }),
      charge('b', '2026-09-18', { vendor: 'GoodLife', recurrence: 'Biweekly' as Transaction['recurrence'] }),
      charge('c', '2026-10-03', { vendor: 'GoodLife', recurrence: 'Biweekly' as Transaction['recurrence'] }),
    ];
    expect(dates(rows, '2026-10-05').filter((day) => String(day) < '2026-11-30')).toEqual([
      '2026-10-16', '2026-10-30', '2026-11-13', '2026-11-27',
    ]);
  });

  it('is expected once a month when it billed a day late', () => {
    const rows = [charge('a', '2026-08-13'), charge('b', '2026-09-14')];
    expect(dates(rows, '2026-09-20')).toEqual(['2026-10-13', '2026-11-13', '2026-12-13']);
  });

  it('stays two charges when there really are two a month', () => {
    const fizz = { vendor: 'Fizz', amount: 26.2 };
    const rows = [
      charge('a', '2026-08-13', fizz), charge('b', '2026-08-16', fizz),
      charge('c', '2026-09-13', fizz), charge('d', '2026-09-16', fizz),
    ];
    expect(dates(rows, '2026-09-20').filter((day) => String(day).startsWith('2026-10')))
      .toEqual(['2026-10-13', '2026-10-16']);
  });

  it('stops altogether when it is deleted, copies and old price included', () => {
    const rows = [
      charge('a', '2026-07-13'),
      charge('late', '2026-08-14'),
      charge('raised', '2026-09-13', { amount: 18.99 }),
    ];
    const plan = planRecurringDelete('projected-raised-2026-10-13', rows)!;
    expect(plan.endSeries.map((row) => row.id).sort()).toEqual(['a', 'late', 'raised']);
    expect(generateProjectedTransactions(applyRecurringDeletePlan(rows, plan), '2026-09-20')).toEqual([]);
  });
});

describe('the last month the rail shows', () => {
  it('holds every charge due in it, not only those due by today’s date', () => {
    expect(dates([charge('a', '2026-06-28')], '2026-07-03')).toEqual(['2026-07-28', '2026-08-28', '2026-09-28', '2026-10-28']);
  });
});
