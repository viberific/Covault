import { log } from '../observability/log';
import { canonicalChainName } from '../vendors/chainNames';
import { detectForeignCurrency } from '../money/foreignCurrency';
import { formatVendorName } from '../vendors/formatVendorName';

/**
 * Wording that, on its own, means no money was spent.
 *
 * A spending word anywhere in the same alert still wins (see `shouldReject`),
 * so a purchase alert that also quotes a balance or the points it earned is
 * still captured. The "earned" entries are rewards and cashback paid INTO the
 * account — "You earned a reward! You earned $23.39 from the 1% match this
 * month" was captured as a $23.39 purchase from a merchant called "The 1".
 *
 * Mirrored into STOP_PHRASES in native/android/NotificationListener.java,
 * kept in step by quietNonSpendingAlerts.test.ts.
 */
// STOP_PHRASES_BEGIN
const STOP_PHRASES = [
  'verification code', 'security code', 'otp', 'passcode', '2fa', 'password', 'login', 'signed in',
  'new device',
  'statement', 'e-statement', 'payment due', 'due date',
  'account balance', 'available balance', 'current balance', 'balance is',
  'deposit', 'payroll', 'salary', 'interest', 'dividend', 'e-transfer received',
  'etransfer received', 'transfer received', 'money received',
  'available credit', 'credit limit',
  'earned a reward', 'you earned', "you've earned", 'youve earned', 'you have earned',
  'requested', 'request for', 'money request', 'cash back', 'cash-back', 'round-up', 'roundup',
  'invested', 'portfolio',
  'you saved', 'order to buy', 'order to sell', 'recurring buy', 'you bought $', 'was filled',
  'order filled',
  'solde', 'relevé',
];
// STOP_PHRASES_END

/**
 * Money coming BACK from a merchant.
 *
 * Getting one of these wrong costs double. A refund read as ordinary spending
 * is added to the month while the original charge is still sitting in it, so a
 * $12 reversal makes the month read $24 worse than it is — and the refund
 * never cancels the charge it belongs to, because the matching in
 * app/lib/transactions/refundMatching.ts only ever sees negative amounts.
 *
 * Every entry is matched as a plain substring, which is why the verb forms are
 * listed separately from the nouns: 'reversal' does not match "was reversed",
 * and 'credited' does not match "Credit of $5.99 from Spotify". Both of those
 * were being booked as fresh purchases.
 *
 * 'credit of' rather than 'credit', deliberately. The bare word appears in
 * "credit card purchase at ..." and in "available credit", where it means the
 * opposite of a refund; matching it there would turn real spending negative,
 * which is the one failure worse than missing a refund.
 *
 * Mirrored into REFUND_PHRASES in native/android/NotificationListener.java,
 * kept in step by quietNonSpendingAlerts.test.ts.
 */
// REFUND_PHRASES_BEGIN
const REFUND_PHRASES = [
  'refund', 'reversal', 'reversed', 'credited', 'credit of', 'cashback',
  'rembours',
];
// REFUND_PHRASES_END

// GO_PHRASES_BEGIN
const GO_PHRASES = [
  'spend', 'spent', 'purchase', 'purchased', 'debit', 'debit purchase', 'pos ', 'pos:', 'tap',
  'tapped', 'charged', 'charge',
  'payment', 'bill payment', 'bill paid', 'paid', 'payment to',
  'transfer to', 'sent to', 'e-transfer sent', 'etransfer sent', 'interac e-transfer sent',
  'cost', 'costs', 'pre-authorized debit', 'preauthorized debit',
  // Completed-purchase wording used by BMO and others. Explicit hold phrases in
  // PRE_AUTH_PHRASES still win over this — see isLikelyPreAuth below.
  'approved',
  'withdrawal', 'atm withdrawal',
  'with visa', 'with mastercard', 'with amex', 'with debit',
];
// GO_PHRASES_END

/**
 * Weak GO phrases — ambiguous words that lean pre-authorization.
 *
 * 'approved' used to live here, which meant BMO's normal completed-purchase
 * wording ("A transaction of $18.75 was approved at MCDONALDS") was rejected as
 * a hold and never captured. Holds never settle into a capture, so those
 * transactions were simply lost. 'authorized' stays, because "Authorized $50 at
 * <gas station>" really is a pre-auth.
 */
// WEAK_GO_PHRASES_BEGIN
const WEAK_GO_PHRASES = ['authorized'];
// WEAK_GO_PHRASES_END

const PRE_AUTH_PHRASES = [
  'authorization hold', 'pre-authorization', 'preauthorization',
  'temporary hold', 'hold placed', 'pending transaction',
  'authorization pending', 'pending charge', 'pending purchase',
  'a hold of', 'hold of $', 'placed a hold', 'is pending',
  'temporary authorization', 'pending:',
];

/**
 * Hold wording that cannot be matched as a substring.
 *
 * "Held $75.00 at Petro-Canada" was being filed as a settled $75 purchase,
 * which is how one tank of gas becomes two rows: the hold is recorded as real,
 * and the actual charge arrives a day later as a second one. Every other way a
 * bank says this is already in the list above; the bare verb is not, and it
 * cannot simply be added there — a substring 'held' also matches "withheld"
 * and "upheld", which are not holds at all.
 */
const PRE_AUTH_PATTERNS = [
  /\bheld\b/,
];

const SETTLEMENT_PHRASES = [
  'posted', 'settled', 'cleared', 'processed', 'completed',
];

/**
 * Phrases that indicate incoming money (income, not expense).
 *
 * Mirrored into INCOME_PHRASES in
 * native/android/NotificationListener.java, which consults the same list to
 * decide whether to ANNOUNCE a capture and whether to nudge the home-screen
 * widget. Both of those happen the instant the alert arrives, with the app
 * closed, hours before anything here runs — so without the copy a payday
 * deposit announced itself as a captured purchase and was added to the
 * widget's spending, where it stayed until the app was next opened. The two
 * are kept identical by quietIncomeAlerts.test.ts; anything added here must be
 * added there.
 */
// INCOME_PHRASES_BEGIN
const INCOME_PHRASES = [
  'e-transfer received', 'etransfer received', 'transfer received',
  'incoming e-transfer', 'incoming etransfer', 'incoming transfer',
  'you got an interac', 'you got a interac', 'received an interac',
  'you received', 'you have received', "you've received", 'youve received',
  'sent you', 'has sent you', 'money received', 'funds received',
  'deposit received', 'deposited the funds', 'direct deposit',
  'has been deposited', 'have been deposited', 'automatically deposited',
  'auto-deposit', 'autodeposit', 'payroll', 'salary',
  ' paid you ', 'you got $', 'has arrived', 'have arrived',
  'you got ca$', 'you got us$',
  'was deposited', 'were deposited',
  'vous avez reçu', 'virement reçu', 'a été déposé',
];
// INCOME_PHRASES_END

/**
 * Non-financial notification patterns that should be rejected before parsing.
 * Matches crypto price alerts, market data, promos, marketing, etc.
 *
 * Mirrored into NON_PURCHASE_PATTERNS in
 * native/android/NotificationListener.java, which consults the same list to
 * decide whether to ANNOUNCE a capture — the notification is posted with the
 * app closed, hours before anything here runs, so without the copy a price
 * alert announced itself as a purchase and was only thrown away at the next
 * launch. The two are kept identical by quietNonPurchaseAlerts.test.ts;
 * anything added here must be added there.
 */
