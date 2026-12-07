import type React from 'react';
import { useRef } from 'react';
import Portal from '../../common/Portal';
import CloseButton from '../../common/CloseButton';
import { getBudgetIcon } from '../../common/getBudgetIcon';
import { getBudgetColor } from '../../../lib/budgets/budgetColors';
import { parseLocalDate } from '../../../lib/time/dateUtils';
import { useDialogInteraction } from '../../../hooks/useDialogInteraction';
import { useDialogExit } from '../../../hooks/useDialogExit';
import type { BudgetCategory, Transaction } from '../../../types';

interface ReceiptMatchSheetProps {
  /** Up to two purchases the receipt most likely belongs to, best first. */
  matches: readonly Transaction[];
  budgets: readonly BudgetCategory[];
  /** The purchase being attached to, while its upload runs. */
  attachingId: string | null;
  error: string | null;
  onPick: (tx: Transaction) => void;
  /** The receipt is for a purchase not on the list: start a new entry with it. */
  onNew: () => void;
  onClose: () => void;
}

const DAY_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/**
 * "Is this receipt for one of these?" — shown after a receipt is photographed
 * from Manual Entry, when a recent purchase looks like it. At most two, each
 * one tap; anything else is a new entry.
 */
const ReceiptMatchSheet: React.FC<ReceiptMatchSheetProps> = ({
  matches,
  budgets,
  attachingId,
  error,
  onPick,
  onNew,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const { isClosing, close } = useDialogExit();
  const busy = attachingId !== null;
  const dismiss = () => {
    if (!busy) close(onClose);
  };
  const handleKeyDown = useDialogInteraction(dialogRef, dismiss, { disabled: isClosing });

  return (
    <Portal>
      <div className={`fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-2 sm:p-6 bg-slate-900/60 backdrop-blur-md ${isClosing ? 'dialog-exiting dialog-exit-backdrop' : 'animate-in fade-in dialog-motion'}`}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="receipt-match-title"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          className={`w-full max-w-sm flex flex-col gap-4 bg-white dark:bg-slate-900 rounded-[2rem] p-5 shadow-2xl border ring-1 ring-inset ring-white/10 dark:ring-white/[0.04] border-slate-100 dark:border-slate-800/60 pb-[calc(1.25rem+env(safe-area-inset-bottom))] ${isClosing ? 'dialog-exiting dialog-exit-surface' : 'animate-in zoom-in-95 dialog-motion'}`}
        >
          <div className="flex items-center justify-between">
            <h2 id="receipt-match-title" className="text-lg font-bold text-slate-600 dark:text-slate-100 tracking-tight">
              Which purchase is this?
            </h2>
            <CloseButton onClick={dismiss} />
          </div>

          <div className="space-y-2">
            {matches.map((tx) => {
              const budgetName = budgets.find((b) => b.id === tx.budget_id)?.name ?? 'Other';
              const isAttaching = attachingId === tx.id;
              return (
                <button
                  key={tx.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onPick(tx)}
                  aria-busy={isAttaching}
                  className={`w-full min-h-14 flex items-center gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 text-left active:scale-[0.98] transition-all dialog-transition ${busy && !isAttaching ? 'opacity-50' : ''}`}
                >
                  <span
                    className="shrink-0 w-9 h-9 rounded-xl flex items-center justify-center text-white"
                    style={{ backgroundColor: getBudgetColor(budgetName) }}
                    aria-hidden="true"
                  >
                    {getBudgetIcon(budgetName)}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-bold text-slate-600 dark:text-slate-100 tracking-tight">{tx.vendor}</span>
                    <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                      {isAttaching ? 'Attaching…' : `${DAY_FMT.format(parseLocalDate(String(tx.date).slice(0, 10)))} · ${budgetName}`}
                    </span>
                  </span>
                  <span className="shrink-0 text-base font-black tracking-tighter text-slate-500 dark:text-slate-50">
                    ${Math.abs(tx.amount).toFixed(2)}
                  </span>
                </button>
              );
            })}
          </div>

          {error && (
            <p role="alert" className="px-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => close(onNew)}
            className="w-full min-h-11 py-3 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-200 rounded-2xl font-semibold text-xs active:scale-[0.97] transition-all dialog-transition tracking-wide disabled:opacity-50"
          >
            It’s a new purchase
          </button>
        </div>
      </div>
    </Portal>
  );
};

export default ReceiptMatchSheet;
