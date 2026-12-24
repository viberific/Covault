import { readFileSync } from 'node:fs';
import { refundScope } from '../app/lib/capture/deviceTransactionParser';

/**
 * A model of `parserRefusesForWidget` in native/android/NotificationListener.java,
 * built from the listener's own lists and pattern strings, so a test can ask
 * what the phone would do with an alert without running Java.
 */

export const LISTENER_JAVA = readFileSync(
  new URL('../native/android/NotificationListener.java', import.meta.url),
  'utf-8',
);

function block(name: string): string {
  const begin = LISTENER_JAVA.indexOf(`// ${name}_BEGIN`);
  const end = LISTENER_JAVA.indexOf(`// ${name}_END`);
  if (begin === -1 || end < begin) throw new Error(`${name} markers missing from the listener`);
  return LISTENER_JAVA.slice(begin, end);
}

/** Every Java string literal in a marked block, unescaped. */
export function javaStrings(name: string): string[] {
  return [...block(name).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
}

/** One named `String NAME = "...";` constant in a marked block, unescaped. */
export function javaPattern(blockName: string, constant: string): string {
  const match = new RegExp(`String ${constant} = "((?:[^"\\\\]|\\\\.)*)";`).exec(block(blockName));
  if (!match) throw new Error(`${constant} missing from ${blockName}`);
  return JSON.parse(`"${match[1]}"`) as string;
}

const any = (text: string, list: string[]) => list.some((p) => text.includes(p));

/** True when the phone withholds the widget delta for this alert. */
export function listenerWithholdsWidgetDelta(raw: string): boolean {
  const lower = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  const p = (name: string, flags = '') => new RegExp(javaPattern('PARSER_ONLY_PATTERNS', name), flags);
  if (any(refundScope(lower), javaStrings('REFUND_PHRASES'))) return true;
  if (any(lower, javaStrings('FUTURE_CHARGE_PHRASES')) && !p('MONEY_ALREADY_MOVED').test(lower)) return true;
  if (p('ACCOUNT_TO_ACCOUNT', 'i').test(lower)) return true;
  if (p('TRANSFER_TO_OWN_ACCOUNT').test(lower)) return true;
  if (new RegExp(javaPattern('OWN_ACCOUNT_PAYEE', 'OWN_ACCOUNT_PAYEE')).test(lower)) return true;
  if (p('INCOMING_E_TRANSFER').test(lower)) return true;
  const hasGo = any(lower, javaStrings('GO_PHRASES')) || any(lower, javaStrings('WEAK_GO_PHRASES'));
  return !hasGo && !/[$£€]\s?\d|\d\s?[$€]/.test(raw);
}
