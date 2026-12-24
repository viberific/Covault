// app/lib/api/transactionMappers.ts
import { log } from '../observability/log';
import { useCallback } from 'react';
import type { Transaction } from '../../types';
import { Recurrence } from '../../types';
import { toLocalIsoDay } from '../time/dateUtils';
import { SYSTEM_CATEGORIES } from '../../constants';

// Valid recurrence values. These must match the labels of the Postgres enum
// public."Recurrence" exactly — a value it does not know is rejected outright.
const VALID_RECURRENCES = new Set([
  Recurrence.ONE_TIME,
  Recurrence.BIWEEKLY,
  Recurrence.MONTHLY,
  Recurrence.YEARLY,
]);

const normalizeBudgetName = (value: string) => value.trim().toLowerCase();

const toIsoDay = (value: unknown): string => {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return value.slice(0, 10);
  }

  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) return '';
  return toLocalIsoDay(parsed);
};

export const shouldSolidifyProjectedTransaction = (
  isProjected: boolean,
  transactionDate: unknown,
  now: Date = new Date(),
) => {
  if (!isProjected) return false;
  const txIsoDay = toIsoDay(transactionDate);
  if (!txIsoDay) return false;
  return txIsoDay <= toLocalIsoDay(now);
};

const systemCategoryIdByName = new Map(
  SYSTEM_CATEGORIES.map(category => [normalizeBudgetName(category.name), category.id]),
);

export const resolveBudgetNameForInsert = (
  budgetId: string | null,
  budgets: { id: string; name: string }[] = [],
): string => {
  if (!budgetId) {
    throw new Error(`Transaction must have a valid budget_id (category_id). Got: ${budgetId}`);
  }

  const directIdMatch = budgets.find(b => b.id === budgetId);
  if (directIdMatch?.name) return directIdMatch.name;

  const normalizedInput = normalizeBudgetName(budgetId);
  const nameMatch = budgets.find(b => normalizeBudgetName(b.name) === normalizedInput);
  if (nameMatch?.name) return nameMatch.name;

  if (budgetId.startsWith('budget:')) {
    const fromPrefixedId = budgetId.slice('budget:'.length).replace(/-/g, ' ');
    const prefixedMatch = budgets.find(
      b => normalizeBudgetName(b.name) === normalizeBudgetName(fromPrefixedId),
    );
    if (prefixedMatch?.name) return prefixedMatch.name;
  }

  throw new Error(
    `Cannot map budget_id "${budgetId}" to a valid budget name for transactions.budget`,
  );
};

const systemCategoryNameById = new Map(
  SYSTEM_CATEGORIES.map(category => [String(category.id), normalizeBudgetName(category.name)]),
);

/**
 * Whether two budget ids are the same budget.
 *
 * One budget goes by two ids: a row mapped from the database carries the
 * starter category's own id, while the loaded budgets list and the edit form
 * say `budget:<name>`. Comparing the ids themselves read every edit of a
 * purchase, the amount alone included, as a change of category.
 */
export const isSameBudget = (
  a: string | null | undefined,
  b: string | null | undefined,
  budgets: { id: string; name: string }[] = [],
): boolean => {
  const nameOf = (id: string | null | undefined): string => {
    if (!id) return '';
    const listed = budgets.find(budget => budget.id === id)?.name;
    if (listed) return normalizeBudgetName(listed);
    return systemCategoryNameById.get(id)
      ?? normalizeBudgetName(id.replace(/^budget:/, '').replace(/-/g, ' '));
  };
  return nameOf(a) === nameOf(b);
};

export const resolveBudgetIdFromRow = (row: any): string | null => {
  const budgetRaw = row.Budget || row.budget;
  if (budgetRaw) {
    const budgetName = String(budgetRaw);
    const normalizedName = normalizeBudgetName(budgetName);
    const systemId = systemCategoryIdByName.get(normalizedName);
    if (systemId) return systemId;

    return `budget:${normalizedName.replace(/\s+/g, '-')}`;
  }

  return null;
};

