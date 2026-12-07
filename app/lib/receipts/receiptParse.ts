// app/lib/receipts/receiptParse.ts
//
// What a photographed receipt says: its total, its date and the shop.
//
// The phone's text reader (CovaultReceiptPlugin.java) hands back each line it
// found and where on the page it sat. A receipt is a two-column document —
// "TOTAL" on the left, "$84.20" on the right — and the reader often returns
// the two halves as separate lines, so they are first put back into rows by
// height before anything is read.
//
// Every answer here is a SUGGESTION. It pre-fills a form the person still
// confirms, or ranks purchases they still choose between, so a missing answer
// is always better than a confident wrong one: a total that cannot be told
// apart from the subtotal is left out rather than guessed.

/** One line as the text reader saw it. */
export interface ReceiptLine {
  text: string;
  top: number;
  bottom: number;
  left: number;
}

export interface ReceiptReading {
  /** The amount paid, in dollars. */
  total: number | null;
  /** The day of the purchase, YYYY-MM-DD. */
  date: string | null;
  /** The shop's name as printed, tidied. */
  shop: string | null;
}

/** Lines that sit at the same height, read left to right. */
export function receiptRows(lines: readonly ReceiptLine[]): string[] {
  const usable = lines
    .filter((l) => l.text.trim() !== '')
    .map((l) => ({ ...l, mid: (l.top + l.bottom) / 2, height: Math.max(1, l.bottom - l.top) }))
    .sort((a, b) => a.mid - b.mid);

  const rows: (typeof usable)[] = [];
  for (const line of usable) {
    const row = rows[rows.length - 1];
    if (row) {
      const mid = row.reduce((s, l) => s + l.mid, 0) / row.length;
      const height = row.reduce((s, l) => s + l.height, 0) / row.length;
      if (Math.abs(line.mid - mid) <= height * 0.6) {
        row.push(line);
        continue;
      }
    }
    rows.push([line]);
  }
  return rows.map((row) =>
    row
      .sort((a, b) => a.left - b.left)
      .map((l) => l.text.trim())
      .join(' '),
  );
}

// A money amount with cents. "1,234.56", "84.20", "84,20" (French Canadian
// receipts write the cents after a comma). Whole numbers are never read as
// money: they are quantities, store numbers and postal codes far more often.
const MONEY_RE = /(?<![\d.,])-?\$?\s?(\d{1,3}(?:[ ,]\d{3})*|\d+)[.,](\d{2})(?![\d])/g;

function amountsIn(row: string): number[] {
  const found: number[] = [];
  for (const m of row.matchAll(MONEY_RE)) {
    const whole = m[1].replace(/[ ,]/g, '');
    const value = Number(`${whole}.${m[2]}`);
    if (Number.isFinite(value) && value > 0 && !m[0].trim().startsWith('-')) found.push(value);
  }
  return found;
}

// The row that states what was paid. "Grand total" and "amount due" say it
// outright; a plain "Total" usually does, once the subtotals, the tax and
// the savings lines are ruled out.
const STRONG_TOTAL_RE = /\b(grand\s*total|amount\s*(due|paid)|balance\s*due|total\s*(due|paid|amount)|montant\s*total)\b/i;
const TOTAL_RE = /\btotal\b/i;
const NOT_TOTAL_RE = /\b(sub\s*-?\s*total|s\/?total|total\s*(savings?|saved|discounts?|items?|qty|quantity|tax|before\s*tax|points?)|you\s*saved|tax|tps|tvq|gst|hst|pst|qst|tip|gratuity|change|cash\s*back)\b/i;
// The card line the terminal prints: often the only honest total on a
// restaurant receipt, where "Total" is the amount before the tip.
const CARD_RE = /\b(visa|master\s*card|mastercard|amex|american\s*express|debit|interac|credit|approved|purchase)\b/i;

