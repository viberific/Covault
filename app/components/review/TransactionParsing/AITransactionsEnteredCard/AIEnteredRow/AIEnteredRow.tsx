import { log } from '../../../../../lib/observability/log';
import React, { useState, useCallback, useMemo, useRef, useEffect, memo } from 'react';
import { formatCurrency } from '../../../../../lib/money/formatCurrency';
import { Transaction, BudgetCategory } from '../../../../../types';
import { getBudgetIcon } from '../../../../common/getBudgetIcon';
import { parseLocalDate } from '../../../../../lib/time/dateUtils';
import {
  isSoftDupDismissed,
  markSoftDupDismissed,
  isFuelHoldResolved,
  markFuelHoldResolved,
  isSettlementOfferDismissed,
  markSettlementOfferDismissed,
} from '../../../../../lib/capture/localNotificationMemory';
import { detectFuelHoldPlaceholder, stripFuelHoldMarker } from '../../../../../lib/capture/fuelHold';
import { detectForeignCurrency } from '../../../../../lib/money/foreignCurrency';
import { stripCaptureBookkeeping } from '../../../../../lib/capture/captureChannel';
import { findSettlementCandidate } from '../../../../../lib/capture/fuelHoldReconcile';
import FuelHoldPrompt from './FuelHoldPrompt';
import FuelSettlementOffer from './FuelSettlementOffer';
import SoftDuplicateBadge from './SoftDuplicateBadge';
import RawNotificationExpander from './RawNotificationExpander';
import InlineVendorEdit from './InlineVendorEdit';
import NotATransactionModal, { type NotATxRuleType } from './NotATransactionModal';
import BackfillPreviewModal from './BackfillPreviewModal';
import RowActionSheet, { type RowAction } from './RowActionSheet';
import CategoryPickerSheet, { type ExistingRule } from '../../../CategoryPickerSheet';
import { toVendorKey } from '../../../../../lib/capture/deviceTransactionParser';
import { countBackfillMatches, applyVendorBackfill } from '../../../../../lib/vendors/vendorBackfill';
import { classifyMatch, type VendorMatchResult } from '../../../useVendorMatcher';
import Portal from '../../../../common/Portal';
import { hapticTap, hapticWarn } from '../../../../../lib/native/haptics';
import { getBudgetColor } from '../../../../../lib/budgets/budgetColors';
import { quickFileChoices } from '../../../quickFileChoices';
import SplitPurchaseSheet from './SplitPurchaseSheet';
import { canSplitTransaction } from '../../../../../lib/transactions/splitPurchase';

// Hoisted for the same reason TransactionItem hoists its formatters:
// `toLocaleDateString` builds a fresh Intl.DateTimeFormat on every call, and
// this runs once per row per render of the review list.
const SHORT_DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

