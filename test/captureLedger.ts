/**
 * An in-memory stand-in for the tables the capture pipeline reads and writes.
 *
 * Unlike a stub that answers every query the same way, it applies the filters,
 * so a test can record one alert and see what the pipeline does with the next.
 * `failing` makes one kind of request fail: 'transactions:select',
 * 'transactions:update' or 'transactions:insert'.
 */
export type LedgerRow = Record<string, unknown>;

export const ledger: Record<string, LedgerRow[]> = { transactions: [], overrides: [], settings: [] };
export const failing = new Set<string>();

export function resetLedger(): void {
  for (const table of Object.keys(ledger)) ledger[table] = [];
  failing.clear();
}

type Answer = { data: LedgerRow[] | null; error: { message: string } | null };

function query(table: string) {
  let rows = [...(ledger[table] ?? [])];
  let operation: 'select' | 'insert' | 'update' = 'select';
  let payload: LedgerRow = {};

  const keep = (test: (row: LedgerRow) => boolean) => {
    rows = rows.filter(test);
    return builder;
  };
  const answer = (): Answer => {
    if (failing.has(`${table}:${operation}`)) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
    if (operation === 'insert') {
      (ledger[table] ||= []).push({ refunded: false, created_at: new Date().toISOString(), ...payload });
      return { data: null, error: null };
    }
    if (operation === 'update') {
      for (const row of rows) Object.assign(row, payload);
      return { data: null, error: null };
    }
    return { data: rows, error: null };
  };

  // Answered after the caller has finished describing the query.
  const builder = Object.assign(Promise.resolve().then(answer), {
    select: () => builder,
    insert: (row: LedgerRow) => { operation = 'insert'; payload = row; return builder; },
    update: (change: LedgerRow) => { operation = 'update'; payload = change; return builder; },
    eq: (column: string, value: unknown) => keep((row) => row[column] === value),
    gte: (column: string, value: string) => keep((row) => String(row[column]) >= value),
    lte: (column: string, value: string) => keep((row) => String(row[column]) <= value),
    gt: (column: string, value: number) => keep((row) => Number(row[column]) > value),
    in: (column: string, values: unknown[]) => keep((row) => values.includes(row[column])),
    neq: () => builder,
    not: () => builder,
    ilike: () => builder,
    order: () => builder,
    limit: () => builder,
  });
  return builder;
}

export const fakeSupabase = { from: (table: string) => query(table) };
