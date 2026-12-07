// @vitest-environment happy-dom
/**
 * Splitting a captured purchase from Review.
 *
 * A shop filed two ways offers [Groceries] [Split] [Household]; Split opens
 * with both answers already picked and the fill at half and half. Filing
 * writes the first category, the second category and its share in one write,
 * and teaches no rule — a split is about one cart, not about the shop. Every
 * other row offers Split from its ⋯ menu.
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
  recurrence: 'One-time',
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

function renderReview(
  rules: VendorOverride[],
  tx: Transaction = waiting,
  extra: Partial<React.ComponentProps<typeof TransactionParsing>> = {},
) {
  const onSetVendorCategory = vi.fn();
  const onToast = vi.fn();
  renderWithProviders(
    <TransactionParsing
      {...extra}
      enabled
      onToggle={vi.fn()}
      onBack={vi.fn()}
      onAddTransaction={vi.fn()}
      onGoHome={vi.fn()}
      allTransactions={[tx]}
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

const patches = () =>
  restFetch.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([path, init]) => ({ path, body: JSON.parse(init.body) }));

beforeEach(() => {
  restFetch.mockReset();
  restFetch.mockImplementation(async (_path: string, init?: RequestInit) => {
    const body = init?.method === 'PATCH' ? JSON.stringify([{ id: 'tx-1' }]) : '[]';
    return new Response(body, { status: 200 });
  });
});

describe('a shop filed two ways', () => {
  const mixed = [rule('r1', 'budget:groceries', 'Groceries'), rule('r2', 'budget:household', 'Household')];

  it('opens the split with both of its answers picked, at half and half', async () => {
    const user = userEvent.setup();
    renderReview(mixed);

    await user.click(screen.getByRole('button', { name: 'Split Superstore between categories' }));

    const slider = await screen.findByRole('slider', { name: 'Split between Groceries and Household' });
    expect(slider).toHaveAttribute('aria-valuetext', '$42.00 Groceries, $42.20 Household');
  });

  it('files both shares in one write and teaches nothing', async () => {
    const user = userEvent.setup();
    const { onSetVendorCategory, onToast } = renderReview(mixed);

    await user.click(screen.getByRole('button', { name: 'Split Superstore between categories' }));
    const slider = await screen.findByRole('slider');
    slider.focus();
    await user.keyboard('{PageUp}{ArrowRight}');
    expect(slider).toHaveAttribute('aria-valuetext', '$53.00 Groceries, $31.20 Household');
    await user.click(screen.getByRole('button', { name: 'File split' }));

    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Split Superstore: $53.00 Groceries, $31.20 Household' }),
      );
    });
    expect(patches()).toEqual([
      {
        path: '/transactions?id=eq.tx-1',
        body: { caught_cleared: true, budget: 'Groceries', split_budget: 'Household', split_amount: 31.2 },
      },
    ]);
    expect(onSetVendorCategory).not.toHaveBeenCalled();
  });

  it('puts the purchase back in Review whole on Undo', async () => {
    const user = userEvent.setup();
    const { onToast } = renderReview(mixed);

    await user.click(screen.getByRole('button', { name: 'Split Superstore between categories' }));
    await user.click(await screen.findByRole('button', { name: 'File split' }));
    await waitFor(() => expect(onToast).toHaveBeenCalled());

    onToast.mock.calls[0][0].action.run();

    await waitFor(() => {
      expect(patches().at(-1)).toEqual({
        path: '/transactions?id=eq.tx-1',
        body: { caught_cleared: false, budget: 'Groceries', split_budget: null, split_amount: null },
      });
    });
  });
});

describe('any other row', () => {
  it('offers the split from its menu, starting from the category it arrived with', async () => {
    const user = userEvent.setup();
    renderReview([rule('r1', 'budget:groceries', 'Groceries')]);

    await user.click(screen.getByRole('button', { name: 'More actions for Superstore' }));
    await user.click(await screen.findByRole('button', { name: /Split between two categories/ }));

    const picks = await screen.findByRole('group', { name: 'Categories to split between' });
    expect(within(picks).getByRole('button', { name: 'Groceries', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'File split' })).toBeDisabled();

    await user.click(within(picks).getByRole('button', { name: 'Leisure' }));
    expect(screen.getByRole('slider', { name: 'Split between Groceries and Leisure' })).toBeInTheDocument();
  });

  it('never offers a split on a recurring charge', async () => {
    const user = userEvent.setup();
    renderReview([rule('r1', 'budget:groceries', 'Groceries')], { ...waiting, recurrence: 'Monthly' });

    await user.click(screen.getByRole('button', { name: 'More actions for Superstore' }));

    expect(await screen.findByRole('button', { name: /Rename vendor/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Split between two categories/ })).toBeNull();
  });
});

describe('the Split… button on a capture notification', () => {
  const captured: Transaction = {
    ...waiting,
    raw_notification: 'Purchase at SUPERSTORE $84.20\n<!-- covault:notif-id -77 -->',
  };

  it('opens that purchase with its split sheet ready', async () => {
    const onSplitRequestHandled = vi.fn();
    renderReview([rule('r1', 'budget:groceries', 'Groceries'), rule('r2', 'budget:household', 'Household')], captured, {
      splitRequest: { notificationId: -77, nonce: 1 },
      onSplitRequestHandled,
    });

    expect(await screen.findByRole('slider', { name: 'Split between Groceries and Household' })).toBeInTheDocument();
    expect(onSplitRequestHandled).toHaveBeenCalledTimes(1);
  });

  it('opens nothing for a different purchase', () => {
    renderReview([rule('r1', 'budget:groceries', 'Groceries')], captured, {
      splitRequest: { notificationId: 5, nonce: 1 },
    });

    expect(screen.queryByRole('group', { name: 'Categories to split between' })).toBeNull();
  });
});
