// app/lib/vendors/departmentWords.ts
//
// Words that turn a merchant's name into one of its departments. Spending at a
// grocery chain's gas bar is not spending at the grocery store, so anything
// that treats two names as one merchant has to stop at these.

export const DEPARTMENT_WORDS: ReadonlySet<string> = new Set([
  'gas', 'fuel', 'petro', 'station', 'carwash', 'wash',
  'pharmacy', 'pharmacie', 'rx',
  'liquor', 'liquors', 'wine', 'wines', 'beer', 'spirits',
  'optical', 'tire', 'tires', 'auto',
  'cafe', 'bakery', 'deli', 'bar',
]);

/** Lower-case words, apostrophes dropped so "Wendy's" and "WENDYS" agree. */
export function nameWords(name: string | null | undefined): string[] {
  return String(name || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function hasDepartmentWord(words: readonly string[]): boolean {
  return words.some((word) => DEPARTMENT_WORDS.has(word));
}
