// @vitest-environment happy-dom
/**
 * A file the app exports is one the app can read back, on any phone.
 *
 * The export once wrote each date in the phone's own format, which another
 * phone read back with the day and month swapped. It wrote a split purchase as
 * two purchases, left refunds out, and said "Downloaded!" when nothing had
 * been saved. The import read "45,00" as $4,500.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from '../../../app/types';
import { renderWithProviders } from '../../renderWithProviders';

const phone = vi.hoisted(() => ({
  isNative: true, writeFile: vi.fn(), share: vi.fn(), restFetch: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => phone.isNative } }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Documents: 'DOCUMENTS', Cache: 'CACHE' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: { writeFile: phone.writeFile, getUri: async () => ({ uri: 'file:///cache/x.csv' }) },
}));
vi.mock('@capacitor/share', () => ({ Share: { share: phone.share } }));
vi.mock('../../../app/lib/api/apiHelpers', () => ({ restFetch: phone.restFetch }));

import ExportTransactionsSection from '../../../app/components/settings/DashboardSettingsModal/sections/ExportTransactionsSection';
import ImportTransactionsSection from '../../../app/components/settings/DashboardSettingsModal/sections/ImportTransactionsSection';
import { normalizeTransactions } from '../../../app/components/Dashboard/useNormalizedTransactions';
import { parseImportedAmount } from '../../../app/lib/money/importedAmount';
import { getLocalToday } from '../../../app/lib/time/dateUtils';

const today = getLocalToday();
const budgets = ['Groceries', 'Shopping', 'Other']
  .map((name) => ({ id: `budget:${name.toLowerCase()}`, name, totalLimit: 500 }));
const purchase = (id: string, vendor: string, amount: number, over: Partial<Transaction> = {}) => ({
  id, user_id: 'me', vendor, amount, date: today, budget_id: 'budget:groceries', recurrence: 'One-time',
  label: 'Manual', is_projected: false, created_at: `${today}T12:00:00.000Z`, ...over,
}) as Transaction;

const drawn = normalizeTransactions([
  purchase('split', 'Superstore, North', 67.5, { split: { budget_id: 'budget:shopping', amount: 27.5 } }),
  purchase('refund', 'Safeway', -20),
], budgets);

const exportNow = async () => {
  renderWithProviders(<ExportTransactionsSection transactions={drawn} budgets={budgets} />);
  fireEvent.click(screen.getByRole('button', { name: 'Export 2 Transactions' }));
};

const importFile = (text: string) => {
  renderWithProviders(
    <ImportTransactionsSection budgets={budgets} userId="me" onImportComplete={vi.fn()} />,
  );
  const file = new File([text], 'covault.csv', { type: 'text/csv' });
  fireEvent.change(screen.getByLabelText('CSV file to import'), { target: { files: [file] } });
};

const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const inserted = () => phone.restFetch.mock.calls
  .filter(([, init]) => init?.method === 'POST')
  .flatMap(([, init]) => JSON.parse(init.body));

beforeEach(() => {
  phone.isNative = true;
  phone.writeFile.mockReset().mockResolvedValue({});
  phone.share.mockReset().mockResolvedValue({});
  phone.restFetch.mockReset().mockResolvedValue(reply([]));
});

describe('the exported file', () => {
  it('lists each charge once, the split and the refund included', async () => {
    await exportNow();
    await screen.findByText('Saved to Documents');
    expect(phone.writeFile.mock.calls[0][0].data.replace('\uFEFF', '').split('\r\n')).toEqual([
      'Date,Vendor,Amount,Category,Recurrence,Label,Split Category,Split Amount',
      `${today},"Superstore, North",67.50,Groceries,One-time,Manual,Shopping,27.50`,
      `${today},Safeway,-20.00,Groceries,One-time,Manual,,`,
    ]);
  });

  it('comes back in as the purchases it went out as', async () => {
    await exportNow();
    await screen.findByText('Saved to Documents');
    importFile(phone.writeFile.mock.calls[0][0].data);
    await screen.findByText('Imported 2 transactions.');
    expect(inserted()).toMatchObject([
      { vendor: 'Superstore, North', amount: 67.5, budget: 'Groceries', split_budget: 'Shopping', split_amount: 27.5 },
      { vendor: 'Safeway', amount: -20, budget: 'Groceries', split_budget: null, split_amount: null },
    ]);
  });

  it('is not called saved when it was not', async () => {
    phone.writeFile.mockRejectedValue(new Error('no space'));
    await exportNow();
    expect(await screen.findByRole('alert')).toHaveTextContent('The file wasn’t saved. Try exporting again.');
    expect(screen.queryByText('Saved to Documents')).toBeNull();
  });

  it('says nothing either way when the share sheet is closed', async () => {
    phone.writeFile.mockRejectedValueOnce(new Error('no Documents')).mockResolvedValue({});
    phone.share.mockRejectedValue(new Error('Share canceled'));
    await exportNow();
    await waitFor(() => expect(phone.share).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 0));
    expect(screen.getByRole('button', { name: 'Export 2 Transactions' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('importing on top of a long history', () => {
  it('checks all of it, not the first thousand rows', async () => {
    const held = Array.from({ length: 1001 }, (_, i) => ({ date: '2026-10-01', vendor: `Shop ${i}`, amount: 5 }));
    phone.restFetch.mockImplementation(async (path: string) => {
      const query = new URLSearchParams(path.split('?', 2)[1]);
      const offset = Number(query.get('offset') ?? 0);
      return reply(held.slice(offset, offset + 1000));
    });
    importFile('Date,Vendor,Amount,Category,Recurrence\n2026-10-01,Shop 1000,5.00,Groceries,One-time');
    await screen.findByText('Imported 0 transactions (1 already in Covault).');
    expect(inserted()).toEqual([]);
  });
});

describe('an imported amount', () => {
  it.each([
    ['42.50', 42.5], ['$1,234.56', 1234.56], [' 7 ', 7], ['1,234', 1234], ['1,234,567.89', 1234567.89],
    ['45,00', 45], ['1.234,56', 1234.56], ['1.234.567', 1234567], ['1 234,56', 1234.56],
    ['CA$45.00', 45], ['€45', 45], ['45,00 €', 45], ['45.00 CAD', 45], ['.50', 0.5],
  ])('reads %s', (written, amount) => {
    expect(parseImportedAmount(written)).toBe(amount);
  });

  it.each(['-60.00', '60.00-', '(60.00)', '$(60.00)', '-$60.00', '60.00 CR'])('keeps the refund in %s negative', (written) => {
    expect(parseImportedAmount(written)).toBe(-60);
  });

  it.each(['12abc', '1.2.3', '', 'twelve', '1.234', '12,3456', '1,234,56', '-(5.00)', '$'])(
    'refuses %s rather than guess',
    (written) => {
      expect(parseImportedAmount(written)).toBeNull();
    },
  );
});