interface AIEnteredRowProps {
  tx: Transaction;
  budgets: BudgetCategory[];
  /** Categories the user has turned off — not offered when filing. See lib/budgetVisibility.ts. */
  hiddenCategories?: string[];
  isForReview: boolean;
  onTransactionTap?: (tx: Transaction) => void;
  onDeleteTransaction?: (id: string) => Promise<void> | void;
  /**
   * Rename a caught row. `categoryId` is set when the chosen name belongs to
   * exactly one rule the user has already taught — the category travels with
   * the name it was paired with.
   */
  onVendorRenamed?: (tx: Transaction, newVendor: string, categoryId?: string) => Promise<void> | void;
  onMarkNotTransaction?: (tx: Transaction, ruleType: NotATxRuleType) => Promise<void> | void;
  userId?: string;
  /** Deterministic vendor-override match for this row (from useVendorMatcher). */
  matchResult?: VendorMatchResult;
  /** The other person in the vault, so a borrowed rule can say whose it is by name. */
  partnerName?: string;
  /** Accept the current mapping and file the row. */
  onAccept?: (tx: Transaction) => Promise<boolean> | boolean;
  /**
   * File the row under a budget AND remember the pairing as a rule.
   *
   * This is now the only category action. The separate `onCreateRule` prop is
   * gone — teaching used to be an opt-in second button that was easy to miss,
   * so the app kept re-asking about merchants the user had already sorted
   * several times.
   */
  onChangeCategory?: (tx: Transaction, targetBudgetId: string) => Promise<boolean> | boolean;
  /**
   * File the row split between two categories. Teaches no rule. Absent means
   * the row offers no split.
   */
  onSplit?: (
    tx: Transaction,
    budgetIds: [string, string],
    firstDollars: number,
  ) => Promise<boolean> | boolean;
  /** Rules already taught for this row's vendor, offered first in the picker. */
  existingRules?: ExistingRule[];
  /** Every rule the user has taught, for the rename typeahead. */
  knownRules?: ExistingRule[];
  /** Called after the file animation so the parent can drop the row from the list. */
  onFiled?: (txId: string) => void;
  /**
   * Replace a fuel-hold placeholder with what the user actually paid. Persists
   * through the same update path as an inline vendor rename.
   */
  onAmountCorrected?: (tx: Transaction, amount: number) => Promise<void> | void;
  /**
   * Every loaded transaction, used only to pair a settled fuel charge with the
   * hold it replaces. Optional — without it the settlement offer simply never
   * appears, which is the same behaviour as before it existed.
   */
  allTransactions?: Transaction[];
  /**
   * Fold a settled charge into the placeholder row it settles: the placeholder
   * takes this amount and this row goes away.
   */
  onSettleFuelHold?: (placeholder: Transaction, charge: Transaction) => Promise<void> | void;
  /**
   * Non-zero when the Split… button on this purchase's capture notification
   * was tapped: open the split sheet. A new value opens it again.
   */
  openSplitNonce?: number;
  /** Told once the request has been acted on, so it is not acted on twice. */
  onSplitRequestHandled?: () => void;
}