// Build the object Supabase expects — only columns that exist in the table
export const toSupabaseTransaction = (
  tx: Transaction,
  budgets: { id: string; name: string }[] = [],
) => {
  // Extract the YYYY-MM-DD portion directly from the date string to avoid
  // timezone-related date shifts that occur when round-tripping through the
  // Date constructor (e.g. "2025-03-01T00:00:00Z" parsed in UTC-8 becomes
  // Feb 28 locally).
  const dateStr = tx.date.slice(0, 10);

  // A part of a split purchase is a view of half a row. Saved as a row, it
  // would replace the whole purchase with one share of it — so it is refused
  // here, where every write passes. Join it first (splitPurchase.ts).
  if (tx.splitOf) {
    throw new Error('A part of a split purchase cannot be saved on its own');
  }

  // Validate required fields
  if (!tx.budget_id) {
    throw new Error(`Transaction must have a valid budget_id (category_id). Got: ${tx.budget_id}`);
  }

  // Validate and set recurrence value
  let recurrence: string = Recurrence.ONE_TIME;
  if (tx.recurrence) {
    if (VALID_RECURRENCES.has(tx.recurrence as Recurrence)) {
      recurrence = tx.recurrence;
    } else {
      log.warn(`Invalid recurrence value "${tx.recurrence}", defaulting to "${Recurrence.ONE_TIME}"`);
    }
  }

  const budgetName = resolveBudgetNameForInsert(tx.budget_id, budgets);

  const row: Record<string, any> = {
    id: tx.id,
    user_id: tx.user_id,
    vendor: tx.vendor,
    amount: Number(tx.amount),
    date: dateStr,
    is_projected: tx.is_projected ?? false,
    // Current schema columns (public.transactions)
    // type enum only has 'Manual' and 'Automatic' — map AI/Automatic labels to 'Automatic'
    budget: budgetName,
    type: tx.label === 'Automatic' ? 'Automatic' : 'Manual',
    recur: recurrence,
  };

  // Persist the source column when the caller set it. The DB has a default
  // of 'manual' so missing here is fine for legacy callers, but the new
  // flows (executor, AI pipeline, import) always set it explicitly.
  if (tx.source) {
    row.source = tx.source;
  }

  // Persist AI confidence when present. Included conditionally so callers
  // (and the DB) that predate the `confidence` column are unaffected.
  if (tx.confidence != null) {
    row.confidence = tx.confidence;
  }

  // The split columns are written only when the caller says something about
  // them. Most rows never mention a split, and naming a column the database
  // does not have yet fails the whole write — so an ordinary edit on a vault
  // that has not run the split migration keeps working. Null clears a split.
  if (tx.split !== undefined) {
    row.split_budget = tx.split ? resolveBudgetNameForInsert(tx.split.budget_id, budgets) : null;
    row.split_amount = tx.split ? Number(tx.split.amount) : null;
  }

  // The receipt, on the same terms as the split: only when the caller says
  // something about it, so an ordinary edit never names a column a database
  // without the receipts migration would refuse. Null takes a receipt off.
  if (tx.receipt_path !== undefined) {
    row.receipt_path = tx.receipt_path;
  }

  return row;
};

export const useToSupabaseTransaction = (budgets: { id: string; name: string }[] = []) =>
  useCallback((tx: Transaction) => toSupabaseTransaction(tx, budgets), [budgets]);

// Convert Supabase transaction to app format
export const useFromSupabaseTransaction = () =>
  useCallback((row: any): Transaction => {
    // Validate recurrence value from database (supports recur or recurrence)
    let recurrence: Recurrence = Recurrence.ONE_TIME;
    const recurrenceRaw = row.recur || row.recurrence;
    if (recurrenceRaw) {
      if (VALID_RECURRENCES.has(recurrenceRaw as Recurrence)) {
        recurrence = recurrenceRaw as Recurrence;
      } else {
        log.warn(`Invalid recurrence value "${recurrenceRaw}" from database, using "${Recurrence.ONE_TIME}"`);
      }
    }

    const shouldSolidify = shouldSolidifyProjectedTransaction(row.is_projected, row.date);

    return {
      id: row.id,
      user_id: row.user_id,
      vendor: row.vendor,
      amount: parseFloat(row.amount),
      // Keep date as a YYYY-MM-DD string (with a noon-UTC timestamp appended so
      // that slicing to 10 chars always yields the correct calendar date regardless
      // of the user's timezone).
      date: typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
        ? row.date + 'T12:00:00.000Z'
        : new Date(row.date).toISOString(),
      budget_id: resolveBudgetIdFromRow(row),
      // Present only for a split purchase; see splitPurchase.ts. Left
      // undefined otherwise, so that an edit which never touched the split
      // does not write the columns (see toSupabaseTransaction).
      ...(row.split_budget && row.split_amount != null
        ? {
            split: {
              budget_id: resolveBudgetIdFromRow({ budget: row.split_budget }) as string,
              amount: parseFloat(row.split_amount),
            },
          }
        : {}),
      recurrence: recurrence,
      // Map DB type enum ('Automatic'|'Manual') to app-level label.
      label: row.type === 'Automatic' ? 'Automatic' : 'Manual',
      is_projected: shouldSolidify ? false : row.is_projected,
      is_income: row.is_income === true,
      caught_cleared: row.caught_cleared === true,
      // Filed on arrival by the auto-file setting rather than by the user.
      // False for legacy rows and pre-migration DBs, which is the honest
      // answer — the distinction was not recorded before the column existed.
      auto_filed: row.auto_filed === true,
      // Refunded flag: set by the notification pipeline when a refund
      // notification matches an existing expense. Legacy rows (from
      // before the migration) will be undefined here; the
      // matchRefundsToExpenses legacy fallback in BudgetSection still
      // handles those via the old negative-amount pattern.
      refunded: row.refunded === true,
      // Raw notification text (set by the notification pipeline at insert
      // time). Powers the "<>" page reviewer's "View original" expander.
      // Null for legacy rows and rows created manually via the form.
      raw_notification: row.raw_notification ?? null,
      // Only present when the row has a receipt, so an edit that never
      // touched it leaves the column alone (see toSupabaseTransaction).
      ...(typeof row.receipt_path === 'string' && row.receipt_path !== ''
        ? { receipt_path: row.receipt_path }
        : {}),
      userName: row.user_name || '',
      created_at: row.created_at,
      // Read the source column if the migration has been applied. Falls
      // back to undefined for legacy rows (pre-migration).
      source: (row.source === 'executor' || row.source === 'notification'
                || row.source === 'manual' || row.source === 'import')
                ? row.source
                : undefined,
      // AI confidence (0..1). Absent for legacy rows / pre-migration DBs
      // (the column may not exist) and for manual entries → null.
      confidence: row.confidence == null || row.confidence === ''
                ? null
                : Number(row.confidence),
    };
  }, []);
