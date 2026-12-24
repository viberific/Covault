// @vitest-environment happy-dom
/**
 * Covault says something was saved, removed or combined only once it was.
 *
 * "Learned Safeway → Groceries" appeared whether or not the rule had been
 * written, "Filed 12 transactions" counted what was asked for, and marking an
 * alert as not a purchase deleted the row even when the rule to skip the next
 * one had failed.
 */
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../renderWithProviders';

const restFetch = vi.fn();
vi.mock('../../../app/lib/api/apiHelpers', () => ({
  restFetch: (...args: unknown[]) => restFetch(...args),
  REST_BASE: 'https://example.test/rest/v1',
  getAuthHeaders: async () => ({}),
}));

import TransactionParsing from '../../../app/components/review/TransactionParsing/TransactionParsing';
import LearnedRulesCard from '../../../app/components/review/TransactionParsing/LearnedRulesCard';
import { useVendorOverrides, type VendorOverride } from '../../../app/lib/vendors/useVendorOverrides';
import type { BudgetCategory, Transaction } from '../../../app/types';

const budgets: BudgetCategory[] = [
  { id: 'budget:groceries', name: 'Groceries', totalLimit: 500 },
  { id: 'budget:household', name: 'Household', totalLimit: 200 },
];

const waiting = (id: string, vendor: string): Transaction => ({
  id,
  user_id: 'person-1',
  vendor,
  amount: 84.2,
  date: '2026-12-05',
  created_at: '2026-12-05T12:00:00Z',
  budget_id: 'budget:groceries',
  label: 'Automatic',
  is_projected: false,
  confidence: 0.95,
  raw_notification: `You spent $84.20 at ${vendor}`,
} as Transaction);

const rule = (id: string, name: string, key: string, type: 'exact' | 'prefix' = 'exact'): VendorOverride => ({
  id,
  proper_name: name,
  match_key: key,
  match_type: type,
  category_id: 'budget:groceries',
  category_name: 'Groceries',
} as VendorOverride);

const answer = (rows: unknown, status = 200) => Response.json(rows, { status });

function renderReview(props: Partial<React.ComponentProps<typeof TransactionParsing>>) {
  const onToast = vi.fn();
  const onDeleteTransaction = vi.fn(async () => null);
  renderWithProviders(
    <TransactionParsing
      enabled
      onToggle={vi.fn()}
      onBack={vi.fn()}
      onAddTransaction={vi.fn()}
      onGoHome={vi.fn()}
      allTransactions={[waiting('tx-1', 'Safeway')]}
      budgets={budgets}
      userId="person-1"
      vendorOverrides={[]}
      onSetVendorCategory={vi.fn()}
      onSetProperName={vi.fn()}
      onToast={onToast}
      onDeleteTransaction={onDeleteTransaction}
      {...props}
    />,
  );
  return { onToast, onDeleteTransaction };
}

beforeEach(() => {
  localStorage.clear();
  restFetch.mockReset();
  restFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
    answer(init?.method === 'PATCH' ? [{ id: 'tx-1' }] : []));
});

describe('choosing a category in Review', () => {
  const chooseHousehold = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More actions for Safeway' }));
    await user.click(await screen.findByRole('button', { name: /Change category/ }));
    await user.click(await screen.findByRole('button', { name: /Household/ }));
  };

  it('says the rule was not saved when it was not, and Undo puts the purchase back', async () => {
    const { onToast } = renderReview({ onSetVendorCategory: vi.fn(async () => false) });
    await chooseHousehold();

    await waitFor(() => expect(onToast).toHaveBeenCalled());
    const toast = onToast.mock.calls[0][0];
    expect(toast.message).toBe('Filed Safeway as Household. The rule wasn’t saved, so the next one will ask again.');

    restFetch.mockClear();
    act(() => toast.action.run());
    await waitFor(() => expect(restFetch).toHaveBeenCalled());
    expect(JSON.parse(restFetch.mock.calls[0][1].body)).toMatchObject({ budget: 'Groceries', caught_cleared: false });
  });

  it('names what its button does when the rule was saved', async () => {
    const { onToast } = renderReview({ onSetVendorCategory: vi.fn(async () => true) });
    await chooseHousehold();

    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Learned Safeway → Household',
      action: expect.objectContaining({ label: 'Forget rule' }),
    })));
  });
});