// NON_FINANCIAL_PATTERNS_BEGIN
const NON_FINANCIAL_PATTERNS: RegExp[] = [
  // Crypto price alerts: "ETH is down 5.06%", "BTC trading at $45k"
  /(?<!\bat )\b(?:ETH|BTC|SOL|ADA|DOT|DOGE|XRP|MATIC|AVAX|LINK|LTC|USDT|USDC|BNB|SHIB)\b.*?\b(?:up|down|trading|price|market|rally|crash|surge|drop|gain|loss|fell|rose|climb)/i,
  /\b(?:is\s+)?trading\s+at\b/i,
  /\bmarket\s+cap\b/i,
  /\bprice\s+alert\b/i,
  /\b(?:up|down)\s+\d+(?:\.\d+)?%/i,
  // Promotional / marketing language
  /\b(?:limited\s+time|act\s+now|don't\s+miss|exclusive\s+offer|flash\s+sale)\b/i,
  /\b(?:promo\s+code|coupon\s+code|discount\s+code|referral\s+code)\b/i,
  /\b(?:earn\s+(?:up\s+to|bonus)|free\s+(?:shipping|trial|gift))\b/i,
  // App feature announcements
  /\b(?:new\s+feature|update\s+available|what'?s\s+new)\b/i,
];
// NON_FINANCIAL_PATTERNS_END

/**
 * Wording around a charge that decides how the lists above and below are read.
 *
 * Each list is matched as plain words anywhere in the alert, and a real
 * purchase can hold any of them: in the shop's name (Failed State Brewing, Sol
 * Market), or in the sentence after the charge ("Your free trial ended. You
 * were charged $14.99", "You can request a refund within 30 days", "Your
 * budget: $300 left"). Those purchases were refused, or read as refunds.
 *
 *   PLAINLY_BOUGHT       money left the account, so no promo or price-alert
 *                        pattern applies.
 *   SHOP_NAMED_A_FAILURE a shop whose name opens with a word for a failed charge.
 *   BOUGHT_AT_A_SHOP     the sentence with the money is a purchase, so what
 *                        comes after it is the bank adding something.
 *   AFTERTHOUGHT         a later sentence about what could happen, or a reward.
 *   EARNED_TOO           cashback earned on the purchase in the same sentence.
 *
 * Mirrored in native/android/NotificationListener.java, which has to reach the
 * same verdict; quietNonSpendingAlerts.test.ts holds them identical.
 */
// CHARGE_CONTEXT_BEGIN
export const PLAINLY_BOUGHT = /\b(?:you\s+(?:just\s+)?(?:spent|paid|were\s+charged)\s+[a-z]{0,3}[$£€]\s?\d|card\s+was\s+charged|(?:a|your)\s+(?:purchase|transaction)\s+of\s+[a-z]{0,3}[$£€]\s?[\d.,]+\s+was)|(?<!\b(?:save|get|earn|win|off|to|extra)\s)[$£€]\s?[\d.,]+\s+with\s+(?:visa|mastercard|amex|debit|interac)\b/;
export const SHOP_NAMED_A_FAILURE = /(?:\b(?:at|to|from)\s+(?:the\s+)?(?:failed|rejected|declined)\s+(?!(?:due|because|on|for|by|as|and|at|your|payments?|transactions?|purchases?|charges?|transfers?|attempts?|cards?|debits?|withdrawals?|deposits?)\b)(?=[a-z])|(?:^|[:.]\s)(?:the\s+)?(?:failed|rejected|declined)\s+(?!(?:due|because|on|for|by|as|and|at|your|payments?|transactions?|purchases?|charges?|transfers?|attempts?|cards?|debits?|withdrawals?|deposits?)\b)(?=[^.$]{2,40}\byou\s+(?:just\s+)?spent\b))/g;
export const BOUGHT_AT_A_SHOP = /(?:\byou\s+(?:(?:just\s+)?spent|were\s+charged)\s+[a-z]{0,3}[$£€]\s?[\d.,]+\s+(?:at|with|by)\b|\b(?:purchase|transaction|charged)\b.{0,80}?\bat\b|[$£€]\s?[\d.,]+\s+(?:spent\s+)?at\s|[$£€]\s?[\d.,]+\s+with\s+(?:visa|mastercard|amex|debit|interac)\b|\bmerchant:.{1,60}?\bamount:)/;
export const AFTERTHOUGHT = /\b(?:if|can|could|may|eligible|policy|cash-?\s?back|rewards?|points)\b/;
export const EARNED_TOO = /\band\s+(?:you\s+)?(?:have\s+)?(?:earned|got|received)\s+(?:[a-z]{0,3}[$£€]\s?[\d.,]+\s+(?:in\s+)?)?cashback\b/g;
// CHARGE_CONTEXT_END

/**
 * Wording that means the money never actually left the account.
 *
 * A declined card, a payment that failed, a charge the bank cancelled: the
 * bank still sends an alert, that alert still names a merchant and a dollar
 * amount, and every other rule here reads it as a purchase. It is the exact
 * opposite of one — nothing was spent, and there is nothing for the user to
 * review. Worse, a declined charge is usually retried a moment later, so the
 * successful attempt arrives as a second alert and the user ends up with two
 * rows for one purchase, one of which never happened.
 *
 * Checked before the go-phrases, because a declined purchase alert almost
 * always contains one ("Your PURCHASE of $37.67 at NEWSHOSTING.COM was
 * declined") and would otherwise be captured on the strength of it.
 *
 * Mirrored into FAILED_CHARGE_PHRASES in
 * native/android/NotificationListener.java for the same reason the income
 * phrases are: the listener has to reach the same verdict the instant the
 * alert lands, with the app closed, or the phone announces a captured
 * purchase and adds it to the widget's spending hours before this runs. Kept
 * in step by quietNonSpendingAlerts.test.ts.
 */
// FAILED_CHARGE_PHRASES_BEGIN
const FAILED_CHARGE_PHRASES = [
  'declined', 'not approved', 'rejected', 'failed', 'unsuccessful',
  'insufficient funds', 'could not be processed', 'could not be completed',
  'did not go through', 'unable to process', 'do not honour', 'do not honor',
  'was cancelled', 'was canceled', 'has been cancelled', 'has been canceled',
  'payment returned', 'returned unpaid',
  'has expired', 'was not accepted',
  'refusé', 'a échoué', 'annulé',
];
// FAILED_CHARGE_PHRASES_END

/**
 * Alerts about a bill rather than a purchase: the reminder to pay one, and the
 * confirmation that you did.
 *
 * These say the word "payment" — which is a go-phrase — so the stop-phrase
 * rule below never gets to reject them, and until now a credit-card statement
 * reminder was captured as a purchase for the minimum payment. They are
 * decisive on their own for that reason: no alert about a purchase that
 * actually happened says "minimum payment" or "statement is ready".
 *
 * The second half is the card-payment confirmation — "We've received your
 * payment of $1,095.00". It is the same trap one step later: the word
 * "payment", an amount, and no purchase anywhere in it. Covault captured it as
 * a $1,095.00 expense, and the vendor it managed to read out of the sentence
 * was "ve received your payment of". Paying a credit card is not spending —
 * it is money moving between the user's own accounts, and every purchase that
 * built the balance has already been captured one by one, so recording the
 * payment too counts the whole month twice.
 *
 * The wordings are the RECIPIENT confirming receipt, which is why they are
 * safe to refuse: a bank saying "we have received your payment" is a bank
 * being paid, not a merchant being paid. A bill paid THROUGH the bank still
 * reads "You paid $85.00 to ENMAX" and is still captured, as it should be —
 * that one really is an expense.
 *
 * Deliberately narrower than the stop-phrase list next to it. "Available
 * credit" and "available balance" also mean nothing was spent on their own,
 * but some cards append them to a real purchase alert ("You spent $22.40 at
 * LOBLAWS. Available credit: $4,120.00"), so those stay in STOP_PHRASES where
 * a spending word in the same sentence can still overrule them.
 *
 * The last group is the bank's own reporting: a bill that is ready, a weekly
 * or monthly spending summary, a budget alert. Each quotes a dollar figure
 * and often the word "spent" ("Your weekly summary: you spent $340.20"), and
 * none is a purchase.
 *
 * Mirrored into BILL_NOTICE_PHRASES in
 * native/android/NotificationListener.java; kept in step by
 * quietNonSpendingAlerts.test.ts.
 */
// BILL_NOTICE_PHRASES_BEGIN
const BILL_NOTICE_PHRASES = [
  'payment due', 'minimum payment', 'due date', 'past due', 'overdue',
  'statement is ready', 'statement is available', 'your statement',
  'e-statement', 'estatement', 'payment reminder',
  'received your payment', 'payment received', 'payment has been received',
  'payment was received', 'thank you for your payment',
  'your bill of', 'bill is ready', 'bill is available', 'weekly summary', 'monthly summary',
  'spending summary', 'your spending this', 'budget this', 'your budget',
];
// BILL_NOTICE_PHRASES_END

/**
 * Money moved between the user's own accounts.
 *
 * Paying your own credit card, topping up savings, interest landing in a TFSA:
 * none of it is spending, and the purchases a card payment settles were each
 * captured already. These alerts say "paid" or "transfer" and name an amount,
 * so every other rule reads them as a purchase from a merchant called "Your
 * Savings Account" or "Savings To Chequing".
 *
 * Recognised two ways. A merchant that turns out to be one of the user's own
 * accounts ("to your TD Visa", "to your savings account"). And an alert that
 * moves money FROM one account type TO another.
 *
 * Not mirrored into the native listener's QUIET verdict, so it still announces
 * these — the safe direction. It IS mirrored into the listener's widget gate
 * (parserRefusesForWidget), so none of them is added to the home-screen widget
 * as spending. parserOnlyRefusalsOnWidget.test.ts holds the copies identical.
 */
export const ACCOUNT_WORDS = 'chequing|checking|savings|tfsa|rrsp|fhsa|resp|line of credit|credit card|visa|mastercard|amex|account';
export const OWN_ACCOUNT_TYPES = 'chequing|checking|savings|tfsa|rrsp|fhsa|resp';
const OWN_ACCOUNT_VENDOR = new RegExp(
  `^(?:(?:your|my)\\s+(?:[\\w'-]+\\s+){0,3}?(?:${ACCOUNT_WORDS})\\b|(?:${OWN_ACCOUNT_TYPES})(?:\\s+account)?$)`,
  'i',
);
// The destination has to be unmistakably the user's: "to your ..." or a bare
// account type ("to Savings"). "to John's account" is somebody else's, and an
// e-Transfer there is real spending.
export const ACCOUNT_TO_ACCOUNT = new RegExp(
  `\\bfrom\\s+(?:your\\s+|my\\s+)?(?:[\\w'-]+\\s+){0,2}?(?:${ACCOUNT_WORDS})\\b.{0,60}?`
  + `\\bto\\s+(?:(?:your|my)\\s+(?:[\\w'-]+\\s+){0,2}?(?:${ACCOUNT_WORDS})|(?:${OWN_ACCOUNT_TYPES}))\\b`,
  'i',
);

/**
 * Money that is going to move, not money that has.
 *
 * "Your pre-authorized payment to NETFLIX of $16.49 will be processed
 * tomorrow" and "Upcoming payment: $16.49 to Netflix on Dec 3" each named a
 * payee and an amount and were captured as spending on the day of the
 * reminder. The real charge then arrives as its own alert, so the month
 * counted it twice.
 *
 * Refused only when nothing in the same alert says money ALREADY moved. A
 * receipt routinely mentions the next date too — "You were charged $10.99.
 * Your plan renews on Jan 3" — and that one is a real charge.
 *
 * Not mirrored into the native listener's QUIET verdict, so it still announces
 * these — the safe direction. Mirrored into its widget gate, like the
 * own-account rules above.
 */
// FUTURE_CHARGE_PHRASES_BEGIN
export const FUTURE_CHARGE_PHRASES = [
  'is due', 'is scheduled', 'scheduled for', 'will be processed', 'will be charged',
  'will be withdrawn', 'will be debited', 'upcoming payment', 'upcoming charge',
  'renews on', 'will renew', 'coming up',
];
// FUTURE_CHARGE_PHRASES_END
export const MONEY_ALREADY_MOVED = /\b(?:you\s+(?:just\s+)?(?:spent|paid|were charged)|(?:was|were|has been|have been)\s+(?:charged|made|approved|posted|processed|completed)|purchase of [$\d][^.]*\bat\b)/;

/**
 * "at <merchant>" up to the end of its sentence. Removed before the stop
 * phrases are consulted. Mirrored as MERCHANT_CLAUSE in
 * native/android/NotificationListener.java; quietNonSpendingAlerts.test.ts
 * holds the two patterns identical.
 */
// MERCHANT_CLAUSE_BEGIN
const MERCHANT_CLAUSE = /\b(?:at|merchant:) [^.]*/g;
// MERCHANT_CLAUSE_END

/**
 * The sentence holding the first amount, in lower-cased, whitespace-collapsed
 * text. The whole text when there is no amount. Mirrored as moneySentence in
 * native/android/NotificationListener.java.
 */
// MONEY_SENTENCE_BEGIN
export function moneySentence(lower: string): string {
  const at = lower.search(/[$£€]/);
  if (at < 0) return lower;
  let start = 0;
  for (let i = 0; i + 1 < at; i++) {
    if ('.!?'.includes(lower[i]) && lower[i + 1] === ' ') start = i + 2;
  }
  let end = lower.length;
  for (let i = at; i + 1 < lower.length; i++) {
    if ('.!?'.includes(lower[i]) && lower[i + 1] === ' ') { end = i + 1; break; }
  }
  return lower.slice(start, end);
}
// MONEY_SENTENCE_END

/** Where bill-notice phrases count: not after a purchase has been stated. */
export function noticeScope(lower: string): string {
  const sentence = moneySentence(lower);
  if (!BOUGHT_AT_A_SHOP.test(sentence)) return lower;
  return lower.slice(0, lower.indexOf(sentence) + sentence.length);
}

/**
 * Where refund phrases count. After a purchase, a later sentence still counts
 * ("It was refunded.") unless it is only about what could happen or about a
 * reward, and cashback earned on the purchase is not a refund of it.
 */
export function refundScope(lower: string): string {
  if (!BOUGHT_AT_A_SHOP.test(moneySentence(lower))) return lower;
  const upToMoney = noticeScope(lower);
  const later = lower
    .slice(upToMoney.length)
    .split(/(?<=[.!?])\s/)
    .filter((sentence) => !AFTERTHOUGHT.test(sentence));
  return `${upToMoney} ${later.join(' ')}`.replace(EARNED_TOO, ' ');
}

/**
 * An e-Transfer coming FROM someone. One going out says "to"; "from your
 * chequing account" is the user's own money leaving, so it is excluded.
 * Not mirrored into the listener's quiet verdict — it still announces these,
 * the safe direction — but mirrored into its widget gate.
 */
/**
 * A transfer INTO one of the user's own accounts: "Your recurring transfer of
 * $100.00 to Savings ran today", "Transfer of $300.00 to your TFSA". Needs a
 * transfer word, so "a purchase at SAVINGS PLUS" is not caught by it.
 */
export const TRANSFER_TO_OWN_ACCOUNT = new RegExp(
  `\\b(?:transfer|transferred|moved|contribution)\\b.{0,40}?\\bto\\s+(?:your\\s+|my\\s+)?(?:${OWN_ACCOUNT_TYPES})\\b`,
);

export const INCOMING_E_TRANSFER = /\be-?transfer\s+(?:of\s+[a-z]{0,3}\$[\d,.]+\s+)?from\s+(?!your\b|my\b)/;

/** A figure with a currency sign on either side of it. */
const CURRENCY_AMOUNT = /[$£€]\s?\d|\d\s?[$€]/;

/** "45,67 $" and "1 234,56 $": the sign last and a comma before the cents. */
const frenchAmountRegex = /(?<![\d.,])([0-9]{1,3}(?:[ \u00A0\u202F][0-9]{3})*|[0-9]+),([0-9]{2})\s?[$€]/g;

const amountRegex = /(?<!\w)(?:\$|£|€|cad\s*)\s*([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:[.,]([0-9]{1,2}))?(?!\w)|(?<!\w)([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))(?!\w)/gi;

export interface ParsedNotification {
  isOutgoing: boolean;
  amount?: number;
  vendorDisplay?: string;
  vendorKey?: string;
  /**
   * Other names the SAME merchant is known by in this notification.
   *
   * Currently one thing: the name with its payment-processor prefix still
   * attached. `extractVendorRaw` strips "GOOGLE *", "TST*", "SQ*" and friends
   * because the processor is not the merchant — but that prefix is part of how
   * the charge appears on a statement, so it is also part of how the user's
   * learned rules and their older recorded charges name it. Dropping it
   * outright meant a rule taught as "googleyoutubepremium" could never fire
   * again once the strip landed, and a recurring "Google" charge already on the
   * books stopped being recognised as the same charge.
   *
   * Callers should treat these as equally valid names for the merchant when
   * matching — never as the name to display or store.
   */
  vendorAliases?: string[];
  recurrence: 'One-time' | 'Biweekly' | 'Monthly' | 'Yearly';
  rejectionReason?: string;
  isRefund?: boolean;
  isPreAuth?: boolean;
  /**
   * The non-dollar currency this alert quoted, when it quoted one.
   *
   * The amount is still the number the bank printed — it is not converted, and
   * see app/lib/money/foreignCurrency.ts for why. Its presence is what stops the capture
   * being filed without the user seeing it.
   */
  foreignCurrency?: string;
  /** True when this is incoming money (e.g. Interac e-Transfer received) */
  isIncome?: boolean;
  /**
   * True when the bank said the charge did not go through — declined, failed,
   * cancelled. Nothing was spent, so nothing is recorded.
   */
  isFailedCharge?: boolean;
  /**
   * Parser confidence in the extraction, 0..1.
   * 0.9+ : high — strong go-phrase, clear preposition-based vendor, clean amount
   * 0.7-0.9 : medium — vendor from a static correction table, or weak go-phrase
   * 0.5-0.7 : low — vendor guessed from title-case, or amount had multiple candidates
   * < 0.5 : very low — the AI fallback should kick in for this one
   */
  confidence?: number;
  /**
   * Why the confidence is what it is. Useful for the UI to explain
   * "we guessed this" and for the AI fallback to know what to focus on.
   */
  confidenceReasons?: string[];
}
interface AmountCandidate {
  value: number;
  startIndex: number;
  endIndex: number;
}

const outgoingHints = /(spend|spent|charged|purchase|purchased|debit|payment|paid|withdrawal|transfer|sent|cost)/;
const balanceHints = /(balance|available|limit|remaining|credit limit|available credit|owing)/;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Strip emoji and non-text Unicode symbols before regex vendor extraction.
 * Some banking apps (e.g. Wealthsimple) insert emoji between the merchant
 * name and the transaction description, which breaks character-class patterns.
 */
function stripEmoji(text: string): string {
  return text
    // Supplementary Multilingual Plane — emoji, symbols, pictographs (U+1F000–U+1FFFF)
    .replace(/[\u{1F000}-\u{1FFFF}]/gu, ' ')
    // Miscellaneous Symbols, Dingbats, Arrows, Geometric Shapes (U+2600–U+27BF, U+2B00–U+2BFF)
    .replace(/[\u2600-\u27BF\u2B00-\u2BFF]/g, ' ')
    // Variation selectors (make text emoji render as pictograph)
    .replace(/[\uFE00-\uFE0F]/g, '')
    // Zero-width joiner (used in multi-codepoint emoji sequences)
    .replace(/\u200D/g, '')
    // Collapse extra whitespace introduced by removals above
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function findAllAmounts(text: string): AmountCandidate[] {
  const candidates: AmountCandidate[] = [];
  for (const match of text.matchAll(frenchAmountRegex)) {
    const value = Number.parseFloat(`${match[1].replace(/\s/g, '')}.${match[2]}`);
    if (value > 0) {
      candidates.push({ value, startIndex: match.index, endIndex: match.index + match[0].length });
    }
  }
  if (candidates.length > 0) return candidates;
  for (const match of text.matchAll(amountRegex)) {
    // Groups 1,2 = currency-prefixed ($X or CAD X): whole, decimals
    // Groups 3,4 = bare number with explicit .XX decimals: whole, decimals
    const rawWhole = match[1] || match[3] || '';
    const decimals = match[2] || match[4] || '00';
    const whole = rawWhole.replace(/,/g, '');
    const value = Number.parseFloat(`${whole}.${decimals}`);
    if (!Number.isFinite(value) || value <= 0) continue;

    const start = match.index || 0;
    const rawMatch = match[0] || '';
    const prevChar = start > 0 ? text[start - 1] : '';
    const hasCurrencyMarker = /^\s*(?:\$|£|€|cad\s*)/i.test(rawMatch);
    const hasExplicitDecimals = Boolean(match[2] || match[4]);

    // Ignore store/terminal IDs (e.g. #5028) and bare integers that are
    // unlikely to represent money unless explicitly currency-marked.
    if (prevChar === '#') continue;
    if (!hasCurrencyMarker && !hasExplicitDecimals) continue;

    candidates.push({
      value,
      startIndex: start,
      endIndex: start + rawMatch.length,
    });
  }
  return candidates;
}

export function pickAmount(candidates: AmountCandidate[], tLower: string): number | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0].value;

  let bestIdx = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  candidates.forEach((c, idx) => {
    const window = tLower.slice(Math.max(0, c.startIndex - 70), Math.min(tLower.length, c.endIndex + 70));
    let score = 0;
    if (outgoingHints.test(window)) score += 5;
    if (balanceHints.test(window)) score -= 6;
    if (/for\s+[$0-9]/.test(window)) score += 2;
    if (window.includes('balance') && window.includes('now')) score -= 3;
    // What sits right against the figure says the most: "balance is
    // $1,234.56 after a $12.00 purchase" puts both words inside each
    // other's wide window.
    const near = tLower.slice(Math.max(0, c.startIndex - 20), Math.min(tLower.length, c.endIndex + 20));
    if (/balance|available|limit|budget:|\bleft\b/.test(near)) score -= 4;
    if (outgoingHints.test(near)) score += 3;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  });

  return candidates[bestIdx].value;
}

/**
 * Trim common prepositions/articles that signal the end of a vendor name when
 * a greedy pattern has over-captured (e.g. "Amazon for your order" → "Amazon").
 */
function trimAtPreposition(vendor: string): string {
  // "of" ends a name only before an amount: "at BEST BUY of $799.00". As a
  // plain word it is part of names like Bank of America.
  // The capture stops at the "$", so the "of" is usually left last.
  const v = vendor.replace(/\s+of(?:\s+(?=[$£€\d]).*|\s*)$/i, '');
  const cut = /\s+(for|on|with|using|via|ending|was|is|has|and|from)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = cut.exec(v)) !== null) {
    // In a shouted name the small word belongs to it — SAVE ON FOODS, BED
    // BATH AND BEYOND, TOYS FOR LESS — unless what follows it is plainly the
    // bank's sentence carrying on ("SAFEWAY ON NOV 27", "TARGET ON YOUR
    // CARD"). Cutting there turned Save-On-Foods into "Save".
    const word = m[1];
    const before = v.slice(0, m.index).split(/\s+/).pop() || '';
    const next = (v.slice(m.index + m[0].length).trim().split(/\s+/, 1)[0] || '').toLowerCase();
    const shouted = /^(?:ON|AND|FOR|WITH)$/.test(word) && /[A-Z]/.test(before) && !/[a-z]/.test(before);
    const sentenceGoesOn = next === '' || /^(?:your|my|card|account|the|a|\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|today|yesterday)/.test(next);
    if (shouted && !sentenceGoesOn) continue;
    return v.slice(0, m.index).trim();
  }
  return v.trim();
}

