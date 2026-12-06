// app/components/review/quickFileChoices.ts
//
// The one-tap category buttons on a Review row.
//
// When a shop has been filed under more than one real category, the capture
// pipeline refuses to guess and sends the purchase to Review — only the person
// knows what was in the cart. Choosing used to take three taps (the row's menu,
// "Change category", then the full list). The answers are already known, so
// the row offers them directly.
//
// Picking one files that purchase and nothing else. It does not rewrite the
// shop's rules: for a shop filed two ways, each answer is about one receipt,
// and writing it back as "the" rule would flip the shop to whichever category
// was picked last and start auto-filing it there.

import type { BudgetCategory } from '../../types';
import { selectableBudgets } from '../../lib/budgets/budgetVisibility';
import type { ExistingRule } from './CategoryPickerSheet';

/** At most two buttons, so the row stays readable at phone width. */
export const MAX_QUICK_FILE_CHOICES = 2;

function isOther(rule: ExistingRule, budgets: readonly BudgetCategory[]): boolean {
  const name = rule.categoryName || budgets.find((b) => b.id === rule.categoryId)?.name || '';
  return name.trim().toLowerCase() === 'other';
}

/** The distinct real categories a shop's rules point at, in rule order. */
export function realRuleCategoryIds(
  rules: readonly ExistingRule[] | undefined,
  budgets: readonly BudgetCategory[],
): string[] {
  const ids: string[] = [];
  for (const rule of rules || []) {
    if (!rule.categoryId || isOther(rule, budgets)) continue;
    if (!ids.includes(rule.categoryId)) ids.push(rule.categoryId);
  }
  return ids;
}

/**
 * Is this pick one of the answers a shop filed two ways already has?
 *
 * True means "file it, and leave the rules alone".
 */
export function isSettledChoiceForMixedShop(
  rules: readonly ExistingRule[] | undefined,
  budgets: readonly BudgetCategory[],
  budgetId: string,
): boolean {
  const ids = realRuleCategoryIds(rules, budgets);
  return ids.length >= 2 && ids.includes(budgetId);
}

/**
 * The categories to offer as buttons, or an empty list for no buttons.
 *
 * Only for a shop with at least two real answers. The category the pipeline
 * suggested (the one this shop is filed under most often) comes first. A
 * category the user has switched off is not offered.
 */
export function quickFileChoices(input: {
  rules: readonly ExistingRule[] | undefined;
  budgets: readonly BudgetCategory[];
  hiddenCategories?: readonly string[];
  currentBudgetId?: string | null;
}): BudgetCategory[] {
  const ids = realRuleCategoryIds(input.rules, input.budgets);
  if (ids.length < 2) return [];

  const visible = selectableBudgets(input.budgets, input.hiddenCategories ?? []);
  const offered = ids
    .map((id) => visible.find((b) => b.id === id))
    .filter((b): b is BudgetCategory => !!b);

  const current = input.currentBudgetId
    ? offered.findIndex((b) => b.id === input.currentBudgetId)
    : -1;
  if (current > 0) offered.unshift(...offered.splice(current, 1));

  return offered.length >= 2 ? offered.slice(0, MAX_QUICK_FILE_CHOICES) : [];
}
