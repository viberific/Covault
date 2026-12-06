import { describe, expect, it } from 'vitest';
import { BRANCH_RULE_CONFIDENCE, findMerchantBranchRule } from '../merchantBranchRule';

const superstore = (matchKey: string, category = 'Groceries') => ({
  proper_name: 'Real Canadian Superstore',
  match_key: matchKey,
  category_id: category,
});

const TWO_AGREEING = [superstore('realcanadiansuperstore'), superstore('realcdnsuperstore')];

describe('a new branch of a merchant the household has settled', () => {
  it('goes where the agreeing branches go', () => {
    expect(findMerchantBranchRule('Real Canadian Superstore Shawnessy', TWO_AGREEING)).toEqual({
      rule: TWO_AGREEING[0],
      category: 'Groceries',
    });
  });

  it('carries a score that clears the auto-file threshold', () => {
    expect(BRANCH_RULE_CONFIDENCE).toBe(0.9);
  });

  it('reads apostrophes and capitals as the same name', () => {
    const wendys = [
      { proper_name: "Wendy's", match_key: 'wendyscrowfoot', category_id: 'Leisure' },
      { proper_name: "Wendy's", match_key: 'wendysolympic', category_id: 'Leisure' },
    ];
    expect(findMerchantBranchRule('WENDYS COCHRANE', wendys)?.category).toBe('Leisure');
  });

  it('ignores an Other rule on one branch when the rest agree', () => {
    const rules = [...TWO_AGREEING, superstore('superstorecrowfoot', 'Other')];
    expect(findMerchantBranchRule('Real Canadian Superstore Sage Hill', rules)?.category).toBe('Groceries');
  });
});

describe('what it refuses', () => {
  it('a merchant taught at only one branch', () => {
    expect(findMerchantBranchRule('Real Canadian Superstore Shawnessy', [TWO_AGREEING[0]])).toBeNull();
  });

  it('a merchant whose branches disagree', () => {
    const rules = [superstore('realcanadiansuperstore'), superstore('realcdnsuperstore', 'Household')];
    expect(findMerchantBranchRule('Real Canadian Superstore Shawnessy', rules)).toBeNull();
  });

  it('a department of the merchant, such as its gas bar', () => {
    expect(findMerchantBranchRule('Real Canadian Superstore Gas Bar', TWO_AGREEING)).toBeNull();
  });

  it('a short one-word name, which is a kind of shop rather than one shop', () => {
    const pho = [
      { proper_name: 'Pho', match_key: 'pho1', category_id: 'Leisure' },
      { proper_name: 'Pho', match_key: 'pho2', category_id: 'Leisure' },
    ];
    expect(findMerchantBranchRule('Pho Hoa', pho)).toBeNull();
  });

  it('a shorter name answering for a longer one that disagrees', () => {
    const rules = [
      { proper_name: 'Costco', match_key: 'costcowholesale', category_id: 'Groceries' },
      { proper_name: 'Costco', match_key: 'costcow538', category_id: 'Groceries' },
      { proper_name: 'Costco Gas', match_key: 'costcogasw538', category_id: 'Transport' },
      { proper_name: 'Costco Gas', match_key: 'costcogas', category_id: 'Groceries' },
    ];
    expect(findMerchantBranchRule('Costco Gas Crowfoot', rules)).toBeNull();
  });

  it('a name that is merely similar, not the same name with more after it', () => {
    expect(findMerchantBranchRule('Real Canadian Wholesale Club', TWO_AGREEING)).toBeNull();
    expect(findMerchantBranchRule('Superstore Crowfoot', TWO_AGREEING)).toBeNull();
  });

  it('the exact name, which the ordinary rule lookup already answers', () => {
    expect(findMerchantBranchRule('Real Canadian Superstore', TWO_AGREEING)).toBeNull();
  });
});
