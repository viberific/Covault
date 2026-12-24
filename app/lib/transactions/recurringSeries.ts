// app/lib/transactions/recurringSeries.ts
//
// Which saved rows are one recurring charge.
//
// A subscription is entered once and then captured from the bank every month,
// and each of those captures can carry the word "recurring" itself. Read as a
// charge of its own, every one of them starts another tail of expected
// charges: a fortnightly payment saved twice was expected four times a month,
// and a monthly one that billed on the 14th instead of the 13th was counted
// twice from then on. So was a subscription whose price went up, once at the
// old price and once at the new.
//
// Rows join a series when they land where the series was already expected. The
// projections and "delete this recurring charge" both read the answer from
// here; if the two disagreed, deleting a series would leave a row behind that
// brought it back.

import type { Transaction } from '../../types';
import { parseLocalDate, toLocalIsoDay } from '../time/dateUtils';
import { fuzzyVendorMatch } from '../vendors/formatVendorName';
import { amountsAgree, daysApart, SAME_CHARGE_DAY_TOLERANCE } from './duplicateCharge';
import { normalizeRecurrence, occurrenceAfter, type Recurrence } from './recurrence';

/** Ids minted for display-only occurrences; see projectedTransactions.ts. */
const PROJECTED_ID_PREFIX = 'projected-';

const MS_PER_DAY = 86_400_000;

/** A price change is this much of the smaller figure at most. More is another product. */
const PRICE_CHANGE_LIMIT = 0.35;

/** One price of a series: the row it starts from, and the day the next price takes over. */
export interface SeriesPrice {
  source: Transaction;
  endsBefore: string | null;
}

export interface RecurringSeries {
  recurrence: Recurrence;
  /** Every saved row of the series, oldest first. */
  members: Transaction[];
  /** Oldest price first. Empty when only the removed executor wrote these rows. */
  prices: SeriesPrice[];
}

export function isoDayOf(value: string | Date | undefined): string {
  if (!value) return '';
  return typeof value === 'string' ? value.slice(0, 10) : toLocalIsoDay(value);
}

