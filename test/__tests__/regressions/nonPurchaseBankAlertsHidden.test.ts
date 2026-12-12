/**
 * With bank alerts set to hidden, alerts that are not purchases are cleared too.
 *
 * Brian, Dec 2026: Covault rightly leaves non-purchases out of his spending,
 * "but those notifications ... still show in my notifications area", and asked
 * to "hide them if they're not transactions". The listener used to keep every
 * alert it had not replaced with one of its own. Nothing in CI runs the
 * Android listener, so this reads the source for the wiring and tests the
 * settings-screen wording directly.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  captureOutcomeLabel,
  describeCaptureOutcome,
  isCaptureProblem,
  parseCaptureOutcomes,
} from '../../../app/lib/capture/captureOutcome';

const JAVA = readFileSync(
  resolve(__dirname, '../../../native/android/NotificationListener.java'),
  'utf8',
);
const HIDE_BODY = JAVA.slice(
  JAVA.indexOf('private void maybeHideBankNotification('),
  JAVA.indexOf('private void hideNotAPurchase('),
);
const HELPER = JAVA.slice(
  JAVA.indexOf('private void hideNotAPurchase('),
  JAVA.indexOf('private void verifyDismissal('),
);

describe('the listener', () => {
  it('sends every non-purchase verdict to the hiding path', () => {
    for (const [flag, outcome] of [
      ['ignoredByUser', 'OUTCOME_USER_IGNORED'],
      ['notAPurchase', 'OUTCOME_NOT_A_PURCHASE'],
      ['moneyComingIn', 'OUTCOME_INCOME'],
      ['chargeDidNotHappen', 'OUTCOME_FAILED_CHARGE'],
      ['nothingSpent', 'OUTCOME_NOT_SPENDING'],
      ['onlyHeld', 'OUTCOME_ONLY_HELD'],
    ]) {
      expect(HIDE_BODY, flag).toMatch(
        new RegExp(`if \\(${flag}\\) \\{\\s*\\n\\s*hideNotAPurchase\\(sbn, securedKey, app, amount, ${outcome}, result\\);`),
      );
    }
  });

  it('keeps a known recurring charge, which is a real purchase', () => {
    expect(HIDE_BODY).toMatch(
      /if \(knownRecurring\) \{\s*\n\s*recordOutcome\(securedKey, app, amount, OUTCOME_KNOWN_RECURRING\);/,
    );
  });

  it('never clears an alert with no amount, such as a sign-in warning', () => {
    const noAmount = HIDE_BODY.indexOf('if (amount == null)');
    expect(noAmount).toBeGreaterThan(-1);
    expect(noAmount).toBeLessThan(HIDE_BODY.indexOf('hideNotAPurchase('));
  });

  it('clears only with hiding switched on and the alert saved to the queue', () => {
    const gate = HELPER.indexOf('if (!isHideBankNotificationsEnabled() || !result.queued)');
    const cancel = HELPER.indexOf('cancelNotification(key);');
    expect(gate).toBeGreaterThan(-1);
    expect(cancel).toBeGreaterThan(gate);
    expect(HELPER.slice(gate, cancel)).toContain('recordOutcome(securedKey, app, amount, keptOutcome);');
  });

  it('checks the alert really left, and records it under its own outcome', () => {
    expect(HELPER).toMatch(/verifyDismissal\(key, securedKey, app, amount, OUTCOME_HIDDEN_NOT_A_PURCHASE\);/);
    expect(/OUTCOME_HIDDEN_NOT_A_PURCHASE = "([a-z_]+)"/.exec(JAVA)?.[1]).toBe('hidden_not_purchase');
  });
});

describe('the settings screen', () => {
  it('reads the new outcome and shows it as Hidden, not as a problem', () => {
    const [row] = parseCaptureOutcomes(
      JSON.stringify([{ at: 1, app: 'com.bmo.mobile', amount: 500, outcome: 'hidden_not_purchase' }]),
    );
    expect(row.outcome).toBe('hidden_not_purchase');
    expect(captureOutcomeLabel('hidden_not_purchase')).toBe('Hidden');
    expect(isCaptureProblem('hidden_not_purchase')).toBe(false);
    expect(describeCaptureOutcome('hidden_not_purchase')).toMatch(/not a purchase/i);
  });
});
