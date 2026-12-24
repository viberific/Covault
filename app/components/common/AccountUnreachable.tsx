// app/components/common/AccountUnreachable.tsx
import type React from 'react';
import PageShell from './PageShell';

interface AccountUnreachableProps {
  isRetrying: boolean;
  onRetry: () => void;
  onSignOut: () => void;
}

/**
 * Shown when the account could not be read and this phone holds no copy of it.
 * The loading skeleton used to stay up instead, with no way on from it.
 */
const AccountUnreachable: React.FC<AccountUnreachableProps> = ({ isRetrying, onRetry, onSignOut }) => (
  <PageShell>
    <div className="relative z-10 flex-1 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-[2rem] p-8 space-y-6 shadow-2xl border ring-1 ring-inset ring-white/10 dark:ring-white/[0.04] border-slate-100 dark:border-slate-800/60">
        <div role="alert" className="space-y-2 text-center">
          <h1 className="text-2xl font-bold text-slate-700 dark:text-slate-100 tracking-tight">Couldn’t load your account</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Covault couldn’t reach your budgets and purchases. Check your connection, then try again.
          </p>
        </div>
        <div className="space-y-3">
          <button
            type="button"
            onClick={onRetry}
            disabled={isRetrying}
            className="w-full py-4 bg-emerald-500 hover:bg-emerald-600 text-white rounded-2xl text-sm font-semibold tracking-wide shadow-lg shadow-emerald-500/30 active:scale-[0.97] transition-all duration-200 disabled:opacity-60"
          >
            {isRetrying ? 'Trying…' : 'Try again'}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="w-full py-3 text-slate-500 dark:text-slate-400 text-[11px] font-medium tracking-wide hover:text-slate-600 dark:hover:text-slate-300 transition-colors"
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  </PageShell>
);

export default AccountUnreachable;
