// app/lib/api/fetchAllRows.ts
//
// Read every row a query matches, however many there are.
//
// The database hands back at most a thousand rows and does not say it stopped,
// so one request for "all my transactions" quietly turns into "my newest
// thousand" once a household has kept the app long enough.

import { restFetch } from './apiHelpers';

const PAGE_SIZE = 1000;

export type AllRows<T> =
  | { ok: true; rows: T[] }
  | { ok: false; status: number; body: string };

/**
 * `path` needs an `order` that never ties (end it with `id`), or a row can
 * fall between two pages. A page that fails fails the read: half a history
 * would be taken for a whole one.
 */
export async function fetchAllRows<T>(path: string): Promise<AllRows<T>> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    // Never cached. Every caller is asking what the ledger holds now.
    const res = await restFetch(`${path}&limit=${PAGE_SIZE}&offset=${offset}`, { cache: 'no-store' });
    if (!res.ok) return { ok: false, status: res.status, body: await res.text() };
    const page: unknown = await res.json();
    if (!Array.isArray(page)) return { ok: true, rows };
    rows.push(...page as T[]);
    if (page.length < PAGE_SIZE) return { ok: true, rows };
  }
}
