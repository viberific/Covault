import { useMemo } from 'react';
import { Transaction, BudgetCategory } from '../../types';
import { SYSTEM_CATEGORIES } from '../../constants';
import { expandSplits } from '../../lib/transactions/splitPurchase';

// SYSTEM_CATEGORIES is a module constant, so this lookup never changes.
// Building it per call meant re-lowercasing all 7 entries on every
// transactions/budgets change.
const systemCategoryIdToName = new Map<string, string>(
  SYSTEM_CATEGORIES.map(category => [String(category.id).toLowerCase(), category.name.trim().toLowerCase()]),
);

export function normalizeTransactions(
  transactions: Transaction[],
  budgets: BudgetCategory[]
): Transaction[] {
  const categoryToBudget = new Map<string, string>();
  const budgetIds = new Set<string>();
  const budgetNameToId = new Map<string, string>();
  const otherBudgetId =
    budgets.find((b: any) => String(b?.name || '').toLowerCase() === 'other')?.id || null;

  budgets.forEach((b: any) => {
    if (b?.id) {
      const normalizedId = String(b.id);
      budgetIds.add(normalizedId);
      if (typeof b?.name === 'string' && b.name.trim()) {
        budgetNameToId.set(b.name.trim().toLowerCase(), normalizedId);
      }
    }

    const catId =
      b.category_id ??
      b.categoryId ??
      b.category?.id ??
      b.category ??
      null;

    if (catId && b.id) {
      categoryToBudget.set(String(catId), String(b.id));
    }
  });

  const normalizeOne = (tx: any): Transaction => {
    const rawCategoryId =
      tx.category_id ??
      tx.categoryId ??
      tx.category?.id ??
      tx.category ??
      null;

    const mappedBudgetId =
      rawCategoryId != null
        ? categoryToBudget.get(String(rawCategoryId))
        : null;

    const mappedBudgetIdFromSystemCategory =
      rawCategoryId != null
        ? budgetNameToId.get(
            systemCategoryIdToName.get(String(rawCategoryId).toLowerCase()) || '',
          )
        : null;

    const amount =
      typeof tx.amount === 'number'
        ? tx.amount
        : Number(tx.amount ?? 0);

    const date =
      typeof tx.date === 'string'
        ? tx.date.slice(0, 10)
        : '';

    const rawBudgetIdValue = tx.budget_id ?? null;
    const rawBudgetNameValue = tx.Budget ?? tx.budget ?? null;

    const normalizedBudgetIdValue =
      typeof rawBudgetIdValue === 'string'
        ? rawBudgetIdValue.trim().toLowerCase()
        : null;

    const normalizedBudgetNameValue =
      typeof rawBudgetNameValue === 'string'
        ? rawBudgetNameValue.trim().toLowerCase()
        : null;

    const budgetIdFromBudgetColumn =
      normalizedBudgetNameValue
        ? budgetNameToId.get(normalizedBudgetNameValue)
        : null;

    const budgetIdFromBudgetIdName =
      normalizedBudgetIdValue
        ? budgetNameToId.get(normalizedBudgetIdValue)
        : null;

    const systemCategoryNameFromId =
      normalizedBudgetIdValue
        ? systemCategoryIdToName.get(normalizedBudgetIdValue)
        : null;

    const budgetIdFromSystemCategoryId =
      systemCategoryNameFromId
        ? budgetNameToId.get(systemCategoryNameFromId)
        : null;

    const budgetIdFromPrefixedBudgetId =
      normalizedBudgetIdValue && normalizedBudgetIdValue.startsWith('budget:')
        ? budgetNameToId.get(normalizedBudgetIdValue.slice('budget:'.length).replace(/-/g, ' '))
        : null;

    const rawBudgetId =
      rawBudgetIdValue != null && budgetIds.has(String(rawBudgetIdValue))
        ? String(rawBudgetIdValue)
        : null;

    const initialBudgetId =
      budgetIdFromBudgetColumn ??
      budgetIdFromBudgetIdName ??
      mappedBudgetIdFromSystemCategory ??
      budgetIdFromSystemCategoryId ??
      budgetIdFromPrefixedBudgetId ??
      mappedBudgetId ??
      rawBudgetId ??
      null;

    const hasValidBudgetId = initialBudgetId != null && budgetIds.has(String(initialBudgetId));

    return {
      ...tx,
      amount: Number.isFinite(amount)
        ? amount
        : 0,
      date,
      userName:
        tx.userName ??
        tx.user_name ??
        '',
      budget_id: hasValidBudgetId
        ? String(initialBudgetId)
        : otherBudgetId,
    };
  };

  // A split purchase is one row and is drawn as two parts, each an ordinary
  // transaction in its own category, so every total below this point counts
  // each share where it was filed. The second category is resolved the same
  // way as the first. See App/Lib/Transactions/splitPurchase.ts.
  return expandSplits(
    transactions.map((tx: any) => {
      const normalized = normalizeOne(tx);
      if (!tx.split) return normalized;
      const splitBudgetId = normalizeOne({ ...tx, budget_id: tx.split.budget_id, split: undefined }).budget_id;
      return splitBudgetId
        ? { ...normalized, split: { ...tx.split, budget_id: splitBudgetId } }
        : normalized;
    }),
  );
}


export default function useNormalizedTransactions(
  transactions: Transaction[],
  budgets: BudgetCategory[]
): Transaction[] {
  return useMemo(() => normalizeTransactions(transactions, budgets), [transactions, budgets]);
}
