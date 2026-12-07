// @vitest-environment happy-dom
/**
 * Either share of a split purchase stands for the whole purchase.
 *
 * The dashboard draws a split as two rows, one in each vault. Deleting the
 * Shopping share deletes the purchase, and saving an edit reached through
 * either share writes the full charge — never the share, which would quietly
 * turn a $67.50 purchase into a $27.50 one.
 */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState, Transaction } from '../../../app/types';

const apiMocks = vi.hoisted(() => ({ restFetch: vi.fn() }));
vi.mock('../../../app/lib/api/apiHelpers', () => apiMocks);
vi.mock('../../../app/lib/capture/localNotificationMemory', () => ({
  markReviewQueueStatus: vi.fn(),
  upsertVendorMapEntry: vi.fn(),
}));
vi.mock('../../../app/lib/vendors/vendorOverrideWrite', () => ({ persistVendorOverride: vi.fn() }));
vi.mock('../../../app/lib/native/covaultNotification', () => ({ clearCaptureNotificationForRows: vi.fn() }));

import {
  SPLIT_NEEDS_DATABASE_UPDATE_MESSAGE,
  useTransactionOps,
} from '../../../app/data/useTransactionOps';
import { expandSplit } from '../../../app/lib/transactions/splitPurchase';

const GROCERIES = '22222222-2222-2222-2222-222222222222';
const SHOPPING = '88888888-8888-8888-8888-888888888888';

const STORED: Transaction = {
  id: 'tx-1',
  user_id: 'user-1',
  vendor: 'Superstore',
  amount: 67.5,
  date: '2026-12-05T12:00:00.000Z',
  budget_id: GROCERIES,
  split: { budget_id: SHOPPING, amount: 27.5 },
  recurrence: 'One-time',
  is_projected: false,
  label: 'Manual',
  created_at: '2026-12-05T12:00:00Z',
};

const createAppState = (): AppState => ({
  user: {
    id: 'user-1',
    name: 'Avery',
    email: 'avery@example.com',
    hasJointAccounts: false,
    budgetingSolo: true,
    monthlyIncome: 5000,
  },
  budgets: [
    { id: GROCERIES, name: 'Groceries', totalLimit: 500 },
    { id: SHOPPING, name: 'Shopping', totalLimit: 200 },
  ],
  transactions: [STORED],
  settings: {} as AppState['settings'],
});

let container: HTMLDivElement;
let root: Root;
let state: AppState;
let ops: ReturnType<typeof useTransactionOps>;
const setDbError = vi.fn<(message: string | null) => void>();

function Harness() {
  const [appState, setAppState] = useState(createAppState);
  state = appState;
  ops = useTransactionOps({ appState, setAppState, setDbError, categoriesLoaded: true });
  return null;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  apiMocks.restFetch.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const [, shoppingShare] = expandSplit(STORED);

describe('deleting one share', () => {
  it('deletes the purchase', async () => {
    apiMocks.restFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await act(async () => {
      await ops.handleDeleteTransaction(shoppingShare.id);
    });

    expect(apiMocks.restFetch.mock.calls[0][0]).toBe('/transactions?id=in.("tx-1")');
    expect(state.transactions).toEqual([]);
  });
});

describe('saving an edit reached through one share', () => {
  it('writes the whole purchase', async () => {
    apiMocks.restFetch.mockResolvedValueOnce(Response.json([{ id: 'tx-1' }]));

    await act(async () => {
      await ops.handleUpdateTransaction({ ...shoppingShare, vendor: 'Real Canadian Superstore' });
    });

    const [path, init] = apiMocks.restFetch.mock.calls[0];
    expect(path).toBe('/transactions?id=eq.tx-1');
    expect(JSON.parse(init.body)).toMatchObject({
      vendor: 'Real Canadian Superstore',
      amount: 67.5,
      budget: 'Groceries',
      split_budget: 'Shopping',
      split_amount: 27.5,
    });
  });

  it('says in plain words when the database has not been updated for splits', async () => {
    apiMocks.restFetch.mockResolvedValueOnce(
      Response.json(
        { code: 'PGRST204', message: "Could not find the 'split_amount' column of 'transactions' in the schema cache" },
        { status: 400 },
      ),
    );

    await act(async () => {
      await ops.handleUpdateTransaction(STORED);
    });

    expect(setDbError).toHaveBeenCalledWith(SPLIT_NEEDS_DATABASE_UPDATE_MESSAGE);
    expect(state.transactions[0]).toEqual(STORED);
  });
});
