// app/components/Dashboard/useClearSettledCaptureNotices.ts
import { useEffect, useMemo, useState } from 'react';
import { dismissCaptureNotification } from '../../lib/native/appNotifications';
import {
  clearCaptureNotificationForRows,
  clearSettledCaptureNotifications,
} from '../../lib/native/covaultNotification';
import { readCaptureNotificationMarker } from '../../lib/capture/captureNotificationMarker';
import { selectSettledCaptures } from '../../lib/capture/reviewQueue';
import { storedIdOf } from '../../lib/transactions/splitPurchase';
import type { Transaction } from '../../types';

/**
 * Rows already handled this session, kept outside the component so a remount
 * of the dashboard does not send the same cancellations again.
 */
const handled = new Set<string>();

/**
 * When the app is opened, take every capture notice out of the shade except
 * the ones for purchases still waiting in Review.
 *
 * Those are the only notices still asking for something. Everything else —
 * "Filed to Groceries", "Seen — already on your books", "Filed as Leisure"
 * after a button tap, a refund — is a confirmation, and once the user is in
 * the app it has done its job. The waiting ones stay until Review shows them
 * (useClearSeenCaptureNotices).
 *
 * Two halves. Notices tied to a purchase are found from the row: the app's
 * own by the row's id, the listener's by the marker in `raw_notification`.
 * Notices with no row behind them (a recurring charge the phone recognised on
 * its own) are found by the phone, by their wording.
 *
 * Only while the app is actually on screen, and again each time it returns.
 */
export function useClearSettledCaptureNotices(transactions: Transaction[], todayIso: string): void {
  const [onScreen, setOnScreen] = useState(isDocumentVisible);

  useEffect(() => {
    const update = () => setOnScreen(isDocumentVisible());
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    if (onScreen) void clearSettledCaptureNotifications();
  }, [onScreen]);

  const settled = useMemo(
    () => selectSettledCaptures(transactions, todayIso),
    [transactions, todayIso],
  );

  useEffect(() => {
    if (!onScreen) return;
    const fresh = settled.filter((tx) => {
      // A split purchase is drawn as two parts; its notice belongs to the
      // stored row, whose id the second part does not carry.
      const key = `${storedIdOf(String(tx.id))}|${readCaptureNotificationMarker(tx.raw_notification) ?? ''}`;
      if (handled.has(key)) return false;
      handled.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    for (const tx of fresh) void dismissCaptureNotification(storedIdOf(String(tx.id)));
    clearCaptureNotificationForRows(fresh);
  }, [settled, onScreen]);
}

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}
