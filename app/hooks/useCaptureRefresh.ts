// app/hooks/useCaptureRefresh.ts
//
// Putting what a capture changed on screen, without re-reading everything.
//
// Every alert the pipeline looked at used to reload the household's whole
// history, including the ones it turned down and the ones the five-minute
// rescan had already seen. Opening the app after a busy day, or leaving a few
// alerts in the shade, meant the same reload again and again.

import { useCallback, useEffect, useRef } from 'react';
import type { AIProcessingResult } from '../lib/capture/notificationProcessor';

type Load = (userId: string, options?: { ids?: string[] }) => Promise<void>;

/** Long enough for a drained queue to arrive together, short enough not to be noticed. */
const GATHER_MS = 250;

/** The saved rows a result touched: some of them, none, or not known. */
export function rowsChangedBy(result: AIProcessingResult): string[] | 'unknown' {
  if (result.transactionId) return [result.transactionId];
  if (result.refundMatched) return [result.refundMatched.id];
  // Recognised as a purchase already saved. Usually on screen already, but not
  // when the first attempt was saved and its answer never arrived.
  if (result.isTransaction && result.skipReason !== 'duplicate_recurring') return 'unknown';
  return [];
}

export function useCaptureRefresh(userId: string | undefined, load: Load) {
  const waiting = useRef<{ ids: Set<string>; everything: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current != null) clearTimeout(timer.current);
    timer.current = null;
    waiting.current = null;
  }, [userId]);

  return useCallback((result: AIProcessingResult) => {
    if (!userId) return;
    const changed = rowsChangedBy(result);
    if (changed.length === 0) return;

    waiting.current ??= { ids: new Set(), everything: false };
    if (changed === 'unknown') waiting.current.everything = true;
    else for (const id of changed) waiting.current.ids.add(id);

    timer.current ??= setTimeout(() => {
      timer.current = null;
      const due = waiting.current;
      waiting.current = null;
      if (due) void load(userId, due.everything ? undefined : { ids: [...due.ids] });
    }, GATHER_MS);
  }, [userId, load]);
}
