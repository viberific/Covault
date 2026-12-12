// @vitest-environment happy-dom

/**
 * A Needs attention item can be left as it is, and the count matches the list.
 *
 * Brian, Dec 2026, on the rules page: "I don't seem to be able to tell it to
 * prefer this rule, or dismiss this notification". His Dollarama had two old
 * rules saying Other beside the one saying Groceries. The list showed one
 * Dollarama entry with only a Remove button, under a heading that said 2,
 * because the heading counted the rule rows behind the entry rather than the
 * entries.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LearnedRulesCard from '../../../app/components/review/TransactionParsing/LearnedRulesCard';
import type { VendorOverride } from '../../../app/lib/vendors/useVendorOverrides';
import { renderWithProviders } from '../../renderWithProviders';

const rule = (id: string, match_key: string | undefined, category_name: string): VendorOverride => ({
  id,
  proper_name: 'Dollarama',
  match_key,
  match_type: 'exact',
  category_id: `budget:${category_name.toLowerCase()}`,
  category_name,
});

// The household's three Dollarama rows, as they stand.
const DOLLARAMA = [
  rule('old-1', undefined, 'Other'),
  rule('old-2', 'dollarama1468', 'Other'),
  rule('real', 'dollarama', 'Groceries'),
];

function renderCard(vendorOverrides: VendorOverride[]) {
  return renderWithProviders(
    <LearnedRulesCard vendorOverrides={vendorOverrides} onDeleteVendorOverride={vi.fn()} />,
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe('Needs attention on the rules page', () => {
  it('counts one entry for one shop, however many old rows it has', () => {
    renderCard(DOLLARAMA);
    expect(screen.getByLabelText('1 item needs attention')).toHaveTextContent('1');
  });

  it('offers Keep beside Remove, and Keep hides the entry for good', async () => {
    const user = userEvent.setup();
    const { unmount } = renderCard(DOLLARAMA);

    await user.click(
      screen.getByRole('button', { name: 'Keep the Other rule for Dollarama and stop showing it here' }),
    );
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument();
    unmount();

    // Opening the rules page again does not bring it back.
    renderCard(DOLLARAMA);
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument();
  });

  it('shows the shop again when a new stray rule appears for it', async () => {
    const user = userEvent.setup();
    const { unmount } = renderCard(DOLLARAMA);
    await user.click(
      screen.getByRole('button', { name: 'Keep the Other rule for Dollarama and stop showing it here' }),
    );
    unmount();

    renderCard([...DOLLARAMA, rule('old-3', 'dollarama2001', 'Other')]);
    expect(screen.getByText('Needs attention')).toBeInTheDocument();
  });
});
