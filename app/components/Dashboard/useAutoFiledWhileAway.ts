import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { serverNow } from '../../lib/time/serverClock';
import {
  ARRIVAL_WINDOW_MS,
  awaySince,
  readLeftAt,
  recordLeftAt,
  selectAutoFiledSince,
} from '../../lib/capture/autoFiledWhileAway';
import type { Transaction } from '../../types';

interface AwayWindow {
  sinceMs: number;
  /** Phone time the app came back, for the arrival window only. */
  returnedAt: number;
}

/**
 * The purchases to show in "Auto filed while you were gone", and a way to put
 * the card away.
 *
 * Leaving is recorded on `pause` and on the page being hidden; coming back on
 * `resume`, on the page being shown, and on mount (a cold start is a return
 * too). The rows are collected for ARRIVAL_WINDOW_MS after a return, because
 * captures made with the app closed are saved a few seconds after it opens.
 * Once the card has been put away the window closes, so it is said once.
 */
export function useAutoFiledWhileAway(
  userId: string | null | undefined,
  transactions: readonly Transaction[],
  /**
   * Whether the gathered rows can be drawn yet — the dashboard waits for the
   * categories, so a row is not labelled Other for want of them. Once the
   * arrival window is over the rows are shown regardless, so a category that
   * can never be found cannot hold the card back for good.
   */
  isReady: (rows: readonly Transaction[]) => boolean = () => true,
): { rows: Transaction[]; dismiss: () => void } {
  const [away, setAway] = useState<AwayWindow | null>(null);
  const [rows, setRows] = useState<Transaction[]>([]);
  const [windowOver, setWindowOver] = useState(false);
  const awayRef = useRef<AwayWindow | null>(null);
  awayRef.current = away;

  const leave = useCallback(() => {
    if (!userId) return;
    recordLeftAt(userId, serverNow());
  }, [userId]);

  const comeBack = useCallback(() => {
    if (!userId) return;
    // Already counting from an earlier return: a second resume event for the
    // same return must not move the starting point.
    if (awayRef.current) return;
    const sinceMs = awaySince(readLeftAt(userId), serverNow());
    if (sinceMs == null) return;
    setWindowOver(false);
    setAway({ sinceMs, returnedAt: Date.now() });
  }, [userId]);

  useEffect(() => {
    comeBack();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') leave();
      else comeBack();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', leave);

    let removeNative: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) {
      const pause = CapApp.addListener('pause', leave);
      const resume = CapApp.addListener('resume', comeBack);
      removeNative = () => {
        void pause.then((h) => h.remove());
        void resume.then((h) => h.remove());
      };
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', leave);
      removeNative?.();
    };
  }, [leave, comeBack]);

  // Gather what filed itself while away. Rows already on the card stay on it
  // even if a reload stops listing them, so nothing vanishes from under the
  // eye — but a fresher copy replaces the old one, which is how a row that
  // arrived before the categories had loaded picks up its real category.
  useEffect(() => {
    if (!away || !userId) return;
    if (Date.now() - away.returnedAt > ARRIVAL_WINDOW_MS && rows.length === 0) {
      setAway(null);
      return;
    }
    const found = selectAutoFiledSince(transactions, userId, away.sinceMs);
    if (found.length === 0) return;
    setRows((prev) => {
      const fresh = new Map(found.map((tx) => [tx.id, tx]));
      const known = new Set(prev.map((tx) => tx.id));
      const added = found.filter((tx) => !known.has(tx.id));
      const updated = prev.map((tx) => fresh.get(tx.id) ?? tx);
      const changed = added.length > 0 || updated.some((tx, i) => tx !== prev[i]);
      return changed ? [...added, ...updated] : prev;
    });
  }, [away, transactions, userId, rows.length]);

  // The arrival window ends. With nothing gathered the return is over, so a
  // later reload cannot raise a card about it; with rows gathered, they are
  // shown now even if not ready.
  useEffect(() => {
    if (!away) return;
    const left = ARRIVAL_WINDOW_MS - (Date.now() - away.returnedAt);
    const timer = setTimeout(() => {
      setWindowOver(true);
      if (rows.length === 0) setAway(null);
    }, Math.max(0, left));
    return () => clearTimeout(timer);
  }, [away, rows.length]);

  const dismiss = useCallback(() => {
    setRows([]);
    setAway(null);
    setWindowOver(false);
  }, []);

  const showable = rows.length > 0 && (windowOver || isReady(rows));
  return { rows: showable ? rows : [], dismiss };
}
