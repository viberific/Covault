import { describe, expect, it } from 'vitest';
import { isSettledChoiceForMixedShop, quickFileChoices } from '../quickFileChoices';

const budgets = [
  { id: 'g', name: 'Groceries', totalLimit: 500 },
  { id: 'h', name: 'Household', totalLimit: 200 },
  { id: 'l', name: 'Leisure', totalLimit: 300 },
  { id: 'o', name: 'Other', totalLimit: 100 },
];
const rule = (categoryId: string, categoryName: string) => ({ properName: 'Superstore', categoryId, categoryName });

describe('quickFileChoices', () => {
  it('puts the suggested category first', () => {
    const rules = [rule('g', 'Groceries'), rule('h', 'Household')];
    expect(quickFileChoices({ rules, budgets, currentBudgetId: 'h' }).map((b) => b.name))
      .toEqual(['Household', 'Groceries']);
  });

  it('offers at most two', () => {
    const rules = [rule('g', 'Groceries'), rule('h', 'Household'), rule('l', 'Leisure')];
    expect(quickFileChoices({ rules, budgets, currentBudgetId: 'l' }).map((b) => b.name))
      .toEqual(['Leisure', 'Groceries']);
  });

  it('offers nothing for a shop with a single real answer', () => {
    expect(quickFileChoices({ rules: [rule('g', 'Groceries'), rule('o', 'Other')], budgets })).toEqual([]);
    expect(quickFileChoices({ rules: undefined, budgets })).toEqual([]);
  });
});

describe('isSettledChoiceForMixedShop', () => {
  it('is true only for one of a mixed shop’s own answers', () => {
    const mixed = [rule('g', 'Groceries'), rule('h', 'Household')];
    expect(isSettledChoiceForMixedShop(mixed, budgets, 'h')).toBe(true);
    expect(isSettledChoiceForMixedShop(mixed, budgets, 'l')).toBe(false);
    expect(isSettledChoiceForMixedShop([rule('g', 'Groceries')], budgets, 'g')).toBe(false);
  });
});
