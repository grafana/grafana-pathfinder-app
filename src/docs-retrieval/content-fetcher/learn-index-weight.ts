/** The one rule for `params.weight` in a Learn `index.json`: a finite number, or a numeric string. Anything else is no weight. */
export function parseIndexWeight(value: unknown): number | undefined {
  const weight = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof weight === 'number' && Number.isFinite(weight) ? weight : undefined;
}
