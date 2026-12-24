// @vitest-environment happy-dom
/**
 * Reloading the purchases never leaves some of the household's spending out.
 *
 * Two ways it did. When the partner's half of a reload failed, the list was
 * replaced with the signed-in person's half alone, so the balance rose by
 * everything the partner had spent. And the database answers with at most a
 * thousand rows and does not say it stopped, so a longer history lost its
 * oldest purchases.
 */
import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../../../app/types';

const api = vi.hoisted(() => ({ restFetch: vi.fn(), callRpc: vi.fn() }));
vi.mock('../../../app/lib/api/supabase', () => ({ supabase: { auth: {} } }));
vi.mock('../../../app/lib/api/apiHelpers', () => ({
  clearCachedAccessToken: vi.fn(),
  setCachedAccessToken: vi.fn(),
  getAuthHeaders: async () => ({}),
  restFetch: api.restFetch,
  callRpc: api.callRpc,
  REST_BASE: 'https://supabase.example.test/rest/v1',
  DEFAULT_MONTHLY_INCOME: 3000,
}));
vi.mock('../../../app/lib/time/serverClock', () => ({ syncServerClock: async () => undefined }));

import { useDataLoading } from '../../../app/data/useDataLoading';
import { DEFAULT_SETTINGS } from '../../../app/lib/settings/defaultSettings';

const row = (id: string, userId: string) => ({
  id, user_id: userId, vendor: `Shop ${id}`, amount: 10, date: '2026-10-01', budget: 'Groceries',
  label: 'Manual', recur: 'One-time', created_at: '2026-10-01T12:00:00.000Z',
});
const reply = (body: unknown, status = 200) => ({
  ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body,
});

let rows: Record<string, unknown[]>;
let failFor: string | null;

function answer(path: string) {
  if (path.startsWith('/settings')) {
    return reply(path.includes('partner_id') ? [{ partner_id: 'partner', partner_name: 'Sam', partner_email: null }] : []);
  }
  if (!path.startsWith('/transactions')) return reply([]);
  const query = new URLSearchParams(path.split('?', 2)[1]);
  const userId = String(query.get('user_id')).replace('eq.', '');
  if (userId === failFor) return reply({ message: 'timeout' }, 503);
  const asked = query.get('id');
  if (asked) return reply((rows[userId] as { id: string }[]).filter((r) => asked.includes(`"${r.id}"`)));
  const offset = Number(query.get('offset') ?? 0);
  // The database's own cap, whatever was asked for.
  const limit = Math.min(1000, Number(query.get('limit') ?? 1000));
  return reply(rows[userId].slice(offset, offset + limit));
}

function mount() {
  const accountScopeRef = { current: { userId: 'me', generation: 1 } };
  const scope = { userId: 'me', generation: 1 };
  const hook = renderHook(() => {
    const [appState, setAppState] = useState<AppState>({
      user: {
        id: 'me', name: 'Me', email: 'me@example.test', hasJointAccounts: true, budgetingSolo: false,
        monthlyIncome: 4000, partnerId: 'partner',
      },
      budgets: [],
      transactions: [],
      settings: { ...DEFAULT_SETTINGS },
    } as AppState);
    return { appState, ...useDataLoading({ setAppState, setDbError: vi.fn(), accountScopeRef }) };
  });
  return { hook, scope };
}

beforeEach(() => {
  localStorage.clear();
  failFor = null;
  rows = { me: [row('mine', 'me')], partner: [row('theirs', 'partner')] };
  api.restFetch.mockImplementation(async (path: string) => answer(path));
  api.callRpc.mockResolvedValue({ ok: false, message: 'not available' });
});

describe('reloading the purchases', () => {
  it('keeps the partner’s purchases when only their half fails', async () => {
    const { hook, scope } = mount();
    await act(() => hook.result.current.loadUserData('me', scope));
    const ids = () => hook.result.current.appState.transactions.map((tx) => tx.id).sort();
    expect(ids()).toEqual(['mine', 'theirs']);

    failFor = 'partner';
    rows.me = [row('mine', 'me'), row('new', 'me')];
    await act(() => hook.result.current.loadTransactions('me'));
    expect(ids()).toEqual(['mine', 'new', 'theirs']);
  });

  it('drops a purchase the partner really deleted', async () => {
    const { hook, scope } = mount();
    await act(() => hook.result.current.loadUserData('me', scope));
    rows.partner = [];
    await act(() => hook.result.current.loadTransactions('me'));
    expect(hook.result.current.appState.transactions.map((tx) => tx.id)).toEqual(['mine']);
  });

  it('reads a history longer than the database answers at once', async () => {
    rows.me = Array.from({ length: 2300 }, (_, i) => row(`t${i}`, 'me'));
    const { hook } = mount();
    await act(() => hook.result.current.loadTransactions('me'));
    expect(hook.result.current.appState.transactions).toHaveLength(2300);
  });
});

describe('re-reading one changed purchase', () => {
  const requests = () => api.restFetch.mock.calls.map(([path]) => String(path)).filter((p) => p.startsWith('/transactions'));

  it('asks for that purchase alone and leaves the rest as they are', async () => {
    rows.me = [row('one', 'me'), row('two', 'me')];
    const { hook, scope } = mount();
    await act(() => hook.result.current.loadUserData('me', scope));
    api.restFetch.mockClear();

    rows.me = [{ ...row('one', 'me'), amount: 99 }];
    await act(() => hook.result.current.loadTransactions('me', { ids: ['one', 'two'] }));

    const shown = hook.result.current.appState.transactions.map((tx) => `${tx.id} ${tx.amount}`).sort();
    expect(shown).toEqual(['one 99', 'theirs 10']);
    expect(requests()).toHaveLength(1);
  });

  it('reads everything while an older whole read is still out', async () => {
    const { hook } = mount();
    let release!: () => void;
    const before = [row('one', 'me')];
    api.restFetch.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return reply(before);
    });
    let older!: Promise<void>;
    act(() => { older = hook.result.current.loadTransactions('me'); });

    rows.me = [{ ...row('one', 'me'), amount: 99 }];
    await act(() => hook.result.current.loadTransactions('me', { ids: ['one'] }));
    await act(async () => { release(); await older; });

    expect(hook.result.current.appState.transactions.map((tx) => tx.amount)).toEqual([99]);
  });
});
