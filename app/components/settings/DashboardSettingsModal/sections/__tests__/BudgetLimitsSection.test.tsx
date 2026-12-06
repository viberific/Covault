// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../../test/renderWithProviders';
import BudgetLimitsSection, { BUDGET_LIMIT_INPUT_ERROR } from '../BudgetLimitsSection';

function openLimits() {
  const onSaveBudgetLimit = vi.fn();
  renderWithProviders(
    <BudgetLimitsSection
      budgets={[{ id: 'groceries', name: 'Groceries', totalLimit: 500 }]}
      onSaveBudgetLimit={onSaveBudgetLimit}
      hiddenCategories={[]}
      monthlyIncome={6000}
    />,
  );
  return { onSaveBudgetLimit, input: screen.getByLabelText('Groceries') as HTMLInputElement };
}

function enter(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

describe('a budget limit box', () => {
  it('saves a real limit', () => {
    const { input, onSaveBudgetLimit } = openLimits();
    enter(input, '650.50');
    expect(onSaveBudgetLimit).toHaveBeenCalledWith('groceries', 650.5);
  });

  it('says why a value was not saved, and shows the saved limit again', () => {
    const { input, onSaveBudgetLimit } = openLimits();
    enter(input, '1e3');
    expect(onSaveBudgetLimit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(BUDGET_LIMIT_INPUT_ERROR);
    expect(input.value).toBe('500');
  });

  it('puts the saved limit back when the box is cleared and left', () => {
    const { input, onSaveBudgetLimit } = openLimits();
    enter(input, '');
    expect(onSaveBudgetLimit).not.toHaveBeenCalled();
    expect(input.value).toBe('500');
  });
});
