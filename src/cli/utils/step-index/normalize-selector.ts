/** Trim, collapse whitespace and unify quote style so equivalent selectors compare equal. */
export const normalizeSelector = (selector: string): string => selector.trim().replace(/\s+/g, ' ').replace(/"/g, "'");

/** A selector (including a `grafana:` path or `{grafana:...}` token) is verified when the step index holds it, raw or normalized. */
export const containsSelector = (verified: ReadonlySet<string>, selector: string): boolean => {
  const normalized = normalizeSelector(selector);
  return (
    verified.has(selector) ||
    verified.has(normalized) ||
    (normalized.startsWith('grafana:') && !normalized.includes(' ') && verified.has(`{${normalized}}`))
  );
};
