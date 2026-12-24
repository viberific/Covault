// app/lib/transactions/csvExport.ts
//
// The spreadsheet Covault hands out, in a form the import screen reads back.
//
// A split purchase is one row carrying its second category and that category's
// share. The dashboard draws it as two, and exporting what the dashboard draws
// turned a $67.50 charge into $40.00 and $27.50, which no bank statement has
// and a later import took for two new purchases. Refunds are listed as the
// negative rows they are, or the file adds up to more than was spent.

import type { BudgetCategory, Transaction } from '../../types';
import { parseLocalDate } from '../time/dateUtils';
import { collapseSplits } from './splitPurchase';

const HEADERS = [
  'Date', 'Vendor', 'Amount', 'Category', 'Recurrence', 'Label', 'Split Category', 'Split Amount',
];

/** The purchases from `start` to `end`, both YYYY-MM-DD and included, oldest first. */
export function transactionsToExport(
  transactions: Transaction[],
  start: string,
  end: string,
): Transaction[] {
  return collapseSplits(transactions)
    .filter((tx) => {
      const day = tx.date.slice(0, 10);
      return day >= start && day <= end && !tx.is_projected;
    })
    .sort((a, b) => parseLocalDate(a.date).getTime() - parseLocalDate(b.date).getTime());
}

function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The rows as a CSV file, with the mark that tells Excel it is UTF-8. */
export function transactionsToCsv(transactions: Transaction[], budgets: BudgetCategory[]): string {
  const names = new Map(budgets.map((budget) => [budget.id, budget.name]));
  const nameOf = (id: string | null | undefined) => (id ? names.get(id) || id : '');

  const rows = transactions.map((tx) => [
    // YYYY-MM-DD, not the phone's own date format. A locale date is
    // ambiguous the moment the file leaves the phone — 03/04/2026 is March
    // in one country and April in the next.
    tx.date.slice(0, 10),
    tx.vendor,
    tx.amount.toFixed(2),
    nameOf(tx.budget_id),
    tx.recurrence || 'One-time',
    tx.label || '',
    nameOf(tx.split?.budget_id),
    tx.split ? tx.split.amount.toFixed(2) : '',
  ]);
  return `\uFEFF${[HEADERS, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')}`;
}