describe('marking an alert as not a purchase', () => {
  const markIt = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More actions for Safeway' }));
    await user.click(await screen.findByRole('button', { name: /Not a transaction/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Mark as not a transaction?' });
    const buttons = within(dialog).getAllByRole('button');
    await user.click(buttons[buttons.length - 1]);
  };

  it('keeps the row when the rule to skip the next one could not be saved', async () => {
    restFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === 'POST' ? answer({ message: 'down' }, 503) : answer([]));
    const { onToast, onDeleteTransaction } = renderReview({});
    await markIt();

    await waitFor(() => expect(onToast).toHaveBeenCalledWith({
      tone: 'error',
      message: 'The rule to skip alerts like this wasn’t saved, so Safeway is still in Review. Try again.',
    }));
    expect(onDeleteTransaction).not.toHaveBeenCalled();
  });

  it('removes the row once the rule is saved', async () => {
    restFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      answer(init?.method === 'POST' ? [{ id: 'skip-1', pattern: 'x', pattern_type: 'exact' }] : []));
    const { onDeleteTransaction } = renderReview({});
    await markIt();

    await waitFor(() => expect(onDeleteTransaction).toHaveBeenCalledExactlyOnceWith('tx-1'));
  });
});

it('counts the purchases the database filed, not the ones it was asked to', async () => {
  const user = userEvent.setup();
  const { onToast } = renderReview({
    allTransactions: [waiting('tx-1', 'Safeway'), waiting('tx-2', 'Costco')],
    vendorOverrides: [rule('r1', 'Safeway', 'safeway'), rule('r2', 'Costco', 'costco')],
  });
  await user.click(screen.getByRole('button', { name: 'Accept 2 known vendors' }));

  await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.objectContaining({
    message: 'Filed 1 of 2 purchases. The rest are no longer in Covault.',
  })));
});

describe('the saved rules', () => {
  const load = async (rules: VendorOverride[]) => {
    const rows = rules.map((r) => ({
      id: r.id, proper_name: r.proper_name, match_key: r.match_key, match_type: r.match_type, category_name: 'Groceries',
    }));
    restFetch.mockImplementation(async (path: string) => answer(path.startsWith('/overrides') ? rows : []));
    const view = renderHook(() => useVendorOverrides({ userId: 'person-1', budgets, onDbError: vi.fn() } as never));
    await waitFor(() => expect(view.result.current.vendorOverrides).toHaveLength(rules.length));
    return view;
  };

  it.each([
    ['refused', async () => answer({ message: 'no' }, 403)],
    ['never answered', async () => { throw new TypeError('Failed to fetch'); }],
  ])('reports a rule the database %s, and does not list it', async (_name, reply) => {
    const { result } = await load([rule('r1', 'Costco', 'costco')]);
    restFetch.mockImplementation(reply);

    let saved: boolean | undefined;
    await act(async () => { saved = await result.current.handleSetVendorCategory('Safeway', 'budget:groceries'); });

    expect(saved).toBe(false);
    expect(result.current.vendorOverrides.map((r) => r.proper_name)).toEqual(['Costco']);
  });

  it('says a combine is unfinished while old branch rules are still there', async () => {
    const { result } = await load([
      rule('chain', 'Wendy’s', 'wendys', 'prefix'),
      rule('b1', 'Wendy’s', 'wendyscrowfoot'),
      rule('b2', 'Wendy’s', 'wendysbeacon'),
    ]);
    restFetch.mockImplementation(async (path: string) => (path.includes('b2') ? answer({}, 503) : answer([{ id: 'b1' }])));

    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.handleCombineChainRules({
        keepId: 'chain', removeIds: ['b1', 'b2'], chainRoot: 'wendys', alreadyCanonical: true,
      });
    });

    expect(outcome).toBe('partly');
    expect(result.current.vendorOverrides.map((r) => r.id).sort()).toEqual(['b2', 'chain']);
  });

  it('does not claim an unused rule was removed while it is still there', async () => {
    const user = userEvent.setup();
    const onToast = vi.fn();
    const other = (id: string, key: string) => ({ ...rule(id, 'Dollarama', key), category_id: 'budget:other', category_name: 'Other' });
    renderWithProviders(
      <LearnedRulesCard
        vendorOverrides={[other('old', 'dollarama1468'), rule('real', 'Dollarama', 'dollarama')]}
        onDeleteVendorOverride={async () => false}
        onToast={onToast}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Remove the unused Other rule for Dollarama' }));
    await user.click(await screen.findByRole('button', { name: 'Remove it' }));

    await waitFor(() => expect(onToast).toHaveBeenCalledWith({
      message: 'The unused Dollarama rule wasn’t removed. Try again.',
      tone: 'error',
    }));
  });
});
