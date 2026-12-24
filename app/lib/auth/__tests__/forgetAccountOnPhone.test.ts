// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const clearAccountData = vi.fn(async () => {});
vi.mock('../../native/covaultNotification', () => ({
  covaultNotification: null,
  clearAccountDataOnPhone: () => clearAccountData(),
}));

import { forgetAccountOnPhone } from '../forgetAccountOnPhone';

const parked = (ownerId: string) => ({
  id: `p-${ownerId}`,
  at: Date.now(),
  attempts: 1,
  ownerId,
  event: { rawNotification: `Purchase of $9.00 for ${ownerId}`, bankAppId: 'com.bmo.mobile' },
});

beforeEach(() => {
  localStorage.clear();
  clearAccountData.mockClear();
  localStorage.setItem('covault_vendor_map_v1', JSON.stringify([{ vendor_key: 'safeway', budget: 'Groceries' }]));
  localStorage.setItem('covault_review_queue_v1', '[]');
  localStorage.setItem('covault_ai_extraction_cache_v1', JSON.stringify({ k: 'Purchase at SAFEWAY' }));
  localStorage.setItem('covault_pending_holds', JSON.stringify([{ id: 'h1', amount: 100 }]));
  localStorage.setItem('covault_community_flags_v1', JSON.stringify({ contribute: true }));
  localStorage.setItem('covault_first_paint_v1', JSON.stringify({ transactions: [] }));
  localStorage.setItem('covault_processed_notifs_v1', JSON.stringify(['com.bmo.mobile|habc']));
  localStorage.setItem('covault_capture_handoff', JSON.stringify([parked('alex'), parked('sam')]));
});

const has = (key: string) => localStorage.getItem(key) !== null;

describe('signing out of the phone', () => {
  it('removes what the phone learned about the account and clears the widget', async () => {
    await forgetAccountOnPhone('alex', 'signed-out');

    for (const key of [
      'covault_vendor_map_v1',
      'covault_review_queue_v1',
      'covault_ai_extraction_cache_v1',
      'covault_pending_holds',
      'covault_community_flags_v1',
      'covault_first_paint_v1',
    ]) {
      expect(has(key), key).toBe(false);
    }
    expect(clearAccountData).toHaveBeenCalledTimes(1);
  });

  it('keeps purchases still waiting to be saved, and the markers that stop a double capture', async () => {
    await forgetAccountOnPhone('alex', 'signed-out');

    expect(has('covault_processed_notifs_v1')).toBe(true);
    const waiting = JSON.parse(localStorage.getItem('covault_capture_handoff') || '[]');
    expect(waiting.map((row: { ownerId: string }) => row.ownerId)).toEqual(['alex', 'sam']);
  });
});

// The Android half cannot run here, so its list is read instead. Each of these
// names a shop, an amount or a category belonging to the account that left.
it('clears every account record the phone keeps outside the app', () => {
  const java = readFileSync(resolve(__dirname, '../../../../native/android/CovaultNotificationPlugin.java'), 'utf8');
  const method = java.split('public void clearAccountData(', 2)[1].split('@PluginMethod', 1)[0];
  const cleared = [...method.matchAll(/\.remove\(\w+\.(\w+)\)/g)].map(([, key]) => key);
  expect(cleared.sort()).toEqual([
    'AUTO_FILED_NOTE_KEY', 'CAPTURE_LOG_PREF', 'CHOICES_KEY', 'DELTAS_KEY',
    'RECURRING_CHARGES_KEY', 'RULES_KEY', 'SKIP_RULES_KEY', 'SNAPSHOT_KEY',
  ]);
});

describe('deleting the account', () => {
  it('also drops that account’s waiting purchases, and nobody else’s', async () => {
    await forgetAccountOnPhone('alex', 'deleted');

    const waiting = JSON.parse(localStorage.getItem('covault_capture_handoff') || '[]');
    expect(waiting.map((row: { ownerId: string }) => row.ownerId)).toEqual(['sam']);
  });
});
