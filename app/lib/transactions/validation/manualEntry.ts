// Zod Mini: the same validator without the parts nothing here uses, which were
// a tenth of the script the phone reads at every launch.
import * as z from 'zod/mini';
import { Recurrence } from '../../../types';
import { cleanVendorInput } from '../../vendors/formatVendorName';
import { isManualAmountOverLimit, parseManualAmount } from '../../money/manualAmount';

export const MANUAL_AMOUNT_ERROR = 'Enter an amount greater than zero, with up to two decimal places.';
export const MANUAL_AMOUNT_LIMIT_ERROR = 'Enter an amount of $9,999,999,999.99 or less.';
export const MANUAL_AMOUNT_TYPING_ERROR = 'Enter numbers only, with up to two decimal places.';
export const MANUAL_AMOUNT_PASTE_ERROR = 'Paste an amount only, with up to two decimal places.';

/** Incomplete editing states are allowed, but formatting must not hide errors. */
export const manualAmountDraftSchema = z.string().check(
  z.regex(/^\d*(?:\.\d{0,2})?$/, { error: MANUAL_AMOUNT_TYPING_ERROR }),
  z.refine(value => !isManualAmountOverLimit(value), { error: MANUAL_AMOUNT_LIMIT_ERROR }),
);

export const manualAmountSchema = z.pipe(
  z.pipe(
    z.string({ error: MANUAL_AMOUNT_ERROR })
      .check(z.refine(value => !isManualAmountOverLimit(value), { error: MANUAL_AMOUNT_LIMIT_ERROR })),
    z.transform(parseManualAmount),
  ),
  z.number({ error: MANUAL_AMOUNT_ERROR }),
);

/** The completed manual-entry draft, before it becomes a transaction. */
export const manualEntrySchema = z.object({
  amount: manualAmountSchema,
  vendor: z.pipe(
    z.pipe(z.string({ error: 'Name the vendor.' }), z.transform(cleanVendorInput)),
    z.string().check(z.minLength(1, { error: 'Name the vendor.' })),
  ),
  budgetId: z.string({ error: 'Choose a target vault.' })
    .check(z.minLength(1, { error: 'Choose a target vault.' })),
  date: z.iso.date({ error: 'Choose a valid date.' }),
  recurrence: z.enum(Recurrence, { error: 'Choose a recurrence.' }),
  isRefund: z.boolean({ error: 'Choose Expense or Refund.' }),
});

export type ManualEntryDraft = z.input<typeof manualEntrySchema>;
export type ManualEntry = z.output<typeof manualEntrySchema>;

/** Validate the choice against the vaults this form actually offers. */
export function createManualEntrySchema(selectableBudgetIds: readonly string[]) {
  const selectableIds = new Set(selectableBudgetIds);
  return z.extend(manualEntrySchema, {
    budgetId: manualEntrySchema.shape.budgetId.check(
      z.refine(id => selectableIds.has(id), { error: 'Choose a target vault.' }),
    ),
  });
}