function amountOnOrAfter(rows: readonly string[], index: number): number | null {
  const here = amountsIn(rows[index]);
  if (here.length > 0) return here[here.length - 1];
  const next = rows[index + 1];
  if (next && !/[a-z]{3,}/i.test(next.replace(MONEY_RE, ''))) {
    const below = amountsIn(next);
    if (below.length > 0) return below[0];
  }
  return null;
}

export function receiptTotal(rows: readonly string[]): number | null {
  const pick = (test: (row: string) => boolean): number | null => {
    const amounts: number[] = [];
    rows.forEach((row, i) => {
      if (!test(row) || NOT_TOTAL_RE.test(row.replace(STRONG_TOTAL_RE, ''))) return;
      const amount = amountOnOrAfter(rows, i);
      if (amount !== null) amounts.push(amount);
    });
    // A receipt that prints the total twice (once above the card slip) says
    // the same number both times; the largest is the one after any tip.
    return amounts.length > 0 ? Math.max(...amounts) : null;
  };
  return (
    pick((r) => STRONG_TOTAL_RE.test(r))
    ?? pick((r) => TOTAL_RE.test(r))
    ?? pick((r) => CARD_RE.test(r))
  );
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function isoDay(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

/**
 * The purchase date. Numeric dates are ambiguous — 03/04/2026 is March in
 * one country and April in the next — so each reading is tried and the one
 * that is not in the future and lies closest to today wins. A receipt is
 * photographed soon after the purchase, which is what makes that fair.
 */
export function receiptDate(rows: readonly string[], today: string): string | null {
  const candidates: string[] = [];
  const add = (iso: string | null) => {
    if (!iso) return;
    const age = daysBetween(today, iso);
    if (age >= 0 && age <= 366) candidates.push(iso);
  };
  const text = rows.join('\n');

  for (const m of text.matchAll(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) {
    add(isoDay(+m[1], +m[2], +m[3]));
  }
  for (const m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/g)) {
    add(isoDay(+m[3], +m[1], +m[2]));
    add(isoDay(+m[3], +m[2], +m[1]));
  }
  const month = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
  for (const m of text.matchAll(new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'))) {
    add(isoDay(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]));
  }
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})[\\s-]+${month}[\\s-]+(\\d{4}|\\d{2})\\b`, 'gi'))) {
    add(isoDay(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]));
  }

  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => daysBetween(today, a) - daysBetween(today, b))[0];
}

// Header rows that are not the shop's name.
const NOT_SHOP_RE = /(welcome|receipt|invoice|order|cashier|server|table|guest|store\s*#|tel|phone|www\.|\.com|https?:|@|gst|hst|reg\b|trans|terminal|merchant|date|time|copy|customer|thank)/i;
const ADDRESS_RE = /^\d+\s+\w+|\b(st|street|ave|avenue|rd|road|blvd|dr|drive|way|hwy|suite|unit)\b\.?|[a-z]\d[a-z]\s?\d[a-z]\d|\b\d{5}(-\d{4})?\b/i;

/** The shop's name: the first plain line of words at the top of the receipt. */
export function receiptShop(rows: readonly string[]): string | null {
  for (const row of rows.slice(0, 6)) {
    const text = row.replace(/[*#=_~|]+/g, ' ').replace(/\s+/g, ' ').trim();
    const letters = (text.match(/[a-z]/gi) ?? []).length;
    if (letters < 3 || letters < text.replace(/\s/g, '').length * 0.6) continue;
    if (NOT_SHOP_RE.test(text) || ADDRESS_RE.test(text)) continue;
    if (amountsIn(text).length > 0) continue;
    return text
      .toLowerCase()
      .replace(/\b([a-z])/g, (c) => c.toUpperCase())
      .slice(0, 60);
  }
  return null;
}

export function readReceipt(lines: readonly ReceiptLine[], today: string): ReceiptReading {
  const rows = receiptRows(lines);
  return {
    total: receiptTotal(rows),
    date: receiptDate(rows, today),
    shop: receiptShop(rows),
  };
}
