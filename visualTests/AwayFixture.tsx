import { useState } from 'react';
import TourDemoScreen from '../app/components/tour/TourDemoScreen';
import { AutoFiledWhileAwayModal } from '../app/components/Dashboard';
import type { BudgetCategory, Transaction } from '../app/types';

const BUDGETS: BudgetCategory[] = [
  { id: 'budget:groceries', name: 'Groceries', totalLimit: 500 },
  { id: 'budget:leisure', name: 'Leisure', totalLimit: 500 },
  { id: 'budget:transport', name: 'Transport', totalLimit: 500 },
];

function row(id: string, vendor: string, amount: number, budgetId: string): Transaction {
  return {
    id,
    user_id: 'example',
    vendor,
    amount,
    date: '2026-12-13',
    budget_id: budgetId,
    label: 'Automatic',
    is_projected: false,
    auto_filed: true,
    created_at: '2026-12-13T15:30:00Z',
  };
}

const ROWS: Transaction[] = [
  row('a', 'Safeway', 36.52, 'budget:groceries'),
  row('b', "McDonald's", 6.5, 'budget:leisure'),
  row('c', 'Shell', 58.1, 'budget:transport'),
];

/** The dashboard with "Auto filed while you were gone" over it. Shows again on a tap. */
export default function AwayFixture() {
  const [round, setRound] = useState(0);
  const [open, setOpen] = useState(true);
  return (
    <div onClick={() => { if (!open) { setRound((r) => r + 1); setOpen(true); } }} style={{ position: 'absolute', inset: 0 }}>
      <TourDemoScreen stage="home" fixture="populated" />
      {open && (
        <AutoFiledWhileAwayModal key={round} rows={ROWS} budgets={BUDGETS} onDismiss={() => setOpen(false)} />
      )}
    </div>
  );
}