/**
 * Cut the merchant name where the bank's next sentence begins.
 *
 * Every vendor pattern below matches a character class that includes both the
 * full stop and the space, so a name runs straight on into whatever the alert
 * says next: "You spent $12.34 at Walmart. Available balance $923.12" yielded
 * the vendor "Walmart. Available Balance". Nine out of twelve realistic
 * two-sentence alerts came out this way — it is the normal shape of a bank
 * notification, not an edge case.
 *
 * The damage is not cosmetic, and it is not confined to the row you are
 * looking at. That name is the key everything downstream matches on: a rule
 * taught for "Walmart. Available Balance" can never fire for a plain
 * "Walmart", the recurring-charge guard cannot recognise the same
 * subscription twice, and refund matching compares vendor strings for
 * equality — so a refund never finds the purchase it belongs to. Each visit
 * to the same shop arrives looking new, forever.
 *
 * The rule is the length of the word before the stop. A full stop after a word
 * of three letters or more ends a sentence; after one or two it is an
 * abbreviation and belongs to the name — which is what keeps ST. HUBERT, MR.
 * SUB and DR. PEPPER intact. A stop with no space after it is inside the name
 * either way, so AMAZON.CA and NETFLIX.COM are never touched.
 */
function trimAtSentenceEnd(vendor: string): string {
  const boundary = /\.\s+/g;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(vendor)) !== null) {
    const before = vendor.slice(0, match.index);
    const lastWord = (before.split(/\s+/).pop() || '').replace(/[^A-Za-z0-9]/g, '');
    // A store number ends a sentence too: "SHOPPERS DRUG MART #23. Card
    // ending 4410".
    if (lastWord.length > 2 || /^\d+$/.test(lastWord)) return before.trim();
  }
  return vendor.trim();
}

