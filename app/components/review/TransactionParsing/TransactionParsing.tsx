import { log } from '../../../lib/observability/log';
import { useVendorMatcher } from '../useVendorMatcher';
import { stripCaptureBookkeeping } from '../../../lib/capture/captureChannel';
import { stripFuelHoldMarker } from '../../../lib/capture/fuelHold';
import { clearCaptureNotificationForRows } from '../../../lib/native/covaultNotification';
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import DashboardBottomBar from '../../common/DashboardBottomBar';
import { Transaction, BudgetCategory } from '../../../types';
import type { Toast } from '../../../types';

import ActiveBanksCard from './ActiveBanksCard';
import AITransactionsEnteredCard from './AITransactionsEnteredCard';
import AutoFiledCard from './AutoFiledCard';
import SetupInfoCard from './SetupInfoCard';
import ClearConfirmModal from './ClearConfirmModal';
import DeleteAllConfirmModal from './DeleteAllConfirmModal';
import PageShell from '../../common/PageShell';
import LearnedRulesCard from './LearnedRulesCard';
import { useNotificationRules } from '../useNotificationRules';
import type { NotATxRuleType } from './AITransactionsEnteredCard/AIEnteredRow/NotATransactionModal';

import { restFetch } from '../../../lib/api/apiHelpers';
import { getNeedsReviewIdSet, getReviewQueueChangedEventName } from '../../../lib/capture/localNotificationMemory';
import { buildAutoFiledClearPayload, buildFilePayload, buildUndoPayload } from '../../../lib/transactions/caughtTransactionOps';
import { selectAwaitingReview, countHiddenRefunds, selectRecentlyAutoFiled } from '../../../lib/capture/reviewQueue';
import { useCurrentDay } from '../../../hooks/useCurrentDay';
import { toVendorKey } from '../../../lib/capture/deviceTransactionParser';
import { dedupeByCategory } from '../../../lib/vendors/vendorRuleScope';
import { isSettledChoiceForMixedShop } from '../quickFileChoices';
import { withSplit } from '../../../lib/transactions/splitPurchase';
import { formatCurrency } from '../../../lib/money/formatCurrency';
import { dismissCaptureNotification } from '../../../lib/native/appNotifications';
import { useClearSeenCaptureNotices } from '../useClearSeenCaptureNotices';
import { reviewWriteFailureMessage } from '../../../lib/capture/reviewWriteFeedback';
import CaptureHealthCard from './CaptureHealthCard';
import { useCaptureHealth } from '../useCaptureHealth';
import UnsettledHoldsCard from './UnsettledHoldsCard';
import { holdsToAsk, forgetHold, pruneHolds, type PendingHold } from '../../../lib/capture/pendingHold';
import { openNotificationSettings, openAppInfo } from '../../../lib/native/covaultNotification';

/** How many rows a `return=representation` write says it changed. */
async function changedRowCount(res: Response): Promise<number> {
  try {
    const rows = JSON.parse(await res.text());
    return Array.isArray(rows) ? rows.length : 0;
  } catch {
    return 0;
  }
}

/** Delay (ms) after scanning to allow notification processing before reloading data */
const SCAN_PROCESSING_DELAY_MS = 2000;

type ReviewWriteOutcome = 'success' | 'rejected' | 'unknown';

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

interface TransactionParsingProps {
  /**
   * Bumped when Review is opened from a capture notification or the widget's
   * review pill, to run the light around the rows that are waiting. Ignored
   * when the user walked here themselves — they already know what they came
   * for, and a highlight then is decoration.
   */
  reviewHighlightNonce?: number;
  /**
   * The Split… button on a capture notification: the purchase whose split
   * sheet should open, by its notification's id. See AIEnteredRow.
   */
  splitRequest?: { notificationId: number; nonce: number } | null;
  /** The sheet for `splitRequest` has opened, or cannot. */
  onSplitRequestHandled?: () => void;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  /** Opens settings on the capture-sources picker, for the health card. */
  onOpenCaptureSources?: () => void;
  /**
   * Record what a held charge actually came to, once the user says.
   * The held figure is never passed — see lib/pendingHold.ts.
   */
  onRecordSettledHold?: (vendor: string, amount: number) => Promise<void> | void;
  onBack: () => void;
  onAddTransaction: () => void;
  onGoHome: () => void;
  allTransactions?: Transaction[];
  onTransactionTap?: (tx: Transaction) => void;
  budgets?: BudgetCategory[];
  /**
   * The categories the user has turned off in settings. Used by the pickers
   * that file a caught row, so a hidden category is not offered there either.
   * The full `budgets` list is still what names the rows — a row filed to a
   * category that has since been hidden must keep saying where it went.
   */
  hiddenCategories?: string[];
  userId?: string;
  onRefreshNotifications?: () => Promise<void>;
  onReloadTransactions?: (userId: string) => Promise<void>;
  onClearEntered?: () => void;
  /** Delete a transaction by ID. Used by the soft-dup badge to remove the
   *  similar older transaction when the user confirms a duplicate. */
  onDeleteTransaction?: (id: string) => void;
  /** Update a transaction (full record, persisted). Used by the inline
   *  vendor rename in the Caught Transactions list. The handler also
   *  writes the vendor correction to the overrides table. */
  /** Resolves false when the change could not be saved (and was undone). */
  onUpdateTransaction?: (tx: Transaction) => void | Promise<void | boolean>;
  /** Currently-loaded vendor overrides, used by the Learned Rules card. */
  vendorOverrides?: import('../../../lib/vendors/useVendorOverrides').VendorOverride[];
  /** The partner's rules. Read-only, never listed as the user's own. */
  partnerOverrides?: import('../../../lib/vendors/useVendorOverrides').VendorOverride[];
  /** The partner's name, so a borrowed suggestion can say whose rule it is. */
  partnerName?: string;
  /** Delete a vendor override. */
  onDeleteVendorOverride?: (overrideId: string) => void;
  /** Persist and update local state for a vendor category rule. */
  onSetVendorCategory: (vendorName: string, categoryId: string) => void | Promise<void>;
  /** Persist and update local state for a vendor display name. */
  onSetProperName: (vendorName: string, properName: string) => void | Promise<void>;
  /** Combine several of a chain's own rules into one — see chainVendorKeys.ts.
   *  Resolves false when nothing was changed, so the card can say so rather
   *  than confirm a combine that did not happen. */
  /**
   * The app walkthrough is on this page. Every card starts open, including
   * the capture-source picker, which is otherwise shut on arrival.
   */
  walkthrough?: boolean;
  onCombineChainRules?: (params: {
    keepId: string;
    removeIds: string[];
    chainRoot: string;
    alreadyCanonical: boolean;
  }) => Promise<boolean>;
  /** Raise a transient toast — used for the Undo offered after filing a row. */
  onToast?: (toast: Toast) => void;
}

