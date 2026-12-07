import { describe, expect, it } from 'vitest';
import { isSettledChoiceForMixedShop, quickFileChoices, quickFileChoicesByShop } from '../quickFileChoices';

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

describe('quickFileChoicesByShop, the buttons on a capture notification', () => {
  const stored = (properName: string, category: string) => ({
    proper_name: properName,
    category_id: `budget:${category.toLowerCase()}`,
    category_name: category,
  });

  it('offers a shop filed two ways its two categories, the usual one first', () => {
    const rules = [
      stored('Superstore', 'Household'),
      stored('Superstore', 'Groceries'),
      stored('SUPERSTORE', 'Groceries'),
    ];

    expect(quickFileChoicesByShop(rules, budgets)).toEqual(new Map([['superstore', ['Groceries', 'Household']]]));
  });

  it('offers nothing for a shop filed one way, or only one way besides Other', () => {
    const rules = [
      stored('Wendys', 'Leisure'),
      stored('Wendys', 'Leisure'),
      stored('Costco', 'Groceries'),
      stored('Costco', 'Other'),
    ];

    expect(quickFileChoicesByShop(rules, budgets).size).toBe(0);
  });

  it('leaves out a category that is switched off', () => {
    const rules = [stored('Superstore', 'Groceries'), stored('Superstore', 'Household')];

    expect(quickFileChoicesByShop(rules, budgets, ['h']).size).toBe(0);
  });
});
