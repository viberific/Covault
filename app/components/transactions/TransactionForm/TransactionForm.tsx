
import type React from 'react';
import { useState, useRef, useMemo } from 'react';
import AmountInput from '../../common/AmountInput';
import { createManualEntrySchema, MANUAL_AMOUNT_LIMIT_ERROR } from '../../../lib/transactions/validation/manualEntry';
import { type Transaction, type BudgetCategory, Recurrence, TransactionLabel } from '../../../types';
import { getBudgetIcon } from '../../common/getBudgetIcon';
import { cleanVendorInput } from '../../../lib/vendors/formatVendorName';
import { parseLocalDate } from '../../../lib/time/dateUtils';
import { selectableBudgets } from '../../../lib/budgets/budgetVisibility';
import { log } from '../../../lib/observability/log';
import CalendarPicker from '../../common/CalendarPicker';
import CloseButton from '../../common/CloseButton';
import { useDialogInteraction } from '../../../hooks/useDialogInteraction';
import { useDialogExit } from '../../../hooks/useDialogExit';
import SplitSlider from '../../common/SplitSlider';
import { getBudgetColor } from '../../../lib/budgets/budgetColors';
import { parseManualAmount } from '../../../lib/money/manualAmount';
import { getLocalToday } from '../../../lib/time/dateUtils';
import { compressReceiptPhoto } from '../../../lib/receipts/receiptImage';
import { readReceiptPhoto } from '../../../lib/receipts/receiptReader';
import { suggestReceiptMatches } from '../../../lib/receipts/receiptMatch';
import type { ReceiptReading } from '../../../lib/receipts/receiptParse';
import { newReceiptPath, removeReceipts, uploadReceipt } from '../../../lib/receipts/receiptStorage';
import ReceiptField from './ReceiptField';
import ReceiptViewer from './ReceiptViewer';
import ReceiptMatchSheet from './ReceiptMatchSheet';
import { useReceiptDraft } from './useReceiptDraft';
import {
  canSplitTransaction,
  evenFirstShare,
  withSplit,
} from '../../../lib/transactions/splitPurchase';

interface VendorHistoryItem {
  vendor: string;
  budget_id: string;
}

interface TransactionFormProps {
  onClose: () => void;
  onSave: (t: Transaction) => void;
  budgets: BudgetCategory[];
  /**
   * The categories the user has turned off in settings (the eye in Budget
   * Limits). They are not offered as a vault here — only the categories the
   * user actually uses are. See App/Lib/Budgets/budgetVisibility.ts.
   */
  hiddenCategories?: string[];
  userId: string;
  userName: string;
  initialTransaction?: Transaction;
  isSharedAccount?: boolean;
  vendorHistory?: VendorHistoryItem[];
  onDelete?: () => void;
  /** Callback when an AI transaction's budget category is updated (vendor override) */
  onVendorOverrideUpdated?: (vendor: string, categoryName: string) => void;
  /**
   * Fill the fields in without putting the form into edit mode.
   *
   * `initialTransaction` cannot do this job: it means "you are editing a row
   * that exists", and it changes the title to "Edit Entry", the button to
   * "Update Transaction" and adds a Delete. The walkthrough needs the other
   * thing — a NEW entry that already has something in it, because the vault
   * grid and the confirm button are both disabled until there is an amount
   * and a vendor, and a tour of a form explaining four controls cannot have
   * three of them greyed out.
   */
  initialValues?: {
    vendor?: string;
    amount?: number;
    budgetId?: string;
    recurrence?: Recurrence;
  };
  /**
   * The signed-in person's own purchases, for "which purchase is this
   * receipt?" after one is photographed from Manual Entry. Without it the
   * camera still works and simply starts a new entry.
   */
  receiptCandidates?: Transaction[];
  /**
   * Save a receipt onto an existing purchase (the photo is already uploaded
   * to `receipt_path`). Resolves whether it saved. Required for the camera
   * button to offer existing purchases.
   */
  onAttachReceipt?: (tx: Transaction) => Promise<boolean>;
}

const RECEIPT_UPLOAD_ERROR = 'The receipt photo couldn’t be uploaded. Check your connection and try again, or remove the receipt to save without it.';
const RECEIPT_ATTACH_ERROR = 'The receipt couldn’t be attached. Check your connection and try again.';
const RECEIPT_PHOTO_ERROR = 'That photo couldn’t be opened. Try taking it again.';
const RECEIPT_UNREAD_NOTE = 'Receipt attached. It couldn’t be read, so fill in the purchase yourself.';

const EMPTY_CATEGORY_IDS: string[] = [];

const generateUUID = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