const TransactionParsing: React.FC<TransactionParsingProps> = ({
  walkthrough = false,
  reviewHighlightNonce = 0,
  splitRequest = null,
  onSplitRequestHandled,
  enabled,
  onToggle,
  onOpenCaptureSources,
  onRecordSettledHold,
  onBack,
  onAddTransaction,
  onGoHome,
  allTransactions = [],
  onTransactionTap,
  budgets = [],
  hiddenCategories = [],
  userId,
  onRefreshNotifications,
  onReloadTransactions,
  onClearEntered,
  onDeleteTransaction,
  onUpdateTransaction,
  vendorOverrides = [],
  partnerOverrides = [],
  partnerName,
  onDeleteVendorOverride,
  onSetVendorCategory,
  onSetProperName,
  onCombineChainRules,
  onToast,
}) => {
  // ── Clear/delete modal state ──
  //
  // All three hold the ROWS the user tapped on, never a flag. A scan or a
  // reload can change either list while a confirmation is open, and what the
  // user agreed to is what they were looking at when they tapped.
  const [clearTargets, setClearTargets] = useState<Transaction[] | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<Transaction[] | null>(null);
  // The review queue and the rules start open; the capture-source picker does
  // not. The rules are the page's other half — what Covault has already been
  // told, beside what it is asking about — and a closed card asks the user to
  // remember it is there. The picker stays shut because it is settings: a long
  // grid of every app on the phone, wanted rarely and never urgently.
  //
  // The walkthrough is the exception to the picker staying shut: it is about
  // to explain what that card is for, and a collapsed card is a title with
  // nothing under it to look at.
  const [expandedSections, setExpandedSections] = useState({
    activeBanks: !!walkthrough,
    caughtTransactions: true,
    autoFiled: true,
    learnedRules: true,
    unsettledHolds: true,
    // Collapsed. A diagnostic that shouts on a working install is one people
    // learn to scroll past, and then it is not there on the day it matters.
    captureHealth: false,
  });

  // What the phone knows about whether capture is working. Read on demand —
  // see the hook.
  const captureHealth = useCaptureHealth(enabled);

  // Holds the bank never followed with a real charge. Read once per visit:
  // the list only changes when a week passes or the user answers one, and
  // neither happens while this screen is open.
  const [unsettledHolds, setUnsettledHolds] = useState<PendingHold[]>([]);
  React.useEffect(() => {
    pruneHolds();
    setUnsettledHolds(holdsToAsk());
  }, []);

  const toggleSection = useCallback((section: keyof typeof expandedSections) => {
    setExpandedSections((current) => ({
      ...current,
      [section]: !current[section],
    }));
  }, []);

  // ── Arriving from a capture notification or the widget's review pill ──
  // The tap said "a purchase is waiting", so it has to land on the purchases,
  // not on the top of a page that happens to contain them. Two things are
  // needed and neither is enough alone: the section has to be open (the user
  // may have collapsed it on their last visit, in which case there is
  // literally nothing to arrive at), and the page has to be scrolled to it.
  const mainRef = useRef<HTMLElement>(null);
  const reviewCardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (reviewHighlightNonce <= 0) return;

    setExpandedSections((current) =>
      current.caughtTransactions ? current : { ...current, caughtTransactions: true },
    );

    // After paint, so the expansion above is measured rather than guessed at.
    const frame = requestAnimationFrame(() => {
      const scroller = mainRef.current;
      const card = reviewCardRef.current;
      if (!scroller || !card) return;
      scroller.scrollTo({
        // A little headroom above the card, matching the "Today" jump in
        // BudgetSection so the two arrivals feel like the same gesture.
        top: Math.max(0, card.offsetTop - 12),
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    });

    return () => cancelAnimationFrame(frame);
  }, [reviewHighlightNonce]);


  // ── Refresh spinner state ──
  const [isRefreshing, setIsRefreshing] = useState(false);

  // needsReviewIds is the live source of truth for the review queue; any
  // count is derived from it at the point of use.
  const [needsReviewIds, setNeedsReviewIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const refreshReviewQueue = () => {
      setNeedsReviewIds(getNeedsReviewIdSet());
    };
    refreshReviewQueue();
    const eventName = getReviewQueueChangedEventName();
    window.addEventListener(eventName, refreshReviewQueue);
    return () => window.removeEventListener(eventName, refreshReviewQueue);
  }, []);

  // ── Captures still awaiting review ──
  // Shared definition (App/Lib/Capture/reviewQueue.ts) so the card, the bottom-bar badge
  // and the home-screen widget cannot disagree. They used to: this filter kept
  // refunds, while the card rendered them out, so a captured refund made the
  // badge read one higher than the list it pointed at.
  const aiTransactions = useMemo(
    () => selectAwaitingReview(allTransactions),
    [allTransactions],
  );
  // Surfaced in the card's subtitle so filtered-out refunds are explained
  // rather than looking like captures that went missing.
  const hiddenRefundCount = useMemo(
    () => countHiddenRefunds(allTransactions),
    [allTransactions],
  );

  // ── What the app filed without asking ──
  // With auto-file on, a capture matching a learned rule never reaches the
  // list above — which is the point, but it also meant it reached nothing at
  // all, and the page said "All caught up" while purchases were being
  // recorded. These are shown separately so a filed purchase is still a
  // purchase the user has seen. Read off the same clock as everything else
  // on the page, so the window rolls over at local midnight with the rest.
  const todayIso = useCurrentDay();
  const autoFiled = useMemo(
    () => selectRecentlyAutoFiled(allTransactions, todayIso),
    [allTransactions, todayIso],
  );

  // Everything this page shows has now been seen, so its notices leave the
  // shade. Filing still takes a notice down too; this covers looking.
  const shownCaptures = useMemo(() => [...aiTransactions, ...autoFiled], [aiTransactions, autoFiled]);
  useClearSeenCaptureNotices(shownCaptures);

  // ── Notification rules hook (skip patterns the user has trained) ──
  const {
    rules: notificationRules,
    create: createNotificationRule,
    remove: removeNotificationRule,
    setPatternType: setNotificationRuleType,
    setPattern: setNotificationRulePattern,
  } = useNotificationRules({ userId });

  // ── Inline vendor rename ──
  // Persists via the existing onUpdateTransaction path. The handler in
  // useTransactionOps already writes the vendor correction to the
  // overrides table (with match_type='exact' for inline renames; the
  // user can later change match_type via the VendorCategoryRulesCard).
  const handleVendorRenamed = useCallback(
    async (tx: Transaction, newVendor: string, categoryId?: string) => {
      if (!onUpdateTransaction) return;
      // Renaming a row to a name the user has already paired with a category
      // moves the row to that category too. Checked against the loaded budgets
      // first: a rule pointing at a category that no longer exists must leave
      // the row where it is rather than blanking it.
      const adopted = categoryId && budgets.some((b) => b.id === categoryId) ? categoryId : null;
      const updated: Transaction = {
        ...tx,
        vendor: newVendor,
        budget_id: adopted ?? tx.budget_id,
      };
      // Awaited, so the row's saving state covers the write rather than just
      // the hand-off, and a failure reaches the caller instead of being
      // dropped on the floor.
      await onUpdateTransaction(updated);
    },
    [onUpdateTransaction, budgets],
  );

  // ── Fuel-hold correction ──
  // The user types what they actually pumped and it replaces the placeholder.
  // Persisted through the same update path as the inline vendor rename, which
  // also clears the row's "needs a look" flag — correct here, because supplying
  // the number IS the look. The row stays in the review list so they can still
  // file it where they want.
  const handleAmountCorrected = useCallback(
    async (tx: Transaction, amount: number) => {
      if (!onUpdateTransaction) return;
      onUpdateTransaction({ ...tx, amount });
    },
    [onUpdateTransaction],
  );

  // ── Late settlement ──
  // The settled charge takes over the placeholder row and the duplicate goes
  // away. Ordered deliberately: the placeholder is corrected FIRST, so a failure
  // between the two steps leaves the user with the right amount recorded twice
  // rather than the wrong amount recorded once. Over-counting is visible and
  // fixable; a silently wrong total is neither.
  //
  // The correction is awaited before anything is deleted. It used to be fired
  // and forgotten, so the delete ran alongside it — and when the correction
  // failed, the real charge was deleted anyway and the placeholder kept the
  // held amount: exactly the "wrong amount recorded once" this order exists to
  // prevent. A correction that reports failure now stops here, leaving both
  // rows for the user to see.
  const handleSettleFuelHold = useCallback(
    async (placeholder: Transaction, charge: Transaction) => {
      if (!onUpdateTransaction || !onDeleteTransaction) return;
      const corrected = await onUpdateTransaction({ ...placeholder, amount: Number(charge.amount) });
      if (corrected === false) return;
      await onDeleteTransaction(charge.id);
    },
    [onUpdateTransaction, onDeleteTransaction],
  );

  // ── "Not a transaction" flow ──
  // Creates a notification_rule (so future matches are skipped) and
  // deletes the row. Both ops are independent; if one fails the other
  // still runs and we log a warning.
  const handleMarkNotTransaction = useCallback(
    async (tx: Transaction, ruleType: NotATxRuleType) => {
      if (!userId) return;
      clearCaptureNotificationForRows([tx]);
      // Covault's own bookkeeping is stripped before the text becomes a rule.
      // The markers exist only on stored rows; an incoming notification never
      // carries one, so a pattern that included them could never match anything
      // again — the rule would be written, saved, and silently do nothing.
      const rulePattern = stripCaptureBookkeeping(
        stripFuelHoldMarker(tx.raw_notification),
      ).trim();
      if (rulePattern) {
        try {
          await createNotificationRule({
            pattern: rulePattern,
            pattern_type: ruleType,
          });
        } catch (err) {
          log.warn('[TransactionParsing] failed to create skip rule:', err);
        }
      }
      if (onDeleteTransaction) {
        await onDeleteTransaction(tx.id);
      }
    },
    [userId, createNotificationRule, onDeleteTransaction],
  );

  // ── Caught-transaction triage (Accept / Change / Create rule) ──
  // Files a caught transaction: sets caught_cleared (so it leaves the "Caught
  // Transactions" queue) plus any budget change, then reloads from the DB.
  //
  // Resolves whether the write went through. It used to resolve either way —
  // `fetch` does not throw on a refused request — so a failed filing was
  // followed by "Filed Safeway" and an Undo, and the row quietly reappeared
  // in Review on the reload a moment later, as if the tap had been ignored.
  const fileCaughtTransaction = useCallback(
    async (txId: string, extra: Record<string, unknown> = {}): Promise<ReviewWriteOutcome> => {
      let outcome: ReviewWriteOutcome = 'unknown';
      try {
        const res = await restFetch(`/transactions?id=eq.${txId}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(buildFilePayload(extra)),
        });
        // A 200 that changed no row is not a filing: the database answers an
        // update of a purchase that is gone, or not this account's, with
        // success and an empty list. Reading the rows back is what tells the
        // two apart, the same check an edit already makes.
        const changed = res.ok ? await changedRowCount(res) : 0;
        outcome = changed > 0 ? 'success' : 'rejected';
        if (outcome !== 'success') {
          log.warn('[TransactionParsing] file caught transaction failed:', res.status, 'rows:', changed);
        }
      } catch (err) {
        log.warn('[TransactionParsing] file caught transaction failed:', err);
      }
      if (outcome !== 'success') {
        onToast?.({ tone: 'error', message: reviewWriteFailureMessage('file', outcome, 1) });
        // Reloaded anyway, so the list shows what the database actually holds.
        if (userId) await onReloadTransactions?.(userId);
        return outcome;
      }
      // The notification for this purchase says "tap to review", and the
      // reviewing has just happened. Leaving it in the shade afterwards reads
      // as an app that has not noticed what the user did.
      //
      // Not re-posted by the Undo below. The row goes back into Review, where
      // the list and the badge already say so; a notification that reappears
      // after being dealt with is worse than one that does not.
      void dismissCaptureNotification(txId);
      if (userId) await onReloadTransactions?.(userId);
      return 'success';
    },
    [userId, onReloadTransactions, onToast],
  );

  // Un-file rows: the exact inverse of fileCaughtTransaction. `budget` is
  // restored explicitly rather than left alone, because Accept can be reached
  // from a path that also moved the row (Change category), and an Undo that
  // brings the row back under the wrong budget is worse than no Undo.
  const restoreCaughtTransactions = useCallback(
    async (rows: Array<{ id: string; budget: string | null; unsplit?: boolean }>) => {
      const results = await Promise.all(
        rows.map(async ({ id, budget, unsplit }) => {
          try {
            const res = await restFetch(`/transactions?id=eq.${id}`, {
              method: 'PATCH',
              headers: { Prefer: 'return=representation' },
              body: JSON.stringify(buildUndoPayload(budget, { unsplit })),
            });
            const undone = res.ok && (await changedRowCount(res)) > 0;
            if (!undone) log.warn('[TransactionParsing] undo file failed:', res.status);
            return undone;
          } catch (err) {
            log.warn('[TransactionParsing] undo file failed:', err);
            return false;
          }
        }),
      );
      // An Undo that did nothing used to look exactly like one that worked
      // until the user went looking for the row in Review.
      if (results.some((ok) => !ok)) {
        onToast?.({ tone: 'error', message: 'Couldn’t undo that — the purchase is still filed.' });
      }
      if (userId) await onReloadTransactions?.(userId);
    },
    [userId, onReloadTransactions, onToast],
  );

  /** The row's category name as it stands right now, for restoring on Undo. */
  const budgetNameOf = useCallback(
    (tx: Transaction) => budgets.find((b) => b.id === tx.budget_id)?.name ?? null,
    [budgets],
  );

  // Which rows carry a suggestion the user did not write — the partner's rule
  // or the pool's. The same matcher the review list badges with, so the two can
  // never disagree about whether a row was borrowed.
  const { classifyAll } = useVendorMatcher(vendorOverrides, partnerOverrides);

  // Accept: keep the current mapping, just file the row.
  //
  // Accepting a BORROWED suggestion also adopts it. That is the whole safety
  // model of the shared layers in one line: a partner's or the pool's rule may
  // only ever suggest, and the moment the user agrees with one it becomes an
  // ordinary rule of their own — listed as theirs, mirrored to the widget as
  // theirs, and from then on able to auto-file like any rule they wrote. So
  // every borrowed rule is seen by a human exactly once before it can ever act
  // unsupervised, and a later change of heart in the pool cannot move a rule
  // the user has already agreed to.
  const handleAcceptCaught = useCallback(
    async (tx: Transaction): Promise<boolean> => {
      const previousBudget = budgetNameOf(tx);
      const borrowed = classifyAll([tx]).get(tx.id);
      if (borrowed?.source && borrowed.source !== 'own' && tx.budget_id) {
        try {
          await onSetVendorCategory(tx.vendor, tx.budget_id);
        } catch (err) {
          // Best effort, exactly as the change-category path treats it: the row
          // leaving the queue is the user's actual intent, and a failed rule
          // write must not strand it there.
          log.warn('[TransactionParsing] adopting a borrowed rule failed:', err);
        }
      }
      if ((await fileCaughtTransaction(tx.id)) !== 'success') return false;
      clearCaptureNotificationForRows([tx]);
      onToast?.({
        message: `Filed ${tx.vendor}`,
        tone: 'info',
        // Named row: a rename while this is still up rewrites the name here
        // too, rather than leaving the screen arguing with itself.
        subject: { transactionId: tx.id, vendor: tx.vendor },
        action: {
          label: 'Undo',
          run: () => { void restoreCaughtTransactions([{ id: tx.id, budget: previousBudget }]); },
        },
      });
      return true;
    },
    [fileCaughtTransaction, budgetNameOf, onToast, restoreCaughtTransactions, classifyAll, onSetVendorCategory],
  );

  // Bulk accept: same as above for every row the card offered, undone together.
  const handleAcceptMany = useCallback(
    async (txs: Transaction[]): Promise<boolean> => {
      if (txs.length === 0) return false;
      // Snapshot before filing — after the reload these rows are gone from state.
      const snapshot = txs.map((tx) => ({ id: tx.id, budget: budgetNameOf(tx) }));
      const idList = txs.map((tx) => `"${tx.id.replace(/"/g, '')}"`).join(',');
      let outcome: ReviewWriteOutcome = 'unknown';
      try {
        const res = await restFetch(`/transactions?id=in.(${idList})`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(buildFilePayload()),
        });
        outcome = res.ok ? 'success' : 'rejected';
      } catch (err) {
        log.warn('[TransactionParsing] bulk accept failed:', err);
      }
      if (outcome !== 'success') {
        onToast?.({ tone: 'error', message: reviewWriteFailureMessage('file', outcome, txs.length) });
        if (userId) await onReloadTransactions?.(userId);
        return false;
      }
      clearCaptureNotificationForRows(txs);
      if (userId) await onReloadTransactions?.(userId);
      onToast?.({
        message: `Filed ${txs.length} transactions`,
        tone: 'info',
        action: {
          label: 'Undo',
          run: () => { void restoreCaughtTransactions(snapshot); },
        },
      });
      return true;
    },
    [budgetNameOf, userId, onReloadTransactions, onToast, restoreCaughtTransactions],
  );

  // Change: move the row to a different budget, then file.
  // Latest overrides, read by the Undo action. A rule created moments ago gets
  // a temp id that is swapped for the real one once the insert returns, so the
  // undo has to look the row up when it fires rather than close over an id.
  const vendorOverridesRef = useRef(vendorOverrides);
  useEffect(() => {
    vendorOverridesRef.current = vendorOverrides;
  }, [vendorOverrides]);

  // Every taught rule, in the shape the picker and the rename typeahead use.
  const knownRules = useMemo(
    () =>
      vendorOverrides.map((vo) => ({
        properName: vo.proper_name,
        categoryId: vo.category_id,
        categoryName: vo.category_name || '',
      })),
    [vendorOverrides],
  );

  // Rules already taught for a vendor, matched case-insensitively on the
  // display name or the normalized key.
  //
  // Usually one. Two or more means the capture pipeline found conflicting
  // rules, refused to guess, and routed the row here (see step 5a of
  // notificationProcessor) — the picker then offers exactly these.
  //
  // One entry per CATEGORY, not per stored row. A chain writes one rule per
  // branch under the same display name, so a restaurant the household had
  // filed under Leisure twice and Other once offered "Wendy's · Leisure",
  // "Wendy's · Leisure" and "Wendy's · Other" — the same answer twice, with
  // nothing on screen to tell the two apart. The question is which CATEGORY
  // this purchase belongs to, and it has as many answers as there are
  // categories.
  const existingRulesFor = useCallback(
    (vendor: string) => {
      if (!vendor) return [];
      const key = toVendorKey(vendor);
      const lower = vendor.toLowerCase();
      const matching = vendorOverrides
        .filter((vo) => {
          if (vo.proper_name.toLowerCase() === lower) return true;
          return (vo.match_key || toVendorKey(vo.proper_name)) === key;
        })
        .map((vo) => ({
          properName: vo.proper_name,
          categoryId: vo.category_id,
          categoryName: vo.category_name || '',
        }));
      return dedupeByCategory(matching, (rule) => rule.categoryId);
    },
    [vendorOverrides],
  );

  // Categorising a caught transaction ALWAYS teaches the rule.
  //
  // This used to be two separate actions: "Change category" filed the row and
  // forgot, "Always use this category" also saved a rule. Teaching was
  // therefore opt-in and easy to skip, so the app went on asking about
  // merchants the user had already sorted repeatedly.
  //
  // Now every choice records the pairing. The undo on the resulting toast is
  // what keeps a one-off correction safe, which is why the old explicit
  // create-rule step is no longer needed and `handleCreateRuleForCaught` is
  // gone.
  //
  // Rule-writing is best-effort and deliberately does not block filing: the
  // row leaving the review queue is the user's actual intent, and a failed
  // override write must not strand it there.
  const handleChangeCaughtCategory = useCallback(
    async (tx: Transaction, budgetId: string): Promise<boolean> => {
      const name = budgets.find((b) => b.id === budgetId)?.name;

      // Other is never taught as a rule (see App/Lib/Vendors/vendorOverrideWrite.ts and
      // useVendorOverrides' own guard) — it is the app's shrug, not something
      // the user decided about this vendor. So it gets a different toast:
      // no "Learned", and an Undo that puts the row BACK in review rather
      // than one that tries to delete a rule that was never written — which
      // would otherwise sit on the toast doing nothing when tapped.
      if ((name || '').toLowerCase() === 'other') {
        const previousBudget = budgetNameOf(tx);
        if ((await fileCaughtTransaction(tx.id, { budget: 'Other' })) !== 'success') return false;
        onToast?.({
          message: `Filed ${tx.vendor} as Other`,
          tone: 'info',
          subject: { transactionId: tx.id, vendor: tx.vendor },
          action: {
            label: 'Undo',
            run: () => { void restoreCaughtTransactions([{ id: tx.id, budget: previousBudget }]); },
          },
        });
        return true;
      }

      // A shop already filed two ways, and this is one of its answers: file
      // this purchase only. Writing it back as the shop's rule would flip the
      // shop to whatever was picked last, and the next purchase there would
      // auto-file under it. See ../quickFileChoices.ts.
      if (isSettledChoiceForMixedShop(existingRulesFor(tx.vendor), budgets, budgetId)) {
        const previousBudget = budgetNameOf(tx);
        if ((await fileCaughtTransaction(tx.id, name ? { budget: name } : {})) !== 'success') return false;
        onToast?.({
          message: `Filed ${tx.vendor} as ${name ?? ''}`,
          tone: 'info',
          subject: { transactionId: tx.id, vendor: tx.vendor },
          action: {
            label: 'Undo',
            run: () => { void restoreCaughtTransactions([{ id: tx.id, budget: previousBudget }]); },
          },
        });
        return true;
      }

      // Was this pairing already known? If so nothing is being learned, and
      // offering "Undo" would be a lie — it would delete a rule the user set
      // up earlier and had every reason to keep.
      const alreadyKnown = existingRulesFor(tx.vendor).some((r) => r.categoryId === budgetId);

      try {
        await onSetVendorCategory(tx.vendor, budgetId);
      } catch (err) {
        log.warn('[TransactionParsing] learn rule failed:', err);
      }
      // A failed filing has already said so; "Learned" on top of it would
      // bury the one message the user needs.
      if ((await fileCaughtTransaction(tx.id, name ? { budget: name } : {})) !== 'success') return false;

      if (alreadyKnown) return true;

      // Undo takes back the RULE only, and deliberately leaves the transaction
      // filed where the user just put it. Those are two different intentions —
      // "don't remember this" is the common one, and reverting their
      // categorisation as well would be a surprise.
      //
      // The override's id is resolved at undo time, not now: the insert
      // completes asynchronously and its temp id is swapped for the real one,
      // so an id captured here would frequently be stale.
      const otherRuleCount = existingRulesFor(tx.vendor).length;
      onToast?.({
        message: otherRuleCount > 0
          ? `Learned ${tx.vendor} → ${name ?? ''} · that vendor will now ask`
          : `Learned ${tx.vendor} → ${name ?? ''}`,
        tone: 'info',
        subject: { transactionId: tx.id, vendor: tx.vendor },
        action: {
          label: 'Undo',
          run: () => {
            const match = vendorOverridesRef.current.find(
              (vo) =>
                vo.proper_name.toLowerCase() === tx.vendor.toLowerCase() &&
                vo.category_id === budgetId,
            );
            if (match) onDeleteVendorOverride?.(match.id);
          },
        },
      });
      return true;
    },
    [
      fileCaughtTransaction,
      budgets,
      onSetVendorCategory,
      existingRulesFor,
      onToast,
      onDeleteVendorOverride,
      budgetNameOf,
      restoreCaughtTransactions,
    ],
  );

  // A purchase split between two categories. Files it in one write — the
  // first category, the second category and its share — and teaches nothing:
  // a split is about one cart, not about where the shop belongs. Undo puts the
  // purchase back in Review whole, under the category it arrived with. See
  // App/Lib/Transactions/splitPurchase.ts.
  const handleSplitCaught = useCallback(
    async (tx: Transaction, budgetIds: [string, string], firstDollars: number): Promise<boolean> => {
      const firstName = budgets.find((b) => b.id === budgetIds[0])?.name;
      const secondName = budgets.find((b) => b.id === budgetIds[1])?.name;
      const split = withSplit(tx, budgetIds, firstDollars).split;
      if (!firstName || !secondName || !split) return false;
      const previousBudget = budgetNameOf(tx);
      const outcome = await fileCaughtTransaction(tx.id, {
        budget: firstName,
        split_budget: secondName,
        split_amount: split.amount,
      });
      if (outcome !== 'success') return false;
      const firstShare = Math.round((tx.amount - split.amount) * 100) / 100;
      onToast?.({
        message: `Split ${tx.vendor}: ${formatCurrency(firstShare)} ${firstName}, ${formatCurrency(split.amount)} ${secondName}`,
        tone: 'info',
        subject: { transactionId: tx.id, vendor: tx.vendor },
        action: {
          label: 'Undo',
          run: () => { void restoreCaughtTransactions([{ id: tx.id, budget: previousBudget, unsplit: true }]); },
        },
      });
      return true;
    },
    [budgets, budgetNameOf, fileCaughtTransaction, onToast, restoreCaughtTransactions],
  );

  // Default no-op for vendor override deletion when not provided
  const handleDeleteVendorOverride = useCallback(
    (overrideId: string) => {
      if (onDeleteVendorOverride) {
        onDeleteVendorOverride(overrideId);
      } else {
        log.warn('[TransactionParsing] onDeleteVendorOverride not provided; cannot delete', overrideId);
      }
    },
    [onDeleteVendorOverride],
  );

  const categoryNameById = useMemo(
    () => new Map<string, string>(budgets.map((b) => [b.id, b.name])),
    [budgets],
  );

  // Local state for the expanded vendor (managed here so the card stays presentational)
  const [expandedVendorCategory, setExpandedVendorCategory] = useState<string | null>(null);

  const handleSetVendorCategory = useCallback(
    async (vendorName: string, categoryId: string) => {
      await onSetVendorCategory(vendorName, categoryId);
      setExpandedVendorCategory(null);
    },
    [onSetVendorCategory],
  );

  const handleSetProperName = useCallback(
    async (vendorName: string, properName: string) => {
      await onSetProperName(vendorName, properName);
    },
    [onSetProperName],
  );

  // When notifications are enabled, trigger a scan and reload data
  // after a short delay so newly processed notifications appear.
  const prevEnabled = React.useRef(enabled);
  const reloadTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const scanCancelledRef = React.useRef(false);
  useEffect(() => {
    const wasEnabled = prevEnabled.current;
    prevEnabled.current = enabled;
    scanCancelledRef.current = false;

    if (!wasEnabled && enabled) {
      // Notifications were just enabled — refresh after scan has time to process
      (async () => {
        try {
          if (onRefreshNotifications) {
            await onRefreshNotifications();
          }
          if (scanCancelledRef.current) return;
          reloadTimeoutRef.current = setTimeout(async () => {
            if (scanCancelledRef.current) return;
            if (onReloadTransactions && userId) {
              await onReloadTransactions(userId);
            }
          }, SCAN_PROCESSING_DELAY_MS);
        } catch (e) {
          log.error('[TransactionParsing] refresh after enable failed:', e);
        }
      })();
    }

    return () => {
      scanCancelledRef.current = true;
      if (reloadTimeoutRef.current != null) {
        clearTimeout(reloadTimeoutRef.current);
        reloadTimeoutRef.current = null;
      }
    };
  }, [enabled, onRefreshNotifications, onReloadTransactions, userId]);

  // ── Clear handlers ──
  //
  // Neither of these deletes anything. Both only flip the flag that decides
  // whether a row is still listed on this page — see lib/caughtTransactionOps.

  // File every row the review list was showing.
  const handleClearEntered = useCallback(async (rows: Transaction[]) => {
    if (!userId || rows.length === 0) return;
    let outcome: ReviewWriteOutcome = 'unknown';
    try {
      const idList = rows.map((tx) => `"${String(tx.id).replace(/"/g, '')}"`).join(',');
      const res = await restFetch(`/transactions?id=in.(${idList})`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(buildFilePayload()),
      });
      outcome = res.ok ? 'success' : 'rejected';
      if (!res.ok) {
        log.error('[TransactionParsing] Error clearing entered:', res.status);
      }
    } catch (err) {
      log.error('[TransactionParsing] Error clearing entered:', err);
    }
    if (outcome !== 'success') {
      onToast?.({ tone: 'error', message: reviewWriteFailureMessage('file', outcome, rows.length) });
      await onReloadTransactions?.(userId);
      return;
    }
    for (const tx of rows) void dismissCaptureNotification(String(tx.id));
    clearCaptureNotificationForRows(rows);
    onClearEntered?.();
    await onReloadTransactions?.(userId);
  }, [userId, onClearEntered, onReloadTransactions, onToast]);

  // The "Filed automatically" receipt has been read.
  //
  // These rows are already filed and already counted; unsetting `auto_filed` is
  // the whole change, and it only takes them off that card. No column-missing
  // fallback is needed the way the capture insert has one: a database without
  // the column can never report `auto_filed === true`, so the card would not be
  // on screen to be read in the first place.
  //
  // Deliberately does NOT reload afterwards, which is the one thing that makes
  // a self-clearing receipt bearable. The rows are marked read while the user
  // is still looking at them, and a reload here would drop them out of
  // `allTransactions` and delete the card from under their eyes mid-sentence.
  // They stay on screen for the rest of the visit (AutoFiledCard holds its own
  // copy) and are gone the next time the page is opened, which is when the
  // transactions are loaded again anyway.
  //
  // A failure is logged and otherwise ignored on purpose: nothing was marked,
  // so the receipt is simply there again next time. That is the right way for
  // this to fail.
  const handleAutoFiledSeen = useCallback(async (rows: Transaction[]) => {
    if (!userId || rows.length === 0) return;
    try {
      const idList = rows.map((tx) => `"${String(tx.id).replace(/"/g, '')}"`).join(',');
      const res = await restFetch(`/transactions?id=in.(${idList})`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(buildAutoFiledClearPayload()),
      });
      if (!res.ok) {
        log.error('[TransactionParsing] Error marking auto-filed as seen:', res.status);
      }
    } catch (err) {
      log.error('[TransactionParsing] Error marking auto-filed as seen:', err);
    }
  }, [userId]);

  // ── Delete every captured row, for real ──
  //
  // Deliberately NOT routed through the per-row delete handler. That one plans a
  // recurring delete — deleting one occurrence of a series takes every later one
  // with it and stops the ones before — which is right when the user picks a row
  // out of their history, and wrong here: a captured row often carries a
  // recurrence the parser read out of the bank's own wording ("recurring
  // payment"), so a single tap on the trash could take out charges that are not
  // in this list and that the user never saw. One delete, exactly the rows they
  // were shown.
  const handleDeleteAllEntered = useCallback(async (rows: Transaction[]) => {
    if (!userId || rows.length === 0) return;
    const idList = rows.map((tx) => `"${String(tx.id).replace(/"/g, '')}"`).join(',');
    let outcome: ReviewWriteOutcome = 'unknown';
    try {
      const res = await restFetch(`/transactions?id=in.(${idList})`, { method: 'DELETE' });
      outcome = res.ok ? 'success' : 'rejected';
      if (!res.ok) {
        log.error('[TransactionParsing] Error deleting captured transactions:', res.status);
      }
    } catch (err) {
      log.error('[TransactionParsing] Error deleting captured transactions:', err);
    }
    if (outcome !== 'success') {
      onToast?.({ tone: 'error', message: reviewWriteFailureMessage('delete', outcome, rows.length) });
      await onReloadTransactions?.(userId);
      return;
    }
    // Only once they are really gone: a notification taken down for a row
    // that is still waiting leaves nothing pointing at it.
    for (const tx of rows) void dismissCaptureNotification(String(tx.id));
    await onReloadTransactions?.(userId);
  }, [userId, onReloadTransactions, onToast]);

  // ── Refresh handler ──
  const followUpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (followUpTimerRef.current != null) clearTimeout(followUpTimerRef.current);
  }, []);

  const handleRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      if (onRefreshNotifications) {
        await onRefreshNotifications();
      }
      // scanActiveNotifications resolves immediately while notification events
      // are still moving through the AI pipeline, so show whatever has landed
      // right away rather than holding the spinner on a fixed timer.
      if (onReloadTransactions && userId) {
        await onReloadTransactions(userId);
      }
    } finally {
      setIsRefreshing(false);
      // Slower AI extractions land after the scan resolves. Pick them up in the
      // background — the spinner is already gone, the list just fills in.
      if (onReloadTransactions && userId) {
        followUpTimerRef.current = setTimeout(() => {
          followUpTimerRef.current = null;
          void onReloadTransactions(userId);
        }, 2500);
      }
    }
  }, [isRefreshing, onRefreshNotifications, onReloadTransactions, userId]);

  return (
    <PageShell>
      {/* Header */}
      <header
        className="px-6 pt-safe-top pb-2 shrink-0 z-20 transition-colors bg-transparent border-none backdrop-blur-none relative"
        style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 1rem)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-500 dark:text-slate-100 tracking-tight">
              Review
            </h1>
            <p className="text-[11px] font-medium text-slate-400 dark:text-slate-500 mt-0.5 truncate">
              {enabled
                ? 'Transactions Covault caught from your bank alerts'
                : 'Turn on capture to log transactions automatically'}
            </p>
          </div>
          {enabled && (
            <button
              type="button"
              onClick={() => onToggle(false)}
              className="shrink-0 inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-full bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800/40 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 active:scale-95 transition-all"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              Capture on
            </button>
          )}
        </div>
      </header>

      {/* Main content — single flex container (no extra wrapper) */}
      <main
        ref={mainRef}
        className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-4 pb-0 max-w-2xl mx-auto w-full relative z-10"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {enabled ? (
          <>
            {/* Why a purchase did or did not turn up.
                First, because it is the question the screen gets opened with —
                "where is my Safeway charge" — and an answer found by scrolling
                past everything else is one most people never find. Collapsed,
                so on a working install it is a single quiet line saying so. */}
            <div className="shrink-0 mb-4">
              <CaptureHealthCard
                {...captureHealth}
                isExpanded={expandedSections.captureHealth}
                onToggleExpanded={() => {
                  toggleSection('captureHealth');
                  // Permissions change in Android's settings, out of sight, so
                  // the answers are re-read when the card is opened rather
                  // than trusted from whenever the screen first mounted.
                  if (!expandedSections.captureHealth) void captureHealth.refresh();
                }}
                onFixAccess={() => { void openNotificationSettings(); }}
                onFixNotifications={() => {
                  // Covault's OWN notification permission, which lives on its
                  // App info page. Posting is what tray suppression waits on,
                  // so without it captures happen in silence and the bank's
                  // alert is never tidied away.
                  void openAppInfo(undefined, 'Open Notifications and allow them for Covault');
                }}
                onFixSources={onOpenCaptureSources}
              />
            </div>
            <div data-tour="review-banks" className="shrink-0 mb-4">
              <ActiveBanksCard
                isExpanded={expandedSections.activeBanks}
                onToggleExpanded={() => toggleSection('activeBanks')}
              />
            </div>

            {/* The wrapper is what the arrival scroll measures — the card is a
                composed component with no ref of its own, and offsetTop has to
                come from the element the scroller actually contains. */}
            <div ref={reviewCardRef} data-tour="review-caught">
            <AITransactionsEnteredCard
              highlightNonce={reviewHighlightNonce}
              splitRequest={splitRequest}
              onSplitRequestHandled={onSplitRequestHandled}
              aiTransactions={aiTransactions}
              budgets={budgets}
              hiddenCategories={hiddenCategories}
              captureEnabled={enabled}
              onTransactionTap={onTransactionTap}
              onClear={(rows) => setClearTargets(rows)}
              onRefresh={handleRefresh}
              isRefreshing={isRefreshing}
              refundCount={hiddenRefundCount}
              needsReviewIds={needsReviewIds}
              onDeleteTransaction={onDeleteTransaction}
              onDeleteAll={(rows) => setDeleteTargets(rows)}
              onVendorRenamed={handleVendorRenamed}
              onMarkNotTransaction={handleMarkNotTransaction}
              userId={userId}
              isExpanded={expandedSections.caughtTransactions}
              onToggleExpanded={() => toggleSection('caughtTransactions')}
              vendorOverrides={vendorOverrides}
              partnerOverrides={partnerOverrides}
              partnerName={partnerName}
              onAccept={handleAcceptCaught}
              onChangeCategory={handleChangeCaughtCategory}
              onSplit={handleSplitCaught}
              existingRulesFor={existingRulesFor}
              knownRules={knownRules}
              onAcceptMany={handleAcceptMany}
              onAmountCorrected={handleAmountCorrected}
              allTransactions={allTransactions}
              onSettleFuelHold={handleSettleFuelHold}
            />
            </div>

            {/* Gated out here as well as inside the card: the card renders
                nothing when nothing was filed for you, and a wrapper left
                behind would still push a blank 1rem between the two cards. */}
            {autoFiled.length > 0 && (
            <div className="shrink-0 mt-4">
              <AutoFiledCard
                transactions={autoFiled}
                budgets={budgets}
                hiddenCategories={hiddenCategories}
                onChangeCategory={handleChangeCaughtCategory}
                existingRulesFor={existingRulesFor}
                onSeen={(rows) => { void handleAutoFiledSeen(rows); }}
                isExpanded={expandedSections.autoFiled}
                onToggleExpanded={() => toggleSection('autoFiled')}
              />
            </div>
            )}

            {/* A hold the bank never followed with a real charge. Above the
                rules and the health card because it is the only one asking
                the user a question. */}
            {unsettledHolds.length > 0 && (
              <div className="shrink-0 mt-4">
                <UnsettledHoldsCard
                  holds={unsettledHolds}
                  isExpanded={expandedSections.unsettledHolds}
                  onToggleExpanded={() => toggleSection('unsettledHolds')}
                  onRecord={async (hold, amount) => {
                    await onRecordSettledHold?.(hold.vendor, amount);
                    forgetHold(hold.id);
                    setUnsettledHolds(holdsToAsk());
                    if (userId) await onReloadTransactions?.(userId);
                  }}
                  onDismiss={(hold) => {
                    forgetHold(hold.id);
                    setUnsettledHolds(holdsToAsk());
                  }}
                />
              </div>
            )}


            <div data-tour="review-rules" className="shrink-0 mt-4">
              <LearnedRulesCard
                vendorOverrides={vendorOverrides}
                categoryNameById={categoryNameById}
                budgets={budgets}
                hiddenCategories={hiddenCategories}
                allTransactions={allTransactions}
                rules={notificationRules}
                onRemoveRule={removeNotificationRule}
                onSetRulePatternType={setNotificationRuleType}
                onSetRulePattern={setNotificationRulePattern}
                onDeleteVendorOverride={handleDeleteVendorOverride}
                onSetVendorCategory={handleSetVendorCategory}
                onSetProperName={handleSetProperName}
                onCombineChainRules={onCombineChainRules}
                onToast={onToast}
                onSetExpandedVendorCategory={setExpandedVendorCategory}
                expandedVendorCategory={expandedVendorCategory}
                isExpanded={expandedSections.learnedRules}
                onToggleExpanded={() => toggleSection('learnedRules')}
              />
            </div>
          </>
        ) : (
          <SetupInfoCard enabled={enabled} onToggle={onToggle} />
        )}
      </main>

      <div
        aria-hidden="true"
        className="shrink-0"
        style={{ height: 'calc(env(safe-area-inset-bottom, 0px) + 5rem)' }}
      />

      <DashboardBottomBar
        onGoHome={onGoHome}
        onAddTransaction={onAddTransaction}
        onOpenParsing={onBack}
        activeView="parsing"
        pendingCount={aiTransactions.length}
      />

      {/* Clear confirmation modal — files the review list, deletes nothing */}
      {clearTargets && clearTargets.length > 0 && (
        <ClearConfirmModal
          count={clearTargets.length}
          onConfirm={async () => {
            const rows = clearTargets;
            setClearTargets(null);
            await handleClearEntered(rows);
          }}
          onCancel={() => setClearTargets(null)}
        />
      )}

      {/* Delete confirmation modal */}
      {deleteTargets && deleteTargets.length > 0 && (
        <DeleteAllConfirmModal
          count={deleteTargets.length}
          onConfirm={async () => {
            const rows = deleteTargets;
            setDeleteTargets(null);
            await handleDeleteAllEntered(rows);
          }}
          onCancel={() => setDeleteTargets(null)}
        />
      )}
    </PageShell>
  );
};

export default TransactionParsing;