const AIEnteredRow: React.FC<AIEnteredRowProps> = ({
  tx,
  budgets,
  hiddenCategories = [],
  isForReview,
  onTransactionTap,
  onDeleteTransaction,
  onVendorRenamed,
  onMarkNotTransaction,
  userId,
  matchResult,
  partnerName,
  onAccept,
  onChangeCategory,
  onSplit,
  existingRules,
  knownRules,
  onFiled,
  onAmountCorrected,
  allTransactions,
  onSettleFuelHold,
  openSplitNonce = 0,
  onSplitRequestHandled,
}) => {
  const budgetName = tx.budget_id ? budgets.find((b) => b.id === tx.budget_id)?.name || null : null;

  // ── Triage classification (how this row was categorized) ──
  // Exact: a deterministic vendor-override rule matches the vendor now.
  // AI: no rule, but the pipeline assigned a category with a confidence score.
  // Unmatched: no rule, no confidence → needs a manual category.
  const overrideMatch = matchResult?.match && matchResult.state !== 'none' ? matchResult.match : null;
  // tx.confidence still decides exact/ai/unmatched here; it just isn't rendered.
  const matchKind = classifyMatch({
    hasOverrideMatch: !!overrideMatch,
    confidence: tx.confidence,
    hasBudget: !!budgetName,
    matchSource: matchResult?.source,
  });

  // ── Completion animation + file state ──
  const [filing, setFiling] = useState(false);
  const fileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (fileTimerRef.current != null) clearTimeout(fileTimerRef.current);
  }, []);

  const fileWith = useCallback(
    (run: () => Promise<boolean | undefined> | boolean | undefined) => {
      if (filing) return;
      // Acknowledge the tap immediately, but keep the wording pending until the
      // database confirms the write.
      hapticTap();
      setFiling(true);
      // Keep the existing row transition, then remove only a confirmed filing.
      fileTimerRef.current = setTimeout(async () => {
        fileTimerRef.current = null;
        let filed = false;
        try {
          filed = (await run()) === true;
        } catch (err) {
          log.warn('[AIEnteredRow] file action failed:', err);
        }
        if (filed) {
          // No second haptic here: the tap above already acknowledged it, and
          // Android plays the "success" pattern as a double buzz, which read
          // as three buzzes for one Accept.
          onFiled?.(tx.id);
        } else {
          setFiling(false);
        }
      }, 620);
    },
    [filing, onFiled, tx.id],
  );

  const [deletingSimilar, setDeletingSimilar] = useState(false);
  const [localDismissed, setLocalDismissed] = useState<Set<string>>(() => new Set());
  const softDupId = tx.softDuplicateOf?.id;
  const softDup = useMemo(() => {
    if (!tx.softDuplicateOf || !softDupId) return null;
    if (isSoftDupDismissed(tx.id, softDupId)) return null;
    if (localDismissed.has(`${tx.id}|${softDupId}`)) return null;
    return tx.softDuplicateOf;
  }, [tx.softDuplicateOf, softDupId, tx.id, localDismissed]);

  const [isEditingVendor, setIsEditingVendor] = useState(false);
  const [isSavingVendor, setIsSavingVendor] = useState(false);

  // ── Fuel pre-authorisation ──
  // Recomputed from the row rather than read from a flag column: the stored
  // marker (or, on older rows, the amount and notification text) is enough to
  // tell a placeholder from a real charge. `holdDismissed` covers what the row
  // cannot say for itself — that the user has already been asked and answered.
  const [holdDismissed, setHoldDismissed] = useState(() => isFuelHoldResolved(tx.id));
  // Re-derived from the row's own alert text rather than stored on it, the same
  // way the fuel-hold placeholder below is. The bank's words are already saved
  // with every capture, so the badge costs nothing to keep and there is no
  // second copy of the fact to fall out of step with the first.
  const foreignCurrency = useMemo(
    () => detectForeignCurrency(stripFuelHoldMarker(tx.raw_notification)),
    [tx.raw_notification],
  );

  const fuelHold = useMemo(
    () => (holdDismissed ? null : detectFuelHoldPlaceholder(tx)),
    [tx, holdDismissed],
  );

  // ── Late settlement ──
  // The other half of the same problem: the bank DID send the real amount, days
  // later, and it came in as a second row. Only computed when this row is not
  // itself a placeholder, so the two panels can never both appear.
  const [settlementDismissed, setSettlementDismissed] = useState(() =>
    isSettlementOfferDismissed(tx.id),
  );
  const settlement = useMemo(() => {
    if (fuelHold || settlementDismissed || !allTransactions || !onSettleFuelHold) return null;
    return findSettlementCandidate(tx, allTransactions);
  }, [fuelHold, settlementDismissed, allTransactions, onSettleFuelHold, tx]);

  const handleFuelHoldAmount = useCallback(
    async (actualAmount: number) => {
      if (!onAmountCorrected) return;
      await onAmountCorrected(tx, actualAmount);
      // Belt and braces: if they typed the placeholder back in, the row would
      // otherwise still look unanswered.
      markFuelHoldResolved(tx.id);
      setHoldDismissed(true);
    },
    [onAmountCorrected, tx],
  );

  const handleKeepPlaceholder = useCallback(() => {
    markFuelHoldResolved(tx.id);
    setHoldDismissed(true);
  }, [tx.id]);

  const handleMergeSettlement = useCallback(async () => {
    if (!settlement || !onSettleFuelHold) return;
    await onSettleFuelHold(settlement.placeholder, tx);
    markFuelHoldResolved(settlement.placeholder.id);
  }, [settlement, onSettleFuelHold, tx]);

  const handleKeepBoth = useCallback(() => {
    markSettlementOfferDismissed(tx.id);
    setSettlementDismissed(true);
  }, [tx.id]);

  const [backfillPrompt, setBackfillPrompt] = useState<{
    oldVendor: string;
    newVendor: string;
    matchKey: string;
    count: number;
  } | null>(null);
  const [isApplyingBackfill, setIsApplyingBackfill] = useState(false);
  const [backfillToast, setBackfillToast] = useState<string | null>(null);

  const [notAModalOpen, setNotAModalOpen] = useState(false);
  const [isMarkingNotTx, setIsMarkingNotTx] = useState(false);

  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  // `pickerMode` is gone: there is only one category action now, and it always
  // teaches. See the note on secondaryActions.
  const [showActions, setShowActions] = useState(false);
  const [showSplit, setShowSplit] = useState(false);

  const handleDismissSoftDup = useCallback((currentTxId: string, similarTxId: string) => {
    markSoftDupDismissed(currentTxId, similarTxId);
    setLocalDismissed((prev) => {
      const next = new Set(prev);
      next.add(`${currentTxId}|${similarTxId}`);
      return next;
    });
  }, []);

  const handleDeleteSimilar = useCallback(async (similarTxId: string) => {
    if (!onDeleteTransaction) return;
    hapticWarn();
    setDeletingSimilar(true);
    try {
      await onDeleteTransaction(similarTxId);
    } finally {
      setDeletingSimilar(false);
    }
  }, [onDeleteTransaction]);

  const handleSaveVendor = useCallback(
    async (newName: string, matchedRule?: ExistingRule | null) => {
      if (!onVendorRenamed) {
        setIsEditingVendor(false);
        return;
      }
      const oldVendor = tx.vendor;
      setIsSavingVendor(true);
      try {
        await onVendorRenamed(tx, newName, matchedRule?.categoryId);
        setIsEditingVendor(false);
        if (userId) {
          const matchKey = toVendorKey(oldVendor);
          if (matchKey) {
            const count = await countBackfillMatches(userId, matchKey, 'exact');
            if (count > 0) {
              setBackfillPrompt({ oldVendor, newVendor: newName, matchKey, count });
            }
          }
        }
      } catch (err) {
        log.warn('[AIEnteredRow] vendor rename failed:', err);
      } finally {
        setIsSavingVendor(false);
      }
    },
    [onVendorRenamed, tx, userId],
  );

  const handleConfirmBackfill = useCallback(async () => {
    if (!backfillPrompt || !userId) return;
    setIsApplyingBackfill(true);
    try {
      const result = await applyVendorBackfill(userId, backfillPrompt.matchKey, backfillPrompt.newVendor, 'exact');
      const older = (count: number) => `${count} older ${count === 1 ? 'purchase' : 'purchases'}`;
      const renamed = result.updated > 0 ? `Renamed ${older(result.updated)}` : '';
      const notRenamed = result.failed > 0 ? `${older(result.failed)} couldn’t be renamed` : '';
      setBackfillToast([renamed, notRenamed].filter(Boolean).join('. ') || null);
      if (renamed || notRenamed) setTimeout(() => setBackfillToast(null), 3500);
      // Kept open while anything is left to rename, so the offer can be taken again.
      if (result.failed === 0) setBackfillPrompt(null);
    } catch (err) {
      log.warn('[AIEnteredRow] backfill failed:', err);
      setBackfillToast('The older purchases weren’t renamed. Try again.');
      setTimeout(() => setBackfillToast(null), 3500);
    } finally {
      setIsApplyingBackfill(false);
    }
  }, [backfillPrompt, userId]);

  const handleConfirmNotATx = useCallback(
    async (ruleType: NotATxRuleType) => {
      if (!onMarkNotTransaction) return;
      setIsMarkingNotTx(true);
      try {
        await onMarkNotTransaction(tx, ruleType);
        setNotAModalOpen(false);
      } finally {
        setIsMarkingNotTx(false);
      }
    },
    [onMarkNotTransaction, tx],
  );

  // Emerald is reserved for "a rule you wrote matched this". It used to also
  // cover high-confidence AI, which meant the one distinction worth seeing at a
  // glance — did this come from your own rule, or from a guess? — was carried
  // by a 3px checkmark and a percentage.
  //
  // The percentage is gone too. tx.confidence is still stored and still drives
  // classifyMatch; it just isn't shown, because nobody triages differently at
  // 80% than at 65%. The word "Guessed" carries the whole actionable meaning.
  const renderMatchBadge = () => {
    // A shop filed two ways has no single answer to tick. The buttons below
    // carry both; the badge says why there are two.
    if (quickChoices.length > 0) {
      return (
        <span className="whitespace-nowrap text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800/60 px-2 py-0.5 rounded-full">
          Filed two ways
        </span>
      );
    }
    // A rule somebody else wrote — the partner in this vault, or the pool.
    // Deliberately NOT emerald: emerald is the app's word for "you decided
    // this", and a suggestion the user has never agreed to has not earned it.
    // Nor is it the grey "Guessed", because a human did teach this, just not
    // this human. Its own colour, and it says whose rule it is.
    if (matchKind === 'borrowed') {
      const who = matchResult?.source === 'partner'
        ? (partnerName ? `${partnerName} files this as` : 'Your partner files this as')
        : 'Most people file this as';
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 dark:text-sky-300 bg-sky-100 dark:bg-sky-900/30 px-2 py-0.5 rounded-full">
          <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          </svg>
          <span className="opacity-70">{who}</span>
          {budgetName && <span>{budgetName}</span>}
        </span>
      );
    }
    if (matchKind === 'exact') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-900/30 px-2 py-0.5 rounded-full">
          <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
          {budgetName || 'Known vendor'}
        </span>
      );
    }
    if (matchKind === 'ai') {
      return (
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/60 px-2 py-0.5 rounded-full">
          <span className="opacity-60">Guessed</span>
          {budgetName && <span>{budgetName}</span>}
        </span>
      );
    }
    return (
      <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800/60 px-2 py-0.5 rounded-full">
        Needs category
      </span>
    );
  };

  const canAccept = matchKind !== 'unmatched' && !!budgetName;

  // A shop filed two ways offers both answers on the row itself, so the pick
  // is one tap. See ../../../quickFileChoices.ts for why it files without
  // rewriting the shop's rules.
  const quickChoices = useMemo(
    () => (onChangeCategory
      ? quickFileChoices({ rules: existingRules, budgets, hiddenCategories, currentBudgetId: tx.budget_id })
      : []),
    [onChangeCategory, existingRules, budgets, hiddenCategories, tx.budget_id],
  );

  const openPicker = useCallback(() => {
    setShowCategoryPicker(true);
  }, []);

  // A fuel hold's figure is a placeholder, so it is not divided until the real
  // amount is in. See canSplitTransaction.
  const canSplit = !!onSplit && canSplitTransaction(tx, { isFuelHold: !!fuelHold });

  // Split… on the capture notification. Handled either way, so a purchase
  // that cannot be split (a refund, a fuel hold) does not keep the request
  // alive; the row is in front of the person regardless.
  const handledSplitNonce = useRef(0);
  useEffect(() => {
    if (openSplitNonce <= 0 || openSplitNonce === handledSplitNonce.current) return;
    handledSplitNonce.current = openSplitNonce;
    if (canSplit) setShowSplit(true);
    onSplitRequestHandled?.();
  }, [openSplitNonce, canSplit, onSplitRequestHandled]);

  // Everything except the primary action lives in the sheet, so each option gets
  // a full-width target and a label that says what it actually does.
  const secondaryActions = useMemo<RowAction[]>(() => {
    // ONE category action, not two.
    //
    // There used to be "Change category" (file this one) and "Always use this
    // category" (also save a rule). That made teaching a separate, easily
    // missed step, and left the app repeatedly asking about a merchant the
    // user had already categorised several times.
    //
    // Now every category choice teaches, and the undo on the resulting toast
    // is what makes a one-off correction safe. The second action is gone.
    const items: RowAction[] = [
      {
        label: canAccept ? 'Change category' : 'Choose a category',
        hint: `File this and remember ${tx.vendor} next time`,
        onSelect: () => openPicker(),
      },
    ];
    if (canSplit && quickChoices.length === 0) {
      items.push({
        label: 'Split between two categories',
        hint: 'Some of this was one thing, some another',
        onSelect: () => setShowSplit(true),
      });
    }
    if (onVendorRenamed) {
      items.push({
        label: 'Rename vendor',
        hint: 'Tidy up how this shows in your history',
        onSelect: () => setIsEditingVendor(true),
      });
    }
    if (onMarkNotTransaction) {
      items.push({
        label: 'Not a transaction',
        hint: 'Remove it and stop capturing ones like it',
        tone: 'danger',
        onSelect: () => setNotAModalOpen(true),
      });
    }
    return items;
  }, [canAccept, canSplit, quickChoices.length, onMarkNotTransaction, onVendorRenamed, openPicker, tx.vendor]);

  // Rendered at row level rather than inside the text column, so the buttons
  // align to the card's edge instead of hanging off the vendor name.
  const renderMatchActions = () => (
    <div className="flex items-center gap-2 mt-3">
      {quickChoices.length > 0 ? (
        <div role="group" aria-label={`File ${tx.vendor} under`} className="flex-1 min-w-0 flex gap-2">
          {quickChoices.map((budget, index) => {
            const color = getBudgetColor(budget.name);
            return (
              <React.Fragment key={budget.id}>
              {/* Between the two answers, because a split is "some of each".
                  Drawn as a neutral outline so it never reads as a third
                  category. */}
              {index === 1 && canSplit && (
                <button
                  type="button"
                  onClick={() => setShowSplit(true)}
                  aria-label={`Split ${tx.vendor} between categories`}
                  className="shrink-0 inline-flex items-center justify-center min-h-[44px] px-2.5 text-[13px] font-bold tracking-tight rounded-2xl border border-dashed border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 bg-white/60 dark:bg-slate-900/40 active:scale-[0.98] transition-all"
                >
                  Split
                </button>
              )}
              <button
                type="button"
                onClick={() => fileWith(() => onChangeCategory?.(tx, budget.id))}
                aria-label={`File as ${budget.name}`}
                className="flex-1 min-w-0 inline-flex items-center justify-center gap-1 min-h-[44px] px-2 text-[13px] font-bold tracking-tight rounded-2xl border text-slate-700 dark:text-slate-100 shadow-sm active:scale-[0.98] transition-all"
                style={{ backgroundColor: `${color}26`, borderColor: `${color}66` }}
              >
                {/* The word matters more than the icon: dropped on a narrow
                    phone, and whenever Split shares the row. */}
                {!canSplit && (
                  <span className="w-4 h-4 shrink-0 flex items-center justify-center [&>svg]:w-4 [&>svg]:h-4 max-[380px]:hidden" style={{ color }} aria-hidden="true">
                    {getBudgetIcon(budget.name)}
                  </span>
                )}
                <span className="truncate">{budget.name}</span>
              </button>
              </React.Fragment>
            );
          })}
        </div>
      ) : canAccept ? (
        <button
          type="button"
          onClick={() => fileWith(() => onAccept?.(tx))}
          className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 text-[13px] font-bold rounded-2xl bg-emerald-500 text-white shadow-sm shadow-emerald-500/20 hover:bg-emerald-600 active:scale-[0.98] transition-all"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
          Accept
        </button>
      ) : (
        <button
          type="button"
          onClick={() => openPicker()}
          className="flex-1 inline-flex items-center justify-center min-h-[44px] px-4 text-[13px] font-bold rounded-2xl bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 shadow-sm hover:opacity-90 active:scale-[0.98] transition-all"
        >
          Categorize
        </button>
      )}

      <button
        type="button"
        onClick={() => setShowActions(true)}
        aria-label={`More actions for ${tx.vendor}`}
        className="shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.98] transition-all"
      >
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.75" /><circle cx="12" cy="12" r="1.75" /><circle cx="19" cy="12" r="1.75" />
        </svg>
      </button>
    </div>
  );

  // Pending state acknowledges the tap without claiming the write succeeded.
  // The parent removes the row only after its callback confirms the write.
  if (filing) {
    return (
      <div role="status" aria-live="polite" aria-busy="true" className="w-full p-4 rounded-[2rem] border border-slate-200 dark:border-slate-700/60 bg-slate-50 dark:bg-slate-800/70 shadow-sm flex items-center gap-3 animate-in fade-in slide-in-from-right-2 duration-300">
        <span aria-hidden="true" className="w-9 h-9 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0">
          <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
        </span>
        <div className="min-w-0">
          <p className="text-[14px] font-bold text-slate-700 dark:text-slate-200 tracking-tight truncate">{tx.vendor}</p>
          <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Filing…</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* One neutral surface matching TransactionItem, with a left accent bar
          carrying the state. The old version tinted the whole row and gave the
          softDup and isForReview branches identical amber classes — two
          different meanings rendering the same way. */}
      <div
        className={`w-full p-4 rounded-[2rem] border border-l-4 shadow-sm ring-1 ring-inset ring-white/10 dark:ring-white/[0.03] backdrop-blur-xl bg-white/80 dark:bg-slate-900/80 border-slate-200/40 dark:border-slate-700/40 transition-colors duration-200 ${
          softDup
            ? 'border-l-amber-400 dark:border-l-amber-500'
            : isForReview
            ? 'border-l-amber-300 dark:border-l-amber-600'
            : matchKind === 'unmatched'
            ? 'border-l-slate-300 dark:border-l-slate-600'
            : 'border-l-emerald-400 dark:border-l-emerald-500'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start space-x-3 min-w-0 flex-1">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              matchKind === 'unmatched' ? 'bg-slate-100 dark:bg-slate-800/60' : 'bg-emerald-100 dark:bg-emerald-900/30'
            }`}>
              {budgetName ? (
                // `w-5 h-5`, matching `getBudgetIcon`'s own hardcoded size — a
                // span claiming a smaller box than the SVG it wraps does not
                // shrink the icon, it just gives the icon room to overflow
                // toward one corner instead of sitting centred in the chip.
                <span className="text-emerald-600 dark:text-emerald-400 w-5 h-5 shrink-0 flex items-center justify-center">{getBudgetIcon(budgetName)}</span>
              ) : (
                <svg className={`w-4 h-4 ${matchKind === 'unmatched' ? 'text-slate-400' : 'text-emerald-600 dark:text-emerald-400'}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round">
                  {matchKind === 'unmatched'
                    ? <><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12.01" y2="17" /></>
                    : <polyline points="20 6 9 17 4 12" />}
                </svg>
              )}
            </div>
            <div className="text-left min-w-0 flex-1">
              {/* The name stays put while it is being renamed. The editor is
                  a sheet on its own layer now rather than an input squeezed
                  into this slot, so swapping the two would leave a hole in the
                  row behind it — and the row is still half visible through the
                  sheet's backdrop, which is how the user knows which purchase
                  they are renaming. */}
              <p className="text-[14px] font-bold text-slate-600 dark:text-slate-100 tracking-tight truncate">
                {tx.vendor}
              </p>
              {isEditingVendor && (
                <InlineVendorEdit
                  value={tx.vendor}
                  knownRules={knownRules}
                  editing={true}
                  isSaving={isSavingVendor}
                  onStartEdit={() => setIsEditingVendor(true)}
                  onCancel={() => setIsEditingVendor(false)}
                  onSave={handleSaveVendor}
                />
              )}
              {/* Exactly two items, never wrapping, so every row is the same
                  height. The soft-dup badge and "Needs a look" used to share
                  this line and pushed it to two or three lines on a narrow
                  phone; they get their own line below. */}
              <div className="flex items-center gap-1.5 mt-1 min-w-0">
                {renderMatchBadge()}
                <span className="text-[11px] font-bold text-slate-400 dark:text-slate-500 shrink-0">
                  {SHORT_DATE_FMT.format(parseLocalDate(tx.date))}
                </span>
              </div>
            </div>
          </div>
          <div className="shrink-0 flex items-start gap-1">
            <div className="text-right">
              {/* The amount is what you scan when triaging, so it matches the
                  Dashboard row's weight. It used to be 14px and the only
                  font-mono in any transaction row in the app. */}
              <span className={`text-lg font-black tracking-tighter ${tx.amount < 0 ? 'text-emerald-500 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-50'}`}>
                {tx.amount < 0 ? '+' : ''}{formatCurrency(Math.abs(tx.amount))}
              </span>
              {tx.amount < 0 && (
                <p className="text-[11px] font-semibold tracking-wide text-emerald-600 dark:text-emerald-400 mt-0.5">
                  {tx.is_income ? 'Income' : 'Refund'}
                </p>
              )}
              {/* The amount is the first thing read when triaging, so a
                  placeholder has to say so right there and not only in the
                  panel below. */}
              {fuelHold && (
                <p className="text-[11px] font-semibold tracking-wide text-amber-600 dark:text-amber-400 mt-0.5">
                  Placeholder
                </p>
              )}
              {/* The figure above is the number the bank printed, not a
                  conversion of it — so the row has to say which currency that
                  number was in, right beside it. A capture like this is never
                  filed automatically, so this is always seen. */}
              {foreignCurrency && (
                <p className="text-[11px] font-semibold tracking-wide text-amber-600 dark:text-amber-400 mt-0.5">
                  Quoted in {foreignCurrency}
                </p>
              )}
            </div>
            {onTransactionTap && (
              <button
                type="button"
                onClick={() => onTransactionTap(tx)}
                aria-label={`Open details for ${tx.vendor}, ${formatCurrency(tx.amount)}`}
                className="inline-flex items-center justify-center min-h-[40px] min-w-[36px] -mr-1 rounded-xl text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-95 transition-all"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* Attention line — only rendered when there's something to say, so a
            clean row stays two lines tall. */}
        {(softDup || isForReview) && (
          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
            {softDup && (
              <SoftDuplicateBadge
                tx={tx}
                similar={softDup}
                onDismiss={handleDismissSoftDup}
                onDeleteSimilar={handleDeleteSimilar}
                isDeleting={deletingSimilar}
              />
            )}
            {isForReview && !softDup && (
              <span className="text-[11px] font-bold text-amber-600 dark:text-amber-400 tracking-wide">
                Needs a look
              </span>
            )}
          </div>
        )}

        {fuelHold && onAmountCorrected && (
          <FuelHoldPrompt
            hold={fuelHold}
            onSubmit={handleFuelHoldAmount}
            onKeepPlaceholder={handleKeepPlaceholder}
          />
        )}

        {settlement && (
          <FuelSettlementOffer
            candidate={settlement}
            onMerge={handleMergeSettlement}
            onKeepBoth={handleKeepBoth}
          />
        )}

        {renderMatchActions()}

        {/* Shown for every row with source text, exact matches included. It used
            to be hidden on exact matches — which is precisely when you want it,
            because that's a rule of yours firing on something it shouldn't. */}
        <RawNotificationExpander rawNotification={stripCaptureBookkeeping(stripFuelHoldMarker(tx.raw_notification))} />
      </div>

      {showActions && (
        <RowActionSheet
          title={tx.vendor}
          actions={secondaryActions}
          onClose={() => setShowActions(false)}
        />
      )}

      {showSplit && onSplit && (
        <SplitPurchaseSheet
          vendor={tx.vendor}
          total={tx.amount}
          budgets={budgets}
          hiddenCategories={hiddenCategories}
          initialIds={
            quickChoices.length >= 2
              ? quickChoices.map((b) => b.id)
              : tx.budget_id ? [tx.budget_id] : []
          }
          onClose={() => setShowSplit(false)}
          onSplit={(budgetIds, firstDollars) => {
            fileWith(() => onSplit(tx, budgetIds, firstDollars));
          }}
        />
      )}

      {showCategoryPicker && (
        <CategoryPickerSheet
          vendor={tx.vendor}
          budgets={budgets}
          hiddenCategories={hiddenCategories}
          currentBudgetId={tx.budget_id}
          existingRules={existingRules}
          onClose={() => setShowCategoryPicker(false)}
          onPick={(budgetId) => {
            // Always the teaching path now. onChangeCategory files this row
            // AND records the rule; the toast names what was learned so the
            // undo is unambiguous about what it will take back.
            fileWith(() => onChangeCategory?.(tx, budgetId));
          }}
        />
      )}

      {notAModalOpen && (
        <NotATransactionModal
          rawNotification={tx.raw_notification || ''}
          vendor={tx.vendor}
          amount={tx.amount}
          isSaving={isMarkingNotTx}
          onConfirm={handleConfirmNotATx}
          onCancel={() => setNotAModalOpen(false)}
        />
      )}

      {backfillPrompt && (
        <BackfillPreviewModal
          oldVendor={backfillPrompt.oldVendor}
          newVendor={backfillPrompt.newVendor}
          matchCount={backfillPrompt.count}
          isApplying={isApplyingBackfill}
          onConfirm={handleConfirmBackfill}
          onCancel={() => setBackfillPrompt(null)}
        />
      )}

      {/* Portalled for the same reason the sheets are: this renders from inside
          the Review page's `relative z-10` <main>, so z-50 lost to the z-40
          bottom bar. */}
      {backfillToast && (
        <Portal>
          <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[130] px-4 py-2 rounded-full bg-emerald-500 text-white text-[11px] font-bold shadow-lg animate-in fade-in slide-in-from-bottom-2">
            {backfillToast}
          </div>
        </Portal>
      )}
    </>
  );
};

// Memoized: this row re-rendered on every parent state change (filedIds,
// isRefreshing, expandedSections, monitoredBanks, ...), re-running the budget
// lookup, classifyMatch and the full badge/action tree each time. Its props
// are stable now that the card's defaults and handlers keep their identities.
export default memo(AIEnteredRow);
