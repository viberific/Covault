import type { Transaction } from '../../types';
import { parseLocalDate } from '../time/dateUtils';
import { daysApart, isSameCharge, SAME_CHARGE_DAY_TOLERANCE } from './duplicateCharge';
import { collapseSplits } from './splitPurchase';
import { occurrenceAfter } from './recurrence';
import { groupRecurringSeries, looksLikePriceChange, sameMerchantKey } from './recurringSeries';
import { MONTHS_AFTER } from '../time/monthWindow';

/**
 * Shape of the ids minted below: `projected-<source row id>-<YYYY-MM-DD>`.
 * Parsed in two places — the edit path and the delete path — so the pattern
 * lives next to the code that builds it rather than next to either reader.
 */
const PROJECTED_TRANSACTION_ID_REGEX = /^projected-(.+)-(\d{4}-\d{2}-\d{2})$/;

/** The real row a projected occurrence was generated from, or null. */
export function getSourceTransactionIdFromProjectedId(transactionId: string): string | null {
  const match = PROJECTED_TRANSACTION_ID_REGEX.exec(String(transactionId || ''));
  return match ? match[1] : null;
}

/** Source row id + occurrence date for a projected id, or null if not one. */
export function parseProjectedId(
  transactionId: string,
): { sourceId: string; date: string } | null {
  const match = PROJECTED_TRANSACTION_ID_REGEX.exec(String(transactionId || ''));
  return match ? { sourceId: match[1], date: match[2] } : null;
}

