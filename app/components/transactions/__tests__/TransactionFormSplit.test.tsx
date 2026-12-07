// @vitest-environment happy-dom
/**
 * Splitting a purchase in the add and edit form.
 *
 * Split is off until asked for, so a tap on another vault still moves the
 * entry there. With Split on, a second vault adds the slider; saving stores
 * the full charge, the first vault, and the second vault's share.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/renderWithProviders';
import TransactionForm from '../TransactionForm';
import type { BudgetCategory, Transaction } from '../../../types';

const budgets: BudgetCategory[] = [
  { id: 'groceries', name: 'Groceries', totalLimit: 500 },
  { id: 'shopping', name: 'Shopping', totalLimit: 200 },
  { id: 'leisure', name: 'Leisure', totalLimit: 300 },
];

async function fillNewEntry(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Amount'), '67.50');
  await user.type(screen.getByLabelText('Vendor'), 'Superstore');
  await user.click(screen.getByRole('button', { name: 'Groceries' }));
}

describe('a new entry', () => {
  it('still moves to the tapped vault while Split is off', async () => {
    const user = userEvent.setup();
    renderWithProviders(<TransactionForm onClose={vi.fn()} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex" />);
    await fillNewEntry(user);

    await user.click(screen.getByRole('button', { name: 'Shopping' }));

    expect(screen.getByRole('button', { name: 'Groceries', pressed: false })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Shopping', pressed: true })).toBeInTheDocument();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('saves the full charge with the second vault’s share beside it', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    renderWithProviders(<TransactionForm onClose={vi.fn()} onSave={onSave} budgets={budgets} userId="u1" userName="Alex" />);
    await fillNewEntry(user);

    await user.click(screen.getByRole('button', { name: 'Split' }));
    await user.click(screen.getByRole('button', { name: 'Shopping' }));
    const slider = screen.getByRole('slider', { name: 'Split between Groceries and Shopping' });
    expect(slider).toHaveAttribute('aria-valuetext', '$34.00 Groceries, $33.50 Shopping');

    slider.focus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    await user.click(screen.getByRole('button', { name: 'Confirm Entry' }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      amount: 67.5,
      budget_id: 'groceries',
      split: { budget_id: 'shopping', amount: 31.5 },
    });
  });

  it('cannot be split as a recurring entry', async () => {
    const user = userEvent.setup();
    renderWithProviders(<TransactionForm onClose={vi.fn()} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex" />);
    await fillNewEntry(user);

    await user.click(screen.getByRole('button', { name: 'Monthly' }));

    expect(screen.queryByRole('button', { name: 'Split' })).toBeNull();
  });
});

describe('editing a split purchase', () => {
  const split: Transaction = {
    id: 'tx-1',
    user_id: 'u1',
    vendor: 'Superstore',
    amount: 67.5,
    date: '2026-12-05T12:00:00.000Z',
    created_at: '2026-12-05T12:00:00Z',
    budget_id: 'groceries',
    split: { budget_id: 'shopping', amount: 27.5 },
    recurrence: 'One-time',
    is_projected: false,
  };

  it('opens on the split it has', () => {
    renderWithProviders(<TransactionForm onClose={vi.fn()} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex" initialTransaction={split} />);

    expect(screen.getByRole('slider', { name: 'Split between Groceries and Shopping' }))
      .toHaveAttribute('aria-valuetext', '$40.00 Groceries, $27.50 Shopping');
  });

  it('takes the split away when the second vault is let go', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    renderWithProviders(<TransactionForm onClose={vi.fn()} onSave={onSave} budgets={budgets} userId="u1" userName="Alex" initialTransaction={split} />);

    await user.click(screen.getByRole('button', { name: 'Shopping' }));
    await user.click(screen.getByRole('button', { name: 'Update Transaction' }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ amount: 67.5, budget_id: 'groceries', split: null });
  });
});
