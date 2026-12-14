import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import Portal from '../common/Portal';
import { getBudgetIcon } from '../common/getBudgetIcon';
import { useDialogExit } from '../../hooks/useDialogExit';
import { getBudgetColor } from '../../lib/budgets/budgetColors';
import { formatCurrency } from '../../lib/money/formatCurrency';
import type { BudgetCategory, Transaction } from '../../types';

/** Rows drawn before the rest become "and N more". */
const MAX_ROWS = 4;
/** Each row lands this long after the one above it. */
const ROW_STAGGER_MS = 70;
/**
 * How long the card stays before fading by itself, once the last row has
 * landed. Long enough to read four short lines; a tap ends it sooner.
 */
const HOLD_MS = 3400;
/** Under reduced motion nothing moves in, so there is more time to read. */
const REDUCED_MOTION_HOLD_MS = 6000;

interface AutoFiledWhileAwayModalProps {
  rows: readonly Transaction[];
  budgets: readonly BudgetCategory[];
  onDismiss: () => void;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * "Auto filed while you were gone": what filed itself while the app was
 * closed, said once on coming back, and gone by itself.
 *
 * Built on the same surface and type scale as NoticeModal so it reads as part
 * of the same app. What is its own is the entrance — the green disc pops, its
 * tick draws itself, a few dots in the purchases' own category colours burst
 * out of it, and the rows settle in one after another — all on the app's
 * 320ms clock, transform and opacity only. Tapping anywhere puts it away
 * early; there is nothing in it to decide.
 */
const AutoFiledWhileAwayModal: React.FC<AutoFiledWhileAwayModalProps> = ({
  rows,
  budgets,
  onDismiss,
}) => {
  const id = useId();
  const { isClosing, close } = useDialogExit();
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  const shown = rows.slice(0, MAX_ROWS);
  const more = rows.length - shown.length;
  const total = rows.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);

  const budgetName = (tx: Transaction) =>
    budgets.find((b) => b.id === tx.budget_id)?.name ?? 'Other';
  const colours = [...new Set(shown.map((tx) => getBudgetColor(budgetName(tx))))];
  // Six dots, cycling through the purchases' own colours.
  const sparks = Array.from({ length: 6 }, (_, i) => colours[i % colours.length] ?? '#10b981');

  // Fades by itself. Restarted when a late purchase joins, so the newest row
  // gets its full time on screen.
  useEffect(() => {
    const hold = prefersReducedMotion()
      ? REDUCED_MOTION_HOLD_MS
      : HOLD_MS + (Math.min(rows.length, MAX_ROWS) * ROW_STAGGER_MS);
    const timer = setTimeout(() => close(() => dismissRef.current()), hold);
    return () => clearTimeout(timer);
  }, [rows.length, close]);

  const dismiss = () => close(() => dismissRef.current());

  return (
    <Portal>
      <div
        className={`fixed inset-0 z-[120] flex items-center justify-center p-6 bg-slate-900/50 ${isClosing ? 'dialog-exiting dialog-exit-backdrop' : 'animate-in fade-in dialog-motion'}`}
        onClick={dismiss}
      >
        <div
          role="status"
          aria-live="polite"
          aria-labelledby={`${id}-title`}
          className={`w-full max-w-[320px] bg-white dark:bg-slate-900 rounded-[2.5rem] p-7 space-y-6 shadow-2xl border ring-1 ring-inset ring-white/10 dark:ring-white/[0.04] border-slate-100 dark:border-slate-800/60 text-center ${isClosing ? 'dialog-exiting dialog-exit-surface' : 'animate-in zoom-in-95 dialog-motion'}`}
        >
          <div className="flex flex-col items-center space-y-4">
            <div className="relative w-16 h-16">
              {sparks.map((colour, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className="away-spark absolute left-1/2 top-1/2 w-2 h-2 -ml-1 -mt-1 rounded-full"
                  style={{
                    backgroundColor: colour,
                    ['--spark-angle' as string]: `${i * 60 - 90}deg`,
                  }}
                />
              ))}
              <div className="away-disc relative w-16 h-16 rounded-2xl flex items-center justify-center bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400">
                <svg className="w-8 h-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline className="away-tick" points="20 6 9 17 4 12" pathLength={1} />
                </svg>
              </div>
            </div>
            <div className="space-y-1.5">
              <h3 id={`${id}-title`} className="text-xl font-bold text-slate-600 dark:text-slate-100 tracking-tight">
                Auto filed while you were gone
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 font-medium leading-relaxed">
                {rows.length === 1 ? '1 purchase' : `${rows.length} purchases`}
                {' · '}
                {formatCurrency(total)}
                {' — already in your budgets.'}
              </p>
            </div>
          </div>

          <ul className="space-y-2 text-left">
            {shown.map((tx, i) => {
              const name = budgetName(tx);
              const colour = getBudgetColor(name);
              return (
                <li
                  key={tx.id}
                  className="away-row flex items-center gap-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 px-3 py-2.5"
                  style={{ animationDelay: `${180 + i * ROW_STAGGER_MS}ms` }}
                >
                  <span
                    className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                    style={{ backgroundColor: `${colour}1f`, color: colour }}
                    aria-hidden="true"
                  >
                    {getBudgetIcon(name)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-bold text-slate-600 dark:text-slate-100 tracking-tight truncate">
                      {tx.vendor}
                    </span>
                    <span className="block text-[11px] font-bold text-slate-400 dark:text-slate-500">
                      {name}
                    </span>
                  </span>
                  <span className="text-[15px] font-black tracking-tighter text-slate-500 dark:text-slate-50 shrink-0">
                    {formatCurrency(Math.abs(tx.amount))}
                  </span>
                </li>
              );
            })}
          </ul>

          {more > 0 && (
            <p
              className="away-row -mt-3 text-[11px] font-bold text-slate-400 dark:text-slate-500 tracking-wide"
              style={{ animationDelay: `${180 + shown.length * ROW_STAGGER_MS}ms` }}
            >
              and {more} more in Review → Filed automatically
            </p>
          )}
        </div>
      </div>
    </Portal>
  );
};

export default AutoFiledWhileAwayModal;
