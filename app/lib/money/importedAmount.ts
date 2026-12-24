/** A currency written beside the figure: "$45.00", "CA$45.00", "45,00 €", "45.00 CAD". */
const CURRENCY = /(?:CA|US|C|A|NZ)?\$|[€£]|\b(?:CAD|USD|EUR|GBP|AUD|NZD)\b/gi;

/**
 * The digits of an amount with "." as the decimal mark, or null when it cannot
 * be told which mark is which.
 *
 * Half the world writes $1,234.56 as 1.234,56. Dropping every comma turned
 * "45,00" into $4,500 and "1.234,56" into $1.23. With both marks present the
 * last one is the decimal. A lone comma is a decimal when one or two digits
 * follow it and a thousands mark when three do. "1.234" could be either a
 * thousand or a dollar and change, and neither is worth guessing at.
 */
function withDecimalPoint(digits: string): string | null {
  const comma = digits.lastIndexOf(',');
  const dot = digits.lastIndexOf('.');

  if (comma > dot && dot !== -1) {
    return /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(digits)
      ? digits.replace(/\./g, '').replace(',', '.')
      : null;
  }
  if (comma === -1) {
    if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(digits)) return digits.replace(/\./g, '');
    return /^[1-9]\d{0,2}\.\d{3}$/.test(digits) ? null : digits;
  }
  if (dot === -1) {
    if (/^\d+,\d{1,2}$/.test(digits)) return digits.replace(',', '.');
    return /,\d{3}$/.test(digits) ? digits.replace(/,/g, '') : null;
  }
  return digits.replace(/,/g, '');
}

/**
 * Read one amount cell from an imported CSV, or null when it is not a number.
 *
 * The whole cell has to be the number. `parseFloat` reads a prefix and stops,
 * so "12abc" imported as $12 and "1.2.3" as $1.20 without a word — a purchase
 * recorded at an amount nobody typed.
 *
 * A negative row is how a hand-entered refund is stored, and spreadsheets have
 * four ways to write one: "-45.00", "45.00-", "(45.00)" and "45.00 CR".
 */
export function parseImportedAmount(raw: string): number | null {
  let text = String(raw ?? '').replace(CURRENCY, '').replace(/\s/g, '');

  let signs = 0;
  const take = (pattern: RegExp, isMinus = true) => {
    const match = pattern.exec(text);
    if (!match) return;
    text = match[1];
    if (isMinus) signs += 1;
  };
  take(/^(.*)CR$/i);
  take(/^(.*)DR$/i, false);
  take(/^\((.*)\)$/);
  take(/^[-−](.*)$/);
  take(/^(.*)[-−]$/);
  if (signs > 1) return null;

  const digits = /^[\d.,]+$/.test(text) ? withDecimalPoint(text) : null;
  if (digits === null || !/^(?:\d+\.?\d*|\.\d+)$/.test(digits)) return null;
  const amount = Number(digits);
  if (!Number.isFinite(amount)) return null;
  return signs === 1 && amount !== 0 ? -amount : amount;
}