function toIsoDay(value: string | Date): string {
  if (typeof value === 'string') return value.slice(0, 10);
  // Use local date components, NOT toISOString(). The UTC slice
  // can roll over to the wrong day for users in negative-offset
  // timezones (e.g. America/Chicago after ~6 PM local), which would
  // push projected transactions into the wrong month.
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTransactionBudgetId(tx: Transaction): string | undefined {
  return tx.budget_id ?? (tx as any).category_id;
}

/**
 * Generate projected recurring transactions from existing transactions.
 *
 * Rules:
 * - Monthly, Biweekly and Yearly recurrences are projected.
 * - Occurrences on or before today are included as spent (`is_projected:
 *   false`), in whichever month they fell — this one or an earlier one.
 * - Future occurrences stay projected until their date arrives.
 * - Project to the end of the last month the rail can show, three ahead. It
 *   used to stop three months from today, so the last month was missing every
 *   charge due later in it than today's date, and its balance read too high.
 * - Display-only (never written to DB).
 *
 * IMPORTANT: a series projects once, however many of its rows are saved. Each
 * captured month of a subscription is itself marked recurring, and projecting
 * from all of them counted every later month once per row, which took the
 * dashboard hugely negative (commit ed14cc3). groupRecurringSeries decides
 * which rows are one series; rows the removed executor wrote are never a
 * source.
 */
export function generateProjectedTransactions(
  base: Transaction[],
  /** Today as YYYY-MM-DD, in the user's local calendar. Callers on the
   *  dashboard pass `useCurrentDay()` so a set generated before midnight is
   *  regenerated after it; omitting it reads the clock. */
  todayIso?: string,
): Transaction[] {
  const parsedToday = todayIso ? parseLocalDate(todayIso) : null;
  const today = parsedToday && !Number.isNaN(parsedToday.getTime()) ? parsedToday : new Date();
  today.setHours(0, 0, 0, 0);

  const horizon = new Date(today.getFullYear(), today.getMonth() + MONTHS_AFTER + 1, 0);

  // The saved rows an occurrence could turn out to be. Anything already
  // carrying a projected id is one of these, not a charge that happened.
  // A split purchase is compared whole: the bill resembles the charge, not
  // either share of it.
  const realRows = collapseSplits(base).filter(
    (tx) => !(tx.is_projected && String(tx.id || '').startsWith('projected-')),
  );
  // Indexed by day, so the pairing below only ever looks at the handful of rows
  // dated near an occurrence rather than at the whole ledger once per
  // occurrence — this runs on every dashboard render.
  const realRowsByDay = new Map<string, number[]>();
  realRows.forEach((row, index) => {
    const isoDate = toIsoDay(row.date);
    const bucket = realRowsByDay.get(isoDate);
    if (bucket) bucket.push(index);
    else realRowsByDay.set(isoDate, [index]);
  });

  // Every occurrence the schedules produce, before asking which of them have
  // already happened — that question is answered against all of them at once,
  // in the pairing below.
  const candidates: Array<{ source: Transaction; date: string; isFuture: boolean }> = [];

  for (const { recurrence, prices } of groupRecurringSeries(base)) {
    for (const { source, endsBefore } of prices) {
      // Local midnight. `new Date("YYYY-MM-DD")` parses as UTC, which lands on
      // the previous day west of Greenwich and shifts every occurrence with it.
      const anchor = parseLocalDate(toIsoDay(source.date));
      if (Number.isNaN(anchor.getTime())) continue;

      // Counted from the anchor, not chained — see occurrenceAfter for what
      // chaining did to a charge that falls on the 29th, 30th or 31st.
      for (let step = 1; ; step++) {
        const current = occurrenceAfter(anchor, recurrence, step);
        if (current > horizon) break;
        const date = toIsoDay(current);
        // The charge has a new price from here on, and that row says so.
        if (endsBefore && (daysApart(date, endsBefore) ?? 0) <= SAME_CHARGE_DAY_TOLERANCE) break;

        // Every occurrence, including the ones in months already over. Those
        // used to be dropped the moment their month ended: a subscription was
        // counted all through September and then vanished from September on the
        // 1st of October, so a browsed month's closing balance was too high by
        // every recurring charge that had fallen in it. An occurrence whose day
        // has come is spent money whichever month it is being read from.
        candidates.push({ source, date, isFuture: current > today });
      }
    }
  }

  // ── Which occurrences already happened ──
  //
  // An occurrence is a guess that a charge is coming. Once that charge lands as
  // a real row, showing the guess beside it counts the money twice.
  //
  // The test used to be exact: same vendor spelling, same amount to the cent,
  // same day, same category. A real charge that missed on any one of those left
  // the guess standing next to it and the month was over by the whole amount —
  // which is how a monthly insurance premium came to sit on the dashboard
  // twice, once on its due date at $477.45 and once as the captured charge a
  // day later at $477.46. So an occurrence is now cancelled by a real row that
  // merely looks like the same charge: the merchant fuzzily, the amount near
  // enough, the date within a few days.
  //
  // Paired off one-to-one, closest first, because a real row may only cancel
  // ONE occurrence. The household has two Fizz charges a month three days
  // apart; without the pairing, whichever arrived first would cancel both and
  // the other charge would drop out of the month until it too was captured.
  //
  // A charge at a new price comes last, once every exact match has been made.
  // The bank rarely says "recurring", so a raised subscription arrives as an
  // ordinary purchase and used to stand beside the old price. It counts as the
  // occurrence only at a merchant that never charges this household on any
  // other day: an Amazon order the week Prime is due is an Amazon order.
  const scheduledDaysByMerchant = new Map<string, string[]>();
  for (const candidate of candidates) {
    const merchant = sameMerchantKey(candidate.source.vendor);
    const days = scheduledDaysByMerchant.get(merchant);
    if (days) days.push(candidate.date);
    else scheduledDaysByMerchant.set(merchant, [toIsoDay(candidate.source.date), candidate.date]);
  }
  const billsOnlyOnSchedule = new Map<string, boolean>();
  const chargesOnlyOnSchedule = (merchant: string): boolean => {
    const known = billsOnlyOnSchedule.get(merchant);
    if (known !== undefined) return known;
    const scheduled = scheduledDaysByMerchant.get(merchant) ?? [];
    const answer = realRows
      .filter((row) => sameMerchantKey(row.vendor) === merchant)
      .every((row) => scheduled.some(
        (day) => (daysApart(day, toIsoDay(row.date)) ?? Infinity) <= SAME_CHARGE_DAY_TOLERANCE,
      ));
    billsOnlyOnSchedule.set(merchant, answer);
    return answer;
  };

  const pairings: Array<{ candidate: number; row: number; gap: number; newPrice: boolean }> = [];
  candidates.forEach((candidate, candidateIndex) => {
    const anchor = parseLocalDate(candidate.date);
    if (Number.isNaN(anchor.getTime())) return;
    const merchant = sameMerchantKey(candidate.source.vendor);
    const occurrence = {
      vendor: candidate.source.vendor,
      amount: candidate.source.amount,
      date: candidate.date,
    };
    for (let offset = -SAME_CHARGE_DAY_TOLERANCE; offset <= SAME_CHARGE_DAY_TOLERANCE; offset++) {
      const day = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + offset);
      for (const rowIndex of realRowsByDay.get(toIsoDay(day)) || []) {
        const row = realRows[rowIndex];
        const rowDate = toIsoDay(row.date);
        const same = isSameCharge(occurrence, { vendor: row.vendor, amount: row.amount, date: rowDate });
        const newPrice = !same
          && sameMerchantKey(row.vendor) === merchant
          && looksLikePriceChange(Number(occurrence.amount), Number(row.amount))
          && chargesOnlyOnSchedule(merchant);
        if (!same && !newPrice) continue;
        pairings.push({
          candidate: candidateIndex,
          row: rowIndex,
          newPrice,
          gap: daysApart(candidate.date, rowDate) ?? SAME_CHARGE_DAY_TOLERANCE,
        });
      }
    }
  });

  // Exact charges first, then the closest pair, then the earliest occurrence, so the result does not
  // depend on the order the ledger happened to arrive in.
  pairings.sort(
    (a, b) =>
      Number(a.newPrice) - Number(b.newPrice) ||
      a.gap - b.gap ||
      candidates[a.candidate].date.localeCompare(candidates[b.candidate].date) ||
      a.row - b.row,
  );
  const cancelled = new Set<number>();
  const claimedRows = new Set<number>();
  for (const pairing of pairings) {
    if (cancelled.has(pairing.candidate) || claimedRows.has(pairing.row)) continue;
    cancelled.add(pairing.candidate);
    claimedRows.add(pairing.row);
  }

  const projected: Transaction[] = [];
  candidates.forEach((candidate, index) => {
    if (cancelled.has(index)) return;
    projected.push({
      ...candidate.source,
      // A refund belongs to the one charge it matched, not to the series. An
      // occurrence copied from a refunded source would otherwise inherit the
      // flag and be counted as nothing — every future month of that
      // subscription silently free. Only written when there is something to
      // undo, so every other occurrence keeps exactly the shape it had.
      ...(candidate.source.refunded ? { refunded: false } : {}),
      // Nor does a receipt: it is the photo of one charge. An occurrence that
      // carried it would show a paperclip on every future month, and an edit
      // of that occurrence would write it back to the series' first row.
      receipt_path: undefined,
      budget_id: getTransactionBudgetId(candidate.source) ?? null,
      id: `projected-${candidate.source.id}-${candidate.date}`,
      date: candidate.date,
      is_projected: candidate.isFuture,
    });
  });

  return projected;
}
