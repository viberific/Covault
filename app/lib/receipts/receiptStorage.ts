// app/lib/receipts/receiptStorage.ts
//
// Where receipt photos live: the private "receipts" bucket in Supabase
// Storage, one folder per person ("<user_id>/<file>.jpg").
//
// The database rules (supabase/migrations/2026_12_receipts.sql) let the owner
// read, add and delete their own folder, and a linked partner read it while
// purchases are shared. Nobody else can see a receipt, and nothing here makes
// one public: every read goes through the signed-in session.
//
// A file is only ever removed AFTER the row stops pointing at it. The other
// order risks a purchase that shows a paperclip and opens nothing. The cost
// of this order is the reverse — a photo left behind when the removal fails —
// which nobody sees and the next account deletion clears.

import { log } from '../observability/log';
import { REST_BASE, getAuthHeaders } from '../api/apiHelpers';
import { fetchWithTimeout } from '../api/fetchWithTimeout';

export const RECEIPTS_BUCKET = 'receipts';
// Worked out when needed rather than at import, so code that only imports
// this module (and tests that stand in for the API helpers) never touch it.
const storageBase = () => REST_BASE.replace(/\/rest\/v1$/, '/storage/v1');
/** Uploading a photo on a slow connection takes longer than a database write. */
const UPLOAD_TIMEOUT_MS = 60_000;

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

async function storageHeaders(contentType?: string): Promise<Record<string, string>> {
  const { 'Content-Type': _json, ...auth } = await getAuthHeaders();
  return contentType ? { ...auth, 'Content-Type': contentType } : auth;
}

/** A new, unguessable path in the person's own folder. */
export function newReceiptPath(userId: string, transactionId: string): string {
  const suffix = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${userId}/${transactionId}-${suffix}.jpg`;
}

/** Upload a photo. Throws when it did not land, so the caller never saves a row pointing at nothing. */
export async function uploadReceipt(path: string, photo: Blob): Promise<void> {
  const res = await fetchWithTimeout(
    `${storageBase()}/object/${RECEIPTS_BUCKET}/${encodePath(path)}`,
    {
      method: 'POST',
      headers: { ...(await storageHeaders('image/jpeg')), 'x-upsert': 'false' },
      body: photo,
    },
    UPLOAD_TIMEOUT_MS,
  );
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Receipt upload failed (${res.status}): ${body.slice(0, 200)}`);
  }
}

const shown = new Map<string, Promise<string>>();

/**
 * A URL the page can draw the photo from. Fetched once per path and kept for
 * the rest of the session; a path never changes what it points at, because
 * replacing a receipt writes a new path.
 */
export function receiptImageUrl(path: string): Promise<string> {
  const cached = shown.get(path);
  if (cached) return cached;
  const loading = (async () => {
    const res = await fetchWithTimeout(
      `${storageBase()}/object/authenticated/${RECEIPTS_BUCKET}/${encodePath(path)}`,
      { headers: await storageHeaders() },
    );
    if (!res.ok) throw new Error(`Receipt could not be loaded (${res.status})`);
    return URL.createObjectURL(await res.blob());
  })();
  shown.set(path, loading);
  loading.catch(() => shown.delete(path));
  return loading;
}

/** Remove photos. Best effort: a failure is logged and the photo stays behind unseen. */
export async function removeReceipts(paths: readonly (string | null | undefined)[]): Promise<boolean> {
  const prefixes = paths.filter((p): p is string => typeof p === 'string' && p !== '');
  if (prefixes.length === 0) return true;
  try {
    const res = await fetchWithTimeout(`${storageBase()}/object/${RECEIPTS_BUCKET}`, {
      method: 'DELETE',
      headers: await storageHeaders('application/json'),
      body: JSON.stringify({ prefixes }),
    });
    if (!res.ok) {
      log.warn(`[receipts] removal failed (${res.status})`);
      return false;
    }
    for (const p of prefixes) {
      const url = shown.get(p);
      shown.delete(p);
      void url?.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
    }
    return true;
  } catch (e) {
    log.warn('[receipts] removal failed', e);
    return false;
  }
}

const LIST_PAGE = 1000;

/**
 * Remove every receipt in a person's folder. Used before an account is
 * deleted: Storage files cannot be removed from SQL, so the database's own
 * account deletion would otherwise leave the photos behind. Resolves false
 * when anything could not be listed or removed.
 */
export async function removeAllReceipts(userId: string): Promise<boolean> {
  try {
    // Bounded: a folder that keeps listing files after they were removed is
    // reported as a failure rather than looped on.
    for (let page = 0; page < 50; page++) {
      const res = await fetchWithTimeout(`${storageBase()}/object/list/${RECEIPTS_BUCKET}`, {
        method: 'POST',
        headers: await storageHeaders('application/json'),
        body: JSON.stringify({ prefix: userId, limit: LIST_PAGE, offset: 0 }),
      });
      // A bucket that was never created has nothing in it.
      if (res.status === 400 || res.status === 404) return true;
      if (!res.ok) return false;
      const files = (await res.json()) as { name?: string }[];
      const paths = files
        .map((f) => f.name)
        .filter((n): n is string => typeof n === 'string' && n !== '' && n !== '.emptyFolderPlaceholder')
        .map((n) => `${userId}/${n}`);
      if (paths.length === 0) return true;
      if (!(await removeReceipts(paths))) return false;
      if (files.length < LIST_PAGE) return true;
    }
    return false;
  } catch (e) {
    log.warn('[receipts] could not clear the receipts folder', e);
    return false;
  }
}
