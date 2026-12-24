import { describe, it, expect } from 'vitest';
import { parseImportDate, resolveDateOrder, withoutExistingRows } from '../csvImport';

describe('reading the dates in an imported file', () => {
  it('reads a day-first file day-first when one of its dates proves it', () => {
    const order = resolveDateOrder(['03/04/2026', '25/04/2026']);
    expect(order).toEqual({ order: 'day-first' });
    expect(parseImportDate('03/04/2026', 'day-first')).toBe('2026-04-03');
  });

  it('reads a month-first file month-first when one of its dates proves it', () => {
    const order = resolveDateOrder(['03/04/2026', '04/25/2026']);
    expect(order).toEqual({ order: 'month-first' });
    expect(parseImportDate('03/04/2026', 'month-first')).toBe('2026-03-04');
  });

  it('refuses a file that could be read either way, rather than guessing a month', () => {
    const order = resolveDateOrder(['03/04/2026', '05/06/2026']);
    expect(order).toEqual({
      error: 'Dates like 03/04/2026 could mean March 4 or April 3. Use YYYY-MM-DD, like 2026-03-04, and import again.',
    });
  });

  it('refuses a file that mixes both orders', () => {
    expect('error' in resolveDateOrder(['25/04/2026', '04/25/2026'])).toBe(true);
  });

  it('has nothing to decide for dates that read the same either way', () => {
    expect(resolveDateOrder(['2026-03-04', '05/05/2026'])).toEqual({ order: 'month-first' });
  });

  it('accepts ISO, year-first and written-out dates as they are', () => {
    expect(parseImportDate('2026-03-04', 'day-first')).toBe('2026-03-04');
    expect(parseImportDate('2026/3/4', 'day-first')).toBe('2026-03-04');
    expect(parseImportDate('Mar 4, 2026', 'day-first')).toBe('2026-03-04');
  });

  it('rejects dates that do not exist', () => {
    expect(parseImportDate('2026-02-30', 'month-first')).toBeNull();
    expect(parseImportDate('31/02/2026', 'day-first')).toBeNull();
    expect(parseImportDate('soon', 'month-first')).toBeNull();
    expect(parseImportDate('12345', 'month-first')).toBeNull();
    expect(parseImportDate('20261340', 'month-first')).toBeNull();
  });

  it.each([
    ['2026-12-01T00:00:00Z', '2026-12-01'],
    ['2026-12-01T00:00:00.000Z', '2026-12-01'],
    ['2026-12-01 00:00:00', '2026-12-01'],
    ['2026-12-01T18:30:00', '2026-12-01'],
    ['20261201', '2026-12-01'],
    ['1-Dec-26', '2026-12-01'],
    ['1 December 2026', '2026-12-01'],
    ['Tue, Dec 1st, 2026', '2026-12-01'],
  ])('reads %s as the day it says', (written, day) => {
    expect(parseImportDate(written, 'month-first')).toBe(day);
  });

  it('turns a real moment into the day it was here', () => {
    // Built from the local clock, so it holds in whatever zone this runs in.
    const evening = new Date(2026, 11, 1, 21, 15);
    expect(parseImportDate(evening.toISOString(), 'month-first')).toBe('2026-12-01');
  });

  it('reads a two-digit year in the order the file proves', () => {
    const order = resolveDateOrder(['12/1/26', '12/25/26']);
    expect(order).toEqual({ order: 'month-first' });
    expect(parseImportDate('12/1/26', 'month-first')).toBe('2026-12-01');
    expect('error' in resolveDateOrder(['12/1/26'])).toBe(true);
  });

  it('refuses a date that leaves its year to be guessed', () => {
    expect(parseImportDate('Dec 1', 'month-first')).toBeNull();
    expect(parseImportDate('26/12/01', 'day-first')).toBeNull();
  });
});

describe('importing a file a second time', () => {
  const file = [
    { date: '2026-03-04', vendor: 'Blue Door Cafe', amount: 4.5 },
    { date: '2026-03-04', vendor: 'Blue Door Cafe', amount: 4.5 },
    { date: '2026-03-05', vendor: 'Safeway', amount: 82.13 },
  ];

  it('adds nothing the account already holds', () => {
    const held = [
      { date: '2026-03-04', vendor: 'blue door cafe', amount: 4.5 },
      { date: '2026-03-04', vendor: 'Blue Door Cafe', amount: '4.50' as unknown as number },
      { date: '2026-03-05', vendor: 'Safeway', amount: 82.13 },
    ];
    expect(withoutExistingRows(file, held)).toEqual([]);
  });

  it('still adds a second identical purchase the account has only one of', () => {
    const held = [{ date: '2026-03-04', vendor: 'Blue Door Cafe', amount: 4.5 }];
    expect(withoutExistingRows(file, held)).toEqual([
      { date: '2026-03-04', vendor: 'Blue Door Cafe', amount: 4.5 },
      { date: '2026-03-05', vendor: 'Safeway', amount: 82.13 },
    ]);
  });

  it('knows a split purchase, whole or listed as its two shares by an older export', () => {
    const held = [{ date: '2026-03-04', vendor: 'Superstore', amount: 67.5, split_amount: 27.5 }];
    const row = (amount: number) => ({ date: '2026-03-04', vendor: 'Superstore', amount });
    expect(withoutExistingRows([row(67.5)], held)).toEqual([]);
    expect(withoutExistingRows([row(40), row(27.5)], held)).toEqual([]);
    expect(withoutExistingRows([row(40)], held)).toEqual([row(40)]);
  });
});
