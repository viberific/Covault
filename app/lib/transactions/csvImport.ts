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

const SLASHED_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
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

/** One date cell as YYYY-MM-DD, or null when it is not a real date. */
export function parseImportDate(raw: string, order: DateOrder): string | null {
  const text = raw.trim();

  const iso = ISO_DATE.exec(text);
  if (iso) {
    const [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    return isRealDate(year, month, day) ? text : null;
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
    const year = Number(slashed[3]);
    const [month, day] = order === 'day-first' ? [second, first] : [first, second];
    return isRealDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
  }

  // Written out, like "Mar 4, 2026": the month is named, so nothing is ambiguous.
  if (!/[a-z]/i.test(text)) return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
}

export interface ImportComparable {
  date: string;
  vendor: string;
  amount: number;
}

const identity = (row: ImportComparable) =>
  `${row.date.slice(0, 10)}|${row.vendor.trim().toLowerCase()}|${Number(row.amount).toFixed(2)}`;

/**
 * The rows the account does not already hold.
 *
 * Counted, not just matched: two identical $4.50 coffees on one day are two
 * purchases, so a file with two of them and an account with one adds one.
 */
export function withoutExistingRows<T extends ImportComparable>(
  rows: T[],
  existing: ImportComparable[],
): T[] {
  const already = new Map<string, number>();
  for (const row of existing) {
    const key = identity(row);
    already.set(key, (already.get(key) ?? 0) + 1);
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
