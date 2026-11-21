/** Trim, collapse whitespace and unify quote style so equivalent selectors compare equal. */
export const normalizeSelector = (selector: string): string => selector.trim().replace(/\s+/g, ' ').replace(/"/g, "'");

export const isVerifiedSelector = (verified: ReadonlySet<string>, selector: string): boolean =>
  verified.has(selector) || verified.has(normalizeSelector(selector));
