/**
 * Which purchases a photographed receipt is offered against.
 */
import { describe, expect, it } from 'vitest';
import { suggestReceiptMatches } from '../receiptMatch';
import { Recurrence, TransactionLabel, type Transaction } from '../../../types';

const ME = 'me';
const TODAY = '2026-12-07';

function tx(id: string, vendor: string, amount: number, day: string, extra: Partial<Transaction> = {}): Transaction {
  return {
    id,
    user_id: ME,
    vendor,
    amount,
    date: `${day}T12:00:00.000Z`,
    budget_id: 'budget:groceries',
    recurrence: Recurrence.ONE_TIME,
    label: TransactionLabel.AUTOMATIC,
    is_projected: false,
    created_at: `${day}T12:00:00.000Z`,
    ...extra,
  };
}

const ids = (list: Transaction[]) => list.map((t) => t.id);

describe('suggesting purchases for a receipt', () => {
  it('offers the purchase with the same amount and day first, and at most two', () => {
    const list = [
      tx('a', 'Superstore', 84.2, '2026-12-05'),
      tx('b', 'Superstore', 84.2, '2026-11-20'),
      tx('c', 'Safeway', 86.5, '2026-12-05'),
      tx('d', 'Shell', 60, '2026-12-05'),
    ];
    const reading = { total: 84.2, date: '2026-12-05', shop: 'Superstore' };
    expect(ids(suggestReceiptMatches(reading, list, ME, TODAY))).toEqual(['a', 'b']);
  });

  it('matches a restaurant charge that includes a tip the receipt does not', () => {
    const list = [tx('dinner', 'Kinton Ramen', 37.8, '2026-12-06')];
    expect(ids(suggestReceiptMatches({ total: 31.5, date: '2026-12-06', shop: null }, list, ME, TODAY)))
      .toEqual(['dinner']);
  });

  it('never offers a purchase that has a receipt, a partner’s, a projected one or an old one', () => {
    const list = [
      tx('has', 'Costco', 50, '2026-12-05', { receipt_path: `${ME}/has.jpg` }),
      tx('theirs', 'Costco', 50, '2026-12-05', { user_id: 'partner' }),
      tx('projected-x-2026-12-05', 'Costco', 50, '2026-12-05', { is_projected: true }),
      tx('old', 'Costco', 50, '2026-09-01'),
    ];
    expect(suggestReceiptMatches({ total: 50, date: '2026-12-05', shop: 'Costco' }, list, ME, TODAY)).toEqual([]);
  });

  it('offers a split purchase once, as the whole charge', () => {
    const split = { id: 'whole', total: 90, budget_id: 'budget:groceries', split: { budget_id: 'budget:household', amount: 30 } };
    const list = [
      tx('whole', 'Costco', 60, '2026-12-05', { splitOf: { ...split, part: 0 } }),
      tx('whole::split', 'Costco', 30, '2026-12-05', { budget_id: 'budget:household', splitOf: { ...split, part: 1 } }),
    ];
    const found = suggestReceiptMatches({ total: 90, date: '2026-12-05', shop: null }, list, ME, TODAY);
    expect(found.map((t) => [t.id, t.amount])).toEqual([['whole', 90]]);
  });

  it('needs the amount, or the shop and the date together', () => {
    const list = [tx('a', 'Superstore', 20, '2026-12-05')];
    expect(suggestReceiptMatches({ total: null, date: null, shop: 'Superstore' }, list, ME, TODAY)).toEqual([]);
    expect(ids(suggestReceiptMatches({ total: null, date: '2026-12-05', shop: 'Superstore' }, list, ME, TODAY)))
      .toEqual(['a']);
  });
});
