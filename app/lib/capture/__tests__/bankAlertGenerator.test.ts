/**
 * Thousands of bank alerts assembled from parts: twenty ways a bank words a
 * purchase, forty merchants (including the awkward ones: NEW BALANCE, SAVE
 * ON FOODS, ST. HUBERT, Interest Bar), several amount formats, and the noise
 * banks wrap around them: a title on its own line, "TD:", a card number, a
 * date, an emoji, a quoted balance. Non-purchases get the same treatment.
 *
 * The seed is fixed, so a failure is reproducible. Failures are grouped by
 * kind, so one root cause reads as one line rather than two hundred.
 *
 * It also holds the phone to the rule it lives by: the native listener may go
 * quiet only where the parser refuses the row. Every generated purchase is put
 * through a model of that listener, built from the listener's own lists.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  parseNotificationText,
  moneySentence,
  noticeScope,
  refundScope,
  SHOP_NAMED_A_FAILURE,
} from '../deviceTransactionParser';
import { listenerWithholdsWidgetDelta } from '../../../../test/listenerWidgetGate';

let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF; return seed / 0x7FFFFFFF; };
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];

// [as the bank writes it, the merchant key it must arrive under]
const MERCHANTS: Array<[string, string]> = [
  ['LOBLAWS #1029', 'loblaws'], ['TIM HORTONS #4412', 'timhortons'], ['SHOPPERS DRUG MART #23', 'shoppersdrugmart'],
  ['COSTCO WHOLESALE W538', 'costcowholesale'], ['SAFEWAY 8812', 'safeway'], ['NETFLIX.COM', 'netflixcom'],
  ['AMAZON.CA', 'amazonca'], ['SPOTIFY', 'spotify'], ['PETRO-CANADA 98765', 'petrocanada'], ['A&W #1123', 'aw'],
  ["WENDY'S", 'wendys'], ['MR. SUB', 'mrsub'], ['ST. HUBERT', 'sthubert'], ['THE KEG STEAKHOUSE', 'thekegsteakhouse'],
  ['SAVE ON FOODS #2231', 'saveonfoods'], ['NEW BALANCE #22', 'newbalance'], ['TOTAL WINE & MORE', 'totalwinemore'],
  ['BED BATH AND BEYOND', 'bedbathandbeyond'], ['7-ELEVEN #33412', '7eleven'], ['DOLLARAMA #1192', 'dollarama'],
  ['Starbucks', 'starbucks'], ['Trader Joe\'s', 'traderjoes'], ['Uber Eats', 'ubereats'], ['Apple Services', 'appleservices'],
  ['Cafe de Flore', 'cafedeflore'], ['Portfolio Coffee', 'portfoliocoffee'], ['Interest Bar', 'interestbar'],
  ['HOME DEPOT 4412', 'homedepot'], ['CANADIAN TIRE #611', 'canadiantire'], ['SPORT CHEK #312', 'sportchek'],
  ['WHOLE FOODS MARKET', 'wholefoodsmarket'], ['BEST BUY 00011', 'bestbuy'], ['IKEA CALGARY', 'ikeacalgary'],
  ['ENMAX', 'enmax'], ['TELUS MOBILITY', 'telusmobility'], ['CITY OF CALGARY', 'cityofcalgary'],
  ['BUDGET RENT A CAR', 'budgetrentacar'], ['YOUR INDEPENDENT GROCER', 'yourindependentgrocer'],
  ['TST* LA CARNITA', 'lacarnita'], ['SQ *BLOOM CAFE', 'bloomcafe'],
  ['SOL MARKET', 'solmarket'], ['PAD THAI HOUSE', 'padthaihouse'],
];
const SHAPES: Array<(m: string, a: string) => string> = [
  (m, a) => `You spent ${a} at ${m}`,
  (m, a) => `A purchase of ${a} was made at ${m}`,
  (m, a) => `A transaction of ${a} was made from RBC credit card 9141 at ${m}.`,
  (m, a) => `A transaction of ${a} was approved at ${m}`,
  (m, a) => `Purchase of ${a} at ${m} approved`,
  (m, a) => `${m} - You spent ${a} with your credit card.`,
  (m, a) => `${m} You spent ${a} with your card`,
  (m, a) => `Wealthsimple ${a} at ${m}`,
  (m, a) => `${m} ${a} with Visa •••• 4321`,
  (m, a) => `Your card was charged ${a} at ${m}`,
  (m, a) => `Debit purchase of ${a} at ${m}`,
  (m, a) => `You made a ${a} purchase at ${m}`,
  (m, a) => `Card purchase ${a} at ${m} on 11/27`,
  (m, a) => `Purchase: ${a} at ${m}`,
  (m, a) => `${a} spent at ${m}`,
  (m, a) => `Large purchase alert: ${a} at ${m}`,
  (m, a) => `Your Visa ending 9921 was used for ${a} at ${m}`,
  (m, a) => `Purchase made with card ending in 1234 at ${m} for ${a}`,
  (m, a) => `Merchant: ${m} Amount: ${a}`,
  (m, a) => `Tap purchase ${a} at ${m}`,
];
const PREFIX = ['', '', 'TD: ', 'BMO: ', 'Scotiabank: ', 'CIBC Alert: ', 'Purchase alert\n', 'RBC Royal Bank\n', 'Tangerine: ', 'Neo Financial: ', '💳 '];
const SUFFIX = ['', '', '.', ' on your card ending 1234.', '. Available balance: $1,204.19', '. Available credit is $4,201.33.',
  '. Not you? Call 1-800-555-0199.', '. You can request a refund within 30 days.', '. Your budget: $300 left', ' on Nov 27.', '\nCard ending 4410', '. Your available balance is $923.12', ' 🛍️'];

function amounts(): Array<[string, number]> {
  return [['$12.34', 12.34], ['$1,234.56', 1234.56], ['$5.00', 5], ['$0.99', 0.99], ['$250.00', 250], ['CA$45.10', 45.10], ['$89.99', 89.99]];
}

function purchases(n: number): Array<[string, number, string]> {
  const out: Array<[string, number, string]> = [];
  for (let i = 0; i < n; i++) {
    const [m, key] = pick(MERCHANTS);
    const [aText, a] = pick(amounts());
    const shape = pick(SHAPES);
    out.push([pick(PREFIX) + shape(m, aText) + pick(SUFFIX), a, key]);
  }
  return out;
}

const NON_SHAPES: Array<(a: string) => string> = [
  a => `Your available balance is ${a}`,
  a => `Your account balance is ${a} as of today`,
  a => `Direct deposit of ${a} has been deposited to your account`,
  a => `Payroll deposit of ${a} from ACME CORP`,
  a => `You received ${a} from JOHN SMITH via Interac e-Transfer`,
  a => `JOHN SMITH sent you ${a}`,
  a => `Alex paid you ${a}`,
  a => `You got ${a} from Alex`,
  a => `You earned ${a} cash back this month`,
  a => `You earned a reward! You earned ${a} from the 1% match this month.`,
  a => `Interest of ${a} was paid to your savings account`,
  a => `Your statement is ready. Minimum payment due ${a}`,
  a => `We've received your payment of ${a}`,
  a => `Your purchase of ${a} at BEST BUY was declined.`,
  a => `Your payment of ${a} to ROGERS failed`,
  a => `Authorization hold of ${a} at MARRIOTT`,
  a => `Pending transaction of ${a} at SHELL`,
  a => `Transfer of ${a} from Chequing to Savings completed`,
  a => `You transferred ${a} to Savings`,
  a => `Your payment of ${a} to your TD Visa was received`,
  a => `Your pre-authorized payment to NETFLIX of ${a} will be processed tomorrow`,
  a => `Upcoming payment: ${a} to Netflix on Dec 3`,
  a => `JOHN SMITH requested ${a} from you`,
  a => `Your e-Transfer of ${a} to JOHN has expired`,
  a => `You have a new e-Transfer of ${a} from JOHN SMITH`,
  a => `Your weekly summary: you spent ${a}`,
  a => `Your order to buy ${a} of VFV was filled`,
  a => `Your round-up of ${a} was invested`,
  a => `Your credit limit has been increased to ${a}`,
  a => `Your bill of ${a} from TELUS is ready`,
];
function nonPurchases(n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const [aText] = pick(amounts());
    out.push(pick(PREFIX.filter(p => !p.includes('Purchase'))) + pick(NON_SHAPES)(aText) + pick(['', '', '.', ' on Nov 27.', '\nCard ending 4410']));
  }
  return out;
}

const LISTENER = readFileSync(resolve(__dirname, '../../../../native/android/NotificationListener.java'), 'utf-8');

function javaList(name: string): string[] {
  const begin = LISTENER.indexOf(`// ${name}_BEGIN`);
  const end = LISTENER.indexOf(`// ${name}_END`);
  expect(begin, `${name} missing from the listener`).toBeGreaterThan(-1);
  return [...LISTENER.slice(begin, end).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
}

const merchantClause = new RegExp(javaList('MERCHANT_CLAUSE')[0].replace(/\\\\/g, '\\'), 'g');
const any = (text: string, list: string[]) => list.some(p => text.includes(p));

/** What the listener decides, phrase for phrase: true means it stays quiet. */
function listenerStaysQuiet(raw: string): boolean {
  const lower = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (any(lower, javaList('INCOME_PHRASES'))) return true;
  if (any(lower.replace(SHOP_NAMED_A_FAILURE, ' '), javaList('FAILED_CHARGE_PHRASES'))) return true;
  if (any(noticeScope(lower), javaList('BILL_NOTICE_PHRASES'))) return true;
  if (any(refundScope(lower), javaList('REFUND_PHRASES'))) return false;
  if (any(lower, javaList('PRE_AUTH_PHRASES'))) return true;
  const stop = any(moneySentence(lower).replace(merchantClause, ' '), javaList('STOP_PHRASES'));
  return stop && !any(lower, javaList('GO_PHRASES')) && !any(lower, javaList('WEAK_GO_PHRASES'));
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

describe('generated bank alerts', () => {
  const P = purchases(3000);
  const N = nonPurchases(1500);

  it('reads every purchase with the right amount and merchant', () => {
    const problems = new Map<string, string>();
    for (const [text, amount, merchant] of P) {
      const got = parseNotificationText(text);
      let why = '';
      if (!got.isOutgoing) why = `refused: ${got.rejectionReason}`;
      else if (got.amount !== amount) why = `amount ${got.amount}, wanted ${amount}`;
      else if (norm(got.vendorDisplay ?? '') !== merchant) why = `merchant "${got.vendorDisplay}", wanted ${merchant}`;
      if (why && !problems.has(why)) problems.set(why, text);
    }
    expect([...problems].map(([why, text]) => `${why} <- ${text}`)).toEqual([]);
  });

  it('refuses every alert that is not spending', () => {
    const accepted = N.filter(text => parseNotificationText(text).isOutgoing);
    expect([...new Set(accepted)]).toEqual([]);
  });

  it('never has the phone stay quiet about a purchase the app records', () => {
    const silenced = P.map(([text]) => text).filter(listenerStaysQuiet);
    expect([...new Set(silenced)]).toEqual([]);
  });

  it('never has the phone keep a purchase the app records off the widget', () => {
    const withheld = P.map(([text]) => text).filter(listenerWithholdsWidgetDelta);
    expect([...new Set(withheld)]).toEqual([]);
  });

  it('keeps every alert that is not spending off the widget', () => {
    // Quiet alerts write no delta, and the parser-only refusals are held back
    // from the widget too, so nothing here may be counted as spending.
    const counted = N.filter(text => !listenerStaysQuiet(text) && !listenerWithholdsWidgetDelta(text));
    expect([...new Set(counted)]).toEqual([]);
  });

  it('has the phone stay quiet about most alerts that are not spending', () => {
    // Not all: a few refusals live only in the parser (money between the
    // user's own accounts, a charge still to come, an e-Transfer coming in),
    // and the listener announcing those is the safe direction.
    const quiet = N.filter(listenerStaysQuiet).length;
    expect(quiet / N.length).toBeGreaterThan(0.7);
  });
});
