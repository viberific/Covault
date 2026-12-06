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
});
