// app/components/review/useClearSeenCaptureNotices.ts
import { useEffect, useRef, useState } from 'react';
import { markCapturesSeen } from '../../lib/native/appNotifications';
import { clearCaptureNotificationForRows } from '../../lib/native/covaultNotification';
import { readCaptureNotificationMarker } from '../../lib/capture/captureNotificationMarker';
import type { Transaction } from '../../types';

/**
 * Take a purchase's notice out of the Android shade once the Review page has
 * shown it.
 *
 * A capture notice says "a purchase is waiting, come and look". Once the user
 * is looking at it in Review, the notice has said everything it can, and one
 * left in the shade after the app has been opened reads as an app that is not
 * paying attention. The list, the badge and the widget's pill still say what
 * is waiting, so nothing is lost by taking it down.
 *
 * Only while the app is actually on screen. A phone put down with Review open
 * keeps the page mounted, and a purchase arriving then has not been seen by
 * anybody; its notice has to stay until the user comes back.
 *
 * Each purchase can carry two notices: the app's own, found from the row's id,
 * and the native listener's, found from the marker in `raw_notification`. A
 * purchase that arrives while the page is open shows up first without the
 * marker and gains it on the next reload, so a row is handled again when its
 * marker first appears.
 */
export function useClearSeenCaptureNotices(rows: Transaction[]): void {
  const handled = useRef(new Set<string>());
  const [onScreen, setOnScreen] = useState(isDocumentVisible);

  useEffect(() => {
    const update = () => setOnScreen(isDocumentVisible());
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    if (!onScreen) return;
    const fresh = rows.filter((tx) => {
      const key = `${String(tx.id)}|${readCaptureNotificationMarker(tx.raw_notification) ?? ''}`;
      if (handled.current.has(key)) return false;
      handled.current.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    markCapturesSeen(fresh.map((tx) => String(tx.id)));
    clearCaptureNotificationForRows(fresh);
  }, [rows, onScreen]);
}

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}
