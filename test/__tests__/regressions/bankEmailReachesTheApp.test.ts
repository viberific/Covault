// @vitest-environment happy-dom
/**
 * A bank that only sends email was never captured at all.
 *
 * The phone passed the app the text of the alert and nothing else, so the
 * sender's name, which has to be a bank before an email is read, always
 * arrived empty and every email was refused. The time the alert was posted was
 * missing for the same reason.
 *
 * The second half is Java, which nothing in CI runs, so it is pinned as text.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../app/lib/ai/aiExtractor', () => ({
  extractWithAI: async () => null,
  aiFindRefundMatch: async () => null,
}));
vi.mock('../../../app/lib/api/apiHelpers', () => ({
  restFetch: async () => ({ ok: true, status: 200, json: async () => [], text: async () => '[]' }),
  REST_BASE: 'https://example.test/rest/v1',
  getAuthHeaders: async () => ({}),
}));
vi.mock('../../../app/lib/api/supabase', async () => ({
  supabase: (await import('../../captureLedger')).fakeSupabase,
  supabaseUrl: 'https://example.test',
  supabaseAnonKey: 'anon',
}));

import { ledger, resetLedger } from '../../captureLedger';
import {
  processNotificationWithAI,
  _clearDedupCacheForTesting,
} from '../../../app/lib/capture/notificationProcessor';
import { setSourceSelected } from '../../../app/lib/capture/captureSources';

const CATEGORIES = ['Groceries', 'Leisure', 'Other'].map((name) => ({ id: name, name }));
const body = 'Purchase alert: You spent $42.10 at SAFEWAY #4410 with your credit card.';

const email = (sender: string) =>
  processNotificationWithAI(
    'user-1',
    {
      rawNotification: `${sender}\n${body}`,
      bankAppId: 'com.google.android.gm',
      bankName: 'Gmail',
      notificationTimestamp: new Date(2026, 9, 14, 14, 0).getTime(),
      notificationTitle: sender,
      notificationBody: body,
    },
    CATEGORIES,
  );

beforeEach(() => {
  resetLedger();
  localStorage.clear();
  // Mail is read only once the user picks their mail app as a source.
  setSourceSelected('com.google.android.gm', true);
  _clearDedupCacheForTesting();
});

describe('an email about a purchase', () => {
  it('from a bank waits in Review', async () => {
    const result = await email('Scotiabank');
    expect(result.autoAccepted).toBeFalsy();
    expect(ledger.transactions).toHaveLength(1);
    expect(ledger.transactions[0]).toMatchObject({ vendor: 'Safeway', amount: 42.1 });
  });

  it('from anyone else is refused', async () => {
    await email('Jordan Lee');
    expect(ledger.transactions).toHaveLength(0);
  });
});

describe('what the phone hands the app', () => {
  const java = (file: string) =>
    readFileSync(resolve(__dirname, `../../../native/android/${file}`), 'utf-8');
  const PLUGIN = java('CovaultNotificationPlugin.java');
  const LISTENER = java('NotificationListener.java');

  it('includes the sender, the body, the channel and the time, live or queued', () => {
    const helper = PLUGIN.slice(PLUGIN.indexOf('void putAlertParts('));
    const copied = helper.slice(0, helper.indexOf('\n    }'));
    expect(copied).toContain('"timestamp"');
    expect(copied).toContain('{ "channel", "title", "body" }');
    expect(PLUGIN.match(/putAlertParts\(\w+, \w+\);/g)).toHaveLength(2);
  });

  it('reads bold or coloured alert text, which Android does not hand over as a String', () => {
    expect(LISTENER).toMatch(/String extraText\(Bundle extras, String key\)/);
    expect(LISTENER).toContain('extras.getCharSequence(key)');
    expect(LISTENER).not.toMatch(/extras\.getString\((?:Notification\.EXTRA_|"android\.)(?:TITLE|TEXT|BIG_TEXT|title|text|bigText)/);
  });
});
