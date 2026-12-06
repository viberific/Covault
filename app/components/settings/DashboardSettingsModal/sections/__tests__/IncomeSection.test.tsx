// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../../test/renderWithProviders';
import IncomeSection, { INCOME_INPUT_ERROR } from '../IncomeSection';

function openIncome(monthlyIncome = 4200) {
  const onUpdateUserIncome = vi.fn();
  renderWithProviders(
    <IncomeSection
      isSharedAccount={false}
      user={{ monthlyIncome } as never}
      onUpdateUserIncome={onUpdateUserIncome}
    />,
  );
  return { onUpdateUserIncome, input: screen.getByLabelText('Monthly income') as HTMLInputElement };
}

function enter(input: HTMLInputElement, value: string) {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

describe('the monthly income box', () => {
  it('saves a real income with its cents', () => {
    const { input, onUpdateUserIncome } = openIncome();
    enter(input, '5100.25');
    expect(onUpdateUserIncome).toHaveBeenCalledWith(5100.25);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses zero, which the dashboard would replace with a $5,000 placeholder', () => {
    const { input, onUpdateUserIncome } = openIncome();
    enter(input, '0');
    expect(onUpdateUserIncome).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(INCOME_INPUT_ERROR);
    expect(input.value).toBe('4200');
  });

  it('refuses a value that is not a plain amount', () => {
    const { input, onUpdateUserIncome } = openIncome();
    enter(input, '1e9');
    expect(onUpdateUserIncome).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(INCOME_INPUT_ERROR);
  });
});
