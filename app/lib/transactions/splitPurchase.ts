// app/lib/transactions/splitPurchase.ts
//
// One purchase, two categories.
//
// A Superstore run is groceries and a shirt; the bank announces one charge.
// The person picks two categories and drags the fill between them. It is a
// ballpark on purpose: the share snaps to whole dollars and nobody types an
// exact figure, because the receipt is rarely at hand and a budget only needs
// to be roughly right.
//
// HOW IT IS STORED, and why it is one row rather than two.
//
// The database keeps the purchase whole: `amount` is the full charge and
// `budget` the first category, and two extra columns say how much of it went to
// a second category (`split_budget`, `split_amount`). Everything that asks
// "have I seen this charge before?" — the capture pipeline's duplicate checks,
// a second app announcing the same tap, the email copy of a bank alert, refund
// matching — compares the amount the bank sent against `amount`, and with one
// row that is still the amount the bank sent. Two rows of $40 and $27.50 would
// each look like a different purchase from the $67.50 announced again a minute
// later, and the repeat would be recorded as a third.
//
// Everything that asks "how much went to Groceries?" — the vials, the chart,
// the headline balance, the widget, the over-budget alerts — reads the
// dashboard's normalised list, and that is where the row becomes two parts
// (`expandSplit`). Each part is an ordinary transaction in its own category, so
// none of those totals had to learn anything.
//
// A part is a view, never something to save. `splitOf` on a part carries the
// whole purchase, and `joinSplit` turns either part back into the stored row;
// the edit and delete paths join first, and the row mapper refuses to write a
// part at all, because a part saved as a row would replace a $67.50 purchase
// with a $40 one.
//
// A refund flags the stored row, and both parts inherit the flag, so a full
// refund cancels both. Splits are refused on recurring entries and refunds:
// a projected occurrence is copied from its row, and a split series is not
// something anyone has asked for.

import type { Transaction, TransactionSplit } from '../../types';

/** The second part's id is the stored id with this on the end. */
const SPLIT_PART_SUFFIX = '::split';

/** Whole cents, so no share is ever off by a floating-point hair. */
const toCents = (amount: number): number => Math.round(Number(amount) * 100);
const fromCents = (cents: number): number => cents / 100;

/** The stored row's id for a part's id (or the id itself, for any other row). */
export function storedIdOf(id: string): string {
  return id.endsWith(SPLIT_PART_SUFFIX) ? id.slice(0, -SPLIT_PART_SUFFIX.length) : id;
}

/**
 * The range the first category's share can take, in whole dollars, or null
 * when the charge is too small to split.
 *
 * The first share is whole dollars from $1 up to the last whole dollar that
 * still leaves something for the second, which takes the remainder — cents
 * included. $67.50 splits anywhere from $1 / $66.50 to $67 / $0.50.
 */
export function splitRange(total: number): { min: number; max: number } | null {
  const cents = toCents(total);
  if (!Number.isFinite(cents) || cents <= 100) return null;
  return { min: 1, max: Math.ceil(cents / 100) - 1 };
}

/** The two shares for a first share of `firstDollars`, clamped into range. */
export function splitShares(
  total: number,
  firstDollars: number,
): { first: number; second: number } | null {
  const range = splitRange(total);
  if (!range) return null;
  const first = Math.min(range.max, Math.max(range.min, Math.round(firstDollars)));
  return { first, second: fromCents(toCents(total) - first * 100) };
}

/** Where the slider starts: as close to half and half as whole dollars allow. */
export function evenFirstShare(total: number): number | null {
  const range = splitRange(total);
  if (!range) return null;
  return Math.min(range.max, Math.max(range.min, Math.round(total / 2)));
}

/**
 * Whether this entry may be split at all.
 *
 * Not a refund (money coming back is not divided between budgets), not a
 * recurring entry, not a charge of a dollar or less, and not a fuel hold still
 * waiting for its real amount — that figure is a placeholder, and dividing it
 * would only have to be undone when the settled charge lands.
 */
export function canSplitTransaction(
  tx: Pick<Transaction, 'amount' | 'recurrence'>,
  opts: { isFuelHold?: boolean } = {},
): boolean {
  if (opts.isFuelHold) return false;
  if (!(Number(tx.amount) > 0)) return false;
  const recurrence = String(tx.recurrence ?? 'One-time').toLowerCase();
  if (recurrence !== 'one-time') return false;
  return splitRange(Number(tx.amount)) !== null;
}

/** A split the stored row can honestly be read as, or null. */
function validSplit(tx: Transaction): TransactionSplit | null {
  const split = tx.split;
  if (!split || !split.budget_id || !tx.budget_id) return null;
  if (split.budget_id === tx.budget_id) return null;
  const total = toCents(tx.amount);
  const second = toCents(split.amount);
  if (!(second > 0) || !(second < total)) return null;
  return split;
}

/**
 * The parts a stored row is drawn as: itself, or two parts for a split.
 *
 * A split that no longer makes sense — both shares in the same category
 * because one was deleted, or a share that is not smaller than the charge —
 * is drawn as the whole purchase in its first category rather than as
 * something that adds up to the wrong total.
 */
export function expandSplit(tx: Transaction): Transaction[] {
  const split = validSplit(tx);
  if (!split || tx.splitOf) return [tx];
  const total = Number(tx.amount);
  const whole = { id: tx.id, total, budget_id: tx.budget_id as string, split };
  return [
    {
      ...tx,
      amount: fromCents(toCents(total) - toCents(split.amount)),
      splitOf: { ...whole, part: 0 },
    },
    {
      ...tx,
      id: `${tx.id}${SPLIT_PART_SUFFIX}`,
      budget_id: split.budget_id,
      amount: split.amount,
      splitOf: { ...whole, part: 1 },
    },
  ];
}

/** Every row expanded, in order, with the two parts of a split side by side. */
export function expandSplits(transactions: Transaction[]): Transaction[] {
  if (!transactions.some((tx) => tx.split)) return transactions;
  return transactions.flatMap(expandSplit);
}

/**
 * The stored purchase behind a part, or the row itself.
 *
 * This is what the edit form opens and what an edit or delete acts on, so a
 * tap on either part of a split opens the whole purchase.
 */
export function joinSplit(tx: Transaction): Transaction {
  const whole = tx.splitOf;
  if (!whole) return tx;
  const { splitOf: _part, ...rest } = tx;
  return {
    ...rest,
    id: whole.id,
    amount: whole.total,
    budget_id: whole.budget_id,
    split: whole.split,
  };
}

/**
 * The list with each split purchase whole again — for any question about the
 * CHARGE rather than the categories, such as "is this the expected
 * subscription?", where a share would not resemble the bill.
 */
export function collapseSplits(transactions: Transaction[]): Transaction[] {
  if (!transactions.some((tx) => tx.splitOf)) return transactions;
  return transactions
    .filter((tx) => tx.splitOf?.part !== 1)
    .map(joinSplit);
}

/** The stored row for a purchase split between `budgetIds[0]` and `[1]`. */
export function withSplit(
  tx: Transaction,
  budgetIds: readonly [string, string],
  firstDollars: number,
): Transaction {
  const shares = splitShares(tx.amount, firstDollars);
  if (!shares) return { ...tx, budget_id: budgetIds[0], split: tx.split ? null : undefined };
  return {
    ...tx,
    budget_id: budgetIds[0],
    split: { budget_id: budgetIds[1], amount: shares.second },
  };
}
