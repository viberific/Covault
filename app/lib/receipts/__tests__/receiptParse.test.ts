/**
 * Reading a photographed receipt: the total, the date and the shop, from the
 * lines the phone's text reader returns.
 */
import { describe, expect, it } from 'vitest';
import { readReceipt, receiptDate, receiptRows, receiptTotal, type ReceiptLine } from '../receiptParse';

/** Lines laid out the way a receipt is: [left text, right text] per row. */
function page(rows: (string | [string, string])[]): ReceiptLine[] {
  return rows.flatMap((row, i) => {
    const top = i * 40;
    if (typeof row === 'string') return [{ text: row, top, bottom: top + 30, left: 10 }];
    return [
      // The reader often returns the right-hand column a few pixels off.
      { text: row[1], top: top + 4, bottom: top + 33, left: 300 },
      { text: row[0], top, bottom: top + 30, left: 10 },
    ];
  });
}

const TODAY = '2026-12-07';

describe('putting a two-column receipt back into rows', () => {
  it('joins a label and its amount read as separate lines', () => {
    expect(receiptRows(page([['TOTAL', '$84.20']]))).toEqual(['TOTAL $84.20']);
  });
});

describe('the total', () => {
  it('is the Total row, not the subtotal or the tax', () => {
    expect(receiptTotal(['SUBTOTAL 75.18', 'GST 5% 3.76', 'PST 7% 5.26', 'TOTAL 84.20', 'VISA 84.20'])).toBe(84.2);
  });

  it('prefers what was actually due or paid', () => {
    expect(receiptTotal(['TOTAL 40.00', 'TIP 8.00', 'AMOUNT PAID 48.00'])).toBe(48);
  });

  it('reads the amount from the row below when the label stands alone', () => {
    expect(receiptTotal(['TOTAL', '$ 1,204.50'])).toBe(1204.5);
  });

  it('falls back to the card line when no row says total', () => {
    expect(receiptTotal(['2 x COFFEE 9.50', 'MASTERCARD 9.50'])).toBe(9.5);
  });

  it('ignores savings, and leaves the total out rather than guess', () => {
    expect(receiptTotal(['TOTAL SAVINGS 3.00', 'TOTAL 12.99'])).toBe(12.99);
    expect(receiptTotal(['MILK 4.99', 'BREAD 3.49'])).toBeNull();
  });

  it('reads cents written after a comma', () => {
    expect(receiptTotal(['MONTANT TOTAL 23,45'])).toBe(23.45);
  });
});

describe('the date', () => {
  it('reads year-first, numeric and written dates', () => {
    expect(receiptDate(['2026-12-05 14:32'], TODAY)).toBe('2026-12-05');
    expect(receiptDate(['Dec 5, 2026 2:32 PM'], TODAY)).toBe('2026-12-05');
    expect(receiptDate(['05 DEC 2026'], TODAY)).toBe('2026-12-05');
  });

  it('settles an ambiguous day/month on the reading that is not in the future', () => {
    // 12/05 is 5 December or 12 May; 07/12 is 12 July or 7 December.
    expect(receiptDate(['12/05/2026'], TODAY)).toBe('2026-12-05');
    expect(receiptDate(['07/12/26'], TODAY)).toBe('2026-12-07');
  });

  it('ignores dates that are a year old or still to come', () => {
    expect(receiptDate(['2024-01-01', 'BEST BEFORE 2027-03-01'], TODAY)).toBeNull();
  });
});

describe('the whole receipt', () => {
  it('finds the shop above the address, and the total and date below', () => {
    const lines = page([
      '*** REAL CANADIAN SUPERSTORE ***',
      '100 Shawnessy Blvd SW',
      'Calgary AB T2Y 3S4',
      ['Bananas', '2.13'],
      ['SUBTOTAL', '80.19'],
      ['GST', '4.01'],
      ['TOTAL', '84.20'],
      '12/05/2026 14:32',
    ]);
    expect(readReceipt(lines, TODAY)).toEqual({
      total: 84.2,
      date: '2026-12-05',
      shop: 'Real Canadian Superstore',
    });
  });

  it('skips a welcome line and a phone number when finding the shop', () => {
    const lines = page(['WELCOME TO', 'Tel: 403-555-0100', 'Kinton Ramen', ['TOTAL', '31.50']]);
    expect(readReceipt(lines, TODAY).shop).toBe('Kinton Ramen');
  });
});
