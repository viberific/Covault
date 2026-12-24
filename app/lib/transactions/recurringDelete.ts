// app/lib/transactions/recurringDelete.ts
//
// Works out what "delete this recurring transaction" actually means.
//
// A recurring charge is not one row. It is one or more real rows in the DB
// (the original the user entered, plus any occurrence captured from the bank,
// plus rows the removed executor spawned before it was taken out) and a tail
// of display-only projections generated from the earliest of those. Deleting the row the user tapped is therefore never the
// whole job, and when they tapped a *projection* there is no row to delete at
// all — its id is `projected-<source id>-<date>`, which the database rejects
// outright as an id. That rejection is the error this module removes.
//
// The rule: deleting an occurrence removes that occurrence and every later
// one, and leaves everything that already elapsed alone. Occurrences before
// the cut keep their money but stop recurring — they are flipped to One-time,
// which is what stops the projections from bringing the series back on the
// next app open.

import type { Transaction } from '../../types';
import { Recurrence } from '../../types';
import { parseProjectedId } from './projectedTransactions';
import { groupRecurringSeries, isoDayOf } from './recurringSeries';

export interface RecurringDeletePlan {
  /** Rows to delete from the DB: the chosen occurrence and every later one. */
  remove: Transaction[];
  /**
   * Rows that already elapsed and stay on the books, but stop recurring.
   * `recurrence` is what they were before, so an undo can put it back.
   */
  endSeries: Array<{ id: string; recurrence: Transaction['recurrence'] }>;
  /** True when this covers a recurring series rather than a single entry. */
  isSeries: boolean;
}

/**
 * Decide what deleting `targetId` should remove.
 *
 * Returns null when the id is a projection whose source row is not in the
 * list — there is nothing the caller can safely delete, and silently deleting
 * the wrong row would be worse than reporting it.
 */
export function planRecurringDelete(
  targetId: string,
  transactions: Transaction[],
): RecurringDeletePlan | null {
  const projected = parseProjectedId(targetId);
  const sourceId = projected ? projected.sourceId : targetId;
  const sourceTx = transactions.find(t => t.id === sourceId);

  if (!sourceTx) return null;

  // The same grouping the projections are drawn from, so a row captured a day
  // late or at a new price goes with the rest instead of bringing it back.
  const series = groupRecurringSeries(transactions).find(
    ({ members }) => members.some((tx) => tx.id === sourceTx.id),
  );

  // Not recurring: the entry the user tapped is the whole of it.
  if (!series) {
    return { remove: [sourceTx], endSeries: [], isSeries: false };
  }

  // Cut at the occurrence the user actually tapped — the projection's own
  // date when they tapped a projection, otherwise the row's date.
  const cutoff = projected ? projected.date : isoDayOf(sourceTx.date);

  const remove: Transaction[] = [];
  const endSeries: RecurringDeletePlan['endSeries'] = [];

  for (const tx of series.members) {
    if (isoDayOf(tx.date) >= cutoff) {
      remove.push(tx);
    } else {
      endSeries.push({ id: tx.id, recurrence: tx.recurrence });
    }
  }

  return { remove, endSeries, isSeries: true };
}

/** Apply a plan to an in-memory transaction list (optimistic UI, and undo's inverse). */
export function applyRecurringDeletePlan(
  transactions: Transaction[],
  plan: RecurringDeletePlan,
): Transaction[] {
  const removed = new Set(plan.remove.map(t => t.id));
  const ended = new Set(plan.endSeries.map(t => t.id));
  return transactions
    .filter(t => !removed.has(t.id))
    .map(t => (ended.has(t.id) ? { ...t, recurrence: Recurrence.ONE_TIME } : t));
}
