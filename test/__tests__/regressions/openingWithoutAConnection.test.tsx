// @vitest-environment happy-dom
/**
 * Covault opened with no connection shows what it last knew.
 *
 * Two things hid it. The settings decide whether an account may use the app,
 * and while they were unread the loading screen stayed up, which offline was
 * for good. And a sign-in more than an hour old cannot be renewed offline, so
 * the person was shown the sign-in screen and their saved dashboard was
 * thrown away, though they had never signed out.
 */
import { useRef, useState } from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../renderWithProviders';
import type { AppState } from '../../../app/types';

const mocks = vi.hoisted(() => ({
  listeners: [] as ((event: string, session: unknown) => void)[],
  getSession: vi.fn(),
  restFetch: vi.fn(),
}));
vi.mock('../../../app/lib/api/supabase', () => ({
  supabase: {
    auth: {
      storageKey: 'sb-test-auth-token',
      getSession: mocks.getSession,
      onAuthStateChange: (listener: (event: string, session: unknown) => void) => {
        mocks.listeners.push(listener);
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  },
}));
vi.mock('../../../app/lib/api/apiHelpers', () => ({
  clearCachedAccessToken: vi.fn(),
  setCachedAccessToken: vi.fn(),
  getAuthHeaders: async () => ({}),
  restFetch: mocks.restFetch,
  callRpc: async () => ({ ok: false }),
  REST_BASE: 'https://supabase.example.test/rest/v1',
  DEFAULT_MONTHLY_INCOME: 3000,
}));

import { useAuthState, type AuthStatus } from '../../../app/hooks/useAuthState';
import { useDataLoading } from '../../../app/data/useDataLoading';
import { useRetryAccountLoad } from '../../../app/hooks/useRetryAccountLoad';
import { getEntitlementStatus } from '../../../app/lib/auth/entitlement';
import { writeFirstPaintCache } from '../../../app/lib/cache/firstPaintCache';
import AccountUnreachable from '../../../app/components/common/AccountUnreachable';
import { DEFAULT_SETTINGS } from '../../../app/lib/settings/defaultSettings';

const person = { id: 'me', email: 'me@example.test', created_at: '2020-01-01T00:00:00Z', user_metadata: {} };
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const remember = (trial_ends_at: string) => writeFirstPaintCache({
  userId: 'me', savedAt: Date.now(), hiddenCategories: [], monthlyIncome: 4000,
  budgets: [{ id: 'budget:groceries', name: 'Groceries', totalLimit: 500 }],
  transactions: [{
    id: 'saved', user_id: 'me', vendor: 'Safeway', amount: 20, date: '2026-12-01', budget_id: 'budget:groceries',
    is_projected: false, label: 'Manual', created_at: '2026-12-01T12:00:00Z',
  }],
  access: { is_tester: false, subscription_status: 'none', trial_ends_at },
});

function Screen() {
  const accountScopeRef = useRef({ userId: null as string | null, generation: 0 });
  const [auth, setAuthState] = useState<AuthStatus>('loading');
  const [unread, setUnread] = useState(false);
  const [state, setAppState] = useState<AppState>({
    user: null, budgets: [], transactions: [], settings: { ...DEFAULT_SETTINGS },
  } as AppState);
  const { loadUserData } = useDataLoading({ setAppState, setDbError: vi.fn(), accountScopeRef });
  const [load] = useState(() => async (userId: string, scope: { userId: string | null; generation: number }) => {
    const read = await loadUserData(userId, scope);
    setUnread(!read);
    return read;
  });
  const [reload] = useState(() => () => { void load('me', accountScopeRef.current); });
  useAuthState({ setAppState, setAuthState, loadUserData: load, accountScopeRef });
  useRetryAccountLoad(unread, reload);
  return (
    <p role="status">
      {auth} {getEntitlementStatus(state.user)} {unread ? 'unread' : 'read'} {state.transactions.map((t) => t.vendor).join(' ')}
    </p>
  );
}

const online = () => {
  mocks.restFetch.mockImplementation(async (path: string) => Response.json(
    path.startsWith('/settings') && path.includes('monthly_income')
      ? [{ monthly_income: 4000, trial_ends_at: inDays(5), subscription_status: 'none', is_tester: false }]
      : [],
  ));
};

beforeEach(() => {
  localStorage.clear();
  mocks.listeners.length = 0;
  mocks.restFetch.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  // What the library answers when a stale sign-in cannot be renewed.
  mocks.getSession.mockReset().mockResolvedValue({ data: { session: null }, error: { name: 'AuthRetryableFetchError' } });
});

const keepSignIn = () => localStorage.setItem('sb-test-auth-token', JSON.stringify({
  refresh_token: 'r', user: person, expires_at: Math.floor(Date.now() / 1000) - 60,
}));

describe('opening Covault without a connection', () => {
  it('stays signed in and shows the dashboard as it last was', async () => {
    keepSignIn();
    remember(inDays(5));
    renderWithProviders(<Screen />);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('authenticated active unread Safeway'));
    act(() => mocks.listeners[0]('INITIAL_SESSION', null));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('authenticated active unread Safeway'));
  });

  it('does not wait for the sign-in to be renewed first', async () => {
    // The library retries for about 25 seconds before it answers.
    mocks.getSession.mockReturnValue(new Promise(() => {}));
    keepSignIn();
    remember(inDays(5));
    renderWithProviders(<Screen />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('authenticated active'));
    expect(screen.getByRole('status')).toHaveTextContent('Safeway');
  });

  it('loads the account by itself once the phone is back online', async () => {
    keepSignIn();
    remember(inDays(5));
    renderWithProviders(<Screen />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('unread'));

    online();
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('authenticated active read'));
  });

  it('never locks an account on what was remembered about it', async () => {
    keepSignIn();
    remember(inDays(-1));
    renderWithProviders(<Screen />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('authenticated checking unread'));
  });

  it('shows the sign-in screen to somebody who signed out', async () => {
    remember(inDays(5));
    renderWithProviders(<Screen />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('unauthenticated'));
  });

  it('signs out when the server really has ended the sign-in', async () => {
    keepSignIn();
    remember(inDays(5));
    renderWithProviders(<Screen />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('authenticated active'));
    act(() => mocks.listeners[0]('SIGNED_OUT', null));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^unauthenticated checking/));
  });
});

it('offers a way on when nothing is remembered', async () => {
  const onRetry = vi.fn();
  renderWithProviders(<AccountUnreachable isRetrying={false} onRetry={onRetry} onSignOut={vi.fn()} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load your account');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  expect(onRetry).toHaveBeenCalledOnce();
});