/**
 * Clause starters that are never part of a merchant name.
 *
 * The sentence rule above catches the common case, where the bank starts a new
 * sentence. This catches the same clauses when they are run on with a comma or
 * nothing at all — "at IKEA your available balance is $800".
 *
 * Phrases rather than single words, deliberately. The obvious version of this
 * list would hold 'balance', 'total' and 'new' — and NEW BALANCE is a shop, as
 * are TOTAL WINE and NEW LOOK. A merchant name can contain any single word in
 * the language; what it does not contain is "available balance" or "card
 * ending". Most of these are already in STOP_PHRASES for the same reason: they
 * are what a bank says when it is talking about money that has not moved.
 */
const VENDOR_TAIL_PHRASES = [
  'available balance', 'available credit', 'account balance', 'current balance',
  'remaining balance', 'balance is', 'balance now', 'credit limit',
  'card ending', 'ending in', 'transaction date', 'posted to', 'reference',
  'ref:', 'not you', 'thank you', 'your balance', 'your available', 'amount:',
];

function trimAtTailPhrase(vendor: string): string {
  let cut = -1;
  for (const phrase of VENDOR_TAIL_PHRASES) {
    // Anchored to a word boundary, or "ending in" cuts PENDING INVOICE down to
    // a single letter. Matched from index 1 and never 0: a shop really can be
    // called "Reference" or "Thank You", and a name that IS the phrase should
    // survive as itself.
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Searched over the WHOLE string, not a slice of it. Slicing the first
    // character off to skip position 0 also removes the letter that made the
    // word boundary — "PENDING INVOICE" becomes "ENDING INVOICE", where
    // "ending in" then matches at the very start and cuts the name down to
    // "P". The match is found in place and the position checked afterwards.
    const found = new RegExp(`\\b${escaped}`, 'i').exec(vendor);
    if (found && found.index > 0 && (cut === -1 || found.index < cut)) {
      cut = found.index;
    }
  }
  return cut > 0 ? vendor.slice(0, cut).trim() : vendor;
}

/**
 * Everything that marks the end of a merchant name, in one place.
 *
 * Applied at every return in `extractVendorRaw`. It only ever shortens what a
 * pattern captured — it can never rename a merchant or invent one — so the
 * worst a wrong cut can do is lose a trailing word, while the failure it
 * prevents silently breaks every rule, refund and duplicate check tied to that
 * shop.
 */
function trimVendorTail(vendor: string): string {
  const trimmed = trimAtTailPhrase(trimAtSentenceEnd(trimAtPreposition(vendor)))
    // The bank's verdict, run on after the name: "at METRO PLUS approved",
    // "to CITY OF CALGARY processed". Only as the LAST word, so a shop whose
    // name merely contains one of them keeps it.
    .replace(/\s+(?:approved|processed|completed|posted|authori[sz]ed|pending|amount)\s*[.!]?$/i, '');
  // A stop or comma left at the end is punctuation the sentence needed, not
  // part of the name.
  return trimmed.replace(/[\s.,;:]+$/, '').trim();
}

