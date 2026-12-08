import { describe, it, expect } from 'vitest';
import { cleanVendorInput, formatVendorName } from '../../../app/lib/vendors/formatVendorName';

/**
 * A manual rename must survive exactly as typed. formatVendorName lowercases
 * everything after the first letter, so "A&W" became "A&w" — a rename that only
 * changed capitalization saved the value already stored and looked like the
 * update silently failed.
 */
describe('cleanVendorInput', () => {
  it.each(['A&W', 'IKEA', 'H&M', 'LCBO', "McDonald's", 'PayPal', 'iTunes', '7-ELEVEN'])(
    'preserves deliberate capitalization in %s',
    (name) => {
      expect(cleanVendorInput(name)).toBe(name);
    },
  );

  it('is what formatVendorName would have destroyed', () => {
    expect(formatVendorName('IKEA')).toBe('Ikea');
    expect(cleanVendorInput('IKEA')).toBe('IKEA');
  });

  it('still trims and collapses whitespace', () => {
    expect(cleanVendorInput('  Tim   Hortons  ')).toBe('Tim Hortons');
  });

  it('handles empty input', () => {
    expect(cleanVendorInput('')).toBe('');
    expect(cleanVendorInput(' '.repeat(3))).toBe('');
  });

  it('detects a capitalization-only rename as a change', () => {
    // The comparison that decides whether to write a vendor override.
    expect(cleanVendorInput('IKEA') !== cleanVendorInput('Ikea')).toBe(true);
    expect(formatVendorName('IKEA') !== formatVendorName('Ikea')).toBe(false);
  });
});

describe('formatVendorName on a bank’s capitals', () => {
  it.each([['A&W NORTH HILL', 'A&W North Hill'], ['H&M', 'H&M'], ['AT&T', 'AT&T'], ['SMITH&SONS', 'Smith&sons']])(
    'reads %s as %s',
    (raw, expected) => {
      expect(formatVendorName(raw)).toBe(expected);
    },
  );
});
