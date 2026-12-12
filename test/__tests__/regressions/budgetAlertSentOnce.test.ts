/**
 * One budget crossing a threshold sends one alert, however many checks overlap.
 *
 * Brian, Dec 2026: "When I get a notification that my budget is 85% etc I get
 * like 5 notifications." The dashboard reruns this check every time the
 * month's purchases change, and a single capture changes them several times
 * in a second. Each run waited on the permission check and the schedule call
 * before remembering the alert, so every run that began during that wait sent
 * it again.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const schedule = vi.fn();

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
}));
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    // A real permission check is a round trip to Android, so it yields.
    checkPermissions: vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return { display: 'granted' };
    }),
    requestPermissions: vi.fn(),
    schedule: (...args: unknown[]) => schedule(...args),
  },
}));

class MemoryStorage {
  private store = new Map<string, string>();
  getItem(k: string) { return this.store.has(k) ? this.store.get(k)! : null; }
  setItem(k: string, v: string) { this.store.set(k, String(v)); }
  removeItem(k: string) { this.store.delete(k); }
  clear() { this.store.clear(); }
}
const storage = new MemoryStorage();
vi.stubGlobal('localStorage', storage);

import { checkAndTriggerAppNotifications } from '../../../app/lib/native/appNotifications';
import type { BudgetCategory, Transaction } from '../../../app/types';

const ME = 'me';
const GROCERIES: BudgetCategory = { id: 'b-groceries', name: 'Groceries', totalLimit: 500 };
const SETTINGS = { app_notifications_enabled: true, smart_notifications_enabled: true };

const spend = (amount: number): Transaction =>
  ({
    id: `tx-${amount}`,
    user_id: ME,
    vendor: 'Save On Foods',
    amount,
    date: '2026-12-11',
    budget_id: GROCERIES.id,
    is_projected: false,
    label: 'Automatic',
  }) as Transaction;

function run(remainingMoney = 1000) {
  return checkAndTriggerAppNotifications({
    userId: ME,
    budgets: [GROCERIES],
    transactions: [spend(425)],
    remainingMoney,
    settings: SETTINGS,
  });
}

function titlesSent(): string[] {
  return schedule.mock.calls.map(
    (c) => (c[0] as { notifications: Array<{ title: string }> }).notifications[0].title,
  );
}

beforeEach(() => {
  schedule.mockClear();
  storage.clear();
});

describe('budget alerts are sent once', () => {
  it('five overlapping checks at 85% send one warning', async () => {
    await Promise.all([run(), run(), run(), run(), run()]);
    expect(titlesSent()).toEqual(['Budget warning']);
  });

  it('five overlapping checks with a negative balance send one balance alert', async () => {
    await Promise.all([run(-20), run(-20), run(-20), run(-20), run(-20)]);
    expect(titlesSent().filter((t) => t === 'Balance alert')).toHaveLength(1);
    expect(titlesSent().filter((t) => t === 'Budget warning')).toHaveLength(1);
  });
});
