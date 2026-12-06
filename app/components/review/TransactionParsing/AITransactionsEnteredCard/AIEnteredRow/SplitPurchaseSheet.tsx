// app/components/review/SplitPurchaseSheet.tsx
//
// Split one captured purchase between two categories, from Review.
//
// Pick two categories, drag the fill, file. For a shop already filed two ways
// both answers arrive picked, so the common case is a drag and a tap. A third
// tap replaces the second pick rather than being refused: two is the limit,
// and saying no to a tap teaches nothing. Filing a split teaches no rule — it
// is about one cart, not about the shop. See
// App/Lib/Transactions/splitPurchase.ts.

import React, { useId, useRef, useState } from 'react';
import type { BudgetCategory } from '../../../../../types';
import { getBudgetIcon } from '../../../../common/getBudgetIcon';
import { getBudgetColor } from '../../../../../lib/budgets/budgetColors';
import { selectableBudgets } from '../../../../../lib/budgets/budgetVisibility';
import { evenFirstShare } from '../../../../../lib/transactions/splitPurchase';
import { formatCurrency } from '../../../../../lib/money/formatCurrency';
import { useDialogInteraction } from '../../../../../hooks/useDialogInteraction';
import { useDialogExit } from '../../../../../hooks/useDialogExit';
import Portal from '../../../../common/Portal';
import SplitSlider from '../../../../common/SplitSlider';

interface SplitPurchaseSheetProps {
  vendor: string;
  /** The full charge. */
  total: number;
  budgets: BudgetCategory[];
  hiddenCategories?: string[];
  /** Categories to start with picked, at most two, in order. */
  initialIds?: readonly string[];
  onSplit: (budgetIds: [string, string], firstDollars: number) => void;
  onClose: () => void;
}

const NONE: readonly string[] = [];

const SplitPurchaseSheet: React.FC<SplitPurchaseSheetProps> = ({
  vendor,
  total,
  budgets,
  hiddenCategories = [],
  initialIds = NONE,
  onSplit,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const { isClosing, close } = useDialogExit();
  const dismiss = () => close(onClose);
  const handleKeyDown = useDialogInteraction(dialogRef, dismiss, { disabled: isClosing });

  const choices = selectableBudgets(budgets, hiddenCategories);
  const [picked, setPicked] = useState<string[]>(() =>
    initialIds.filter((pid) => choices.some((b) => b.id === pid)).slice(0, 2),
  );
  const [firstDollars, setFirstDollars] = useState(() => evenFirstShare(total) ?? 0);

  const toggle = (budgetId: string) => {
    setPicked((prev) => {
      if (prev.includes(budgetId)) return prev.filter((p) => p !== budgetId);
      if (prev.length < 2) return [...prev, budgetId];
      return [prev[0], budgetId];
    });
  };

  const [firstBudget, secondBudget] = picked.map((pid) => choices.find((b) => b.id === pid));
  const ready = !!(firstBudget && secondBudget);

  return (
    <Portal>
    <div
      ref={dialogRef}
      className={`fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-4 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] sm:pb-4 bg-slate-900/40 dark:bg-slate-950/60 backdrop-blur-sm ${isClosing ? 'dialog-exiting dialog-exit-backdrop' : 'animate-in fade-in dialog-motion'}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-message`}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className={`w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto no-scrollbar bg-white dark:bg-slate-900 rounded-[2rem] p-5 shadow-2xl border border-slate-100 dark:border-slate-800/60 ring-1 ring-inset ring-white/10 dark:ring-white/[0.04] ${isClosing ? 'dialog-exiting dialog-exit-sheet' : 'animate-in slide-in-from-bottom-4 sm:zoom-in-95 dialog-motion'}`}>
        <h3 id={`${id}-title`} className="text-base font-bold text-slate-600 dark:text-slate-100 tracking-tight">
          Split {formatCurrency(total)}
        </h3>
        <p id={`${id}-message`} className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1 mb-4 leading-snug">
          Pick two categories for{' '}
          <span className="font-bold text-slate-600 dark:text-slate-300">{vendor}</span>, then drag
          to divide it. Roughly right is fine.
        </p>

        <div role="group" aria-label="Categories to split between" className="grid grid-cols-2 gap-2">
          {choices.map((b) => {
            const order = picked.indexOf(b.id);
            const isPicked = order !== -1;
            const color = getBudgetColor(b.name);
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => toggle(b.id)}
                aria-pressed={isPicked}
                className={`relative min-h-[52px] flex items-center gap-2.5 px-3 py-3 rounded-2xl border active:scale-[0.97] transition-all dialog-transition text-left ${
                  isPicked
                    ? 'shadow-sm'
                    : 'bg-white dark:bg-slate-900 border-slate-100 dark:border-slate-800'
                }`}
                style={isPicked ? { backgroundColor: `${color}26`, borderColor: `${color}66` } : undefined}
              >
                <span className="w-5 h-5 shrink-0 flex items-center justify-center" style={{ color }} aria-hidden="true">
                  {getBudgetIcon(b.name)}
                </span>
                <span className="text-[12px] font-bold text-slate-600 dark:text-slate-200 truncate">{b.name}</span>
              </button>
            );
          })}
        </div>

        {ready && firstBudget && secondBudget ? (
          <div className="mt-4 animate-in fade-in dialog-motion rounded-3xl border border-slate-100 bg-slate-50/50 p-4 dark:border-slate-800/30 dark:bg-slate-800/20">
            <SplitSlider
              total={total}
              first={{ name: firstBudget.name, color: getBudgetColor(firstBudget.name), icon: getBudgetIcon(firstBudget.name) }}
              second={{ name: secondBudget.name, color: getBudgetColor(secondBudget.name), icon: getBudgetIcon(secondBudget.name) }}
              value={firstDollars}
              onChange={setFirstDollars}
            />
          </div>
        ) : (
          <p className="mt-4 text-center text-[11px] font-medium text-slate-500 dark:text-slate-400" aria-live="polite">
            {picked.length === 0 ? 'Pick two categories' : 'Pick one more'}
          </p>
        )}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={dismiss}
            className="flex-1 min-h-[48px] py-3 text-xs font-bold rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors active:scale-[0.98]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={() => {
              if (!firstBudget || !secondBudget) return;
              close(() => {
                onClose();
                onSplit([firstBudget.id, secondBudget.id], firstDollars);
              });
            }}
            className={`flex-1 min-h-[48px] py-3 text-xs font-bold rounded-2xl transition-all active:scale-[0.98] ${
              ready ? 'bg-emerald-700 text-white shadow-sm' : 'bg-slate-100 dark:bg-slate-800 text-slate-400 opacity-50 cursor-not-allowed'
            }`}
          >
            File split
          </button>
        </div>
      </div>
    </div>
    </Portal>
  );
};

export default SplitPurchaseSheet;
