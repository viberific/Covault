/**
 * The home-screen widget finds the rule the app saved.
 *
 * Rules are saved under letters and digits alone, but the phone's own copy
 * took only the spaces out of the shop's name. "WENDY'S" was looked up as
 * "wendy's", never found "wendys", and was counted as waiting for Review.
 * There is no Android here, so the Java's own replacement patterns are read
 * out of the file and run.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { toMatchKey } from '../../../app/lib/vendors/vendorMatchConfidence';
import { stripVendorNoise } from '../../../app/lib/capture/deviceTransactionParser';

const java = readFileSync(resolve(__dirname, '../../../native/android/WidgetDeltaStore.java'), 'utf8');
const body = java.split('// RULE_KEY_BEGIN', 2)[1].split('// RULE_KEY_END', 1)[0];
const steps = [...body.matchAll(/replaceAll\("((?:[^"\\]|\\.)*)", "([^"]*)"\)/g)]
  .map(([, pattern, to]) => ({ pattern: new RegExp(pattern.replace(/\\\\/g, '\\'), 'g'), to }));

const phoneKey = (vendor: string) => {
  const [letters, ...number] = steps;
  const shop = number.reduce((name, step) => name.replace(step.pattern, step.to), vendor);
  return shop.toLowerCase().replace(letters.pattern, letters.to);
};

it.each(["WENDY'S #1234", 'A&W', '7-Eleven', 'TIM HORTONS #20024', 'WALMART', "MCDONALD'S 40121"])(
  'reads %s the way the app saved it',
  (vendor) => {
    expect(steps).toHaveLength(3);
    expect(phoneKey(vendor)).toBe(toMatchKey(stripVendorNoise(vendor)));
  },
);

it('uses that key in both places the phone looks a shop up', () => {
  for (const method of ['static Match matchFor(', 'static String[] quickFileFor(']) {
    expect(java.split(method)[1].slice(0, 300)).toContain('normalize(withoutStoreNumber(vendor))');
  }
});
