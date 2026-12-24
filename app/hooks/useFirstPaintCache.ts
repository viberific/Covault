// app/hooks/useFirstPaintCache.ts
import { useEffect } from 'react';
import { writeFirstPaintCache } from '../lib/cache/firstPaintCache';
import { captureAccountDataScope, isCurrentAccountDataScope, type AccountDataScopeRef } from '../lib/auth/accountScope';
import type { AppState } from '../types';

/**
 * Wait for the state to settle before writing. Serialising the transaction
 * list is a synchronous main-thread cost, and a load or a capture changes
 * several pieces of state in quick succession — without this the snapshot
 * would be written four or five times for one arrival, each time throwing the
 * previous one away.
 */
const WRITE_DELAY_MS = 800;

/**
 * Keep the first-paint snapshot up to date with whatever the app is showing.
 *
 * Written from live state rather than from the loader, so it also captures the
 * things that arrive after the load: a purchase captured while the app is
 * open, a row the user just filed, a budget limit they just changed. The next
 * launch then draws what they last saw, not what the last full reload saw.
 */
export function useFirstPaintCache(state: AppState, accountScopeRef: AccountDataScopeRef): void {
  const userId = state.user?.id;
  const scope = userId ? captureAccountDataScope(accountScopeRef, userId) : null;
  const monthlyIncome = state.user?.monthlyIncome ?? 0;
  const { transactions, budgets } = state;
  const { is_tester, subscription_status, trial_ends_at } = state.user ?? {};
  const hiddenCategories = state.settings.hiddenCategories;

  useEffect(() => {
    // Nothing worth keeping until both halves are real. An empty list here is
    // the pre-load state, and caching it would blank the next launch's first
    // paint — the one thing this exists to prevent.
    if (!userId || !scope || transactions.length === 0 || budgets.length === 0) return;

    const timer = setTimeout(() => {
      // The callback may outlive the account that scheduled it. In particular,
      // A → B → A must not let the first A timer write into the later session.
      if (!isCurrentAccountDataScope(accountScopeRef, scope)) return;
      writeFirstPaintCache({
        userId,
        savedAt: Date.now(),
        transactions,
        budgets,
        hiddenCategories: hiddenCategories ?? [],
        monthlyIncome,
        access: { is_tester, subscription_status, trial_ends_at },
      });
    }, WRITE_DELAY_MS);

    return () => clearTimeout(timer);
  }, [userId, scope, accountScopeRef, transactions, budgets, hiddenCategories, monthlyIncome, is_tester, subscription_status, trial_ends_at]);
}
