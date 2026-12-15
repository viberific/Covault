import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The widget said "1 to review" for a purchase that had filed itself.
 *
 * The phone decides on its own, with the app closed, whether a capture will
 * wait in Review (WidgetDeltaStore.willAwaitReview). Its copy of the rules is
 * deliberately simpler than the app's, so a purchase the app files through a
 * branch rule, an alias or a merchant signal looked to the phone like one
 * that would wait. Nothing told it otherwise, and the "N auto-filed" note
 * never counted that purchase.
 *
 * Now the app reports each capture it filed without review, found by the bank
 * alert's post time, and the phone moves that capture from "to review" to the
 * note. Only the app's JS side runs here; the Java half is pinned by reading
 * its source, because nothing in CI runs it or draws the widget.
 */

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
}));

import { markWidgetAutoFiled } from '../../../app/lib/native/covaultNotification';

const root = resolve(__dirname, '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf-8');

function javaMethod(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start, `${signature} not found`).toBeGreaterThan(-1);
  const next = source.indexOf('\n    static ', start + signature.length);
  return source.slice(start, next === -1 ? undefined : next);
}

describe('the app telling the widget a purchase filed itself', () => {
  it('passes the capture time and whether to announce it', async () => {
    const plugin = { markWidgetAutoFiled: vi.fn().mockResolvedValue(undefined) };

    await markWidgetAutoFiled(1_765_800_000_000, true, plugin as never);

    expect(plugin.markWidgetAutoFiled).toHaveBeenCalledWith({ atMs: 1_765_800_000_000, announce: true });
  });

  it('stays quiet on a phone whose app predates the method', async () => {
    const plugin = { markWidgetAutoFiled: vi.fn().mockRejectedValue(new Error('not implemented')) };

    await expect(markWidgetAutoFiled(1_765_800_000_000, false, plugin as never)).resolves.toBeUndefined();
  });

  it('is sent for an auto-filed capture, announced only while Covault is off screen', () => {
    const hook = read('app/hooks/useNotificationListener.ts');
    const call = hook.slice(hook.indexOf('void markWidgetAutoFiled('));
    expect(call.startsWith('void markWidgetAutoFiled(event.timestamp')).toBe(true);
    expect(call.slice(0, call.indexOf(';'))).toContain("document.visibilityState === 'hidden'");

    const guard = hook.slice(0, hook.indexOf('void markWidgetAutoFiled('));
    expect(guard.slice(guard.lastIndexOf('if ('))).toContain('result.autoAccepted === true');
  });
});

describe('the phone side', () => {
  const store = read('native/android/WidgetDeltaStore.java');

  it('moves only a capture it had counted as waiting, so nothing is counted twice', () => {
    const body = javaMethod(store, 'static boolean markAutoFiled(');
    expect(body).toContain('d.optLong("atMs", -1) != atMs');
    expect(body).toContain('if (!d.optBoolean("pending", true)) return false;');
    expect(body).toContain('d.put("pending", false);');
    expect(body).toContain('if (announce) addToAutoFiledNote(editor, context, atMs);');
    expect(body).toContain('editor.commit();');
  });

  it('records a capture under the same time the app reports it by', () => {
    const listener = read('native/android/NotificationListener.java');
    expect(listener).toContain('WidgetDeltaStore.recordDelta(this, amount, vendor, sbn.getPostTime())');
    expect(listener).toMatch(/broadcastTransaction\(\s*packageName, amount, vendor, fullText, sbn\.getPostTime\(\)/);
    expect(listener).toContain('transaction.put("timestamp", postTime);');
  });

  it('is reachable from the app and redraws the widget when something changed', () => {
    const plugin = read('native/android/CovaultNotificationPlugin.java');
    const body = plugin.slice(plugin.indexOf('public void markWidgetAutoFiled('));
    expect(body.slice(0, body.indexOf('call.resolve();'))).toContain('CovaultWidgetProvider.updateAll(getContext())');
  });
});
