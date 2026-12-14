// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test/renderWithProviders';
import AutoFiledWhileAwayModal from '../AutoFiledWhileAwayModal';
import type { Transaction } from '../../../types';

const BUDGETS = [
  { id: 'budget:groceries', name: 'Groceries', totalLimit: 500 },
  { id: 'budget:leisure', name: 'Leisure', totalLimit: 500 },
];

function tx(id: string, vendor: string, amount: number, budget: string): Transaction {
  return {
    id,
    user_id: 'me',
    vendor,
    amount,
    date: '2026-12-13',
    budget_id: budget,
    label: 'Automatic',
    is_projected: false,
    auto_filed: true,
    created_at: '2026-12-13T15:30:00Z',
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Auto filed while you were gone', () => {
  it('says what filed itself, where, and the total', () => {
    renderWithProviders(
      <AutoFiledWhileAwayModal
        rows={[
          tx('a', 'Safeway', 36.52, 'budget:groceries'),
          tx('b', "McDonald's", 6.5, 'budget:leisure'),
        ]}
        budgets={BUDGETS}
        onDismiss={() => {}}
      />,
    );

    expect(screen.getByText('Auto filed while you were gone')).toBeTruthy();
    expect(screen.getByText('2 purchases · $43.02 — already in your budgets.')).toBeTruthy();
    expect(screen.getByText('Safeway')).toBeTruthy();
    expect(screen.getByText('Groceries')).toBeTruthy();
    expect(screen.getByText("McDonald's")).toBeTruthy();
    expect(screen.getByText('Leisure')).toBeTruthy();
  });

  it('shows four and counts the rest', () => {
    const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((v) => tx(v, v, 1, 'budget:groceries'));
    renderWithProviders(
      <AutoFiledWhileAwayModal rows={rows} budgets={BUDGETS} onDismiss={() => {}} />,
    );

    expect(screen.queryByText('E')).toBeNull();
    expect(screen.getByText('and 2 more in Review → Filed automatically')).toBeTruthy();
  });

  it('goes away by itself', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    renderWithProviders(
      <AutoFiledWhileAwayModal
        rows={[tx('a', 'Safeway', 36.52, 'budget:groceries')]}
        budgets={BUDGETS}
        onDismiss={onDismiss}
      />,
    );

    act(() => { vi.advanceTimersByTime(3000); });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('a tap puts it away early', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    renderWithProviders(
      <AutoFiledWhileAwayModal
        rows={[tx('a', 'Safeway', 36.52, 'budget:groceries')]}
        budgets={BUDGETS}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByText('Safeway'));
    act(() => { vi.advanceTimersByTime(400); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
