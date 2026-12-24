// app/lib/transactions/csvImport.ts
//
// The parts of importing a spreadsheet that decide what goes into the ledger.
//
// Two of them used to go wrong without a word:
//
// - A date like 03/04/2026 was always read the American way, as March 4. A
//   file exported day-first put every purchase from the first twelve days of
//   a month into the wrong month, and nothing said so. The whole file is now
//   read one way, decided from the dates in it, and a file that cannot be
//   decided is refused with a reason instead of guessed at.
// - Importing the same file twice doubled every purchase, and a retry after a
//   half-finished import doubled the half that had made it. Rows the account
//   already holds are now left out, so importing again only adds what is
//   missing.

export type DateOrder = 'month-first' | 'day-first';

const SLASHED_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;
/** 2026-12-01, or 20261201 as accounting programs write it. */
const ISO_DATE = /^(\d{4})(-?)(\d{2})\2(\d{2})$/;
/** A date with a time after it, which a spreadsheet adds on its own. */
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})?$/i;
const WEEKDAY = '(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,?\\s+)?';
const YEAR = '(\\d{4}|\\d{2})';
const MONTH_NAMED_FIRST = new RegExp(`^${WEEKDAY}([a-z]{3,9})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+${YEAR}$`, 'i');
const DAY_NAMED_FIRST = new RegExp(`^${WEEKDAY}(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+([a-z]{3,9})\\.?,?[\\s-]+${YEAR}$`, 'i');
const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const YEAR_FIRST_DATE = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/;

/**
 * How the numeric dates in a file are ordered, or why that cannot be told.
 *
 * Only a part greater than 12 proves which is the day. A file whose dates are
 * all like 03/04/2026 and 05/05/2026 is genuinely ambiguous whenever any of
 * them has different day and month, and it is refused rather than guessed.
 */
export function resolveDateOrder(
  rawDates: string[],
): { order: DateOrder } | { error: string } {
  let firstOver12 = false;
  let secondOver12 = false;
  let ambiguous = false;

  for (const raw of rawDates) {
    const match = SLASHED_DATE.exec(raw.trim());
    if (!match) continue;
    const first = Number(match[1]);
    const second = Number(match[2]);
    if (first > 12) firstOver12 = true;
    else if (second > 12) secondOver12 = true;
    else if (first !== second) ambiguous = true;
  }

  if (firstOver12 && secondOver12) {
    return { error: 'The dates in this file are written in two different orders. Use YYYY-MM-DD, like 2026-03-04.' };
  }
  if (firstOver12) return { order: 'day-first' };
  if (secondOver12) return { order: 'month-first' };
  if (ambiguous) {
    return {
      error: 'Dates like 03/04/2026 could mean March 4 or April 3. Use YYYY-MM-DD, like 2026-03-04, and import again.',
    };
  }
  // No slashed date says anything either way, so the order cannot matter.
  return { order: 'month-first' };
}

const pad = (n: number) => String(n).padStart(2, '0');

function isRealDate(year: number, month: number, day: number): boolean {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/**
 * A year as written, or null for a two-digit one that is unlikely to be a year.
 *
 * "12/1/26" is 2026. "26/12/01" read the same way is a day in 2001, which is
 * far more likely to be a year-first date than a 25-year-old purchase.
 */
function yearFrom(text: string): number | null {
  const year = Number(text);
  if (text.length === 4) return year;
  const thisYear = new Date().getFullYear();
  const full = 2000 + year;
  return full >= thisYear - 10 && full <= thisYear + 1 ? full : null;
}

function isoDay(year: number | null, month: number, day: number): string | null {
  return year !== null && isRealDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** 1 for "Jan", "January" or "JAN", 0 for anything that is not a month. */
function monthNamed(text: string): number {
  const name = text.toLowerCase();
  return MONTHS.findIndex((month) => month.startsWith(name === 'sept' ? 'sep' : name)) + 1;
}

/** One date cell as YYYY-MM-DD, or null when it is not a real date. */
export function parseImportDate(raw: string, order: DateOrder): string | null {
  const text = raw.trim();

  const iso = ISO_DATE.exec(text);
  if (iso) return isoDay(Number(iso[1]), Number(iso[3]), Number(iso[4]));

  const stamp = TIMESTAMP.exec(text);
  if (stamp) {
    const [, day, time, zone] = stamp;
    // Midnight is a date that was given a time, not a moment: read as one, it
    // is the evening before everywhere west of Greenwich.
    if (!zone || /^00:00(?::00(?:\.0+)?)?$/.test(time)) return parseImportDate(day, order);
    const moment = new Date(`${day}T${time}${zone}`);
    return Number.isNaN(moment.getTime())
      ? null
      : isoDay(moment.getFullYear(), moment.getMonth() + 1, moment.getDate());
  }

  const yearFirst = YEAR_FIRST_DATE.exec(text);
  if (yearFirst) {
    const [year, month, day] = [Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3])];
    return isRealDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
  }

  const slashed = SLASHED_DATE.exec(text);
  if (slashed) {
    const first = Number(slashed[1]);
    const second = Number(slashed[2]);
    const [month, day] = order === 'day-first' ? [second, first] : [first, second];
    return isoDay(yearFrom(slashed[3]), month, day);
  }

  // Written out, like "Mar 4, 2026" or Excel's "4-Mar-26": the month is named,
  // so nothing is ambiguous.
  const monthFirst = MONTH_NAMED_FIRST.exec(text);
  if (monthFirst) return isoDay(yearFrom(monthFirst[3]), monthNamed(monthFirst[1]), Number(monthFirst[2]));
  const dayFirst = DAY_NAMED_FIRST.exec(text);
  if (dayFirst) return isoDay(yearFrom(dayFirst[3]), monthNamed(dayFirst[2]), Number(dayFirst[1]));

  // Anything else has to say its year. "Dec 1" alone was read as 2001.
  if (!/[a-z]/i.test(text) || !/\b\d{4}\b/.test(text)) return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
}

export interface ImportComparable {
  date: string;
  vendor: string;
  amount: number;
  /** The second category's share of a purchase split in two. */
  split_amount?: number | null;
}

const identity = (row: ImportComparable) =>
  `${row.date.slice(0, 10)}|${row.vendor.trim().toLowerCase()}|${Number(row.amount).toFixed(2)}`;

/**
 * The rows the account does not already hold.
 *
 * Counted, not just matched: two identical $4.50 coffees on one day are two
 * purchases, so a file with two of them and an account with one adds one.
 *
 * Files exported before a split purchase was written as one row list its two
 * shares as two purchases. Both together are the purchase the account holds.
 */
export function withoutExistingRows<T extends ImportComparable>(
  rows: T[],
  existing: ImportComparable[],
): T[] {
  const already = new Map<string, number>();
  const inFile = new Map<string, number>();
  const add = (counts: Map<string, number>, key: string, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);
  for (const row of rows) add(inFile, identity(row));
  for (const row of existing) {
    const whole = identity(row);
    const share = Number(row.split_amount ?? 0);
    const shares = share > 0
      ? [identity({ ...row, amount: Number(row.amount) - share }), identity({ ...row, amount: share })]
      : [];
    const isListedInShares = shares.length > 0
      && (inFile.get(whole) ?? 0) === 0
      && shares.every((key) => (inFile.get(key) ?? 0) > 0);
    for (const key of isListedInShares ? shares : [whole]) {
      add(already, key);
      add(inFile, key, -1);
    }
  }
  return rows.filter((row) => {
    const key = identity(row);
    const left = already.get(key) ?? 0;
    if (left > 0) {
      already.set(key, left - 1);
      return false;
    }
    return true;
  });
}
