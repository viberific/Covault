// app/lib/capture/notificationQuickFile.ts
//
// Filing a purchase from the buttons on its capture notification.
//
// A shop filed two ways gets [Groceries] [Split…] [Household] on the "$84.20
// at Superstore" notification. With the app closed, a tap cannot file
// anything: the purchase may still be waiting in the native queue, and the
// database needs the signed-in session that only the app has. So the phone
// writes the tap down against the notification's id (QuickFileReceiver.java)
// and the app files it here — at once if it is running, otherwise on the next
// launch, after the queue has been drained into rows.
//
// A row is found by that same id, which the capture pipeline writes into the
// row as a marker (captureNotificationMarker.ts). A tap files that one
// purchase and teaches nothing, exactly like the same buttons on the Review
// row (quickFileChoices.ts): for a shop filed two ways, each answer is about
// one receipt, not about the shop.

import { log } from '../observability/log';
import { restFetch } from '../api/apiHelpers';
import type { BudgetCategory } from '../../types';
import {
  QUICK_FILE_UNDO,
  forgetQuickFileChoices,
  readQuickFileChoices,
  type QuickFileChoice,
} from '../native/covaultNotification';

/** A tap whose purchase never turns up is dropped after this long. */
export const QUICK_FILE_CHOICE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** The columns of a row this needs. */
export interface QuickFileRow {
  id: string;
  budget: string | null;
  caught_cleared: boolean | null;
  split_budget?: string | null;
}

export type QuickFileStep =
  | { kind: 'write'; rowId: string; payload: Record<string, unknown> }
  /** Nothing left to do for this tap; drop it. */
  | { kind: 'forget' }
  /** The purchase is not a row yet; keep the tap for the next pass. */
  | { kind: 'wait' };

/**
 * What one tap asks for, given the row it is about (null when there is none
 * yet).
 *
 * The row decides. A purchase the person has already dealt with inside the
 * app — filed, split — is theirs; a tap made earlier from the shade does not
 * overrule it. An undo only ever puts a filed purchase back in Review.
 */
export function planQuickFileChoice(
  choice: QuickFileChoice,
  row: QuickFileRow | null,
  budgets: readonly BudgetCategory[],
  nowMs: number,
): QuickFileStep {
  if (!row) {
    return nowMs - choice.atMs > QUICK_FILE_CHOICE_TTL_MS ? { kind: 'forget' } : { kind: 'wait' };
  }

  if (choice.category === QUICK_FILE_UNDO) {
    return row.caught_cleared === true
      ? { kind: 'write', rowId: row.id, payload: { caught_cleared: false } }
      : { kind: 'forget' };
  }

  if (row.caught_cleared === true || row.split_budget) return { kind: 'forget' };

  const wanted = choice.category.trim().toLowerCase();
  const budget = budgets.find((b) => b.name.trim().toLowerCase() === wanted);
  // A category renamed or removed since the notification was posted. The
  // purchase simply stays in Review, where it was going anyway.
  if (!budget) return { kind: 'forget' };

  return { kind: 'write', rowId: row.id, payload: { caught_cleared: true, budget: budget.name } };
}

/** The newest of this person's rows carrying the notification's marker. */
async function findRow(userId: string, notificationId: number): Promise<QuickFileRow | null> {
  const marker = encodeURIComponent(`*covault:notif-id ${Math.trunc(notificationId)} -->*`);
  const res = await restFetch(
    `/transactions?select=id,budget,caught_cleared,split_budget` +
      `&user_id=eq.${userId}&raw_notification=like.${marker}&order=created_at.desc&limit=1`,
  );
  // Thrown, not read as "no row": a failed read is not an answer, and a tap
  // treated as having no purchase would wait out its two weeks and vanish.
  if (!res.ok) throw new Error(`quick-file lookup failed: ${res.status}`);
  const rows = (await res.json()) as QuickFileRow[];
  return rows[0] ?? null;
}

async function writeRow(rowId: string, payload: Record<string, unknown>): Promise<boolean> {
  const res = await restFetch(`/transactions?id=eq.${rowId}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) return false;
  const changed = (await res.json()) as unknown[];
  return Array.isArray(changed) && changed.length > 0;
}

let running: Promise<boolean> | null = null;

/**
 * File every tap waiting on this phone. Resolves true when any purchase
 * changed, so the caller knows to reload.
 *
 * One pass at a time: a tap broadcast and an app resume can arrive together,
 * and two passes would each write the same row.
 *
 * A tap is only forgotten once its write has landed, or once there is nothing
 * left for it to do. A failed read or write keeps it for the next pass.
 */
export function applyNotificationQuickFiles(
  userId: string,
  budgets: readonly BudgetCategory[],
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (running) return running;
  running = (async () => {
    let changed = false;
    try {
      const choices = await readQuickFileChoices();
      if (choices.length === 0 || budgets.length === 0) return false;
      const handled: QuickFileChoice[] = [];
      for (const choice of choices) {
        try {
          const step = planQuickFileChoice(choice, await findRow(userId, choice.notificationId), budgets, nowMs);
          if (step.kind === 'wait') continue;
          if (step.kind === 'write') {
            if (!(await writeRow(step.rowId, step.payload))) continue;
            changed = true;
          }
          handled.push(choice);
        } catch (e) {
          log.warn('[quickFile] could not file a notification pick; keeping it for later', e);
        }
      }
      await forgetQuickFileChoices(handled);
      return changed;
    } finally {
      running = null;
    }
  })();
  return running;
}
