// @vitest-environment happy-dom
/**
 * A shop filed two ways offers both answers on the Review row, one tap each.
 *
 * Picking one files that purchase and leaves the shop's rules alone. Writing
 * the pick back as the rule would flip the shop to whatever was chosen last,
 * and its next purchase would auto-file there without being shown.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/renderWithProviders';

const restFetch = vi.fn();
vi.mock('../../../lib/api/apiHelpers', () => ({
  restFetch: (...args: unknown[]) => restFetch(...args),
  REST_BASE: 'https://example.test/rest/v1',
  getAuthHeaders: async () => ({}),
}));

import TransactionParsing from '../TransactionParsing/TransactionParsing';
import type { BudgetCategory, Transaction } from '../../../types';
import type { VendorOverride } from '../../../lib/vendors/useVendorOverrides';

const budgets: BudgetCategory[] = [
  { id: 'budget:groceries', name: 'Groceries', totalLimit: 500 },
  { id: 'budget:household', name: 'Household', totalLimit: 200 },
  { id: 'budget:leisure', name: 'Leisure', totalLimit: 300 },
  { id: 'budget:other', name: 'Other', totalLimit: 100 },
];

const waiting: Transaction = {
  id: 'tx-1',
  user_id: 'person-1',
  vendor: 'Superstore',
  amount: 84.2,
  date: '2026-12-05',
  created_at: '2026-12-05T12:00:00Z',
  budget_id: 'budget:groceries',
  label: 'Automatic',
  is_projected: false,
  confidence: 0.95,
};

const rule = (id: string, category: string, name: string): VendorOverride => ({
  id,
  proper_name: 'Superstore',
  match_key: 'superstore',
  match_type: 'exact',
  category_id: category,
  category_name: name,
} as VendorOverride);

function renderReview(rules: VendorOverride[]) {
  const onSetVendorCategory = vi.fn();
  const onToast = vi.fn();
  renderWithProviders(
    <TransactionParsing
      enabled
      onToggle={vi.fn()}
      onBack={vi.fn()}
      onAddTransaction={vi.fn()}
      onGoHome={vi.fn()}
      allTransactions={[waiting]}
      budgets={budgets}
      userId="person-1"
      vendorOverrides={rules}
      onSetVendorCategory={onSetVendorCategory}
      onSetProperName={vi.fn()}
      onToast={onToast}
    />,
  );
  return { onSetVendorCategory, onToast };
}

beforeEach(() => {
  restFetch.mockReset();
  restFetch.mockImplementation(async (_path: string, init?: RequestInit) => {
    const body = init?.method === 'PATCH' ? JSON.stringify([{ id: 'tx-1' }]) : '[]';
    return new Response(body, { status: 200 });
  });
});

describe('a shop filed two ways', () => {
  it('shows both categories as buttons, the usual one first', () => {
    renderReview([rule('r1', 'budget:groceries', 'Groceries'), rule('r2', 'budget:household', 'Household')]);

    const group = screen.getByRole('group', { name: 'File Superstore under' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Groceries', 'Split', 'Household']);
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('files the purchase under the tapped category without changing the shop’s rules', async () => {
    const user = userEvent.setup();
    const { onSetVendorCategory, onToast } = renderReview([
      rule('r1', 'budget:groceries', 'Groceries'),
      rule('r2', 'budget:household', 'Household'),
    ]);

    await user.click(screen.getByRole('button', { name: 'File as Household' }));

    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'Filed Superstore as Household' }));
    });
    const patch = restFetch.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(patch?.[0]).toBe('/transactions?id=eq.tx-1');
    expect(JSON.parse(patch?.[1].body)).toMatchObject({ budget: 'Household', caught_cleared: true });
    expect(onSetVendorCategory).not.toHaveBeenCalled();
  });
});

describe('a shop with one answer', () => {
  it('keeps the single Accept button', () => {
    renderReview([rule('r1', 'budget:groceries', 'Groceries')]);

    expect(screen.queryByRole('group', { name: 'File Superstore under' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument();
  });

  it('counts an Other rule as no answer at all', () => {
    renderReview([rule('r1', 'budget:groceries', 'Groceries'), rule('r2', 'budget:other', 'Other')]);

    expect(screen.queryByRole('group', { name: 'File Superstore under' })).toBeNull();
  });
});

describe('a category the user switched off', () => {
  it('is not offered, which leaves nothing to choose between', () => {
    renderWithProviders(
      <TransactionParsing
        enabled
        onToggle={vi.fn()}
        onBack={vi.fn()}
        onAddTransaction={vi.fn()}
        onGoHome={vi.fn()}
        allTransactions={[waiting]}
        budgets={budgets}
        hiddenCategories={['budget:household']}
        userId="person-1"
        vendorOverrides={[rule('r1', 'budget:groceries', 'Groceries'), rule('r2', 'budget:household', 'Household')]}
        onSetVendorCategory={vi.fn()}
        onSetProperName={vi.fn()}
      />,
    );

    expect(screen.queryByRole('group', { name: 'File Superstore under' })).toBeNull();
  });
});
