/**
 * Filing a purchase from the buttons on its capture notification.
 *
 * The phone writes a tap down against the notification's id; the app finds
 * the row carrying that id and files it. These tests drive the real module
 * through a stand-in phone and a stand-in database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BudgetCategory } from '../../../types';

const restFetch = vi.fn();
vi.mock('../../api/apiHelpers', () => ({
  restFetch: (...args: unknown[]) => restFetch(...args),
}));

const phone = vi.hoisted(() => ({
  stored: {} as Record<string, { category: string; atMs: number }>,
  forgotten: [] as Record<string, number>[],
}));
vi.mock('../../native/covaultNotification', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../native/covaultNotification')>();
  const plugin = {
    readQuickFileChoices: async () => ({ choices: JSON.stringify(phone.stored) }),
    forgetQuickFileChoices: async ({ handled }: { handled: string }) => {
      phone.forgotten.push(JSON.parse(handled));
    },
  } as unknown as Parameters<typeof real.readQuickFileChoices>[0];
  return {
    ...real,
    readQuickFileChoices: () => real.readQuickFileChoices(plugin),
    forgetQuickFileChoices: (handled: Parameters<typeof real.forgetQuickFileChoices>[0]) =>
      real.forgetQuickFileChoices(handled, plugin),
  };
});

import {
  QUICK_FILE_CHOICE_TTL_MS,
  applyNotificationQuickFiles,
  planQuickFileChoice,
} from '../notificationQuickFile';
import { QUICK_FILE_UNDO } from '../../native/covaultNotification';

const budgets: BudgetCategory[] = [
  { id: 'budget:groceries', name: 'Groceries', totalLimit: 500 },
  { id: 'budget:household', name: 'Household', totalLimit: 200 },
];
const NOW = Date.parse('2026-12-07T12:00:00Z');
const waiting = { id: 'tx-1', budget: 'Groceries', caught_cleared: false, split_budget: null };

describe('what one tap asks for', () => {
  const tap = (category: string, atMs = NOW - 60_000) => ({ notificationId: -42, category, atMs });

  it('files a purchase waiting in Review under the category tapped', () => {
    expect(planQuickFileChoice(tap('household'), waiting, budgets, NOW)).toEqual({
      kind: 'write',
      rowId: 'tx-1',
      payload: { caught_cleared: true, budget: 'Household' },
    });
  });

  it('waits for a purchase that is not a row yet, for two weeks', () => {
    expect(planQuickFileChoice(tap('Household'), null, budgets, NOW)).toEqual({ kind: 'wait' });
    expect(planQuickFileChoice(tap('Household', NOW - QUICK_FILE_CHOICE_TTL_MS - 1), null, budgets, NOW))
      .toEqual({ kind: 'forget' });
  });

  it('leaves a purchase already dealt with in the app alone', () => {
    expect(planQuickFileChoice(tap('Household'), { ...waiting, caught_cleared: true }, budgets, NOW))
      .toEqual({ kind: 'forget' });
    expect(planQuickFileChoice(tap('Household'), { ...waiting, split_budget: 'Household' }, budgets, NOW))
      .toEqual({ kind: 'forget' });
  });

  it('drops a tap for a category that no longer exists, leaving the purchase in Review', () => {
    expect(planQuickFileChoice(tap('Pets'), waiting, budgets, NOW)).toEqual({ kind: 'forget' });
  });

  it('puts a filed purchase back in Review on Undo, and does nothing to one still there', () => {
    expect(planQuickFileChoice(tap(QUICK_FILE_UNDO), { ...waiting, caught_cleared: true }, budgets, NOW))
      .toEqual({ kind: 'write', rowId: 'tx-1', payload: { caught_cleared: false } });
    expect(planQuickFileChoice(tap(QUICK_FILE_UNDO), waiting, budgets, NOW)).toEqual({ kind: 'forget' });
  });
});

describe('filing the taps waiting on the phone', () => {
  beforeEach(() => {
    restFetch.mockReset();
    phone.stored = {};
    phone.forgotten = [];
  });

  it('finds the purchase by its notification, files it, and forgets the tap', async () => {
    phone.stored = { '-42': { category: 'Household', atMs: NOW - 1000 } };
    restFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === 'PATCH' ? Response.json([{ id: 'tx-1' }]) : Response.json([waiting]),
    );

    await expect(applyNotificationQuickFiles('person-1', budgets, NOW)).resolves.toBe(true);

    const [lookup, write] = restFetch.mock.calls;
    expect(decodeURIComponent(lookup[0])).toContain('user_id=eq.person-1&raw_notification=like.*covault:notif-id -42 -->*');
    expect(write[0]).toBe('/transactions?id=eq.tx-1');
    expect(JSON.parse(write[1].body)).toEqual({ caught_cleared: true, budget: 'Household' });
    expect(phone.forgotten).toEqual([{ '-42': NOW - 1000 }]);
  });

  it('keeps a tap whose purchase has not reached the database yet', async () => {
    phone.stored = { '7': { category: 'Household', atMs: NOW - 1000 } };
    restFetch.mockResolvedValue(Response.json([]));

    await expect(applyNotificationQuickFiles('person-1', budgets, NOW)).resolves.toBe(false);

    expect(restFetch).toHaveBeenCalledTimes(1);
    expect(phone.forgotten).toEqual([]);
  });

  it('keeps a tap when the database could not be asked or refused the write', async () => {
    phone.stored = { '7': { category: 'Household', atMs: NOW - 1000 } };
    restFetch.mockResolvedValueOnce(new Response('', { status: 401 }));
    await applyNotificationQuickFiles('person-1', budgets, NOW);

    restFetch.mockResolvedValueOnce(Response.json([waiting])).mockResolvedValueOnce(Response.json([]));
    await expect(applyNotificationQuickFiles('person-1', budgets, NOW)).resolves.toBe(false);

    expect(phone.forgotten).toEqual([]);
  });
});
