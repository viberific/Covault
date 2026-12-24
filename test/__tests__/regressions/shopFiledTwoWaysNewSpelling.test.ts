/**
 * A shop filed two ways is asked about, however the bank spells it.
 *
 * Costco taught as Groceries and its gas bar as Transport went to Review when
 * the spelling matched a rule. A spelling no rule was keyed on was looked up
 * by name instead, and there the newest rule won: a $184.22 grocery run was
 * filed as Transport without a word.
 */
import { describe, expect, it } from 'vitest';
import { assignCaptureCategory, type VendorRuleRow } from '../../../app/lib/capture/notificationCategoryAssignment';
import { shouldAutoAccept } from '../../../app/lib/vendors/vendorMatchConfidence';

const categories = ['Groceries', 'Transport', 'Leisure', 'Personal', 'Travel', 'Other']
  .map((name) => ({ id: `budget:${name.toLowerCase()}`, name }));
const rule = (proper_name: string, match_key: string, category_id: string): VendorRuleRow =>
  ({ proper_name, match_key, category_id, match_type: 'exact' });

const assign = (vendor: string, rules: VendorRuleRow[], over: {
  rawNotification?: string;
  memory?: Record<string, { vendor_key: string; vendor_display: string; budget: string; updated_at: string }>;
} = {}) => assignCaptureCategory({
  userId: 'me',
  vendor,
  vendorAliases: [],
  parsed: { vendorKey: vendor.toLowerCase().replace(/[^a-z0-9]/g, ''), vendorDisplay: vendor },
  availableCategories: categories,
  rawNotification: over.rawNotification,
}, {
  vendorRules: Promise.resolve({ data: rules }),
  readTransactionFrequencies: async () => ({ data: [] }),
  readProperNameRule: async (_user, name) => ({
    data: rules.filter((row) => row.proper_name?.toLowerCase() === name.toLowerCase()).slice(0, 1),
  }),
  fetchPartnerRules: async () => [],
  lookupCommunityRule: () => null,
  getVendorMap: () => over.memory ?? {},
});

const filesItself = (result: Awaited<ReturnType<typeof assign>>) =>
  shouldAutoAccept({ enabled: true, confidence: result.overrideMatchConfidence, hasCategory: !!result.categoryId });

describe('a new spelling of a known shop', () => {
  it('is asked about when the shop is filed two ways', async () => {
    const result = await assign('COSTCO', [
      rule('Costco', 'costcogasw538', 'Transport'),
      rule('Costco', 'costcowholesale', 'Groceries'),
    ]);
    expect(result.overrideRuleConflict).toBe(true);
    expect(filesItself(result)).toBe(false);
  });

  it('is not filed as Other when every other branch agrees', async () => {
    const result = await assign('SAFEWAY', [
      rule('Safeway', 'safewayold', 'Other'),
      rule('Safeway', 'safewaynorth', 'Groceries'),
    ]);
    expect(result.categoryName).toBe('Groceries');
    expect(filesItself(result)).toBe(false);
  });

  it('still files itself when the shop goes one way', async () => {
    const result = await assign('SAFEWAY', [rule('Safeway', 'safewaynorth', 'Groceries')]);
    expect(result.categoryName).toBe('Groceries');
    expect(filesItself(result)).toBe(true);
  });
});

describe('a shop nobody has taught', () => {
  it.each([
    ['Abc Hardware', 'You spent $12.00 at ABC HARDWARE with your TD First Class Travel Visa Infinite card', 'Other'],
    ['Corner Store', 'You spent $3.00 at CORNER STORE with your Beauty Rewards card', 'Other'],
    ['La Carnita', 'You spent $40.00 at TST* LA CARNITA', 'Leisure'],
    ['Thai Restaurant', 'You spent $12.00 at THAI RESTAURANT with your Costco Mastercard', 'Leisure'],
  ])('%s is judged by its own name', async (vendor, rawNotification, category) => {
    expect((await assign(vendor, [], { rawNotification })).categoryName).toBe(category);
  });

  it('takes a remembered name without taking a remembered Other', async () => {
    const result = await assign('Kinton Ramen', [], {
      memory: { kintonramen: { vendor_key: 'kintonramen', vendor_display: 'Kinton', budget: 'Other', updated_at: '' } },
    });
    expect([result.displayVendor, result.categoryName]).toEqual(['Kinton', 'Leisure']);
  });
});
