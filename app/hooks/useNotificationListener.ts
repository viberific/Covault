// app/hooks/useNotificationListener.ts
import { log } from '../lib/observability/log';
import { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import type { Transaction, User, BudgetCategory } from '../types';
import { covaultNotification, cancelCaptureNotification, acknowledgeCaptureNotification, markWidgetAutoFiled } from '../lib/native/covaultNotification';
import type { TransactionDetectedEvent } from '../lib/native/covaultNotification';
import { drainQueuedNotifications } from '../lib/capture/pendingCaptureQueue';
import { processNotificationWithAI, buildInMemoryDedupKey } from '../lib/capture/notificationProcessor';
import { sendPartnerActivityNotification, sendExpenseCapturedNotification, wasCaptureSeen } from '../lib/native/appNotifications';
import type { NotificationSettingsShape } from '../lib/native/appNotifications';
import type { AIProcessingResult } from '../lib/capture/notificationProcessor';
import { isSeparateAnnouncement } from '../lib/capture/captureChannel';
import { getBankingApps, isExcludedApp } from '../lib/capture/bankingApps';
import { allowedSourceKind, isCaptureSourceAllowed, captureSourceName } from '../lib/capture/captureSources';
import { noteBankAlertSeen } from '../lib/capture/bankHeartbeat';
import { getLocalToday } from '../lib/time/dateUtils';
import { applyNotificationQuickFiles } from '../lib/capture/notificationQuickFile';

export interface UseNotificationListenerParams {
  user: User | null;
  budgets: BudgetCategory[];
  settings?: NotificationSettingsShape;
  onTransactionDetected: (tx: Transaction) => void;
  /** Called for auto-accepted transactions that are already saved in the DB. */
  onAutoAcceptedTransaction?: (tx: Transaction) => void;
  /** Called when AI processes a notification (for the parsing UI) */
  onAIProcessingResult?: (result: AIProcessingResult) => void;
  /**
   * Called when a category picked from a capture notification's buttons has
   * been filed, so the screen can reload. See notificationQuickFile.ts.
   */
  onQuickFiled?: () => void;
}

/**
 * Front-line dedup at the listener level. The native side can fire the same
 * `transactionDetected` event multiple times for the same notification
 * (e.g. when both the native NotificationListener.onListenerConnected and
 * the JS useEffect trigger a scan at app start). If the raw text and
 * timestamp are identical and they arrive within this window, the second
 * one is dropped immediately — no DB round-trip, no AI inference, no
 * chance of a double-insert.
 *
 * This is a defense-in-depth layer on top of the in-memory + persistent
 * dedup inside processNotificationWithAI. The two layers are independent:
 *   - Listener-level dedup catches the event before it ever reaches the
 *     pipeline (cheapest possible stop).
 *   - Pipeline-level dedup catches anything that slips through (e.g. a
 *     re-broadcast on the next app start that's outside this window but
 *     inside the TTL/DB dedup window).
 */
const LISTENER_DEDUP_WINDOW_MS = 30_000;

type ListenerDedupEntry = { key: string; at: number; postedAt?: number };
const recentListenerEvents: ListenerDedupEntry[] = [];

/**
 * Hook that listens for transactionDetected events from the native CovaultNotification plugin.
 *
 * Uses the AI processing pipeline:
 *   dedup → AI extraction → duplicate check → category assignment → auto-insert
 */
export const useNotificationListener = ({
  user,
  budgets,
  settings,
  onTransactionDetected,
  onAutoAcceptedTransaction,
  onAIProcessingResult,
  onQuickFiled,
}: UseNotificationListenerParams) => {
  // `settings` is read inside the native event handler but is deliberately not
  // an effect dependency: adding it would re-register the listener on every
  // toggle, and omitting it left the handler reading a stale value. A ref gives
  // the handler the current settings without touching the subscription.
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Same reasoning: read inside native callbacks, never a reason to re-register.
  const onQuickFiledRef = useRef(onQuickFiled);
  useEffect(() => {
    onQuickFiledRef.current = onQuickFiled;
  }, [onQuickFiled]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let cleanup: (() => void) | null = null;
    // If the effect re-runs (e.g. user/budgets reference changes) while
    // addListener is still resolving, the old listener is already in-flight
    // and must be removed as soon as the promise settles — otherwise we leak
    // a native handle per re-render and the user gets duplicate transactions.
    let cancelled = false;

    const setupListener = async () => {
      try {
        if (!covaultNotification) {
          return;
        }

        const handleEvent = async (event: TransactionDetectedEvent) => {
            log.debug('[notification] Transaction detected:', event);
            if (!user?.id) {
              // Only reachable from a live native broadcast. That purchase is
              // also sitting in the native queue, so it is not lost — the drain
              // below picks it up once the session has been restored. Draining
              // is what must never run without a user, since it empties the
              // queue as it reads it.
              log.warn(
                '[notification] No user logged in, ignoring transaction',
              );
              return;
            }

            // ── Front-line dedup ──
            // Drop re-broadcasts of the same notification within a short
            // window. The native side sometimes fires the same event
            // twice in rapid succession (e.g. when both the native
            // onListenerConnected and the JS useEffect trigger a scan at
            // app start). Catching it here means the pipeline below never
            // even runs.
            //
            // The key is CONTENT-ONLY (no `event.timestamp`). The
            // timestamp-based key was unstable when the native side fell
            // back to `System.currentTimeMillis()` for missing fields,
            // letting two events for the same notification get different
            // keys and both slip through to the pipeline — the
            // double-capture bug. See `buildInMemoryDedupKey` in
            // notificationProcessor.ts for the full rationale.
            const rawNotification = event.rawNotification || event.raw_text;
            const bankAppId = (event.bankAppId || event.source_app)?.toLowerCase();

            // Hard exclusion (Google Wallet). The Java listener already drops
            // these before they are broadcast, so normally nothing arrives
            // here — but events also reach this pipeline from the offline
            // queue and from rescans, and a device can still be running an
            // older native build than the web bundle. Cheap backstop.
            //
            // Placed before the dedup bookkeeping so an excluded event does
            // not consume a slot in the recent-events window.
            if (isExcludedApp(bankAppId)) {
              log.debug('[notification] Ignoring excluded app:', bankAppId);
              return;
            }

            // The apps the user picked, only. The native listener no longer
            // forwards anything else, but events also arrive from the offline
            // queue and from rescans, and a phone can be running an older APK
            // than its web bundle — which is exactly where a chat message
            // quoting a dollar figure used to get in. Dropped before the dedup
            // bookkeeping so a rejected event does not consume a slot in the
            // recent window.
            //
            // This is also what makes unticking an app take effect immediately
            // on a phone whose APK predates the picker: the native side may
            // still be forwarding it, and this refuses it on arrival.
            if (!isCaptureSourceAllowed(bankAppId)) {
              log.debug('[notification] Ignoring an app that is not a selected capture source:', bankAppId);
              return;
            }

            // This bank's notifications reach us. Recorded before the dedup
            // window below, and for every alert rather than only the ones that
            // become purchases: a promo from the bank still proves Android is
            // delivering its notifications, which is the only thing the
            // settings screen uses this for. See App/Lib/Capture/bankHeartbeat.ts.
            // Only a bank's own app proves a BANK is reaching us. A mail app
            // being quiet says nothing about whether the bank is sending
            // alerts, and counting it as a heartbeat would silence the "we have
            // heard nothing from this bank" warning for the wrong reason.
            if (allowedSourceKind(bankAppId) !== 'email') noteBankAlertSeen(bankAppId);
            // Reuse the processor's key builder rather than re-implementing it,
            // so the two dedup layers cannot drift apart.
            const dedupKey = buildInMemoryDedupKey(bankAppId || '', rawNotification || '');
            const now = Date.now();
            // Evict expired entries opportunistically
            while (
              recentListenerEvents.length > 0 &&
              now - recentListenerEvents[0].at > LISTENER_DEDUP_WINDOW_MS
            ) {
              recentListenerEvents.shift();
            }
            // Two coffees at one shop read identically, and a queue drained
            // after a day away hands them over in the same second. Their post
            // times say they are two purchases, so both go through.
            if (recentListenerEvents.some(
              (e) => e.key === dedupKey && !isSeparateAnnouncement(e.postedAt, event.timestamp),
            )) {
              log.debug(
                '[notification] Listener-level dedup hit, ignoring re-broadcast within',
                LISTENER_DEDUP_WINDOW_MS,
                'ms',
              );
              return;
            }
            const seen: ListenerDedupEntry = { key: dedupKey, at: now, postedAt: event.timestamp };
            recentListenerEvents.push(seen);

            // rawNotification + bankAppId are already declared above for
            // the dedup key; reuse them here.
            // Resolve a friendly bank name from the package ID so the UI
            // shows "BMO" instead of "com.bmo.mobile".
            const bankingApps = getBankingApps();
            const bankName = event.bankName
              || (bankAppId && bankingApps[bankAppId])
              // Falls back through the mail apps too, so a capture from email
              // reads as "Gmail" rather than "com.google.android.gm".
              || captureSourceName(bankAppId)
              || event.source_app
              || bankAppId
              || 'Unknown Bank';

            // ── AI Processing pipeline ──
            if (rawNotification && bankAppId && bankName) {
              try {
                const availableCategories = budgets.map(b => ({ id: b.id, name: b.name }));
                const result = await processNotificationWithAI(user.id, {
                  rawNotification,
                  bankAppId,
                  bankName,
                  notificationTimestamp: event.timestamp,
                  fallbackVendor: event.vendor,
                  fallbackAmount: event.amount,
                  forceReprocess: event.from_scan === true || event.fromScan === true,
                  // The sender and the body, kept apart, so an email can have
                  // its sender vetted before anything else is read. Absent on
                  // an older APK, which is why the pipeline decides the channel
                  // from the package rather than trusting this.
                  notificationTitle: event.title,
                  notificationBody: event.body,
                  // Read through the ref so toggling it takes effect on the
                  // next capture without re-registering the native listener.
                  autoAcceptKnownVendors:
                    settingsRef.current?.auto_accept_known_vendors === true,
                  // Written onto the row as a marker (see
                  // app/lib/capture/captureNotificationMarker.ts), so the notification can
                  // be found and cleared later if the user deals with the row
                  // from inside the app before ever seeing it in the tray.
                  captureNotificationId: event.capture_notification_id,
                  // Categories the user switched off. Read through the ref so
                  // hiding one takes effect on the very next capture rather
                  // than at the next launch.
                  hiddenCategoryIds: settingsRef.current?.hiddenCategories || [],
                }, availableCategories);

                // Notify parsing UI about the result
                onAIProcessingResult?.(result);

                // ── A charge the app was already expecting ──
                // The pipeline recognised this as a subscription already on
                // the books (or already scheduled), so no row was created and
                // nothing will appear in Review. The capture notification the
                // native listener posted the instant the alert arrived is
                // therefore announcing something that will never be there —
                // but taking it down outright went back to announcing
                // NOTHING for a charge Covault genuinely did see, which reads
                // exactly like capture missing it. So it is replaced in place
                // with a low-key "seen, nothing needed" notice instead of
                // being withdrawn.
                //
                // The listener posts that notice itself, before this ever
                // runs, when it recognises the charge in advance (see
                // notifySeenRecurring, and the recurring-charge list mirrored
                // to native). This is the fallback for the cases it cannot:
                // an unfamiliar wording of the merchant's name, or a phone
                // still on an APK built before that list existed.
                if (result.skipReason === 'duplicate_recurring') {
                  log.debug(
                    `[notification] Already a known recurring charge; acknowledging rather than capturing: ` +
                    `${result.vendor} $${result.amount}`,
                  );
                  void acknowledgeCaptureNotification(event.capture_notification_id, {
                    amount: result.amount,
                    vendor: result.vendor,
                  });
                  return;
                }

                if (!result.processed || !result.isTransaction) {
                  log.debug(
                    `[notification] Skipped: ${result.skipReason || result.rejectionReason}`,
                  );
                  // ── Take back the capture notification ──
                  // The native listener posted "$X at Y — captured" the moment
                  // the bank alert arrived, before anything had decided whether
                  // it was a purchase at all. It has to: with the app closed it
                  // is the only part of Covault running. Now that the pipeline
                  // has said this is not an expense, the notification is a
                  // promise of a row that will never appear in Review — so it
                  // goes.
                  //
                  // Only for 'not_transaction', or a repeat of an alert that
                  // was already turned down. Any other duplicate is a
                  // re-broadcast of a purchase that WAS captured, and its
                  // notification is the one still standing for that
                  // purchase; cancelling on it would silently erase the notice
                  // for a real capture. A repeat of a rejection is the
                  // opposite: the bank re-posted something that is not a
                  // purchase, the listener announced it again, and nothing
                  // was taking that second notice down.
                  if (result.skipReason === 'not_transaction' || result.alreadyRejected === true) {
                    void cancelCaptureNotification(event.capture_notification_id);
                  }
                  return;
                }

                // If transaction was inserted, notify the UI
                if (result.transactionId) {
                  const tx: Transaction = {
                    id: result.transactionId,
                    user_id: user.id,
                    vendor: result.vendor || 'Unknown',
                    amount: result.amount || 0,
                    date: getLocalToday(),
                    budget_id: result.categoryId || null,
                    is_projected: false,
                    label: 'Automatic',
                    userName: user.name || 'User',
                    created_at: new Date().toISOString(),
                    // An auto-filed row is stored already cleared, so leaving
                    // this off put it in the review list until the reload
                    // replaced it with the real row — the capture appeared for
                    // a moment and then vanished in front of the user, which
                    // reads exactly like a purchase being lost.
                    caught_cleared: result.autoAccepted === true,
                    // Carried for the same reason, one card over: without it
                    // the optimistic row is filed but shows up nowhere, so the
                    // "Filed automatically" receipt stayed empty until the DB
                    // reload landed — which is the exact gap that receipt was
                    // added to close.
                    auto_filed: result.autoAccepted === true,
                  };

                  // Soft-dup warning from the AI pipeline. The transaction
                  // was inserted anyway (the user prefers not to miss
                  // charges), but the parsing UI should know to surface a
                  // "possible duplicate" badge so the user can review.
                  if (result.softDuplicateOf) {
                    log.warn(
                      `[notification] ⚠️ Soft-dup: new ${tx.vendor} $${tx.amount} ` +
                      `looks similar to existing ${result.softDuplicateOf.vendor} $${result.softDuplicateOf.amount} ` +
                      `on ${result.softDuplicateOf.date}`,
                    );
                    tx.softDuplicateOf = result.softDuplicateOf;
                  }
                  // The phone guessed on its own whether this would wait in
                  // Review, and may have put "1 to review" on the widget for
                  // a purchase that has just filed itself. Sent before the
                  // row reaches app state, because the snapshot that follows
                  // replaces the phone's record of the capture. While Covault
                  // is on screen the widget is only corrected, not told.
                  if (result.autoAccepted === true && typeof event.timestamp === 'number') {
                    void markWidgetAutoFiled(event.timestamp, document.visibilityState === 'hidden');
                  }

                  if (onAutoAcceptedTransaction) {
                    onAutoAcceptedTransaction(tx);
                  } else {
                    onTransactionDetected(tx);
                  }

                  // "Expense captured!" local notification. Gated on
                  // app_notifications_enabled inside the helper. Skipped
                  // automatically if the insert was a race-loser (the
                  // pipeline doesn't return transactionId in that case).
                  //
                  // And then the listener's own notice comes DOWN, because the
                  // two are about the same purchase. The listener has to post
                  // the instant the alert arrives — that is what lets it
                  // dismiss the bank's own alert, and it happens with the app
                  // closed — but it knows only an amount and a merchant. This
                  // one knows the category, whether the row was filed without
                  // review, and whether the amount is a fuel placeholder. Two
                  // notices for one purchase meant dealing with one left the
                  // other sitting in the shade, which is what "it stays at the
                  // top" was.
                  //
                  // Only once the replacement is actually up. If the user has
                  // capture notifications switched off, nothing is posted here
                  // — and taking the listener's notice down then would leave
                  // them with no notice at all for a purchase whose bank alert
                  // Covault has already suppressed.
                  // A shop filed two ways had its buttons put on the
                  // listener's notification. Replacing it with this one, which
                  // has none, would take the buttons away the moment the app
                  // happened to be open — so it stays, unless the purchase was
                  // filed without review and there is nothing left to choose.
                  const keepsButtons = (event.quick_file?.length ?? 0) >= 2 && result.autoAccepted !== true;
                  const capturedId = result.transactionId;
                  if (!keepsButtons) void sendExpenseCapturedNotification(
                    capturedId,
                    result.vendor || 'Unknown',
                    result.amount || 0,
                    result.categoryName || null,
                    settingsRef.current || {},
                    result.autoAccepted === true,
                    result.fuelHold ?? null,
                  ).then((posted) => {
                    // A purchase already seen in Review needs no notice at
                    // all, so the listener's comes down too.
                    const seen = wasCaptureSeen(capturedId);
                    if ((posted || seen) && event.capture_notification_id) {
                      void cancelCaptureNotification(event.capture_notification_id);
                    }
                  });

                  // If this transaction came from a partner's device (different
                  // user_id on the event) send a push alert to the current user.
                  const eventUserId = (event as any).user_id || (event as any).userId;
                  if (eventUserId && eventUserId !== user.id && user.partnerName) {
                    sendPartnerActivityNotification(
                      user.partnerName,
                      result.vendor || 'Unknown',
                      result.amount || 0,
                      settingsRef.current || {},
                    );
                  }
                }

                return;
              } catch (err) {
                // Thrown on, not swallowed. This used to fall through to the
                // legacy insert below, which builds a row with no budget — an
                // insert that can only fail — so a pipeline error showed the
                // user "Transaction must have a valid budget_id" and then
                // released the capture from the queue as though it had been
                // handled. The purchase was gone.
                //
                // Rethrowing is what keeps it: a drained capture that throws
                // stays parked and is replayed on the next launch (see
                // app/lib/capture/pendingCaptureQueue.ts), and a live one is still in the
                // native queue for the next drain. Replaying is safe — the
                // pipeline's own duplicate checks recognise a purchase it had
                // already recorded before it failed.
                log.error(
                  '[notification] Capture pipeline failed; leaving it queued for another try:',
                  err,
                );
                // And out of the re-broadcast window, or the retry arriving
                // within the next 30 seconds would be waved through as a
                // duplicate of this attempt — returning normally, and so
                // releasing the capture after all.
                const attempt = recentListenerEvents.indexOf(seen);
                if (attempt !== -1) recentListenerEvents.splice(attempt, 1);
                throw err;
              }
            }

            // ── Legacy fallback (no raw notification data, or pipeline error) ──
            const vendor = event.vendor || 'Unknown Merchant';
            const amount = event.amount || 0;

            const tx: Transaction = {
              id: crypto.randomUUID(),
              user_id: user.id,
              vendor,
              amount,
              date: getLocalToday(),
              budget_id: null,
              is_projected: false,
              label: 'Automatic',
              userName: user.name || 'User',
              created_at: new Date().toISOString(),
            };

            onTransactionDetected(tx);
        };

        // A live broadcast has no one to rethrow to: its copy in the native
        // queue is what gets retried, at the next drain. Already logged.
        const handle = await covaultNotification.addListener('transactionDetected', (event) => {
          void handleEvent(event).catch(() => {});
        });

        if (cancelled) {
          // The effect re-ran while we were awaiting; remove the just-added
          // listener immediately so we don't accumulate stale handles.
          handle.remove();
          return;
        }
        cleanup = () => handle.remove();

        // Drain anything the native service captured while the JS side was not
        // running. Without this, a notification that arrives with the app closed
        // is broadcast to nobody, and once the user swipes it away a rescan can
        // never recover it — which is why capture appeared to need a manual
        // refresh before dismissing notifications.
        //
        // Never before there is a user, though. Draining empties the native
        // queue as it reads it, and on a cold start — exactly what tapping the
        // capture notification does — this hook mounts a long way before
        // Supabase has restored the session. Every drained purchase was then
        // dropped for having nobody to file it under, with the bank's own alert
        // already dismissed and the queue already cleared. The effect re-runs
        // when the session lands, and drains then.
        // Picks made from a capture notification's buttons. Run after the
        // queue is drained, because a pick made with the app closed is usually
        // about a purchase that is only now becoming a row.
        const fileNotificationPicks = async () => {
          if (!user?.id) return;
          const changed = await applyNotificationQuickFiles(user.id, budgets);
          if (changed) onQuickFiledRef.current?.();
        };

        if (user?.id) void drainQueuedNotifications(handleEvent, user.id).then(fileNotificationPicks);

        // Also drain when the app comes back to the foreground, so a purchase
        // made while it sat in the background shows up without a manual scan.
        const resumeHandle = await CapApp.addListener('resume', () => {
          if (!user?.id) return;
          void drainQueuedNotifications(handleEvent, user.id).then(fileNotificationPicks);
        });
        if (cancelled) {
          // The effect was torn down during that await — a sign-out, or a new
          // user. Its cleanup has already run and will not run again, so this
          // listener would outlive it and drain the queue on the next resume
          // under the account that was signed in before.
          resumeHandle.remove();
          return;
        }
        // A button tapped while the app is running: file it now.
        const pickHandle = await covaultNotification.addListener('quickFileChosen', () => {
          void fileNotificationPicks();
        });
        if (cancelled) {
          resumeHandle.remove();
          pickHandle.remove();
          return;
        }
        const removeListener = cleanup;
        cleanup = () => {
          removeListener?.();
          resumeHandle.remove();
          pickHandle.remove();
        };
      } catch (e) {
        log.warn(
          '[notification] Could not set up transaction listener:',
          e,
        );
      }
    };

    setupListener();

    return () => {
      cancelled = true;
      cleanup?.();
    };
    // `user` is read for id/name/partnerName only, so those three are the real
    // dependencies. Depending on the whole object meant every token refresh
    // (which rebuilds it in useAuthState) tore down and re-added the native
    // listener across the JS<->native bridge.
  }, [user?.id, user?.name, user?.partnerName, budgets, onTransactionDetected, onAutoAcceptedTransaction, onAIProcessingResult]);
};