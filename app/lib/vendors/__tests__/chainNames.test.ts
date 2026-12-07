import { describe, expect, it } from 'vitest';
import { canonicalChainName } from '../chainNames';

describe('canonicalChainName', () => {
  it.each([
    ['Real Cdn Superstore', 'Real Canadian Superstore'],
    ['Rcss Calgary Ab', 'Real Canadian Superstore'],
    ['Real Canadian Superstore Sage Hill', 'Real Canadian Superstore'],
    ['Real Canadian Superstore', 'Real Canadian Superstore'],
  ])('%s becomes %s', (display, expected) => {
    expect(canonicalChainName(display)).toBe(expected);
  });

  it('keeps a department after the name', () => {
    expect(canonicalChainName('Rcss Gas Bar')).toBe('Real Canadian Superstore Gas Bar');
    expect(canonicalChainName('Real Cdn Superstore Pharmacy')).toBe('Real Canadian Superstore Pharmacy');
  });

  it('matches whole words at the start only', () => {
    expect(canonicalChainName('Rcssi Imports')).toBe('Rcssi Imports');
    expect(canonicalChainName('Atlantic Superstore')).toBe('Atlantic Superstore');
    expect(canonicalChainName('Real Supermarket')).toBe('Real Supermarket');
  });
});
