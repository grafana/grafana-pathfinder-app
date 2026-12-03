/** Trim, collapse whitespace and unify quote style so equivalent selectors compare equal. */
export const normalizeSelector = (selector: string): string => selector.trim().replace(/\s+/g, ' ').replace(/"/g, "'");

/** A selector (including a `grafana:` path or `{grafana:...}` token) is verified when the step index holds it, raw or normalized. */
export const containsSelector = (verified: ReadonlySet<string>, selector: string): boolean =>
  verified.has(selector) ||
  verified.has(normalizeSelector(selector)) ||
  (selector.startsWith('grafana:') && !/\s/.test(selector) && verified.has(`{${selector}}`));
