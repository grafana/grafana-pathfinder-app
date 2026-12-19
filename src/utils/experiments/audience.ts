export interface Audience {
  mode: 'include-any' | 'exclude-any';
  cohorts: string[];
}

interface Membership {
  isResolved(): boolean;
  has(cohort: string): boolean;
}

export const isCohortName = (name: unknown): name is string =>
  typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);

export function isAudience(value: unknown): value is Audience {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const { mode, cohorts } = value as Record<string, unknown>;
  return (
    Object.keys(value).length === 2 &&
    (mode === 'include-any' || mode === 'exclude-any') &&
    Array.isArray(cohorts) &&
    cohorts.length > 0 &&
    cohorts.every(isCohortName) &&
    new Set(cohorts).size === cohorts.length
  );
}

export function matchesAudience(rule?: Audience, membership?: Membership): boolean {
  if (!rule) {
    return true;
  }
  if (!membership?.isResolved()) {
    return false;
  }
  const member = rule.cohorts.some((name) => membership.has(name));
  return rule.mode === 'include-any' ? member : !member;
}