/** Days since the epoch, from a YYYY-MM-DD string. */
function epochDay(isoDay: string): number {
  const [y, m, d] = isoDay.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

/** The merchant's name with spacing, case and punctuation dropped. */
export function sameMerchantKey(vendor: string | null | undefined): string {
  return String(vendor || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The same charge at a new price, as far as the two figures can say. */
export function looksLikePriceChange(before: number, after: number): boolean {
  if (!(before > 0) || !(after > 0)) return false;
  return Math.abs(before - after) <= PRICE_CHANGE_LIMIT * Math.min(before, after);
}

/**
 * Identifies rows that are the same series on sight. Null for one-time rows.
 *
 * Monthly keys on the day of the month: the user has two separate Fizz charges
 * a month, on the 13th and the 16th, and they are two series.
 *
 * Biweekly cannot use the day of the month, because a fortnightly charge lands
 * on a different date every time, so it keys on the 14-day phase, which every
 * occurrence of one series shares.
 *
 * Yearly keys on the month and the day: an insurance premium in March and a
 * membership at the same price in September are two series.
 */
export function recurringSeriesKey(tx: Transaction): string | null {
  const recurrence = normalizeRecurrence(tx);
  if (recurrence === 'one-time') return null;

  const day = isoDayOf(tx.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;

  let phase: string;
  if (recurrence === 'biweekly') {
    phase = `p${((epochDay(day) % 14) + 14) % 14}`;
  } else if (recurrence === 'yearly') {
    phase = `y${day.slice(5, 10)}`;
  } else {
    phase = `d${day.slice(8, 10)}`;
  }

  return [
    (tx.vendor || '').trim().toLowerCase(),
    Number(tx.amount).toFixed(2),
    recurrence,
    phase,
  ].join('|');
}

/** The occurrence after `anchor` nearest to `day`, when one is within a few days. */
function occurrenceNear(
  anchor: string,
  recurrence: Recurrence,
  day: string,
): { step: number; gap: number } | null {
  const start = parseLocalDate(anchor);
  const target = parseLocalDate(day);
  if (Number.isNaN(start.getTime()) || Number.isNaN(target.getTime())) return null;

  const months = (target.getFullYear() - start.getFullYear()) * 12 + target.getMonth() - start.getMonth();
  let guess = months;
  if (recurrence === 'biweekly') guess = Math.round((epochDay(day) - epochDay(anchor)) / 14);
  if (recurrence === 'yearly') guess = Math.round(months / 12);

  let nearest: { step: number; gap: number } | null = null;
  for (const step of [guess - 1, guess, guess + 1]) {
    if (step < 1) continue;
    const gap = daysApart(toLocalIsoDay(occurrenceAfter(start, recurrence, step)), day);
    if (gap === null || gap > SAME_CHARGE_DAY_TOLERANCE) continue;
    if (!nearest || gap < nearest.gap) nearest = { step, gap };
  }
  return nearest;
}

interface Building {
  recurrence: Recurrence;
  anchor: string;
  keys: Set<string>;
  members: Transaction[];
  claimed: Set<number>;
  prices: SeriesPrice[];
}

/** Rows the executor used to write are copies, and never start a series' schedule. */
const isExecutorRow = (tx: Transaction) => tx.source === 'executor';

/**
 * Group the recurring rows into series, oldest first.
 *
 * `transactions` may hold anything; one-time rows and projected occurrences are
 * left out. One-time rows still matter to a price change: a charge that keeps
 * arriving at the old price is a second subscription, not a replaced one.
 */
export function groupRecurringSeries(transactions: readonly Transaction[]): RecurringSeries[] {
  const saved = transactions.filter(
    (tx) => !(tx.is_projected && String(tx.id || '').startsWith(PROJECTED_ID_PREFIX)),
  );
  const rows = saved
    .map((tx) => ({ tx, day: isoDayOf(tx.date), key: recurringSeriesKey(tx) }))
    .filter((row): row is { tx: Transaction; day: string; key: string } => row.key !== null)
    .sort((a, b) => a.day.localeCompare(b.day));

  const building: Building[] = [];
  for (const { tx, day, key } of rows) {
    const recurrence = normalizeRecurrence(tx);
    const near = (series: Building) =>
      series.recurrence === recurrence ? occurrenceNear(series.anchor, recurrence, day) : null;

    // Same merchant, price and day of the cycle: the same series on sight.
    let home = building.find((series) => series.keys.has(key));
    if (!home) {
      // Otherwise the series that was expecting a charge like this one, nearest
      // first. Each occurrence takes one row, so the second Fizz charge of the
      // month is not swallowed by the first.
      let bestGap = Number.POSITIVE_INFINITY;
      for (const series of building) {
        const spot = near(series);
        if (!spot || series.claimed.has(spot.step) || spot.gap >= bestGap) continue;
        const like = series.members[0];
        if (!amountsAgree(Number(like.amount), Number(tx.amount))) continue;
        if (!fuzzyVendorMatch(like.vendor, tx.vendor)) continue;
        home = series;
        bestGap = spot.gap;
      }
    }

    if (home) {
      const spot = near(home);
      if (spot) home.claimed.add(spot.step);
      home.members.push(tx);
      if (home.prices.length === 0 && !isExecutorRow(tx)) home.prices.push({ source: tx, endsBefore: null });
    } else {
      building.push({
        recurrence,
        anchor: day,
        keys: new Set([key]),
        members: [tx],
        claimed: new Set(),
        prices: isExecutorRow(tx) ? [] : [{ source: tx, endsBefore: null }],
      });
    }
  }

  return joinPriceChanges(building, saved).map(({ recurrence, members, prices }) => ({
    recurrence, members, prices,
  }));
}

/**
 * Join a series to the one it replaced.
 *
 * It has to start on a day the older one was due, at a similar price, for the
 * same merchant, and the older price must not have been charged since. That
 * last part is what tells a price rise from a second phone line.
 */
function joinPriceChanges(all: Building[], saved: readonly Transaction[]): Building[] {
  const kept: Building[] = [];
  for (const series of all) {
    const first = series.prices[0]?.source;
    const start = first ? isoDayOf(first.date) : '';
    const older = first && kept.find((candidate) => {
      const last = candidate.prices[candidate.prices.length - 1]?.source;
      if (!last || candidate.recurrence !== series.recurrence) return false;
      if (sameMerchantKey(last.vendor) !== sameMerchantKey(first.vendor)) return false;
      if (!looksLikePriceChange(Number(last.amount), Number(first.amount))) return false;
      const spot = occurrenceNear(candidate.anchor, candidate.recurrence, start);
      if (!spot || candidate.claimed.has(spot.step)) return false;
      return !saved.some((tx) => {
        const day = isoDayOf(tx.date);
        return epochDay(day) >= epochDay(start) - SAME_CHARGE_DAY_TOLERANCE
          && amountsAgree(Number(tx.amount), Number(last.amount))
          && fuzzyVendorMatch(tx.vendor, last.vendor);
      });
    });
    if (!older) {
      kept.push(series);
      continue;
    }
    older.prices[older.prices.length - 1].endsBefore = start;
    older.prices.push(...series.prices);
    older.members.push(...series.members);
    // The new price keeps its own calendar, in case the billing day moved too.
    older.anchor = series.anchor;
    older.claimed = series.claimed;
  }
  return kept;
}