function extractVendorRaw(text: string, isRefund?: boolean): { name: string; guessed: boolean } {
  // Strip emoji/symbols so they don't break character-class patterns or act
  // as unexpected delimiters between merchant name and description text.
  // A title and a body arrive joined by a line break ("RBC Royal Bank\nA
  // purchase of ..."). For reading the merchant that break ends a sentence;
  // otherwise the title runs into the name, or a pattern that stops at the
  // end of a sentence never finds one.
  let t = stripEmoji(text.replace(/[ \t]*[\r\n]+\s*/g, '. ').replace(/([.:!?])\.\s/g, '$1 '));

  // Strip known bank name prefixes (e.g. "Wealthsimple", "TD", "BMO") from
  // the start of the notification so they don't interfere with vendor extraction.
  const tLowerPrefix = t.toLowerCase();
  for (const prefix of BANK_NAME_PREFIXES) {
    if (tLowerPrefix.startsWith(prefix + ' ') && t.length > prefix.length + 3) {
      t = t.slice(prefix.length + 1).trim();
      break;
    }
  }

  // Strip payment-processor prefixes so the merchant behind them survives.
  //
  // None of the vendor character classes below include "*", so extraction stops
  // dead at it: "at TST* LA CARNITA" yielded the vendor "Tst", and every Toast,
  // Square, PayPal and Google Pay charge landed in the review queue named after
  // the processor with the actual merchant discarded. Worse, those parses score
  // as high-confidence, so the AI fallback never ran to correct them.
  //
  // Removed rather than kept because the processor is not the merchant — the
  // money went to La Carnita, not to Toast. The prefix is still a useful
  // *category* signal, which is why app/lib/vendors/merchantCategorySignals.ts reads the
  // raw notification text rather than this cleaned-up vendor. It is also still
  // part of the merchant's name for MATCHING purposes — see
  // processorPrefixedNames and ParsedNotification.vendorAliases.
  t = stripProcessorPrefixes(t);

  // Drop parenthetical qualifiers before anything tries to read a merchant out
  // of this text. A bracketed aside in a bank alert is a note ABOUT the charge —
  // "(TX. INCL.)", "(AUTO)", "(ONLINE)", "(PRE-AUTH)" — never the merchant.
  //
  // The all-caps fallback at the bottom of this function picks the LONGEST run
  // of capitals, and a qualifier is routinely longer than the name it qualifies.
  // "FIZZ (TX. INCL.) You made a recurring payment for $26.20" therefore
  // extracted the vendor "Tx. Incl", which is wrong in a way that costs money
  // rather than looks: the subscription was already on the books as a recurring
  // Fizz charge, and nothing downstream can recognise "Tx. Incl" as Fizz, so the
  // capture bypassed the recurring-duplicate guard and the month counted the
  // same $26.20 twice.
  //
  // normalizeVendorForDedup already strips these for matching, so removing them
  // here makes extraction agree with comparison instead of contradicting it.
  t = t.replace(/\s*\([^)]*\)\s*/g, ' ');

  // ── Refund-specific vendor extraction ─────────────────────────────────────
  // Handles patterns like:
  //   "$57.74 will be refunded to your credit card from AMZN MKTP CA. Your refund may take..."
  //   "Refund of $14.23 from AMAZON.CA"
  //   "Credit card refund - $52.49 from CANADIAN TIRE #611"
  if (isRefund) {
    // Strip trailing "Your refund may take..." / "may take up to..." boilerplate
    const cleaned = t.replace(/\.?\s*your\s+refund\s+may\s+take.*$/i, '').trim();

    // Pattern R1: "from VENDOR" (most common refund pattern)
    const refundFromMatch = cleaned.match(
      /\bfrom\s+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60}?)(?:\s*[.,]?\s*$)/i,
    );
    if (refundFromMatch) return { name: trimVendorTail(refundFromMatch[1].trim()), guessed: false };

    // Pattern R2: "refunded by VENDOR" / "credited by VENDOR"
    const refundByMatch = cleaned.match(
      /\b(?:refunded|credited)\s+by\s+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60})/i,
    );
    if (refundByMatch) return { name: trimVendorTail(refundByMatch[1].trim()), guessed: false };
  }

  // Vendor character class used across patterns:
  // ASCII alphanumeric + common punctuation + accented Latin (À–ÿ) + space + hyphen
  // NOTE: hyphen must appear last in the class bracket to be literal, not a range marker

  // ── Pattern 0: "45,67 $ chez VENDOR" ─────────────────────────────────────
  // Only straight after the amount, because Chez is also how shops are named.
  const chezMatch = t.match(
    /[$€]\s+chez\s+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60}?)(?=\s+(?:avec|le|sur|au|par|a\s+été)\s|\.\s|[,!]|\.?$)/i,
  );
  if (chezMatch) return { name: trimVendorTail(chezMatch[1].trim()), guessed: false };

  // ── Pattern 1: "... at VENDOR ..." ────────────────────────────────────────
  // Used by TD, RBC, BMO, CIBC, Scotiabank, Desjardins, and many others.
  // An "at" followed by a clock time is when, not where: "Transaction at
  // 14:22: $18.00 at ESSO" named the merchant "14".
  const atMatch = t.match(
    /\bat\s+(?!\d{1,2}(?::\d{2}|\s*[ap]\.?m\b))([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60})/i,
  );
  if (atMatch) return { name: trimVendorTail(atMatch[1].trim()), guessed: false };

  // ── Pattern 2: "Merchant: VENDOR" / "Merchant - VENDOR" ───────────────────
  const merchantMatch = t.match(/\bmerchant\b[:\s-]+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60})/i);
  if (merchantMatch) return { name: trimVendorTail(merchantMatch[1].trim()), guessed: false };

  // ── Pattern 3: "payment to VENDOR" / "paid to VENDOR" ────────────────────
  const paidToMatch = t.match(
    /\b(?:payment|paid)\s+to\s+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60}?)(?=\s+(?:for|on|using|via|ending)\b|[.,]|$)/i,
  );
  if (paidToMatch) return { name: trimVendorTail(paidToMatch[1].trim()), guessed: false };

  // ── Pattern 4: "e-transfer / transfer to VENDOR" ─────────────────────────
  const transferMatch = t.match(
    /\b(?:e-?transfer|interac\s+e-?transfer|transfer)\b.*?\bto\b\s+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60}?)(?=\s+(?:for|on|using|via|ending)\b|[.,]|$)/i,
  );
  if (transferMatch) return { name: trimVendorTail(transferMatch[1].trim()), guessed: false };

  // ── Pattern 5: "VENDOR [dash] you spend/spent/charged/paid/purchased …" ───
  // Handles Wealthsimple and any bank that leads with the merchant name.
  // The dash separator is optional — catches both:
  //   "AMZN MKTP CA - You spent $36.64 with your credit card."
  //   "AMZN MKTP CA 🛍️ You spend $27.29 with your credit card."
  //   (emoji already stripped to a space by stripEmoji above)
  const beforeSpendingMatch = t.match(
    // The verb has to stand apart from the name — after a space, or after a
    // dash with a space on one side. A dash joined on both sides is part of a
    // word, and reading "Pre-authorized debit of $1,250.00 to CITY OF CALGARY"
    // as the merchant "Pre" lost the real payee.
    /(?:^|:\s+)([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60}?)(?:\s+[-–—]?\s*|\s*[-–—]\s+)(?:you\s+)?(?:spend\b|spent\b|charg(?:e|ed)\b|paid\b|purchas(?:e|ed)\b|authorized\b)/i,
  );
  if (beforeSpendingMatch) {
    // Strip any trailing dash that bled into the capture group
    // "Your subscription to DISNEY PLUS was charged $13.99": the merchant is
    // what follows "to", not the whole phrase.
    // Only the sentence the verb is in: "Purchase alert. Trader Joe's You
    // spent" is Trader Joe's. A stop after one or two letters is an
    // abbreviation (ST. HUBERT), not a sentence end.
    const sentences = beforeSpendingMatch[1].split(/(?<=[A-Za-z0-9]{3})\.\s+/);
    const candidate = trimVendorTail(
      sentences[sentences.length - 1].trim().replace(/\s*[-–—]+$/, '').trim()
        .replace(/^(?:your|my)\s+(?:[\w-]+\s+){0,2}?(?:to|from|at|with)\s+/i, ''),
    );
    // "You paid $85.00 to ENMAX" offers "You" here. That is the sentence's
    // subject, not a merchant, and taking it meant the alert was refused as
    // boilerplate — a real bill payment lost. The payee comes later.
    if (candidate.length >= 2 && !isCommonNounOnly(candidate) && !/^(?:you|your|my|we)\b/i.test(candidate)) {
      return { name: candidate, guessed: false };
    }
  }

  // ── Pattern 5b: "paid / sent NAME $X" ─────────────────────────────────────
  // Venmo and friends name the person before the amount: "You paid Sarah Lee
  // $40.00". Nothing above reads a name in that position.
  const paidNameMatch = t.match(
    /\b(?:paid|sent)\s+(?!you\b|your\b)([A-Za-z][A-Za-z0-9&'.\- ]{1,40}?)\s+(?:[A-Z]{1,3})?[$£€]\s?\d/i,
  );
  if (paidNameMatch) {
    const candidate = trimVendorTail(paidNameMatch[1].trim());
    if (candidate.length >= 2 && !isCommonNounOnly(candidate)) return { name: candidate, guessed: false };
  }

  // ── Pattern 6: "$X.XX at/from/to VENDOR" ─────────────────────────────────
  const afterAmountMatch = t.match(
    // A currency code may sit between the two: "$15.00 USD to Mike R."
    /[$£€][\d,.]+\s+(?:(?:USD|CAD|EUR|GBP|AUD)\s+)?(?:at|from|to|@)\s+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60})/i,
  );
  if (afterAmountMatch) {
    const captured = afterAmountMatch[1].trim();
    // "$12.34 to your card by SHELL CANADA": the merchant is after "by". With
    // no "by", "to your TD Visa" is kept as read so the own-account check
    // can recognise it.
    const byName = /^(?:your|my)\b.*?\bby\s+(.+)$/i.exec(captured);
    return { name: trimVendorTail(byName ? byName[1] : captured), guessed: false };
  }

  // ── Pattern 6b: "charged ... by VENDOR" ──────────────────────────────────
  // "You were charged $10.99 by SPOTIFY", "Charge of $12.34 to your card by
  // SHELL CANADA".
  const byMatch = t.match(/[$£€][\d,.]+[^.]{0,40}?\bby\s+([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60})/i);
  if (byMatch) {
    const candidate = trimVendorTail(byMatch[1].trim());
    if (candidate.length >= 2 && !isCommonNounOnly(candidate)) return { name: candidate, guessed: false };
  }

  // ── Pattern 7: "VENDOR $X with CARD" ──────────────────────────────────────
  // Google Wallet leads with the merchant and follows with the card:
  // "Starbucks $6.45 with Mastercard ••4410", "Shell US$42.00 with Visa".
  // The all-caps fallback below only rescued the shouting ones.
  const walletMatch = t.match(
    /(?:^|:\s+)([A-Za-z0-9&'./#\u00C0-\u00FF -]{2,60}?)\s+(?:[A-Z]{1,3})?[$£€]\s?[\d,.]+\s+(?:with|on|using)\b/,
  );
  // A name, not a sentence: "FIZZ You made a recurring payment for $26.20
  // with your credit card" is not a merchant called all of that.
  const walletName = walletMatch?.[1].split(/(?<=[A-Za-z0-9]{3})\.\s+/).pop() ?? '';
  if (walletMatch && !/\b(?:you|your|we|made|for|of|is|was)\b/i.test(walletName)) {
    const candidate = trimVendorTail(walletName.trim());
    if (candidate.length >= 2 && !isCommonNounOnly(candidate)) return { name: candidate, guessed: false };
  }

  // ── Last resort: capitalized word sequence after an amount ────────────────
  // Reject matches that start with pronouns or prepositions — those indicate
  // we've landed in the description text rather than the merchant name.
  const nearDollar = t.match(/\$[\d,.]+[^A-Za-z]*([A-Z][A-Za-z0-9&'.\- ]{1,59})/);
  if (nearDollar) {
    const candidate = trimVendorTail(nearDollar[1].trim());
    if (
      candidate.length >= 2
      && !/^(?:with|from|on|using|via|by|through|for|and|the|a|an|your|my|our|you)\b/i.test(candidate)
    ) {
      return { name: candidate, guessed: true };
    }
  }

  // ── Heuristic fallback: longest uppercase word sequence ───────────────────
  // Many bank notifications put merchant names in ALL CAPS. Extract the longest
  // run of uppercase words (excluding known non-vendor words).
  const capsRuns: string[] = [];
  const capsRegex = /\b([A-Z][A-Z0-9&'.# -]{1,59})\b/g;
  let capsMatch;
  while ((capsMatch = capsRegex.exec(t)) !== null) {
    const run = trimVendorTail(capsMatch[1].trim());
    const tokens = run.split(/\s+/).filter(w => !NON_VENDOR_WORDS.has(w) && w.length >= 2);
    if (tokens.length > 0) {
      capsRuns.push(tokens.join(' '));
    }
  }
  if (capsRuns.length > 0) {
    // Pick the longest run
    capsRuns.sort((a, b) => b.length - a.length);
    const candidate = capsRuns[0];
    if (!isCommonNounOnly(candidate)) return { name: candidate, guessed: true };
    // All-caps run was all common nouns — try shorter runs in case one is real
    for (let i = 1; i < capsRuns.length; i++) {
      if (!isCommonNounOnly(capsRuns[i])) return { name: capsRuns[i], guessed: true };
    }
  }

  return { name: 'Unknown', guessed: true };
}

function cleanVendor(raw: string): string {
  let vendor = raw.trim();
  vendor = vendor.replace(/\s*\([^)]*\)\s*$/, '');
  // Each word has to START a word. Without the boundary "store 1580" was
  // found inside "SUPERSTORE 1580" and the merchant became "Real Cdn Super".
  vendor = vendor.replace(/\s*(#\s*\d+|\bstore\s*\d+|\bpos\s*\d+|\bterminal\s*\w+)\s*$/i, '');
  vendor = vendor.replace(/\s*ending\s*\d{2,4}\s*$/i, '');
  vendor = vendor.replace(
    /\s+(monthly|biweekly|bi-weekly|weekly|yearly|annual|annually|subscription|recurring)\s*$/i,
    '',
  );
  // Strip any trailing dash/separator that leaked from format patterns
  vendor = vendor.replace(/\s*[-–—]+\s*$/, '');
  vendor = collapseWhitespace(vendor);
  return vendor;
}

export function toVendorKey(vendor: string): string {
  return vendor.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Payment-processor prefixes, as they appear before the "*" in statement text.
 *
 * Built fresh per call because the `g` flag makes a shared literal stateful —
 * `lastIndex` carries between calls and the second caller silently misses the
 * first match.
 */
function processorPrefixRegex(): RegExp {
  return /\b(TST|SQ|PP|PAYPAL|GOOGLE)\s*\*\s*/gi;
}

/**
 * Words that name no merchant on their own, checked only where a payment
 * processor's prefix has just been removed.
 *
 * Stripping the prefix assumes the name behind it is the real merchant — true
 * for "GOOGLE *YOUTUBEPREMIUM" and "TST* LA CARNITA", and false for Google's
 * own subscriptions, which announce themselves as "GOOGLE *SERVICES". Removing
 * the prefix there left the merchant called "Services", which is not a shop
 * anyone has heard of and, worse, is a word common enough to collide: the
 * phone's vendor memory matched it against an unrelated merchant whose name
 * merely CONTAINED it ("Eservices Kb Civil…"), and the charge arrived in
 * Review wearing that merchant's name and its budget.
 *
 * So where the leftover is one of these, the processor's own name is kept and
 * the charge is filed as "Google Services" — which is what the statement says
 * and what the user recognises.
 *
 * Deliberately short and hand-picked. A word here only ever costs the
 * processor's name being kept; anything not on it behaves exactly as before.
 */
const GENERIC_PROCESSOR_TAILS = new Set([
  'service', 'services', 'payment', 'payments', 'pay', 'billing', 'bill',
  'subscription', 'subscriptions', 'store', 'online', 'checkout', 'purchase',
  'merchant', 'transaction', 'account',
]);

/**
 * Remove payment-processor prefixes, except where doing so would leave a word
 * that names no merchant — there the "*" is dropped and the processor's name
 * kept as part of the merchant's own. See GENERIC_PROCESSOR_TAILS.
 */
function stripProcessorPrefixes(text: string): string {
  return text.replace(processorPrefixRegex(), (match, processor: string, offset: number) => {
    const tail = /^[A-Za-z]+/.exec(text.slice(offset + match.length));
    if (tail && GENERIC_PROCESSOR_TAILS.has(tail[0].toLowerCase())) return `${processor} `;
    return '';
  });
}

/**
 * The merchant's name with its processor prefix restored: "GOOGLE
 * *YOUTUBEPREMIUM" → "Google Youtubepremium".
 *
 * Returns nothing unless the prefix in the text is actually followed by this
 * merchant, so a "GOOGLE *" somewhere else in a notification can't manufacture
 * a name for an unrelated vendor.
 */
export function processorPrefixedNames(text: string, vendor: string): string[] {
  const vendorKey = toVendorKey(vendor || '');
  if (!vendorKey) return [];

  const names: string[] = [];
  const seen = new Set<string>();
  const re = processorPrefixRegex();
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const following = toVendorKey(text.slice(match.index + match[0].length));
    if (!following.startsWith(vendorKey)) continue;
    const name = formatVendorName(`${match[1]} ${vendor}`);
    const key = toVendorKey(name);
    if (key === vendorKey || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/**
 * Common-noun stopword set used by the vendor-extraction fallbacks. If
 * EVERY word in an extracted candidate is in this set, the candidate
 * is almost certainly boilerplate from the notification text rather
 * than a real merchant name. Examples caught by this in production:
 *   "SUBSCRIPTION PANIC" → "Subscription Panic"  (news headline)
 *   "YOU GOT"           → "You Got"            (e-Transfer phrase)
 *   "TRANSACTION ALERT" → "Transaction Alert"  (notification kind)
 *   "MONTHLY PAYMENT"   → "Monthly Payment"    (cadence text)
 *   "YOUR BALANCE"      → "Your Balance"       (account summary)
 *
 * Words are lowercased and stripped of non-alphanumerics before lookup,
 * so the set is case-insensitive.
 */
const NON_VENDOR_WORDS = new Set([
  // pronouns / possessives
  'you', 'your', 'yours', 'my', 'our', 'i', 'me', 'we', 'us', 'they', 'them', 'their',
  // verbs that often appear in transaction descriptions, not vendor names
  'got', 'sent', 'received', 'spent', 'paid', 'charged', 'purchased', 'purchases',
  'transferred', 'withdrew', 'deposited', 'moved',
  // Singular nouns for the same concepts. These were missing while their
  // plural/past-tense forms were present, and the gap was load-bearing: the
  // on-device model echoed its own prompt ("...or NONE if not a
  // purchase/payment") and "a purchase" passed isCommonNounOnly, because "a"
  // was a stopword but "purchase" was not. It reached the DB as a merchant.
  'purchase', 'payment', 'transaction', 'charge', 'transfer', 'bill', 'bills',
  'subscribe', 'subscribed', 'unsubscribed',
  // cadence / billing words
  'subscription', 'monthly', 'weekly', 'daily', 'annual', 'yearly', 'biweekly',
  'bi-weekly', 'fortnight', 'recurring', 'recurrence', 'autopay', 'auto-pay',
  // notification boilerplate
  'alert', 'alerts', 'notification', 'notifications', 'message', 'messages',
  'reminder', 'reminders', 'update', 'updates', 'confirmation', 'confirmations',
  'fyi', 'psa', 'heads', 'up',
  // financial / banking boilerplate
  // (transaction, payment, transfer and charge are already listed above)
  'card', 'account', 'bank', 'credit', 'debit', 'transactions',
  'payments', 'transfers', 'deposit', 'deposits',
  'withdrawal', 'withdrawals', 'fee', 'fees', 'charges',
  'available', 'balance', 'limit', 'remaining', 'total', 'amount', 'sum', 'cost', 'price',
  'preauthorized', 'pre-authorized', 'authorized', 'approved', 'declined',
  // urgency / promo words (false-positive headlines)
  'panic', 'urgent', 'important', 'attention', 'warning', 'help', 'breaking', 'news',
  // generic adjectives / state words
  'new', 'old', 'first', 'last', 'next', 'previous', 'today', 'yesterday', 'tomorrow',
  'now', 'just', 'success', 'successfully', 'completed', 'failed', 'pending', 'processing',
  'verified', 'test', 'demo', 'sample', 'example',
  // prepositions / articles / conjunctions
  'the', 'a', 'an', 'and', 'or', 'but', 'for', 'to', 'from', 'with', 'at', 'on',
  'in', 'of', 'by', 'as', 'is', 'was', 'has', 'been', 'will', 'may', 'take', 'days',
  // brand/card-network boilerplate (uppercase forms historically matched here)
  'visa', 'mastercard', 'interac',
]);

/**
 * Returns true if the candidate vendor string is composed entirely of
 * common-noun stopwords. Used to reject fallback extractions that
 * picked up boilerplate instead of a real merchant name.
 *
 * A vendor with 0 words (empty / whitespace) is also treated as
 * "common-noun-only" since it cannot be a real merchant.
 */
export function isCommonNounOnly(vendor: string): boolean {
  const words = vendor.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  return words.every(w => NON_VENDOR_WORDS.has(w.replace(/[^a-z0-9]/g, '')));
}

/**
 * Title-case a vendor name, preserving fully-uppercase abbreviations/acronyms
 * of any length (e.g. AMZN, MKTP, CA, TD, RBC, BMO, VISA, TD-VISA).
 * A word is treated as an acronym when it contains no lowercase letters but
 * has at least one uppercase letter.
 */
function titleCaseVendor(vendor: string): string {
  if (!vendor.trim()) return 'Unknown';
  return vendor
    .split(/\s+/)
    .filter(Boolean)
    .map(word => {
      // Preserve all-uppercase abbreviations/acronyms of any length
      if (!/[a-z]/.test(word) && /[A-Z]/.test(word)) return word;
      return word[0].toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

/** Bank name prefixes stripped from the head of a notification before vendor
 *  extraction. Shared with aiExtractor so the two paths can't diverge. */
/**
 * Strip store/terminal noise from a vendor DISPLAY name.
 *
 * The same purchase often arrives from two apps in two wordings. Wealthsimple's
 * "STAPLES #462 You spent $1.85..." yields "Staples", while Google Wallet's
 * "STAPLES #462 CA$1.85 with ..." leaves "Staples #462 Ca" — the "Ca" is the
 * front half of "CA$". Two different display names meant two rows in the review
 * queue for one purchase, and the uglier name was as likely to survive as the
 * clean one.
 *
 * Normalizing the display name makes both sources produce the same thing, so
 * the duplicate check collapses them and the surviving name is the tidy one.
 *
 * It matters for more than looks: this name IS the merchant's identity. The
 * capture pipeline keys its learned rules off it, so every spelling variation
 * becomes a separate merchant with its own rule that has to be taught
 * separately. A household running on RBC alerts had collected "Second Cup.",
 * "Shoppers Drug Mart .", "Walmart Store ." and "Lola Lash Bar - Crowfo."
 * among 185 rules covering 126 merchants — because RBC ends its sentence with
 * a full stop ("...was made from RBC credit card 9141 at SECOND CUP."), and
 * removing a store number from the middle left the stop stranded as a word of
 * its own.
 *
 * Each rule below therefore has to be safe on a name that is ALREADY clean,
 * because most are. The loop runs them to a fixed point: removing one piece of
 * noise routinely exposes the next ("Walmart Store #3151." → "Walmart Store ."
 * → "Walmart Store" → "Walmart").
 */
export function stripVendorNoise(display: string): string {
  const original = (display || '').trim();
  let v = original;

  for (let pass = 0; pass < 4; pass++) {
    const before = v;
    // A store code that is a letter or two and then digits: "Costco
    // Wholesale W538", "Shell C04021", "Target T-1234". Three digits at
    // least, so a name like "Studio A1" or "Route 66" is left alone, and
    // never the whole name.
    v = v.replace(/^(.*\S)\s+[A-Za-z]{1,2}-?\d{3,}$/, '$1');
    // Ahead of the dash rule below, which would otherwise read "-1234" as a
    // branch name and leave "Target T".

    // A store number with the word that introduces it: "Walmart Store #3151".
    // Handled as one unit rather than stripping a trailing "Store" on its own,
    // which would eat the name of The Ups Store and the Apple Store.
    v = v.replace(/\s+(?:Store|Str|Loc|Location|Unit|Kiosk|Terminal|Tml)\s*#\s*\d+/gi, ' ');

    // Store/terminal numbers anywhere: "Staples #462 Ca" -> "Staples Ca"
    v = v.replace(/\s*#\s*\d+/g, ' ');

    // The same word left stranded because the number was already removed
    // upstream: RBC's "WALMART STORE #3151." reaches here as
    // "Walmart Store .". The trailing punctuation is the tell that something
    // was cut away, and is what keeps this off a name that really does end in
    // the word — the Apple Store and The Ups Store have nothing after it.
    v = v.replace(
      /\s+(?:Store|Str|Loc|Location|Unit|Kiosk|Terminal|Tml)\s*[.,;:*]+\s*$/gi,
      '',
    );

    // Trailing punctuation. Mostly the full stop that ends a bank's sentence,
    // which is not part of anybody's name, and which RBC also uses to mark a
    // merchant it truncated at 22 characters ("JD Sports Chinook Cent.").
    v = v.replace(/[\s.,;:*/\\|\-–—]+$/, '');

    // A branch tacked on after a dash: "Lola Lash Bar - Crowfo" is the Lola
    // Lash Bar. Only when a real name of two or more words is left standing
    // and the part being dropped is a single word, so a merchant whose name
    // contains a dash keeps it.
    v = v.replace(
      /^(\S+(?:\s+\S+)+)\s*[-–—]\s*\S+$/,
      (_whole, head: string) => head,
    );

    // Trailing currency-prefix artifacts left by "CA$12.34" / "US$12.34", and
    // the locale suffix banks append ("Audible Ca", "Amzn Mktp Ca").
    //
    // Refused when it would leave a name ending in a single letter, because
    // that is Toys R Us rather than a locale: dropping the "Us" there leaves
    // "Toys R", which is not the name of anything.
    v = v.replace(
      /^(.*\S)\s+(?:Ca|Us|Usa|Uk)$/i,
      (whole, head: string) => (/(?:^|\s)\S$/.test(head) ? whole : head),
    );

    // Trailing bare store numbers: "Homesense 028" -> "Homesense"
    v = v.replace(/\s+\d{2,}\s*$/, ' ');

    v = v.replace(/\s+/g, ' ').trim();
    if (v === before) break;
  }

  // Never strip the name down to nothing.
  return v || original;
}

export const BANK_NAME_PREFIXES = [
  'bmo', 'scotiabank', 'td', 'td bank', 'rbc', 'cibc',
  'wealthsimple', 'tangerine', 'simplii', 'national bank',
  'desjardins', 'chase', 'wells fargo', 'bank of america',
  'amex', 'american express', 'capital one', 'discover',
  'citi', 'citibank', 'hsbc', 'barclays', 'usaa',
];

export function parseNotificationText(text: string): ParsedNotification {
  const t = text.trim();
  const tLower = collapseWhitespace(t.toLowerCase());

  // ── Early rejection: non-financial notifications ──
  // Reject crypto price alerts, promotional content, marketing, etc. before
  // any amount parsing to avoid false positives on dollar amounts in promos.
  if (!PLAINLY_BOUGHT.test(tLower) && NON_FINANCIAL_PATTERNS.some(p => p.test(t))) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: 'Non-financial notification (crypto/promo/marketing)',
    };
  }

  // Stop phrases are looked for OUTSIDE the merchant's name. Wealthsimple
  // writes "$5.00 at Portfolio Coffee" with no spending word, so a stop word
  // in the name itself — Interest Bar, Statement Hair Studio — refused a real
  // purchase. Everything from "at " to the end of that sentence is the place.
  //
  // And only in the sentence that holds the money. "TIM HORTONS $5.00 with
  // Visa •••• 4321. Available credit is $4,201.33." is a purchase that quotes
  // the balance afterwards; with no spending word in it, the balance alone
  // refused it.
  const hasStop = STOP_PHRASES.some(p => moneySentence(tLower).replace(MERCHANT_CLAUSE, ' ').includes(p));
  const hasStrongGo = GO_PHRASES.some(p => tLower.includes(p));
  const hasWeakGo = WEAK_GO_PHRASES.some(p => tLower.includes(p));
  const hasGo = hasStrongGo || hasWeakGo;
  const refundText = refundScope(tLower);
  const hasRefund = REFUND_PHRASES.some(p => refundText.includes(p));
  const hasPreAuth = PRE_AUTH_PHRASES.some(p => tLower.includes(p))
    || PRE_AUTH_PATTERNS.some(p => p.test(tLower));
  const hasSettlement = SETTLEMENT_PHRASES.some(p => tLower.includes(p));
  const hasIncome = INCOME_PHRASES.some(p => tLower.includes(p));
  const outcomeText = tLower.replace(SHOP_NAMED_A_FAILURE, ' ');
  const hasFailedCharge = FAILED_CHARGE_PHRASES.some(p => outcomeText.includes(p));
  const noticeText = noticeScope(tLower);
  const hasBillNotice = BILL_NOTICE_PHRASES.some(p => noticeText.includes(p));
  const amountCandidates = findAllAmounts(t);
  // Pounds and euros read the same way: "£3.20 at Greggs" is a purchase.
  // French banks write the sign after it: "45,67 $ chez METRO".
  const hasDollarSign = CURRENCY_AMOUNT.test(t);
  // Read from the original text, not the lowercased copy: the symbols this
  // looks for have no case, but the three-letter codes are matched
  // case-insensitively anyway and the raw text is what the badge quotes back.
  const foreignCurrency = detectForeignCurrency(t);

  // ── A bill, not a purchase ──
  // The reminder to pay one, or the confirmation that you did. Checked here,
  // ahead of everything else, because these carry the word "payment" and would
  // otherwise sail past the stop-phrase rule below on the strength of it —
  // which is how a statement reminder came to be recorded as a purchase for
  // the minimum payment, and a "we've received your payment of $1,095.00" as a
  // $1,095.00 expense.
  if (hasBillNotice) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: 'A bill notice, not a purchase \u2014 nothing was spent',
    };
  }

  // ── Not yet ──
  if (!hasRefund && FUTURE_CHARGE_PHRASES.some(p => tLower.includes(p)) && !MONEY_ALREADY_MOVED.test(tLower)) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: 'A reminder about a charge still to come \u2014 nothing has been spent yet',
    };
  }

  // ── The charge never happened ──
  // A declined card, a failed payment, a cancelled charge. The alert names a
  // merchant and an amount like any purchase does, and usually contains a
  // go-phrase too ("your PURCHASE of $37.67 at NEWSHOSTING.COM was declined"),
  // so it has to be caught before any of that is consulted. No money moved, so
  // there is nothing to record and nothing for the user to review — and the
  // retry that succeeds arrives as its own alert, which is the one that counts.
  if (hasFailedCharge) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      isFailedCharge: true,
      rejectionReason: 'The charge did not go through \u2014 nothing was spent',
    };
  }

  // ── Between the user's own accounts ──
  if (!hasRefund && (ACCOUNT_TO_ACCOUNT.test(tLower) || TRANSFER_TO_OWN_ACCOUNT.test(tLower))) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: 'Money moved between your own accounts \u2014 nothing was spent',
    };
  }

  // ── Income detection (Interac e-Transfers, deposits, payroll) ──
  // Per product spec: only EXPENSE transactions are captured. Income,
  // deposits, e-Transfers received, payroll credits, etc. are explicitly
  // rejected so the user's expense tracking isn't polluted with money
  // flowing in. The notification pipeline logs the rejection so the user
  // can debug if needed, but no row is inserted.
  if (hasIncome || INCOMING_E_TRANSFER.test(tLower)) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      isIncome: true,
      rejectionReason: 'Income notification \u2014 only expenses are captured',
    };
  }

  // Pre-authorization filtering:
  // If notification matches a pre-auth phrase OR only has weak GO (authorized/approved)
  // without any strong GO or settlement phrase, reject it as a pre-auth hold.
  // A dollar sign alone doesn't override this — "Authorized $50 at Starbucks" is still pre-auth.
  // An EXPLICIT hold phrase wins outright — "Authorization hold ... approved at
  // MARRIOTT" is a hold even though it also says approved. A weak GO on its own
  // ("Authorized $50 at <gas station>") is still treated as a hold, but only
  // when nothing stronger contradicts it.
  const isLikelyPreAuth = !hasRefund && !hasSettlement
    && (hasPreAuth || (hasWeakGo && !hasStrongGo));

  if (isLikelyPreAuth && amountCandidates.length > 0) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: 'Pre-authorization hold (not yet settled)',
      isPreAuth: true,
    };
  }

  // Refund notifications should be accepted, not rejected.
  // Reject if: no amounts at all, OR stop-phrase present with no go-phrase
  // and no dollar sign (banking apps often just say "$12.34 at Vendor")
  // BUT: never reject if it's a refund notification with an amount
  const shouldReject = amountCandidates.length === 0
    || (!hasRefund && ((hasStop && !hasGo) || (!hasGo && !hasDollarSign)));

  if (shouldReject) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: hasStop && !hasGo ? 'Contains stop phrase' : 'Missing amount or outgoing keywords',
    };
  }

  const pickedAmount = pickAmount(amountCandidates, tLower);
  if (!pickedAmount) {
    return { isOutgoing: false, recurrence: 'One-time', rejectionReason: 'Amount not found' };
  }

  const { name: vendorRaw, guessed: vendorGuessed } = extractVendorRaw(t, hasRefund);
  const cleanedVendor = cleanVendor(vendorRaw);
  // The name before the tidy-up is kept as an alias below: a rule taught
  // against the messy spelling ("Walmart Store", "Second Cup.") has to go on
  // matching, or cleaning the name would silently orphan every rule the
  // household had already taught.
  const untidyDisplay = formatVendorName(titleCaseVendor(cleanedVendor));
  const strippedDisplay = stripVendorNoise(untidyDisplay);
  // A chain the bank spells several ways is called by its own name, so every
  // spelling is one merchant with one set of rules. See chainNames.ts.
  const vendorDisplay = canonicalChainName(strippedDisplay);
  const vendorKey = toVendorKey(cleanedVendor || 'unknown');

  if (!hasRefund && OWN_ACCOUNT_VENDOR.test(vendorDisplay)) {
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: 'Money moved between your own accounts \u2014 nothing was spent',
    };
  }

  // ── Final vendor sanity check ──
  // If every word in the extracted vendor is a common noun ("You Got",
  // "Subscription Panic", "Transaction Alert", "Monthly Payment"), the
  // parser has picked up boilerplate instead of a real merchant name.
  // The pipeline will fall back to the on-device AI to re-extract; if the
  // AI also fails, this is rejected below with a clear reason.
  // A name read from where the alert PUTS the merchant — after "at", before
  // "You spent", after "Merchant:" — is a place by construction, even when
  // every word of it is ordinary: NEW BALANCE is a shoe shop. The guard is for
  // the fallbacks, which pick words out of the sentence itself.
  // A pronoun is never a merchant, however it was read: "sent $50.00 to you".
  const pronounOnly = /^(?:you|your|me|us|we|my|them)$/i.test(vendorDisplay.trim());
  if (vendorDisplay === 'Unknown' || pronounOnly || (isCommonNounOnly(vendorDisplay) && vendorGuessed)) {
    log.warn(
      `[parser] Common-noun vendor rejected: "${vendorDisplay}" from text "${t.slice(0, 80)}..."`,
    );
    return {
      isOutgoing: false,
      recurrence: 'One-time',
      rejectionReason: vendorDisplay === 'Unknown'
        ? 'No vendor name found in notification'
        : `Vendor extraction looks like boilerplate ("${vendorDisplay}")`,
    };
  }

  let recurrence: ParsedNotification['recurrence'] = 'One-time';
  // Read as whole words, and never out of the shop's own name. "pad" inside
  // "Pad Thai House", "Ipad" and "Notepad", "mo." inside "Promo." and the
  // names Monthly Magazine Stand and Subscription Box each made a one-off
  // purchase repeat every month from then on. cleanVendor has already taken a
  // trailing "monthly" off the name, so "NETFLIX MONTHLY" still says monthly.
  const besideTheShop = cleanedVendor.length >= 3 ? t.split(cleanedVendor).join(' ') : t;
  const cadence = besideTheShop.toLowerCase();
  if (/\b(?:biweekly|bi-weekly|every two weeks|every 2 weeks|fortnight(?:ly)?)\b/.test(cadence)) {
    recurrence = 'Biweekly';
  } else if (
    // Read before the monthly test, not after: an annual plan is routinely
    // announced with its monthly equivalent in the same sentence ("$119.88/yr,
    // billed annually — $9.99/mo"), and whichever cadence is matched first is
    // the one the row recurs on.
    //
    // "Semi-annual" and "bi-annual" are excluded rather than read as yearly.
    // Twice a year is a cadence the app does not have, and calling it yearly
    // would leave the second charge of every pair unexpected — worse than
    // leaving the row one-time, which at least says nothing it cannot back up.
    /\b(?:yearly|annually|annual|per year|per annum)\b|\/(?:yr|year)\b/.test(cadence) &&
    !/semi-?annual|bi-?annual|semi-?yearly/.test(cadence)
  ) {
    recurrence = 'Yearly';
  } else if (/\b(?:monthly|every month|per month)\b|(?:\/|\d\s?)mo(?:nth)?\b/.test(cadence)) {
    recurrence = 'Monthly';
  } else if (
    /\b(?:recurring|recurs?|subscription|autopay|auto-pay|pre-?authorized)\b/.test(cadence)
    // The bank's own abbreviation for a pre-authorized debit, always capitals.
    || /\bPAD\b/.test(besideTheShop)
  ) {
    recurrence = 'Monthly';
  }

  // ── Confidence scoring ──
  // Higher = the parser is confident in its extraction. The notification
  // pipeline uses this to decide whether to fall back to the on-device
  // AI model (low confidence) or trust the regex result outright (high).
  const confidenceReasons: string[] = [];
  let confidence = 0.5; // baseline: we extracted something, but it's a guess

  if (hasStrongGo) {
    confidence += 0.2;
    confidenceReasons.push('strong go-phrase');
  } else if (hasWeakGo) {
    confidence += 0.05;
    confidenceReasons.push('weak go-phrase (pre-auth?)');
  } else if (hasDollarSign) {
    confidence += 0.1;
    confidenceReasons.push('dollar sign without go-phrase');
  }

  if (hasSettlement) {
    confidence += 0.1;
    confidenceReasons.push('settlement phrase');
  }

  if (amountCandidates.length === 1) {
    confidence += 0.1;
    confidenceReasons.push('single amount candidate');
  } else if (amountCandidates.length > 1) {
    confidence -= 0.1;
    confidenceReasons.push(`multiple amount candidates (${amountCandidates.length})`);
  }

  if (vendorDisplay && vendorDisplay !== 'Unknown') {
    // Strong preposition-based extraction → +0.1
    if (/\b(at|from|to|paid to|with)\s+/i.test(t) && vendorDisplay.length >= 3) {
      confidence += 0.1;
      confidenceReasons.push('preposition-based vendor');
    }
  } else {
    confidence -= 0.15;
    confidenceReasons.push('no vendor extracted');
  }

  // Clamp to [0, 1]
  confidence = Math.max(0, Math.min(1, confidence));

  return {
    isOutgoing: true,
    amount: pickedAmount,
    vendorDisplay: vendorDisplay || 'Unknown',
    vendorKey,
    // Tried only after the tidy name has found nothing, so a rule written
    // against the name the app SHOWS always wins over one written against a
    // spelling it merely still recognises.
    vendorAliases: [
      ...processorPrefixedNames(t, cleanedVendor),
      ...[strippedDisplay, untidyDisplay].filter((name, i, names) =>
        toVendorKey(name)
        && toVendorKey(name) !== toVendorKey(vendorDisplay)
        && names.findIndex((other) => toVendorKey(other) === toVendorKey(name)) === i),
    ],
    recurrence,
    isRefund: hasRefund,
    ...(foreignCurrency ? { foreignCurrency } : {}),
    confidence,
    confidenceReasons,
  };
}
