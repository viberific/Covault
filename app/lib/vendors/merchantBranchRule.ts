// app/lib/vendors/merchantBranchRule.ts
//
// A branch of a merchant the household has already settled.
//
// A learned rule matches on the slug the bank sends, and a store announces each
// location under its own name: "Real Canadian Superstore", then "Real Canadian
// Superstore Shawnessy". The second visit had no rule, so it arrived in Review
// with a guess and asked again, however many times the first one had been
// filed. Grocery and big-box chains are kept off the chain list
// (chainVendorKeys.ts) on purpose, so that answer does not cover them.
//
// This is the narrower answer for every merchant: when the incoming name is a
// known merchant's name with more words after it, and the household's rules for
// that merchant already agree with each other across at least two branches,
// the new branch is the same merchant and goes where the others go. The
// evidence it asks for is the point. One branch is not proof the merchant is
// filed one way everywhere; two that agree are. A merchant with two real
// answers (Costco's warehouse and its gas bar) never gets here — it is a
// conflict, and conflicts go to Review.
//
// What is refused, and why:
//   - Extra words naming a department ("Costco Gas Bar"). That is a different
//     kind of spending under the same name, which is the one case where the
//     name being right does not make the category right.
//   - A short one-word name ("Pho"), which is a kind of business rather than
//     one business, and would otherwise claim "Pho Hoa".
//   - Only the longest known name is considered. If "Costco Gas" exists and
//     disagrees, "Costco" does not get to answer for "Costco Gas Bar".

import { AUTO_ACCEPT_MIN_CONFIDENCE } from './vendorMatchConfidence';
import { hasDepartmentWord, nameWords } from './departmentWords';

export interface BranchRuleFields {
  proper_name?: string | null;
  match_key?: string | null;
  category_id?: string | null;
}

/**
 * The score a branch match carries. It clears the auto-accept threshold, and
 * only just: it is the user's own answer, given at least twice, applied to a
 * name it explains up to the branch.
 */
export const BRANCH_RULE_CONFIDENCE = AUTO_ACCEPT_MIN_CONFIDENCE;

/** How many separately-matched branches have to agree first. */
const MIN_AGREEING_BRANCHES = 2;

/** A one-word merchant name shorter than this is a kind of shop, not a shop. */
const MIN_SINGLE_WORD_LENGTH = 5;

function startsWithWords(longer: string[], shorter: string[]): boolean {
  if (shorter.length === 0 || shorter.length >= longer.length) return false;
  return shorter.every((word, i) => longer[i] === word);
}

/**
 * The rule to apply to a branch of a merchant whose rules agree, or null.
 *
 * `vendor` is the display name the capture arrived with. `rules` are the
 * signed-in person's own rules — never a partner's or the community's, which
 * only ever suggest.
 */
export function findMerchantBranchRule<T extends BranchRuleFields>(
  vendor: string,
  rules: readonly T[],
): { rule: T; category: string } | null {
  const incoming = nameWords(vendor);
  if (incoming.length < 2) return null;

  // Group by display name, keeping the longest name the incoming one starts with.
  let best: { words: string[]; key: string } | null = null;
  for (const rule of rules || []) {
    const words = nameWords(rule.proper_name);
    if (!startsWithWords(incoming, words)) continue;
    if (words.length === 1 && words[0].length < MIN_SINGLE_WORD_LENGTH) continue;
    if (!best || words.length > best.words.length) {
      best = { words, key: words.join(' ') };
    }
  }
  if (!best) return null;
  const merchantKey = best.key;

  const extra = incoming.slice(best.words.length);
  if (hasDepartmentWord(extra)) return null;

  const merchantRules = (rules || []).filter(
    (rule) => nameWords(rule.proper_name).join(' ') === merchantKey,
  );
  const realRules = merchantRules.filter((rule) => {
    const category = String(rule.category_id || '').trim().toLowerCase();
    return category && category !== 'other';
  });
  const categories = new Set(
    realRules.map((rule) => String(rule.category_id).trim().toLowerCase()),
  );
  if (categories.size !== 1) return null;

  if (countAgreeingBranches(realRules, [...categories][0]) < MIN_AGREEING_BRANCHES) return null;

  const rule = realRules[0];
  return { rule, category: String(rule.category_id).trim() };
}

/**
 * How many separately matched branches name `category`. A branch is one
 * `match_key`; two rules on one key are one branch said twice.
 */
export function countAgreeingBranches<T extends BranchRuleFields>(
  rules: readonly T[],
  category: string,
): number {
  const wanted = category.trim().toLowerCase();
  const branches = new Set<string>();
  for (const rule of rules || []) {
    if (String(rule.category_id || '').trim().toLowerCase() !== wanted) continue;
    const key = String(rule.match_key || '').toLowerCase();
    if (key) branches.add(key);
  }
  return branches.size;
}

/**
 * Whether the household's own rules for one merchant agree on `category`
 * across enough branches to file without asking. The same bar a new branch
 * has to clear in findMerchantBranchRule.
 */
export function branchesAgreeOn<T extends BranchRuleFields>(
  rules: readonly T[],
  category: string,
): boolean {
  return countAgreeingBranches(rules, category) >= MIN_AGREEING_BRANCHES;
}
