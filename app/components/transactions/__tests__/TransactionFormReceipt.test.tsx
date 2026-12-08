// @vitest-environment happy-dom
/**
 * A receipt in the edit sheet, and one photographed for a new entry.
 *
 * Storage, the photo resize and the phone's text reader stand in here; what
 * is checked is what the person sees and what the sheet saves.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/renderWithProviders';
import TransactionForm from '../TransactionForm';
import { Recurrence, TransactionLabel, type BudgetCategory, type Transaction } from '../../../types';

const storage = vi.hoisted(() => ({
  uploads: [] as string[],
  removed: [] as string[],
  failUpload: false,
}));
vi.mock('../../../lib/receipts/receiptStorage', () => ({
  newReceiptPath: (userId: string, id: string) => `${userId}/${id}-new.jpg`,
  uploadReceipt: async (path: string) => {
    if (storage.failUpload) throw new Error('offline');
    storage.uploads.push(path);
  },
  removeReceipts: async (paths: string[]) => {
    storage.removed.push(...paths);
    return true;
  },
  receiptImageUrl: async (path: string) => `blob:${path}`,
}));
vi.mock('../../../lib/receipts/receiptImage', () => ({
  compressReceiptPhoto: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
}));
const reader = vi.hoisted(() => ({ reading: null as null | { total: number | null; date: string | null; shop: string | null } }));
vi.mock('../../../lib/receipts/receiptReader', () => ({
  readReceiptPhoto: async () => reader.reading,
}));

const budgets: BudgetCategory[] = [{ id: 'groceries', name: 'Groceries', totalLimit: 500 }];
const photo = () => new File(['x'], 'receipt.png', { type: 'image/png' });
const picker = () => screen.getByTestId('receipt-photo-input') as HTMLInputElement;

function stored(day: string, extra: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    user_id: 'u1',
    vendor: 'Superstore',
    amount: 84.2,
    date: `${day}T12:00:00.000Z`,
    budget_id: 'groceries',
    recurrence: Recurrence.ONE_TIME,
    label: TransactionLabel.AUTOMATIC,
    is_projected: false,
    created_at: `${day}T12:00:00.000Z`,
    ...extra,
  };
}

beforeEach(() => {
  storage.uploads = [];
  storage.removed = [];
  storage.failUpload = false;
  reader.reading = null;
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picked');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});

describe('the Receipt line', () => {
  it('uploads a picked photo on save and saves its path on the purchase', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    renderWithProviders(
      <TransactionForm onClose={vi.fn()} onSave={onSave} budgets={budgets} userId="u1" userName="Alex" initialTransaction={stored('2026-12-05')} />,
    );

    await user.upload(picker(), photo());
    expect(await screen.findByRole('button', { name: 'View receipt' })).toBeInTheDocument();
    expect(storage.uploads).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Update Transaction' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(storage.uploads).toEqual(['u1/tx-1-new.jpg']);
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 'tx-1', receipt_path: 'u1/tx-1-new.jpg' });
  });

  it('keeps the sheet open and saves nothing when the photo cannot be uploaded', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    storage.failUpload = true;
    renderWithProviders(
      <TransactionForm onClose={vi.fn()} onSave={onSave} budgets={budgets} userId="u1" userName="Alex" initialTransaction={stored('2026-12-05')} />,
    );

    await user.upload(picker(), photo());
    await screen.findByRole('button', { name: 'View receipt' });
    await user.click(screen.getByRole('button', { name: 'Update Transaction' }));

    expect(await screen.findByText(/receipt photo couldn’t be uploaded/)).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('takes a receipt off the purchase from the viewer', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    renderWithProviders(
      <TransactionForm onClose={vi.fn()} onSave={onSave} budgets={budgets} userId="u1" userName="Alex"
        initialTransaction={stored('2026-12-05', { receipt_path: 'u1/old.jpg' })} />,
    );

    await user.click(screen.getByRole('button', { name: 'View receipt' }));
    expect(await screen.findByRole('img', { name: 'The receipt' })).toHaveAttribute('src', 'blob:u1/old.jpg');
    await user.click(screen.getByRole('button', { name: 'Remove receipt' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Receipt' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Add a receipt' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Update Transaction' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ receipt_path: null });
  });

  it('shows a partner’s receipt without offering to change it', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <TransactionForm onClose={vi.fn()} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex"
        initialTransaction={stored('2026-12-05', { user_id: 'partner', receipt_path: 'partner/r.jpg' })} />,
    );

    await user.click(screen.getByRole('button', { name: 'View receipt' }));
    await screen.findByRole('img', { name: 'The receipt' });
    expect(screen.queryByRole('button', { name: 'Remove receipt' })).toBeNull();
  });
});

describe('a receipt photographed for a new entry', () => {
  it('opens the camera from the Receipt line, with no second camera in the header', () => {
    renderWithProviders(<TransactionForm onClose={vi.fn()} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex" />);

    expect(screen.getByRole('button', { name: 'Add a receipt' })).toBeInTheDocument();
    expect(picker()).toHaveAttribute('capture', 'environment');
    expect(screen.queryByRole('button', { name: 'Photograph a receipt' })).toBeNull();
  });

  it('offers the likely purchase and attaches the receipt to it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onAttachReceipt = vi.fn(async () => true);
    reader.reading = { total: 84.2, date: '2026-12-05', shop: 'Superstore' };
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    reader.reading.date = day;
    renderWithProviders(
      <TransactionForm onClose={onClose} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex"
        receiptCandidates={[stored(day)]} onAttachReceipt={onAttachReceipt} />,
    );

    await user.upload(picker(), photo());
    expect(await screen.findByRole('dialog', { name: 'Which purchase is this?' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Superstore/ }));

    await waitFor(() => expect(onAttachReceipt).toHaveBeenCalled());
    expect(onAttachReceipt.mock.calls[0]).toEqual([expect.objectContaining({ id: 'tx-1', receipt_path: 'u1/tx-1-new.jpg' })]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('fills a new entry from the receipt when nothing on the books looks like it', async () => {
    const user = userEvent.setup();
    reader.reading = { total: 31.5, date: null, shop: 'Kinton Ramen' };
    renderWithProviders(
      <TransactionForm onClose={vi.fn()} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex"
        receiptCandidates={[]} onAttachReceipt={vi.fn()} />,
    );

    await user.upload(picker(), photo());

    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveValue('31.50'));
    expect(screen.getByLabelText('Vendor')).toHaveValue('Kinton Ramen');
    expect(screen.getByRole('button', { name: 'View receipt' })).toBeInTheDocument();
  });

  it('says so when the receipt could not be read, and keeps it attached', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <TransactionForm onClose={vi.fn()} onSave={vi.fn()} budgets={budgets} userId="u1" userName="Alex" />,
    );

    await user.upload(picker(), photo());

    expect(await screen.findByText('Receipt attached. It couldn’t be read, so fill in the purchase yourself.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View receipt' })).toBeInTheDocument();
  });
});
