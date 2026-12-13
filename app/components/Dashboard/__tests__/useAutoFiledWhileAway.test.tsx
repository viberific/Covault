// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test/renderWithProviders';
import { useAutoFiledWhileAway } from '../useAutoFiledWhileAway';
import type { Transaction } from '../../../types';

function Harness({ transactions, ready = true }: { transactions: Transaction[]; ready?: boolean }) {
  const { rows } = useAutoFiledWhileAway('me', transactions, () => ready);
  return <p data-testid="rows">{rows.map((r) => r.vendor).join(',') || 'none'}</p>;
}

function filedAt(iso: string): Transaction {
  return {
    id: iso,
    user_id: 'me',
    vendor: 'Safeway',
    amount: 36.52,
    date: iso.slice(0, 10),
    budget_id: 'budget:groceries',
    label: 'Automatic',
    is_projected: false,
    auto_filed: true,
    created_at: iso,
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('coming back to the app', () => {
  it('after a while away, lists what filed itself in the meantime', () => {
    const left = Date.now() - 10 * 60_000;
    localStorage.setItem('covault_left_at_v1:me', String(left));
    renderWithProviders(
      <Harness transactions={[filedAt(new Date(left + 60_000).toISOString())]} />,
    );

    expect(screen.getByTestId('rows').textContent).toBe('Safeway');
  });

  it('after a few seconds away, says nothing', () => {
    const left = Date.now() - 5_000;
    localStorage.setItem('covault_left_at_v1:me', String(left));
    renderWithProviders(
      <Harness transactions={[filedAt(new Date(left + 1_000).toISOString())]} />,
    );

    expect(screen.getByTestId('rows').textContent).toBe('none');
  });

  it('ignores purchases filed before leaving', () => {
    const left = Date.now() - 10 * 60_000;
    localStorage.setItem('covault_left_at_v1:me', String(left));
    renderWithProviders(
      <Harness transactions={[filedAt(new Date(left - 60_000).toISOString())]} />,
    );

    expect(screen.getByTestId('rows').textContent).toBe('none');
  });

  it('waits for the categories, but not for ever', () => {
    vi.useFakeTimers();
    const left = Date.now() - 10 * 60_000;
    localStorage.setItem('covault_left_at_v1:me', String(left));
    renderWithProviders(
      <Harness ready={false} transactions={[filedAt(new Date(left + 60_000).toISOString())]} />,
    );

    expect(screen.getByTestId('rows').textContent).toBe('none');
    act(() => { vi.advanceTimersByTime(21_000); });
    expect(screen.getByTestId('rows').textContent).toBe('Safeway');
  });
});
