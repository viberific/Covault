// app/lib/capture/autoFiledWhileAway.ts
//
// "Auto filed while you were gone": which purchases filed themselves since the
// person last had Covault open.
//
// A purchase that files itself is never shown anywhere the person has to
// look. The widget says so once ("N auto-filed") and the Review page lists
// the week's in its "Filed automatically" card, but somebody who opens the app
// on the dashboard after an afternoon away has no reason to go and look. So on
// coming back, the dashboard says it once, in a card that leaves by itself.
//
// "Gone" is measured from the moment the app last went to the background,
// kept on this phone per person. It is compared against each row's
// `created_at`, which the DATABASE stamps, so the leaving moment is taken from
// the database's clock too (serverNow) — a phone running a few minutes fast
// would otherwise hide the purchases made just after it was put down.

import { isRefund } from '../transactions/refundMatching';
import type { Transaction } from '../../types';

/**
 * How long the app has to have been away before coming back counts as "gone".
 * Switching to the bank's app and straight back is not an absence, and a card
 * on every return would teach the person to swipe it away unread.
 */
export const MIN_AWAY_MS = 60_000;

/**
 * How long after coming back a purchase can still join the card. Purchases
 * captured with the app closed are saved only once the app is running again,
 * a few seconds after it opens, so the card waits for them rather than
 * deciding on the first answer.
 */
export const ARRIVAL_WINDOW_MS = 20_000;

const LEFT_AT_PREFIX = 'covault_left_at_v1:';

function keyFor(userId: string): string {
  return `${LEFT_AT_PREFIX}${userId}`;
}

/** When this person last left the app, on the database's clock, or null. */
export function readLeftAt(userId: string | null | undefined): number | null {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(keyFor(userId));
    const value = raw == null ? NaN : Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    // Storage blocked: no card, which is the old behaviour.
    return null;
  }
}

export function recordLeftAt(userId: string | null | undefined, atMs: number): void {
  if (!userId || !Number.isFinite(atMs)) return;
  try {
    localStorage.setItem(keyFor(userId), String(Math.round(atMs)));
  } catch {
    /* see readLeftAt */
  }
}

/**
 * The moment to count purchases from, or null when this return is not an
 * absence worth mentioning.
 */
export function awaySince(leftAtMs: number | null, nowMs: number): number | null {
  if (leftAtMs == null) return null;
  return nowMs - leftAtMs >= MIN_AWAY_MS ? leftAtMs : null;
}

/**
 * This person's purchases that filed themselves after `sinceMs`, newest first.
 *
 * Refunds are left out for the same reason the Review page leaves them out:
 * the card is about spending that went somewhere without being asked about.
 */
export function selectAutoFiledSince(
  transactions: readonly Transaction[],
  userId: string,
  sinceMs: number,
): Transaction[] {
  const seen = new Set<string>();
  const out: Array<{ tx: Transaction; at: number }> = [];
  for (const tx of transactions) {
    if (!tx || tx.user_id !== userId) continue;
    if (tx.auto_filed !== true || tx.label !== 'Automatic' || tx.is_projected) continue;
    if (isRefund(tx)) continue;
    const at = Date.parse(tx.created_at);
    if (!Number.isFinite(at) || at < sinceMs) continue;
    if (seen.has(tx.id)) continue;
    seen.add(tx.id);
    out.push({ tx, at });
  }
  return out.sort((a, b) => b.at - a.at).map(({ tx }) => tx);
}
