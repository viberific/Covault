import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The home-screen widget on the 1st of the month, and the widget that changed
 * size by itself.
 *
 * On the 1st, before the app was opened, the widget swapped the app's figures
 * for a blank month: "$0 left", no review badge, the phone's light/dark rather
 * than the app's, and — because the blank month was merged AFTER the old
 * month's captures had already been filtered out — nothing captured since
 * midnight showed until the app was opened. widgetSnapshot.test.ts holds the
 * rules (rollWidgetSnapshotToMonth, mergeWidgetDeltas); this file holds the
 * Java to the same order, since nothing in CI can run it.
 *
 * Separately, the widget was drawn for whichever way the PHONE was turned,
 * though a phone's home screen stays upright. A redraw while a video was
 * playing sideways left the upright widget showing a landscape drawing,
 * shrunk to fit, until the next redraw.
 */

const PROVIDER = readFileSync(
  resolve(__dirname, '../../../native/android/CovaultWidgetProvider.java'),
  'utf-8',
);
const STORE = readFileSync(
  resolve(__dirname, '../../../native/android/WidgetDeltaStore.java'),
  'utf-8',
);

function body(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start, `${signature} not found`).toBeGreaterThan(-1);
  // Up to the next method declaration at the same indent.
  const rest = source.slice(start + signature.length);
  const end = rest.search(/\n {4}(?:private |static |public |@Override)/);
  return rest.slice(0, end === -1 ? undefined : end);
}

describe('widget month rollover (native mirror)', () => {
  it('rolls the snapshot into this month before merging captures, wherever it is drawn from', () => {
    for (const signature of [
      'private static JSONObject currentSnapshot(',
      'private static JSONObject beforeLatestCapture(',
    ]) {
      expect(body(PROVIDER, signature), signature).toMatch(
        /WidgetDeltaStore\.mergeInto(?:ExcludingLatest)?\(context, rollToThisMonth\(snapshot\)\)/,
      );
    }
  });

  it('starts the new month from the income and keeps the capture timestamp', () => {
    const roll = body(STORE, 'static JSONObject rollToMonth(');
    expect(roll).toContain('rolled.put("remaining", snapshot.optDouble("income", 0));');
    expect(roll).toContain('rolled.put("totalSpent", 0);');
    // Keeping updatedAtMs is what lets the new month's captures through.
    expect(roll).not.toContain('updatedAtMs');
  });

  it('counts a waiting capture on the badge before the month filter drops its money', () => {
    const merge = body(STORE, 'private static JSONObject mergeInto(Context context, JSONObject snapshot, int skipIndex)');
    const pending = merge.indexOf('pendingAdded++');
    const monthFilter = merge.indexOf('monthKey.equals(monthKeyOf(atMs))');
    expect(pending).toBeGreaterThan(-1);
    expect(monthFilter).toBeGreaterThan(pending);
  });

  it('believes landscape only on a large screen, where the home screen turns too', () => {
    const spec = body(PROVIDER, 'private static float[] bitmapSpec(');
    expect(spec).toMatch(
      /orientation == Configuration\.ORIENTATION_LANDSCAPE\s*&& config\.smallestScreenWidthDp >= 600/,
    );
  });
});
