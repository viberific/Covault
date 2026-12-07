/**
 * The [Groceries] [Split…] [Household] buttons on a capture notification.
 *
 * Nothing in CI taps a notification button on a phone, so this pins the
 * shape the behaviour depends on, across the four places it crosses:
 *
 *   - the listener only offers buttons on a bank capture it is sure of, never
 *     on an email, a quiet capture or a fuel hold, and carries the pair on the
 *     queued capture so the app knows the notification has buttons;
 *   - every button needs the phone unlocked;
 *   - a tap is written down (commit, not apply) before the notification says
 *     "Filed as", and a running app is told to look;
 *   - the app leaves a notification with buttons standing instead of
 *     replacing it with its own, which has none.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

const LISTENER = read('native/android/NotificationListener.java');
const RECEIVER = read('native/android/QuickFileReceiver.java');
const STORE = read('native/android/WidgetDeltaStore.java');
const PLUGIN = read('native/android/CovaultNotificationPlugin.java');
const MANIFEST = read('native/android/AndroidManifest.xml');
const USE_LISTENER = read('app/hooks/useNotificationListener.ts');

const between = (text: string, start: string, end: string) =>
  text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));

describe('which captures get buttons', () => {
  const broadcast = between(LISTENER, 'private CaptureResult broadcastTransaction', 'boolean queued = queueTransaction');

  it('never an email, a quiet capture or a fuel hold', () => {
    expect(broadcast).toContain('(fromEmail || captureQuietly || looksLikePreAuthHold(rawText))');
    expect(broadcast).toContain('WidgetDeltaStore.quickFileFor(this, vendor)');
  });

  it('carries the pair on the capture, written before the queue is', () => {
    expect(broadcast).toContain('transaction.put("quick_file"');
  });

  it('only for a shop matched exactly or by a prefix rule, never by a loose "contains"', () => {
    const lookup = between(STORE, 'static String[] quickFileFor', 'private static String[] pairOf');
    expect(lookup).toContain('key.equals(matchKey)');
    expect(lookup).toContain('"prefix".equals(r.optString("matchType", "")) && key.startsWith(matchKey)');
    expect(lookup).not.toContain('contains(');
  });
});

describe('the buttons', () => {
  const builder = between(LISTENER, 'static androidx.core.app.NotificationCompat.Builder buildCaptureNotification', 'static android.app.PendingIntent openApp');

  it('are category, Split…, category, in that order', () => {
    const first = builder.indexOf('fileAction(context, id, amount, vendor, quickFile, 0)');
    const split = builder.indexOf('"Split…"');
    const second = builder.indexOf('fileAction(context, id, amount, vendor, quickFile, 1)');
    expect(first).toBeGreaterThan(-1);
    expect(split).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(split);
  });

  it('each need the phone unlocked', () => {
    const actions = (builder.match(/\.setAuthenticationRequired\(true\)/g) || []).length;
    expect(actions).toBe(2);
    expect(RECEIVER).toContain('.setAuthenticationRequired(true)');
  });

  it('open Split… on that purchase, and keep it apart from the review link', () => {
    expect(builder).toContain('ROUTE_SPLIT_PREFIX + id');
    expect(LISTENER).toContain('static final String ROUTE_SPLIT_PREFIX = "split:"');
  });
});

describe('a tap', () => {
  it('is on disk before the notification says it was filed', () => {
    const onReceive = between(RECEIVER, 'public void onReceive', 'private static boolean record');
    expect(onReceive.indexOf('record(context, id')).toBeLessThan(onReceive.indexOf('filedNotification('));
    expect(RECEIVER).toContain('.commit()');
    expect(RECEIVER).not.toContain('.apply()');
  });

  it('tells a running app to file it now', () => {
    expect(RECEIVER).toContain('new Intent(ACTION_CHOSEN)');
    expect(PLUGIN).toContain('notifyListeners("quickFileChosen"');
  });

  it('reaches a receiver no other app can call', () => {
    expect(MANIFEST).toMatch(/android:name="\.QuickFileReceiver"[\s\S]{0,80}android:exported="false"/);
  });
});

describe('the app', () => {
  it('leaves a notification with buttons standing rather than replacing it', () => {
    expect(USE_LISTENER).toContain('const keepsButtons = (event.quick_file?.length ?? 0) >= 2 && result.autoAccepted !== true;');
    expect(USE_LISTENER).toContain('if (!keepsButtons) void sendExpenseCapturedNotification(');
  });

  it('is handed the pair on both routes a capture arrives by', () => {
    expect((PLUGIN.match(/putQuickFile\(event, json\);/g) || []).length).toBe(2);
  });
});
