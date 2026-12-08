// app/lib/vendors/chainNames.ts
//
// One name for a chain the bank spells several ways.
//
// The name the app shows is the merchant's identity: learned rules key off
// it, so each spelling is a separate merchant to teach. Real Canadian
// Superstore arrives as "REAL CANADIAN SUPERSTORE SHAWNESSY", "REAL CDN
// SUPERSTORE 1580" and "RCSS #1580 CALGARY AB", depending on the card. All of
// them are the same shop, and the household wants it called by its name.
//
// Only spellings listed here are rewritten, and only when they START the name,
// as whole words. Whatever follows is the branch and is dropped — unless it
// names a department ("Gas Bar", "Pharmacy"), which is different spending
// under the same name and is kept so the two never merge.
//
// The list is short on purpose. A wrong entry renames another business and
// hands it this chain's rules. Add a chain only when every spelling below
// can mean nothing else.

import { hasDepartmentWord, nameWords } from './departmentWords';

interface ChainSpellings {
  name: string;
  spellings: string[][];
  /**
   * Optional: the first word must also look like this, as the bank wrote it.
   * For a name whose letters alone are not enough: "A&W" compares as "aw",
   * and so would an unrelated "AW Auto". The ampersand is what makes it A&W.
   */
  firstToken?: RegExp;
}

const CHAINS: readonly ChainSpellings[] = [
  {
    name: 'Real Canadian Superstore',
    spellings: [
      ['real', 'canadian', 'superstore'],
      ['real', 'canadian', 'super', 'store'],
      ['real', 'cdn', 'superstore'],
      ['real', 'cdn', 'super', 'store'],
      // "SUPER STORE 1580" reaches here as "Super": the store number is cut
      // away together with the word "store" in front of it.
      ['real', 'canadian', 'super'],
      ['real', 'cdn', 'super'],
      ['rcss'],
    ],
  },
  {
    // Every location arrives under its own name ("A&W NORTH HILL",
    // "A&W RESTAURANT CROWFOOT"), so each one was a separate merchant with its
    // own rule, and a new location always went to Review. One name means one
    // rule for all of them.
    name: 'A&W',
    spellings: [['aw']],
    firstToken: /^a&w$/i,
  },
];

/**
 * The chain's own name for a display name that starts with one of its
 * spellings, or the display name unchanged.
 */
export function canonicalChainName(display: string): string {
  const tokens = (display || '').trim().split(/\s+/).filter(Boolean);
  // Each display token with its comparable form; tokens that are only
  // punctuation compare as nothing and are skipped.
  const words = tokens.map((token) => nameWords(token).join(''));

  for (const chain of CHAINS) {
    if (chain.firstToken) {
      const first = tokens.find((_, i) => words[i]);
      if (!first || !chain.firstToken.test(first)) continue;
    }
    for (const spelling of chain.spellings) {
      let at = 0;
      let matched = 0;
      while (at < tokens.length && matched < spelling.length) {
        if (!words[at]) { at++; continue; }
        if (words[at] !== spelling[matched]) break;
        at++;
        matched++;
      }
      if (matched !== spelling.length) continue;

      const rest = tokens.slice(at);
      if (hasDepartmentWord(rest.flatMap((token) => nameWords(token)))) {
        return `${chain.name} ${rest.join(' ')}`;
      }
      return chain.name;
    }
  }
  return display;
}
