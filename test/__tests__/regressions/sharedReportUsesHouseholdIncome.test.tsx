// @vitest-environment happy-dom
/**
 * A couple's budget report compares both people's spending with both people's
 * income. It used one salary, so a household with money left was told it had
 * overspent.
 */
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ReportSection from '../../../app/components/settings/DashboardSettingsModal/sections/ReportSection';
import type { Transaction } from '../../../app/types';
import { renderWithProviders } from '../../renderWithProviders';

const today = new Date();
const thisMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
const groceries = [{ id: 'budget:groceries', name: 'Groceries', totalLimit: 900 }];
const spent = (id: string, userId: string, amount: number) => ({
  id, user_id: userId, vendor: 'Safeway', amount, date: thisMonth, budget_id: 'budget:groceries',
  recurrence: 'One-time', label: 'Manual', is_projected: false, created_at: `${thisMonth}T12:00:00.000Z`,
}) as Transaction;

async function reportText(props: Partial<Parameters<typeof ReportSection>[0]>): Promise<string> {
  let page: Blob | undefined;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { page = blob as Blob; return 'blob:report'; });
  vi.spyOn(window, 'open').mockReturnValue(null);
  renderWithProviders(
    <ReportSection budgets={groceries} transactions={[]} monthlyIncome={0} isSharedAccount userId="me" {...props} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'View Report' }));
  return (await page!.text()).replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

afterEach(() => vi.restoreAllMocks());

describe('a couple’s report', () => {
  it('leaves what both incomes leave', async () => {
    const text = await reportText({
      transactions: [spent('a', 'me', 300), spent('b', 'partner', 450)],
      monthlyIncome: 7000,
    });
    expect(text).toContain('Total Spent $750');
    expect(text).toContain('Remaining $6250');
    expect(text).toContain('$750 / $900');
  });

  it('counts a partner who shares only category totals', async () => {
    const text = await reportText({
      transactions: [spent('a', 'me', 300)],
      monthlyIncome: 7000,
      partnerSummary: { level: 'categories', total: 450, byCategory: { Groceries: 450 } },
    });
    expect(text).toContain('Total Spent $750');
    expect(text).toContain('$750 / $900');
  });
});
