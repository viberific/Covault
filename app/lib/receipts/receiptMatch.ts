// app/lib/receipts/receiptMatch.ts
//
// Which purchase a photographed receipt most likely belongs to.
//
// At most two are offered, because the person is choosing on a phone and a
// list of five is a search, not a suggestion. A purchase that already has a
// receipt is never offered, nor one more than 45 days old, nor a partner's
// (only its owner can attach to it), nor a guessed future occurrence of a
// subscription.
//
// The amount carries the most weight but is not required to match to the
// cent: a restaurant receipt prints the total BEFORE the tip, and the bank
// reports the charge after it, so a charge up to 30% above the receipt still
// counts. The shop's name, read from the top of the receipt, and the date
// add to the score; neither alone is enough without the other.

import type { Transaction } from '../../types';
import { fuzzyVendorMatch } from '../vendors/formatVendorName';
import { collapseSplits } from '../transactions/splitPurchase';
import type { ReceiptReading } from './receiptParse';

export const RECEIPT_MATCH_WINDOW_DAYS = 45;
const MAX_SUGGESTIONS = 2;

function dayOf(tx: Transaction): string {
  return String(tx.date).slice(0, 10);
}

function daysApart(a: string, b: string): number {
  return Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000));
}

function amountScore(charged: number, printed: number | null): number {
  if (printed === null) return 0;
  const diff = charged - printed;
  if (Math.abs(diff) < 0.015) return 3;
  if (diff > 0 && charged <= printed * 1.3) return 1.5; // a tip on top
  if (Math.abs(diff) <= printed * 0.03) return 1;
  return 0;
}

function dateScore(day: string, printed: string | null): number {
  if (printed === null) return 0;
  const apart = daysApart(day, printed);
  if (apart === 0) return 2;
  if (apart === 1) return 1.5;
  if (apart <= 3) return 0.75;
  return 0;
}

/**
 * Up to two purchases, best first. Empty when nothing is close enough to
 * offer — the receipt then starts a new entry instead.
 */
export function suggestReceiptMatches(
  reading: ReceiptReading,
  transactions: readonly Transaction[],
  userId: string,
  today: string,
): Transaction[] {
  const seen = new Set<string>();
  const scored: { tx: Transaction; score: number; apart: number }[] = [];

  // A split purchase is drawn as two parts; the receipt is for the whole.
  for (const drawn of collapseSplits([...transactions])) {
    const id = drawn.id;
    if (seen.has(id)) continue;
    seen.add(id);
    if (drawn.is_projected || id.startsWith('projected-')) continue;
    if (drawn.user_id && drawn.user_id !== userId) continue;
    if (drawn.receipt_path) continue;
    if (drawn.is_income || drawn.amount <= 0) continue;
    const day = dayOf(drawn);
    if (daysApart(day, today) > RECEIPT_MATCH_WINDOW_DAYS || day > today) continue;

    const amount = amountScore(drawn.amount, reading.total);
    const date = dateScore(day, reading.date);
    const shop = reading.shop && fuzzyVendorMatch(reading.shop, drawn.vendor) ? 2 : 0;
    if (amount === 0 && !(shop > 0 && date > 0)) continue;

    scored.push({
      tx: drawn,
      score: amount + date + shop,
      apart: reading.date ? daysApart(day, reading.date) : daysApart(day, today),
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.apart - b.apart)
    .slice(0, MAX_SUGGESTIONS)
    .map((s) => s.tx);
}
