/**
 * "Keep it" for the Needs attention list on the rules page.
 *
 * That list offers to tidy rules that no longer change anything (see
 * ruleCleanup.ts), and until now the only way to make an item go away was to
 * do what it suggested. Someone who wants the rows left as they are had a
 * notice sitting at the top of their rules for good, with no way to say "I've
 * seen this". Brian, Dec 2026: "I don't seem to be able to tell it to prefer
 * this rule, or dismiss this notification".
 *
 * A kept item is remembered by the ids of the rule rows it is about, not by the
 * merchant's name. If those rows change (one is removed, or a new stray rule
 * for the same shop is taught later) the set of ids no longer matches and the
 * item is shown again, because it is then about something new.
 *
 * Kept on this phone only. Nothing about how purchases are filed depends on
 * it, so there is nothing to sync.
 */

const STORAGE_KEY = 'covault_rule_attention_kept';

/** One remembered item: the sorted ids of the rows it was about. */
export function attentionItemKey(ruleIds: readonly string[]): string {
  return [...ruleIds].sort().join(',');
}

function canUseStorage(): boolean {
  return typeof localStorage !== 'undefined';
}

export function readKeptAttentionItems(): Set<string> {
  if (!canUseStorage()) return new Set();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Remember an item as kept, and return the new set. */
export function keepAttentionItem(ruleIds: readonly string[]): Set<string> {
  const kept = readKeptAttentionItems();
  kept.add(attentionItemKey(ruleIds));
  if (canUseStorage()) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...kept]));
    } catch {
      // Storage full or unavailable: the item is hidden for this visit only.
    }
  }
  return kept;
}

export function isAttentionItemKept(kept: ReadonlySet<string>, ruleIds: readonly string[]): boolean {
  return kept.has(attentionItemKey(ruleIds));
}