const TransactionForm: React.FC<TransactionFormProps> = ({
  onClose,
  onSave,
  budgets,
  hiddenCategories = EMPTY_CATEGORY_IDS,
  userId,
  userName,
  initialTransaction,
  isSharedAccount = false,
  vendorHistory = [],
  onDelete,
  onVendorOverrideUpdated,
  initialValues,
  receiptCandidates,
  onAttachReceipt,
}) => {
  const [vendor, setVendor] = useState(initialTransaction?.vendor || initialValues?.vendor || '');
  const [amountStr, setAmountStr] = useState(() => {
    const initialAmount = initialTransaction?.amount ?? initialValues?.amount;
    return initialAmount !== undefined && Number.isFinite(initialAmount)
      ? Math.abs(initialAmount).toFixed(2)
      : '';
  });
  const [date, setDate] = useState(() => {
    if (initialTransaction?.date) {
      return initialTransaction.date.slice(0, 10);
    }
    // Use local date (not UTC) so the transaction lands in the correct month
    // relative to the dashboard's local-time month filter.
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  });

  const [recurrence, setRecurrence] = useState<NonNullable<Transaction['recurrence']>>(
    initialTransaction?.recurrence ||
      initialValues?.recurrence ||
      Recurrence.ONE_TIME,
  );
  const [isRefund, setIsRefund] = useState(() => initialTransaction ? initialTransaction.amount < 0 : false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [highlightedSuggestion, setHighlightedSuggestion] = useState(-1);
  const { isClosing, close } = useDialogExit();
  const [showCalendar, setShowCalendar] = useState(false);

  const isAITransaction = initialTransaction?.label === 'Automatic';

  // ── The receipt ──
  // A projected occurrence of a subscription has no receipt of its own, and a
  // partner's purchase can be looked at but only its owner can change it.
  const isProjectedEntry = String(initialTransaction?.id ?? '').startsWith('projected-');
  const ownsEntry = !initialTransaction?.user_id || initialTransaction.user_id === userId;
  const receipt = useReceiptDraft(isProjectedEntry ? null : initialTransaction?.receipt_path ?? null);
  const [preparingReceipt, setPreparingReceipt] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [receiptNote, setReceiptNote] = useState<string | null>(null);
  const [receiptMatches, setReceiptMatches] = useState<{ reading: ReceiptReading; matches: Transaction[] } | null>(null);
  const [attachingId, setAttachingId] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  // A receipt photographed for a NEW entry is also read, to fill the form or
  // find the purchase it belongs to. Not during the walkthrough.
  const canScan = !initialTransaction && !initialValues;
  const amountInputRef = useRef<HTMLInputElement>(null);
  const vendorInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const handleClose = () => close(onClose);

  /** Put what the receipt says into whichever fields are still empty. */
  const fillFromReceipt = (reading: ReceiptReading | null) => {
    if (!reading) {
      setReceiptNote(RECEIPT_UNREAD_NOTE);
      return;
    }
    if (reading.total !== null && amountStr.trim() === '') {
      setAmountStr(reading.total.toFixed(2));
      setAmountError(null);
    }
    if (reading.shop && vendor.trim() === '') setVendor(reading.shop);
    if (reading.date) setDate(reading.date);
    setReceiptNote(null);
  };

  /** A photo taken from the Receipt line. On a new entry it is read too. */
  const handleReceiptPhoto = async (file: File, scan: boolean) => {
    setReceiptError(null);
    setReceiptNote(null);
    setPreparingReceipt(true);
    let photo: Blob;
    try {
      photo = await compressReceiptPhoto(file);
    } catch {
      setPreparingReceipt(false);
      setReceiptError(RECEIPT_PHOTO_ERROR);
      return;
    }
    receipt.attach(photo);
    if (!scan) {
      setPreparingReceipt(false);
      return;
    }
    const today = getLocalToday();
    const reading = await readReceiptPhoto(photo, today);
    setPreparingReceipt(false);
    const matches = reading && onAttachReceipt
      ? suggestReceiptMatches(reading, receiptCandidates ?? [], userId, today)
      : [];
    if (reading && matches.length > 0) setReceiptMatches({ reading, matches });
    else fillFromReceipt(reading);
  };

  /** The receipt belongs to a purchase already on the books. */
  const handleAttachToExisting = async (tx: Transaction) => {
    if (!receipt.photo || !onAttachReceipt || attachingId) return;
    setAttachError(null);
    setAttachingId(tx.id);
    const path = newReceiptPath(userId, tx.id);
    try {
      await uploadReceipt(path, receipt.photo);
    } catch (err: unknown) {
      log.warn('[receipts] upload failed', err);
      setAttachingId(null);
      setAttachError(RECEIPT_ATTACH_ERROR);
      return;
    }
    const saved = await onAttachReceipt({ ...tx, receipt_path: path }).catch(() => false);
    if (!saved) {
      void removeReceipts([path]);
      setAttachingId(null);
      setAttachError(RECEIPT_ATTACH_ERROR);
      return;
    }
    setAttachingId(null);
    setReceiptMatches(null);
    handleClose();
  };

  const handleDialogKeyDown = useDialogInteraction(dialogRef, handleClose, { disabled: isClosing });

  // Vendor autocomplete suggestions — substring match (so "hort" surfaces
  // "Tim Hortons"), with prefix matches ranked ahead of mid-string ones.
  const suggestions = useMemo(() => {
    if (vendor.length === 0) return [];
    const q = vendor.toLowerCase();
    return vendorHistory
      .map(v => ({ item: v, name: v.vendor.toLowerCase() }))
      .filter(({ name }) => name.includes(q) && name !== q)
      // Array.prototype.sort is stable, so equal keys keep their original
      // order — same output as the previous comparator.
      .sort((a, b) => (a.name.startsWith(q) ? 0 : 1) - (b.name.startsWith(q) ? 0 : 1))
      .slice(0, 5)
      .map(({ item }) => item);
  }, [vendor, vendorHistory]);

  const selectSuggestion = (item: VendorHistoryItem) => {
    setVendor(item.vendor);
    setShowSuggestions(false);
    setHighlightedSuggestion(-1);
    if (!initialTransaction && vaults.some(budget => budget.id === item.budget_id)) {
      setSelectedId(item.budget_id);
    }
  };

  // Arrow-key navigation over the suggestion list. Enter takes the highlighted
  // entry (and is swallowed so it doesn't submit the form); Escape closes the
  // list without closing the whole modal.
  const handleVendorKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && (!showSuggestions || highlightedSuggestion < 0)) {
      e.preventDefault();
      if (vendor.trim()) {
        setShowSuggestions(false);
        dialogRef.current?.querySelector<HTMLButtonElement>('[data-vault-choice]:not([disabled])')?.focus();
      }
      return;
    }
    if (!showSuggestions || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedSuggestion(i => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedSuggestion(i => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === 'Enter' && highlightedSuggestion >= 0) {
      e.preventDefault();
      selectSuggestion(suggestions[highlightedSuggestion]);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setShowSuggestions(false);
      setHighlightedSuggestion(-1);
    }
  };

  const [selectedId, setSelectedId] = useState<string | null>(
    initialTransaction?.budget_id ?? initialValues?.budgetId ?? null
  );

  // ── Splitting one purchase between two vaults ──
  //
  // There is no Split switch. With one vault picked, tapping a second one
  // splits the purchase and the slider appears; a tap on a third replaces the
  // second. To MOVE a purchase, tap its vault to clear it, then tap the new
  // one. Where a split is not allowed (refund, recurring, $1 or less), a tap
  // on another vault moves it, as before. See
  // App/Lib/Transactions/splitPurchase.ts for what is stored.
  const initialSplit = initialTransaction?.split ?? null;
  const [secondId, setSecondId] = useState<string | null>(initialSplit?.budget_id ?? null);
  const [splitFirst, setSplitFirst] = useState<number>(() =>
    initialTransaction && initialSplit
      ? Math.round(initialTransaction.amount - initialSplit.amount)
      : 0,
  );

  const toggleCategory = (id: string) => {
    if (!splitActive) {
      setSelectedId(prev => (prev === id ? null : id));
      return;
    }
    if (id === selectedId) {
      // The first goes; the second, if any, becomes the only one.
      setSelectedId(secondId);
      setSecondId(null);
      return;
    }
    if (id === secondId) {
      setSecondId(null);
      return;
    }
    // A first vault that is no longer on offer (deleted, say) counts as none,
    // so the tap picks this one instead of splitting with a missing vault.
    if (!selectedId || !vaults.some(v => v.id === selectedId)) {
      setSelectedId(id);
      setSecondId(null);
      return;
    }
    if (!secondId) setSplitFirst(evenFirstShare(enteredAmount ?? 0) ?? 0);
    setSecondId(id);
  };

  // The vaults on offer: the categories the user has enabled, plus whichever
  // one this entry is already filed under so the form opens showing where the
  // money is. See App/Lib/Budgets/budgetVisibility.ts.
  const vaults = useMemo(
    () => selectableBudgets(budgets, hiddenCategories, [initialTransaction?.budget_id]),
    [budgets, hiddenCategories, initialTransaction?.budget_id],
  );

  // Formatting owns typing; one schema decides whether the completed draft
  // may be submitted and supplies the normalized values that are saved.
  const entrySchema = useMemo(
    () => createManualEntrySchema(vaults.map(budget => budget.id)),
    [vaults],
  );
  const entryValidation = entrySchema.safeParse({
    amount: amountStr, vendor, budgetId: selectedId, date, recurrence, isRefund,
  });
  const fieldError = (field: 'amount' | 'vendor' | 'budgetId' | 'date' | 'recurrence') =>
    entryValidation.success
      ? undefined
      : entryValidation.error.issues.find(issue => issue.path[0] === field)?.message;
  const dateError = fieldError('date');
  const recurrenceError = fieldError('recurrence');
  const amountIssue = fieldError('amount');
  const displayedAmountError = amountError ?? (amountIssue === MANUAL_AMOUNT_LIMIT_ERROR ? amountIssue : null);

  // Format a valid local calendar day without timezone shifts or date rollover.
  const formattedDate = dateError ? 'Choose a date' : parseLocalDate(date).toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric'
  });
  const isFormValid = entryValidation.success && !amountError;

  // Whether this entry can be split right now. A refund, a recurring entry and
  // a charge of a dollar or less cannot (see canSplitTransaction).
  const enteredAmount = parseManualAmount(amountStr);
  const splitAllowed = !isRefund && enteredAmount !== null
    && canSplitTransaction({ amount: enteredAmount, recurrence });
  // No Split button: with one vault picked, tapping a second one splits.
  const splitActive = splitAllowed;
  const splitPair = splitActive && selectedId && secondId && selectedId !== secondId
    ? [vaults.find(b => b.id === selectedId), vaults.find(b => b.id === secondId)] as const
    : null;
  const isSplit = !!(splitPair && splitPair[0] && splitPair[1]);
  const canSubmit = isFormValid && !isSaving;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!entryValidation.success || amountError) return;
    if (isSaving) return;
    setIsSaving(true);
    const draft = entryValidation.data;
    const entryId = initialTransaction?.id || generateUUID();

    // A new receipt photo goes up first, so the saved purchase never points
    // at a photo that is not there. If it cannot, nothing is saved and the
    // sheet stays open saying why.
    let receiptPath: string | null | undefined = receipt.unchangedOrRemoved();
    if (receipt.photo && ownsEntry && !isProjectedEntry) {
      const path = newReceiptPath(userId, entryId);
      try {
        await uploadReceipt(path, receipt.photo);
      } catch (err: unknown) {
        log.warn('[receipts] upload failed', err);
        setReceiptError(RECEIPT_UPLOAD_ERROR);
        setIsSaving(false);
        return;
      }
      receiptPath = path;
    }

    const entered: Transaction = {
      id: entryId,
      vendor: draft.vendor,
      amount: draft.isRefund ? -draft.amount : draft.amount,
      date: draft.date + 'T12:00:00.000Z',
      budget_id: draft.budgetId,
      recurrence: draft.recurrence,
      label: initialTransaction && initialTransaction.label === TransactionLabel.AUTOMATIC
        ? TransactionLabel.AUTOMATIC
        : TransactionLabel.MANUAL,
      user_id: userId,
      userName,
      is_projected: false,
      created_at: initialTransaction?.created_at || new Date().toISOString(),
      ...(receiptPath !== undefined ? { receipt_path: receiptPath } : {}),
    };
    // Split, or not split — and when an existing split is being taken away,
    // say so (null), so the stored columns are emptied rather than left.
    const tx: Transaction = isSplit && secondId
      ? withSplit(entered, [draft.budgetId, secondId], splitFirst)
      : initialSplit
        ? { ...entered, split: null }
        : entered;

    // Notify about vendor override changes for AI transactions (only on save)
    if (isAITransaction && onVendorOverrideUpdated && initialTransaction && !tx.split) {
      const vendorChanged = draft.vendor !== cleanVendorInput(initialTransaction.vendor || '');
      const categoryChanged = tx.budget_id !== initialTransaction.budget_id;
      if (vendorChanged) {
        onVendorOverrideUpdated(draft.vendor, 'vendor_name_changed');
      }
      if (categoryChanged) {
        const budgetName = budgets.find(b => b.id === tx.budget_id)?.name || '';
        onVendorOverrideUpdated(draft.vendor, budgetName);
      }
    }

    // onSave (add/update) surfaces DB failures via the app-level toast and
    // reverts its own optimistic state; we only guard against an unexpected
    // synchronous throw so the modal still closes cleanly.
    try {
      await onSave(tx);
    } catch (err: unknown) {
      log.error('Save failed:', err);
      setIsSaving(false);
      return;
    }
    handleClose();
  };

  // ── Which part of the form is still waiting ──
  //
  // Three things are required — an amount, a vendor and a vault — and the form
  // used to be silent about all of it: every section was live at once, the
  // Confirm button sat greyed out, and nothing said which of the three was
  // missing. The vendor field was the worst of it, because "Where was this
  // spent?" was only a placeholder, so once anything was typed there was no
  // label left to say what the field had been asking for.
  //
  // So the form asks for one thing at a time. Exactly one section carries the
  // ring, in the order they are read; the vault grid stays inert until there is
  // a vendor to file. `isFormValid` above remains the only thing the Confirm
  // button consults, so what the form asks for and what it accepts cannot drift
  // apart.
  const hasAmount = !fieldError('amount') && !amountError;
  const hasVendor = !fieldError('vendor');
  const hasVault = !fieldError('budgetId');
  const awaiting: 'amount' | 'vendor' | 'vault' | null =
    !hasAmount ? 'amount' : !hasVendor ? 'vendor' : !hasVault ? 'vault' : null;

  /** The ring, on whichever section is being asked for. */
  const attention = (section: 'amount' | 'vendor' | 'vault') =>
    awaiting === section ? 'motion-safe:animate-attention-pulse' : '';

  // ── Reaching for a control the form is not ready for ──
  //
  // The sections are filled top to bottom and each one unlocks the next, so
  // there is always exactly one place to be. A locked control that simply
  // ignores a tap teaches people the app is broken, so every one of them
  // answers instead: the section still being asked for flashes its ring twice,
  // brighter than the ambient pulse, and — where there is a cursor to place —
  // the tap also puts it there.
  //
  // The counter is what makes a second tap answerable. A browser restarts a CSS
  // animation only when the animation NAME changes, so re-rendering with the
  // same class does nothing at all; alternating between two identically-defined
  // keyframes (see tailwind.config.js) means every tap gets its own flash.
  const [nudges, setNudges] = useState(0);
  const nudgeClass =
    nudges === 0
      ? ''
      : nudges % 2 === 1
        ? 'motion-safe:animate-attention-nudge-a'
        : 'motion-safe:animate-attention-nudge-b';

  /** Say no to a tap, and point at where the form is actually waiting. */
  const refuse = () => {
    setNudges((n) => n + 1);
    if (awaiting === 'amount') amountInputRef.current?.focus();
    else if (awaiting === 'vendor') vendorInputRef.current?.focus();
  };

  /** The flash goes on the section being asked for, not on the one tapped. */
  const nudge = (section: 'amount' | 'vendor' | 'vault') =>
    awaiting === section ? nudgeClass : '';

  // What each step is waiting on. Read once here rather than re-derived at
  // three call sites, so a change to the order cannot half-apply.
  const vendorUnlocked = hasAmount;
  const vaultUnlocked = hasAmount && hasVendor;

  // Four tiles a row, five once there are more than eight: two rows either way.
  const tileWidth = vaults.length > 8 ? 'w-[calc((100%-1.5rem)/5)]' : 'w-[calc((100%-1.125rem)/4)]';

  /** Greyed and inert, with the tap still answered by the caller's onClick. */
  const LOCKED = 'opacity-40 pointer-events-none';

  // Closing is the same 320ms as opening, in reverse.
  //
  // A 250ms duration used to be asked for below, which is not a value
  // Tailwind's scale generates — so it emitted no CSS, the fade out fell back
  // to the 150ms baked into `transition-opacity`, and it finished long before
  // the unmount. What that looked like was the form vanishing rather than
  // closing. Durations must come from Tailwind's scale or be written as
  // arbitrary values; `durationClasses.test.ts` enforces it.
  return (
    <div className={`fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-2 sm:p-6 bg-slate-900/60 backdrop-blur-xl ${isClosing ? 'dialog-exiting dialog-exit-backdrop' : 'animate-in fade-in dialog-motion'}`}>
      <div
        ref={dialogRef}
        id="tutorial-transaction-form"
        role="dialog"
        aria-modal="true"
        aria-label={initialTransaction ? 'Edit entry' : 'Manual entry'}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        className={`flex w-full max-w-sm lg:max-w-lg flex-col gap-4 bg-white dark:bg-slate-900 rounded-[2rem] sm:rounded-[3rem] p-5 sm:p-6 shadow-2xl border ring-1 ring-inset ring-white/10 dark:ring-white/[0.04] border-slate-100 dark:border-slate-800/60 max-h-[calc(100dvh-1rem)] sm:max-h-[90dvh] overflow-hidden ${isClosing ? 'dialog-exiting dialog-exit-surface' : 'animate-in zoom-in-95 dialog-motion'}`}
      >
        <div className="flex shrink-0 items-center justify-between">
          <div className="flex flex-col">
            <h2 className="text-lg font-bold text-slate-600 dark:text-slate-100 tracking-tight">
              {/* "Manual Entry", not "New Entry": this modal is the one route
                  into the app that is not a captured bank alert, and saying so
                  is the distinction that matters to someone looking at a list
                  where nearly everything arrived on its own. */}
              {initialTransaction ? 'Edit Entry' : 'Manual Entry'}
            </h2>
            {isSharedAccount && (
              <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 tracking-wide mt-1">
                Recording as {userName}
              </span>
            )}
            {isAITransaction && (
              <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20 px-2 py-0.5 rounded-full tracking-wide mt-1 inline-block">
                AI Transaction
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <CloseButton onClick={handleClose} />
          </div>
        </div>

        <form onSubmit={handleSubmit} aria-label={initialTransaction ? 'Edit entry' : 'Manual entry'} className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="-mx-1 min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-1 no-scrollbar">
            <div className="space-y-3">
              <div id="tutorial-amount-field" data-tour="form-amount" className={`flex flex-col items-center justify-center py-4 bg-slate-50/50 dark:bg-slate-800/20 rounded-3xl border border-slate-100/50 dark:border-slate-800/30 ${attention('amount')} ${nudge('amount')}`}>
                <label htmlFor="transaction-amount" className="mb-1 text-xs font-semibold text-slate-600 dark:text-slate-400">Amount</label>
                <div className="flex w-full min-w-0 items-center justify-center gap-1 px-4">
                  <span className={`text-xl font-black select-none ${isRefund ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}`}>$</span>
                  <AmountInput
                    id="transaction-amount"
                    inputRef={amountInputRef}
                    data-dialog-initial-focus={!initialTransaction ? 'true' : undefined}
                    enterKeyHint="next"
                    error={displayedAmountError}
                    onErrorChange={setAmountError}
                    disabled={isSaving}
                    aria-describedby="transaction-amount-help"
                    placeholder="0.00"
                    value={amountStr}
                    onValueChange={setAmountStr}
                    onValidEnter={() => vendorInputRef.current?.focus()}
                    className={`bg-transparent text-center text-3xl font-black tracking-tighter outline-none placeholder-slate-500 dark:placeholder-slate-400 min-w-0 max-w-full ${isRefund ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-50'}`}
                    style={{ width: amountStr ? `${Math.min(amountStr.length + Math.floor(amountStr.length / 3) + 0.5, 14)}ch` : '4ch' }}
                  />
                </div>

                <p id="transaction-amount-help" aria-live="polite" className={displayedAmountError ? 'mt-1 px-4 text-center text-xs text-rose-600 dark:text-rose-400' : 'sr-only'}>
                  {displayedAmountError ?? 'Use numbers and up to two decimal places.'}
                </p>

                {/* Expense / Refund toggle */}
                <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-full mt-2 w-48 mx-auto">
                  <button
                    type="button"
                    onClick={() => setIsRefund(false)}
                    aria-pressed={!isRefund}
                    className={`flex-1 min-h-11 py-2 text-xs font-semibold rounded-full transition-all dialog-transition tracking-wide ${
                      !isRefund
                        ? 'bg-white dark:bg-slate-700 text-slate-600 dark:text-slate-200 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Expense
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsRefund(true)}
                    aria-pressed={isRefund}
                    className={`flex-1 min-h-11 py-2 text-xs font-semibold rounded-full transition-all dialog-transition tracking-wide ${
                      isRefund
                        ? 'bg-emerald-700 text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Refund
                  </button>
                </div>
              </div>

              {/* Vendor input with autocomplete */}
              <div className="flex items-center justify-between px-2">
                <label htmlFor="transaction-vendor" className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  Vendor
                </label>
                {!vendorUnlocked && (
                  <span className="text-[10px] font-medium text-slate-600 dark:text-slate-400 tracking-wide">
                    Enter the amount first
                  </span>
                )}
              </div>

              {/* onClick sits on the wrapper because the input inside is inert
                  while locked — a disabled control raises no click of its own,
                  so without this the tap would land on nothing. */}
              <div
                id="tutorial-vendor-field"
                data-tour="form-vendor"
                onClick={vendorUnlocked ? undefined : refuse}
                className={`relative rounded-2xl ${attention('vendor')} ${nudge('vendor')}`}
              >
                <div className={`transition-opacity dialog-transition ${vendorUnlocked ? 'opacity-100' : LOCKED}`}>
                <input
                  ref={vendorInputRef}
                  id="transaction-vendor"
                  type="text"
                  enterKeyHint="next"
                  autoComplete="off"
                  disabled={!vendorUnlocked}
                  // The field is named by the label above now, so the placeholder
                  // is free to say what a vendor IS rather than asking where the
                  // money went — which is what it used to do, badly: it read as a
                  // location, and it vanished on the first keystroke, leaving the
                  // field with nothing naming it at all.
                  placeholder="Store, restaurant, website…"
                  value={vendor}
                  onChange={e => { setVendor(e.target.value); setShowSuggestions(true); setHighlightedSuggestion(-1); }}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
                  onKeyDown={handleVendorKeyDown}
                  role="combobox"
                  aria-expanded={showSuggestions && suggestions.length > 0}
                  aria-autocomplete="list"
                  aria-controls="vendor-suggestions"
                  className="w-full bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 rounded-2xl py-3 px-6 text-base font-bold placeholder-slate-600 dark:placeholder-slate-400 outline-none focus:ring-2 focus:ring-emerald-500/20 text-slate-600 dark:text-slate-100 text-center shadow-sm"
                />
                {showSuggestions && suggestions.length > 0 && (
                  <div id="vendor-suggestions" role="listbox" className="absolute left-0 right-0 top-full mt-1 z-50 bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-xl overflow-hidden">
                    {suggestions.map((s, i) => {
                      const budget = budgets.find(b => b.id === s.budget_id);
                      const isHighlighted = i === highlightedSuggestion;
                      return (
                        <button
                          key={s.vendor}
                          type="button"
                          role="option"
                          aria-selected={isHighlighted}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => selectSuggestion(s)}
                          onMouseEnter={() => setHighlightedSuggestion(i)}
                          className={`w-full flex items-center px-4 py-3 transition-colors text-left ${isHighlighted ? 'bg-slate-50 dark:bg-slate-700/50' : 'hover:bg-slate-50 dark:hover:bg-slate-700/50'}`}
                        >
                          <div className="w-6 h-6 flex items-center justify-center text-emerald-600 dark:text-emerald-400 mr-3 shrink-0">
                            {budget ? getBudgetIcon(budget.name) : null}
                          </div>
                          <span className="text-sm font-bold text-slate-600 dark:text-slate-200 capitalize">{s.vendor}</span>
                          {budget && (
                            <span className="text-[10px] font-semibold text-slate-600 dark:text-slate-400 ml-auto tracking-wide">{budget.name}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                </div>
              </div>
            </div>

            {/* The ring goes around the WHOLE vault section — its heading as
                well as the grid — rather than around the grid alone.

                The two steps above it each have a filled, rounded control for
                the ring to hug, so it reads as an outline on a thing. The vaults
                have no such box: a ring drawn round the bare grid traced the
                tiles' bounding box and looked like an accident. Round the
                section it is an outline on the step being asked for, which is
                what it means.

                Tapping in here before the form is ready puts the cursor where it
                IS waiting and flashes that section, rather than doing nothing —
                a dimmed control that ignores a tap teaches the user the app is
                broken. */}
            <div
              onClick={vaultUnlocked ? undefined : refuse}
              className={`space-y-2.5 rounded-3xl ${attention('vault')} ${nudge('vault')}`}
            >
              <div className="flex items-center justify-between px-2">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 tracking-wide">
                  Target Vault
                </span>
                {!vaultUnlocked ? (
                  <span className="text-[10px] font-medium text-slate-600 dark:text-slate-400 tracking-wide">
                    {hasAmount ? 'Name the vendor first' : 'Enter the amount first'}
                  </span>
                ) : null}
              </div>

              {/* Four across, whatever the count.
                  //
                  // This was two hand-cut rows — the first three categories, then
                  // every one after that in a single row — with each tile sized
                  // `calc(25% - 5px)`. That only works for exactly seven
                  // categories, and only by accident: the second row came out
                  // edge-to-edge and the first floated inset, so the squares did
                  // not line up. Past seven the extra tiles were squeezed onto one
                  // line — the user with ten categories (the app ships ten, three
                  // of them off by default) got three big squares above a row of
                  // seven slivers pressed against the card's edges. Every tile now
                  // has the same quarter-width footprint and the rows wrap on their
                  // own; a short last row is centred rather than left-aligned, so
                  // any count sits evenly on the card. Four across (was three) so
                  // the form fits one phone screen with the split area showing; the
                  // names still fit at 11px. Past eight it goes five across, so
                  // nine or ten still take two rows and the form does not scroll. */}
              <div
                id="tutorial-budget-grid"
                data-tour="form-budget"
                className={`flex flex-wrap justify-center gap-1.5 transition-opacity dialog-transition ${
                  vaultUnlocked ? 'opacity-100' : LOCKED
                }`}
              >
                {vaults.map(b => {
                  const isSecond = splitActive && secondId === b.id;
                  const isSelected = selectedId === b.id || isSecond;

                  return (
                    <button
                      key={b.id}
                      type="button"
                      disabled={!vaultUnlocked}
                      onClick={() => toggleCategory(b.id)}
                      aria-pressed={isSelected}
                      data-vault-choice
                      className={`
                        relative flex items-center justify-center min-h-[3.25rem] px-1 py-2 rounded-2xl transition-all dialog-transition border ${tileWidth} active:scale-[0.97]
                        ${isSelected
                          ? 'border-emerald-500/50 bg-emerald-50/60 dark:bg-emerald-900/20 shadow-lg shadow-emerald-500/10'
                          : 'bg-white dark:bg-slate-900 border-slate-100 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                        }
                      `}
                    >
                      {isSplit && isSelected && (
                        <span
                          aria-hidden="true"
                          className="absolute top-2 right-2 h-2 w-2 rounded-full"
                          style={{ backgroundColor: getBudgetColor(b.name) }}
                        />
                      )}
                      <div className="flex flex-col items-center justify-center">
                        <div className={`flex items-center justify-center w-5 h-5 ${isSelected ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>
                          {getBudgetIcon(b.name)}
                        </div>
                        <span className={`text-[11px] font-bold tracking-tight mt-1.5 leading-none text-center ${isSelected ? 'text-emerald-700 dark:text-emerald-300' : ''}`}>
                          {b.name}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* The split area is always here, greyed, with its own Split
                  button sitting on it. It keeps the same height in every state,
                  so turning a split on or off never pushes the form around. */}
              <div className="relative rounded-3xl border border-slate-100 bg-slate-50/50 px-4 py-2.5 dark:border-slate-800/30 dark:bg-slate-800/20">
                {isSplit && splitPair && splitPair[0] && splitPair[1] && enteredAmount !== null ? (
                  <div className="animate-in fade-in dialog-motion">
                    <SplitSlider
                      total={enteredAmount}
                      first={{ name: splitPair[0].name, color: getBudgetColor(splitPair[0].name), icon: getBudgetIcon(splitPair[0].name) }}
                      second={{ name: splitPair[1].name, color: getBudgetColor(splitPair[1].name), icon: getBudgetIcon(splitPair[1].name) }}
                      value={splitFirst}
                      onChange={setSplitFirst}
                      disabled={isSaving}
                    />
                  </div>
                ) : (
                  <div aria-hidden="true" className="space-y-2.5 opacity-40 transition-opacity dialog-transition">
                    <div className="flex items-end justify-between gap-3 px-1">
                      {([selectedId && splitActive ? vaults.find(v => v.id === selectedId)?.name ?? 'First vault' : 'First vault', 'Second vault'] as const).map((name, i) => (
                        <div key={i} className={`flex min-w-0 flex-col ${i ? 'items-end' : 'items-start'}`}>
                          <span className="text-[11px] font-semibold tracking-wide text-slate-600 dark:text-slate-400">{name}</span>
                          <span className="text-xl font-black tracking-tighter text-slate-400 dark:text-slate-500">$—</span>
                        </div>
                      ))}
                    </div>
                    <div className="relative h-11">
                      <div className="absolute inset-y-1.5 inset-x-0 rounded-full bg-slate-200 shadow-inner dark:bg-slate-700" />
                      <div className="absolute top-1/2 left-1/2 h-9 w-9 -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-200 bg-white shadow-lg dark:border-slate-600 dark:bg-slate-100" />
                    </div>
                  </div>
                )}

                {/* The greyed area says how to split: pick a second vault.
                    Once there is a split, a small Cancel split sits between the two
                    amounts, centred in the space above the slider. */}
                {!isSplit ? (
                  <div className="absolute inset-0 flex items-center justify-center px-4">
                    <span role="status" className="rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-semibold tracking-wide text-slate-600 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      {isRefund ? 'Refunds can’t be split'
                        : recurrence !== Recurrence.ONE_TIME ? 'Recurring entries can’t be split'
                        : enteredAmount !== null && !splitAllowed ? 'Amounts of $1 or less can’t be split'
                        : selectedId ? 'Select a second vault to split' : 'Select two vaults to split'}
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSecondId(null)}
                    aria-label="Cancel split"
                    className="absolute left-1/2 top-[2.0625rem] -translate-x-1/2 -translate-y-1/2 min-h-7 px-3 text-[11px] font-semibold tracking-wide rounded-full border border-slate-200 bg-white text-slate-600 shadow-sm active:scale-[0.97] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  >
                    Cancel split
                  </button>
                )}
              </div>
            </div>

            {/* Date and recurrence are deliberately NOT gated, unlike everything
                above them. The three steps above are gated because the form
                cannot be saved without them and an empty one says nothing; these
                two already hold the right answer for almost every entry — today,
                and One-time — so there is nothing to insist on. Locking them
                would be the form being strict for its own sake. */}
            <div className="space-y-3">
              <div className="flex gap-2">
              {/* Styled date picker */}
              <button
                type="button"
                onClick={() => setShowCalendar(true)}
                aria-describedby={dateError ? 'transaction-date-error' : undefined}
                className="relative min-w-0 flex-1 min-h-12 flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-800 cursor-pointer active:scale-[0.98] transition-all dialog-transition"
              >
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 tracking-wide ml-1">Date</span>
                <div className="flex items-center space-x-2">
                  <span className="text-[11px] font-bold tracking-wide text-slate-600 dark:text-slate-100">{formattedDate}</span>
                  <svg className="w-4 h-4 text-slate-600 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                </div>
              </button>

              {!isProjectedEntry && (
                <ReceiptField
                  hasReceipt={receipt.hasReceipt}
                  url={receipt.url}
                  preparing={preparingReceipt}
                  readOnly={!ownsEntry}
                  onPick={(file) => void handleReceiptPhoto(file, canScan)}
                  onView={() => setShowReceipt(true)}
                />
              )}
              </div>
              {dateError && (
                <p id="transaction-date-error" role="alert" className="px-2 text-xs text-rose-600 dark:text-rose-400">{dateError}</p>
              )}
              {receiptError && (
                <p role="alert" className="px-2 text-xs text-rose-600 dark:text-rose-400">{receiptError}</p>
              )}
              {receiptNote && !receiptError && (
                <p role="status" className="px-2 text-xs text-slate-500 dark:text-slate-400">{receiptNote}</p>
              )}

              <div data-tour="form-recurrence" role="group" aria-label="Recurrence" className="space-y-3">
                <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl">
                  {Object.values(Recurrence).map(r => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRecurrence(r)}
                      aria-pressed={recurrence === r}
                      className={`flex-1 min-h-11 py-2.5 text-[11px] font-semibold rounded-xl transition-all dialog-transition tracking-wide ${recurrence === r ? 'bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-400 shadow-sm' : 'text-slate-600 dark:text-slate-400'}`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                {recurrenceError && (
                  <p role="alert" className="px-2 text-xs text-rose-600 dark:text-rose-400">{recurrenceError}</p>
                )}
              </div>
            </div>

          </div>

          <div className="shrink-0 space-y-2 pb-[env(safe-area-inset-bottom)]">
            {/* The wrapper is what makes a premature tap answerable at all: a
                disabled button raises no click event, so the impatient tap on
                Confirm — the likeliest one there is — would otherwise be the one
                place in the form that stays silent. */}
            <div onClick={isFormValid ? undefined : refuse}>
              <button
                type="submit"
                data-tour="form-save"
                disabled={!canSubmit}
                aria-busy={isSaving}
                className={`w-full min-h-12 py-3 rounded-2xl font-semibold text-sm shadow-xl active:scale-[0.97] transition-all dialog-transition tracking-wide ${canSubmit ? 'bg-emerald-700 text-white' : `bg-slate-100 dark:bg-slate-800 text-slate-400 opacity-50 cursor-not-allowed ${isFormValid ? '' : 'pointer-events-none'}`}`}
              >
                {isSaving ? 'Saving…' : initialTransaction ? 'Update Transaction' : 'Confirm Entry'}
              </button>
            </div>

            {/* Delete button only shown when editing an existing transaction */}
            {initialTransaction && onDelete && (
              <button
                type="button"
                onClick={onDelete}
                className="w-full min-h-11 py-3 bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-200 rounded-2xl font-semibold text-xs active:scale-[0.97] transition-all dialog-transition tracking-wide flex items-center justify-center space-x-2"
              >
                <svg
                  className="w-4 h-4"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2.5}
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                  />
                </svg>
                <span>Delete Transaction</span>
              </button>
            )}
          </div>
        </form>
      </div>

      {showReceipt && (
        <ReceiptViewer
          url={receipt.url}
          error={receipt.loadError}
          onClose={() => setShowReceipt(false)}
          onRemove={ownsEntry ? () => { receipt.remove(); setReceiptError(null); setReceiptNote(null); setShowReceipt(false); } : undefined}
        />
      )}

      {receiptMatches && (
        <ReceiptMatchSheet
          matches={receiptMatches.matches}
          budgets={budgets}
          attachingId={attachingId}
          error={attachError}
          onPick={(tx) => void handleAttachToExisting(tx)}
          onNew={() => { const { reading } = receiptMatches; setReceiptMatches(null); setAttachError(null); fillFromReceipt(reading); }}
          onClose={() => { setReceiptMatches(null); setAttachError(null); }}
        />
      )}

      {showCalendar && (
        <CalendarPicker
          value={date}
          onChange={setDate}
          onClose={() => setShowCalendar(false)}
        />
      )}
    </div>
  );
};

export default TransactionForm;
