import { describe, it, expect } from 'vitest';
import {
  parseNotificationText,
  FUTURE_CHARGE_PHRASES,
  MONEY_ALREADY_MOVED,
  ACCOUNT_TO_ACCOUNT,
  TRANSFER_TO_OWN_ACCOUNT,
  INCOMING_E_TRANSFER,
} from '../../../app/lib/capture/deviceTransactionParser';
import {
  LISTENER_JAVA,
  javaPattern,
  javaStrings,
  listenerWithholdsWidgetDelta,
} from '../../listenerWidgetGate';

/**
 * A card payment put the home-screen widget thousands into the red.
 *
 * The listener adds a capture to the widget as spending the moment it lands,
 * because with the app closed nothing else can. It already held back alerts it
 * stays quiet about — a price alert, a deposit, a declined card, a balance, a
 * hold. But the parser refuses five more kinds that the listener had no copy
 * of: a refund, money moved between the user's own accounts (paying their own
 * credit card included), a charge still to come, an e-Transfer arriving, and
 * an alert with no spending word or dollar sign. Each of those still landed on
 * the widget, and stayed there until the app was opened and threw it away.
 *
 * The listener now asks the same questions before it writes the delta. It
 * still ANNOUNCES these alerts — that is unchanged — so the only thing a wrong
 * answer here can cost is a widget a few hours behind on one purchase.
 *
 * Nothing in CI draws the widget; this pins the rule, not the pixels.
 */

describe('the listener copies the parser exactly', () => {
  it('has the same list of charge-still-to-come phrases', () => {
    expect(javaStrings('FUTURE_CHARGE_PHRASES')).toEqual(FUTURE_CHARGE_PHRASES);
  });

  it.each([
    ['MONEY_ALREADY_MOVED', MONEY_ALREADY_MOVED],
    ['ACCOUNT_TO_ACCOUNT', ACCOUNT_TO_ACCOUNT],
    ['TRANSFER_TO_OWN_ACCOUNT', TRANSFER_TO_OWN_ACCOUNT],
    ['INCOMING_E_TRANSFER', INCOMING_E_TRANSFER],
  ])('has the same %s pattern', (name, parserPattern) => {
    expect(javaPattern('PARSER_ONLY_PATTERNS', name)).toBe(parserPattern.source);
  });
});

describe('where the check sits', () => {
  it('decides the widget delta, inside the guarded widget block', () => {
    const handler = LISTENER_JAVA.slice(LISTENER_JAVA.indexOf('private void handleNotificationPosted('));
    const broadcast = handler.indexOf('CaptureResult result = broadcastTransaction(');
    const quietGate = handler.indexOf('!captureQuietly)');
    const check = handler.indexOf('!parserRefusesForWidget(fullText)');
    const record = handler.indexOf('WidgetDeltaStore.recordDelta(');
    expect(broadcast).toBeGreaterThan(-1);
    expect(quietGate, 'the widget block comes after the capture path').toBeGreaterThan(broadcast);
    expect(check, 'the check sits inside the widget block').toBeGreaterThan(quietGate);
    expect(record, 'and comes before the delta is written').toBeGreaterThan(check);
  });

  it('is not part of the quiet verdict, so announcements are unchanged', () => {
    const quiet = /boolean captureQuietly\s*=\s*([^;]+);/.exec(LISTENER_JAVA);
    expect(quiet).not.toBeNull();
    expect(quiet![1]).not.toContain('parserRefusesForWidget');
  });
});

describe('alerts that are not spending stay off the widget', () => {
  it.each([
    'Your payment of $2,000.00 to your TD Visa was received',
    'Payment of $1,450.00 to your Visa card has been processed',
    'A transfer of $5,000.00 from your chequing account to your savings account was completed',
    'Your recurring transfer of $100.00 to Savings ran today',
    'You transferred $3,000.00 to Savings',
    'Refund of $250.00 from BEST BUY',
    'Your pre-authorized payment to NETFLIX of $16.49 will be processed tomorrow',
    'Upcoming payment: $16.49 to Netflix on Dec 3',
    'You have a new e-Transfer of $400.00 from JOHN SMITH',
  ])('%s', (alert) => {
    expect(parseNotificationText(alert).isOutgoing && !parseNotificationText(alert).isRefund).toBe(false);
    expect(listenerWithholdsWidgetDelta(alert)).toBe(true);
  });
});

describe('real purchases still reach the widget', () => {
  it.each([
    'Tangerine: Purchase of $54.21 at CANADIAN TIRE #123 was charged to your Money-Back Credit Card.',
    'You paid $1,800.00 to LANDLORD JOHN via Interac e-Transfer',
    'Interac e-Transfer of $25.00 sent to Mia',
    'Bill paid: $64.00 to SHAW CABLE',
    'You were charged $10.99 by Spotify. Your plan renews on Jan 3',
    'RBC: You spent $102.44 at SAFEWAY #8812. Available credit is $4,201.33.',
    'STAPLES #462 CA$1.85 with Visa •••• 4321',
  ])('%s', (alert) => {
    expect(parseNotificationText(alert).isOutgoing).toBe(true);
    expect(listenerWithholdsWidgetDelta(alert)).toBe(false);
  });
});
