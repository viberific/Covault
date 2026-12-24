import { describe, expect, it } from 'vitest';
import { parseNotificationText } from '../deviceTransactionParser';

/**
 * Real purchases that used to be refused, read as refunds, or made to repeat
 * every month, because a word the parser listens for turned up in the shop's
 * name or in the sentence the bank adds afterwards.
 */

describe('a purchase whose shop is named like a refusal', () => {
  it.each([
    ['You spent $9.00 at FAILED STATE BREWING', 9, 'Failed State Brewing'],
    ['You spent $9.00 at THE REJECTED BOOKSHOP', 9, 'The Rejected Bookshop'],
    ['FAILED STATE BREWING You spent $9.00 with your credit card.', 9, 'Failed State Brewing'],
    ['Purchase of $30.00 at SOL MARKET approved', 30, 'Sol Market'],
    ['SOL MARKET $30.00 with Visa •••• 4321', 30, 'Sol Market'],
    ['Wealthsimple $12.34 at Sol Market', 12.34, 'Sol Market'],
  ])('is captured: %s', (alert, amount, shop) => {
    const read = parseNotificationText(alert);
    expect(read.isOutgoing).toBe(true);
    expect(read.amount).toBe(amount);
    expect(read.vendorDisplay).toBe(shop);
  });

  it.each([
    'Your purchase of $9.00 at FAILED STATE BREWING was declined',
    'Your payment of $89.99 to ROGERS failed',
    'Payment to Netflix failed. $16.49',
    'Declined: $20.00 at SAFEWAY',
    'Declined NETFLIX $16.49 with Visa •••• 4321',
    'Your card is locked due to failed payment of $20.00',
  ])('is still refused when the charge really failed: %s', (alert) => {
    const read = parseNotificationText(alert);
    expect(read.isOutgoing).toBe(false);
    expect(read.isFailedCharge).toBe(true);
  });
});

describe('a purchase the bank adds a sentence to', () => {
  it.each([
    ['You spent $20.00 at LINK PUB. Price match available.', 20],
    ['Your free trial ended. You were charged $14.99 by SPOTIFY', 14.99],
    ['Purchase of $25.00 at KIDS R US has been approved. Your budget: $20 left', 25],
    ['You spent $40.00 at IKEA. Statement due date is Jan 5.', 40],
  ])('is captured: %s', (alert, amount) => {
    const read = parseNotificationText(alert);
    expect(read.isOutgoing).toBe(true);
    expect(read.isRefund).toBe(false);
    expect(read.amount).toBe(amount);
  });

  it.each([
    ['You spent $45.20 at LOBLAWS. You earned $0.45 cashback.', 45.2],
    ['You spent $45.20 at LOBLAWS and earned $0.45 cashback.', 45.2],
    ['You spent $45.20 at LOBLAWS. Cashback credited to your account: $0.45', 45.2],
    ['You spent $50.00 at TARGET. You can request a refund within 30 days.', 50],
    ['You were charged $5.25 at STARBUCKS. If this was reversed, ignore.', 5.25],
  ])('is spending and not a refund: %s', (alert, amount) => {
    const read = parseNotificationText(alert);
    expect(read.isOutgoing).toBe(true);
    expect(read.isRefund).toBe(false);
    expect(read.amount).toBe(amount);
  });

  it.each([
    'Refund of $14.23 from AMAZON.CA',
    'Your purchase of $37.67 at BEST BUY was refunded',
    'Your purchase of $37.67 at BEST BUY was reversed.',
    'You were charged $37.67 at BEST BUY. This purchase has been refunded.',
    '$57.74 will be refunded to your credit card from AMZN MKTP CA. Your refund may take up to 5 days.',
  ])('is still a refund when the money came back: %s', (alert) => {
    expect(parseNotificationText(alert).isRefund).toBe(true);
  });

  it.each([
    'Your weekly summary: you spent $340.20',
    'Weekly summary. You spent $340.20 this week.',
    'Limited time offer: save $10 with Visa at Best Buy',
    'Flash sale. 20% off your next purchase of $50 at Best Buy',
    'BTC is trading at $104,455.73',
  ])('is still refused when it is not a purchase: %s', (alert) => {
    expect(parseNotificationText(alert).isOutgoing).toBe(false);
  });
});

it.each([
  'Get $5.00 cashback on your next purchase at STARBUCKS',
  'You earned cashback of $5.00 at STARBUCKS',
])('never records a cashback alert as spending: %s', (alert) => {
  const read = parseNotificationText(alert);
  expect(read.isOutgoing && !read.isRefund).toBe(false);
});

describe('how often a purchase repeats', () => {
  it.each([
    'You spent $18.00 at PAD THAI HOUSE with your credit card.',
    'Purchase of $6.20 at PADDINGTON COFFEE was approved.',
    'A purchase of $1,099.00 was made at IPAD KIOSK',
    'You spent $25.00 at THE PADDOCK GRILL',
    'Purchase at NOTEPAD & CO of $9.99',
    'You spent $64.00 at MONTHLY MAGAZINE STAND',
    'You paid $23.00 at SUBSCRIPTION BOX',
    'You spent $12.00 at SHELL. Promo. Thanks',
  ])('is once: %s', (alert) => {
    expect(parseNotificationText(alert).recurrence).toBe('One-time');
  });

  it.each([
    ['You were charged $16.99 at NETFLIX MONTHLY', 'Monthly'],
    ['You spent $9.99 at SPOTIFY for a recurring subscription.', 'Monthly'],
    ['PAD payment of $120.00 to ENMAX', 'Monthly'],
    ['Pre-authorized payment of $120.00 to ENMAX', 'Monthly'],
    ['You were charged $9.99/mo at DISNEY PLUS', 'Monthly'],
    ['You were charged $119.88 at AUDIBLE, billed annually', 'Yearly'],
    ['Biweekly payment of $210.00 to GOODLIFE', 'Biweekly'],
  ])('follows the bank when it says so: %s', (alert, recurrence) => {
    expect(parseNotificationText(alert).recurrence).toBe(recurrence);
  });
});

describe('amounts that are not written $12.34', () => {
  it.each([
    ['You spent £12 at PRET A MANGER', 12, 'Pret A Manger'],
    ['You spent €9 at CAFE CENTRAL', 9, 'Cafe Central'],
    ['Achat de 45,67 $ chez METRO PLUS', 45.67, 'Metro Plus'],
    ['Achat de 1 234,56 $ chez METRO PLUS avec votre carte', 1234.56, 'Metro Plus'],
  ])('are read: %s', (alert, amount, shop) => {
    const read = parseNotificationText(alert);
    expect(read.isOutgoing).toBe(true);
    expect(read.amount).toBe(amount);
    expect(read.vendorDisplay).toBe(shop);
  });

  it.each([
    'Votre achat de 45,67 $ chez METRO PLUS a été refusé',
    'Vous avez reçu un virement de 45,67 $ de Jean',
    'Solde disponible : 1 234,56 $',
  ])('do not turn a French non-purchase into spending: %s', (alert) => {
    expect(parseNotificationText(alert).isOutgoing).toBe(false);
  });

  it('keeps the shop that calls itself Chez', () => {
    expect(parseNotificationText('CHEZ CORA You spent $24.00 with your card').vendorDisplay).toBe('Chez Cora');
  });
});
