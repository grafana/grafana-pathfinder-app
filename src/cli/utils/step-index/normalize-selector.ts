/** Trim, collapse whitespace and unify quote style so equivalent selectors compare equal. */
export const normalizeSelector = (selector: string): string => selector.trim().replace(/\s+/g, ' ').replace(/"/g, "'");

/** A selector (including a `grafana:` path or `{grafana:...}` token) is verified when the step index holds it, raw or normalized. A bare `grafana:` path resolves only unpadded, so a padded one stays unverified. */
export const containsSelector = (verified: ReadonlySet<string>, selector: string): boolean => {
  if (selector.trim().startsWith('grafana:') && selector !== selector.trim()) {
    return false;
  }
  const normalized = normalizeSelector(selector);
  return (
    verified.has(selector) ||
    verified.has(normalized) ||
    (selector.startsWith('grafana:') && !/\s/.test(selector) && verified.has(`{${normalized}}`))
  );
};
