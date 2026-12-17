export type StepStatus = 'idle' | 'checking' | 'blocked' | 'enabled' | 'completed';

export type CheckVerdict = 'satisfied' | 'unsatisfied' | 'unavailable' | 'invalid';

export type ConditionInput = string | readonly string[];

/**
 * Type-safe requirement definitions for compile-time checking
 * This prevents unknown requirement types from reaching runtime
 */

// Fixed requirement types (no parameters)
export enum FixedRequirementType {
  EXISTS_REFTARGET = 'exists-reftarget',
  NAVMENU_OPEN = 'navmenu-open',
  HAS_DATASOURCES = 'has-datasources',
  IS_ADMIN = 'is-admin',
  IS_LOGGED_IN = 'is-logged-in',
  IS_EDITOR = 'is-editor',
  DASHBOARD_EXISTS = 'dashboard-exists',
  FORM_VALID = 'form-valid',
  IS_TERMINAL_ACTIVE = 'is-terminal-active',
}

// Parameterized requirement prefixes
export enum ParameterizedRequirementPrefix {
  HAS_PERMISSION = 'has-permission:',
  HAS_ROLE = 'has-role:',
  HAS_DATASOURCE = 'has-datasource:',
  DATASOURCE_CONFIGURED = 'datasource-configured:',
  HAS_PLUGIN = 'has-plugin:',
  PLUGIN_ENABLED = 'plugin-enabled:',
  HAS_DASHBOARD_NAMED = 'has-dashboard-named:',
  ON_PAGE = 'on-page:',
  WORKFLOW_READY = 'workflow-ready:',
  HAS_FEATURE = 'has-feature:',
  IN_ENVIRONMENT = 'in-environment:',
  MIN_VERSION = 'min-version:',
  SECTION_COMPLETED = 'section-completed:',
  /** Guide response variable check (e.g., var-policyAccepted:true) */
  VARIABLE = 'var-',
  /** Renderer context check (e.g., renderer:pathfinder, renderer:website) */
  RENDERER = 'renderer:',
  /** Coda VM exec check — passes when the command exits 0 against the user's active challenge VM */
  CODA_EXIT_ZERO = 'coda-exit-zero:',
  /** An element matching the given selector is on the page, independent of the block's own reftarget */
  EXISTS = 'exists:',
}

// Helper type for parameterized requirements
export type ParameterizedRequirement = `${ParameterizedRequirementPrefix}${string}`;

// Union type for all valid requirements
export type ValidRequirement = FixedRequirementType | ParameterizedRequirement;

// Helper functions for type checking
export const isFixedRequirement = (req: string): req is FixedRequirementType => {
  return Object.values(FixedRequirementType).includes(req as FixedRequirementType);
};

export const isParameterizedRequirement = (req: string): req is ParameterizedRequirement => {
  return Object.values(ParameterizedRequirementPrefix).some((prefix) => req.startsWith(prefix));
};

export const isValidRequirement = (req: string): req is ValidRequirement => {
  return isFixedRequirement(req) || isParameterizedRequirement(req);
};

const CONDITION_OR = '||';
const CONDITION_NOT = '!';

export const GUIDE_SCOPED_REQUIREMENT_PREFIXES = [
  ParameterizedRequirementPrefix.VARIABLE,
  ParameterizedRequirementPrefix.SECTION_COMPLETED,
];

export function isGuideScopedRequirement(token: string): boolean {
  return GUIDE_SCOPED_REQUIREMENT_PREFIXES.some((prefix) => token.startsWith(prefix));
}

export interface ConditionAlternative {
  negated: boolean;
  requirement: string;
}

const literalValuePrefixes = [
  ParameterizedRequirementPrefix.CODA_EXIT_ZERO,
  ParameterizedRequirementPrefix.HAS_DASHBOARD_NAMED,
  ParameterizedRequirementPrefix.HAS_DATASOURCE,
  ParameterizedRequirementPrefix.DATASOURCE_CONFIGURED,
  ParameterizedRequirementPrefix.HAS_PLUGIN,
  ParameterizedRequirementPrefix.PLUGIN_ENABLED,
];

function selectorSeparator(value: string): number {
  let quote = '';
  let atValueStart = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === '\\') {
      i++;
    } else if (quote) {
      if (char === quote) {
        quote = '';
      }
    } else if (atValueStart && (char === '"' || char === "'")) {
      quote = char;
    } else if (value.startsWith(CONDITION_OR, i)) {
      return i;
    }
    // An apostrophe in unquoted :contains(Don't) is part of the text.
    if (char?.trim()) {
      atValueStart = char === '(' || char === '=';
    }
  }
  return -1;
}

function alternativeSeparator(value: string): number {
  if (literalValuePrefixes.some((prefix) => value.startsWith(prefix))) {
    return -1;
  }
  if (value.startsWith(ParameterizedRequirementPrefix.EXISTS)) {
    return selectorSeparator(value);
  }
  if (isGuideScopedRequirement(value)) {
    // Legacy answers can contain pipes. Only a spaced operator followed by a check starts an alternative.
    for (const match of value.matchAll(/\s\|\|\s+(?:!\s*)?([^\s|]+)/g)) {
      if (isValidRequirement(match[1]!)) {
        return match.index! + 1;
      }
    }
    return -1;
  }
  return value.indexOf(CONDITION_OR);
}

export function conditionAlternatives(token: string): ConditionAlternative[] {
  const alternatives: ConditionAlternative[] = [];
  let rest = token.trim();
  while (true) {
    const negated = rest.startsWith(CONDITION_NOT);
    const value = negated ? rest.slice(1).trimStart() : rest;
    const end = alternativeSeparator(value);
    if (end === -1) {
      alternatives.push({ negated, requirement: value });
      return alternatives;
    }
    alternatives.push({ negated, requirement: value.slice(0, end).trimEnd() });
    rest = value.slice(end + CONDITION_OR.length).trimStart();
  }
}

export function hasMixedConditionScopes(alternatives: ConditionAlternative[]): boolean {
  return (
    alternatives.some(({ requirement }) => isGuideScopedRequirement(requirement)) &&
    alternatives.some(({ requirement }) => !isGuideScopedRequirement(requirement))
  );
}

export const MIXED_SCOPE_MESSAGE =
  'Keep var- and section-completed: alternatives separate from page and session checks. Use separate conditions for checks that must all pass.';

export const isConditionExpression = (token: string): boolean =>
  token.includes(CONDITION_OR) || token.trim().startsWith(CONDITION_NOT);

export const isValidConditionExpression = (token: string): boolean => {
  const alternatives = conditionAlternatives(token);
  return (
    !hasMixedConditionScopes(alternatives) &&
    alternatives.every(
      ({ requirement }) =>
        isValidRequirement(requirement) &&
        !Object.values(ParameterizedRequirementPrefix).some((prefix) => requirement === prefix)
    )
  );
};

export const LIVE_PAGE_REQUIREMENTS = [
  ParameterizedRequirementPrefix.ON_PAGE,
  FixedRequirementType.NAVMENU_OPEN,
] as const;

export const isLivePageRequirement = (req: string): boolean =>
  LIVE_PAGE_REQUIREMENTS.some((id) => (id.endsWith(':') ? req.startsWith(id) : req === id));

/**
 * Result of a single requirement check. Lives here (Tier 0) so
 * `requirements-manager/checks/*` and the check router can share it without
 * importing each other (#1359).
 */
export interface CheckResultError {
  verdict?: CheckVerdict;
  requirement: string;
  pass: boolean;
  error?: string;
  /** Diagnostic context for debugging. Should be included when available. */
  context?: Record<string, unknown> | null;
  canFix?: boolean;
  fixType?: string;
  targetHref?: string;
  /** Scroll container selector for lazy-scroll fixes */
  scrollContainer?: string;
}

// Type-safe requirement checker options
export interface TypeSafeRequirementsCheckOptions {
  requirements: ConditionInput;
  targetAction?: string;
  refTarget?: string;
  targetValue?: string;
  stepId?: string;
}

/**
 * All fixed requirement tokens, in the order they should be presented to authors.
 */
export const FIXED_REQUIREMENTS: readonly string[] = Object.freeze(Object.values(FixedRequirementType));

/**
 * All parameterized requirement prefixes (each ends in `:` or `-`).
 */
export const PARAMETERIZED_REQUIREMENT_PREFIXES: readonly string[] = Object.freeze(
  Object.values(ParameterizedRequirementPrefix)
);

/**
 * Examples of each parameterized prefix, suitable for help text.
 */
export const PARAMETERIZED_REQUIREMENT_EXAMPLES: ReadonlyArray<{ prefix: string; example: string }> = Object.freeze([
  { prefix: 'on-page:', example: 'on-page:/dashboards' },
  { prefix: 'workflow-ready:', example: 'workflow-ready:cloud-access-policy-token' },
  { prefix: 'has-datasource:', example: 'has-datasource:prometheus' },
  { prefix: 'has-plugin:', example: 'has-plugin:grafana-clock-panel' },
  { prefix: 'has-permission:', example: 'has-permission:dashboards.create' },
  { prefix: 'has-role:', example: 'has-role:editor' },
  { prefix: 'min-version:', example: 'min-version:10.1.0' },
  { prefix: 'section-completed:', example: 'section-completed:intro' },
  { prefix: 'has-feature:', example: 'has-feature:publicDashboards' },
  { prefix: 'in-environment:', example: 'in-environment:cloud' },
  { prefix: 'datasource-configured:', example: 'datasource-configured:prometheus' },
  { prefix: 'plugin-enabled:', example: 'plugin-enabled:grafana-clock-panel' },
  { prefix: 'has-dashboard-named:', example: 'has-dashboard-named:Node Exporter Full' },
  { prefix: 'var-', example: 'var-policyAccepted:true' },
  { prefix: 'renderer:', example: 'renderer:pathfinder' },
  { prefix: 'coda-exit-zero:', example: 'coda-exit-zero:test -f /etc/myapp.conf' },
  { prefix: 'exists:', example: "exists:[data-testid='checks empty-state']" },
]);

/**
 * Plain-language one-liner per requirement type / parameterized prefix,
 * suitable for tooltips in authoring tools (CLI help text, MCP help, the
 * block editor's chip picker). Keep the wording short — these surface in
 * tight UI surfaces.
 *
 * Keys are the canonical token strings: fixed types are the literal token
 * (`'exists-reftarget'`), parameterized types are the prefix including the
 * trailing `:` or `-` (`'on-page:'`, `'var-'`).
 *
 * Centralizing here means CLI / MCP / editor never disagree about what a
 * given requirement does.
 */
export const REQUIREMENT_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({
  // Fixed types
  'exists-reftarget': 'The target element must be present in the DOM',
  'navmenu-open': "Grafana's left navigation menu must be open and docked",
  'has-datasources': 'At least one data source must be configured',
  'is-admin': 'Current user must have Grafana admin privileges',
  'is-logged-in': 'Current user must be authenticated',
  'is-editor': 'Current user must have editor role or higher',
  'dashboard-exists': 'At least one dashboard must exist',
  'form-valid': 'All required form fields must be filled correctly',
  'is-terminal-active': 'A terminal session must be active',
  // Parameterized prefixes
  'has-permission:': 'User has a specific Grafana permission (e.g. has-permission:dashboards:write)',
  'has-role:': 'User has a specific org role (e.g. has-role:editor)',
  'has-datasource:': 'A data source matching the given name or type exists (e.g. has-datasource:prometheus)',
  'datasource-configured:': 'A data source matching the given name is configured and tested',
  'has-plugin:': 'A plugin with the given ID is installed (e.g. has-plugin:grafana-clock-panel)',
  'plugin-enabled:': 'A plugin with the given ID is installed and enabled',
  'has-dashboard-named:': 'A dashboard with the exact title (case-insensitive) exists',
  'workflow-ready:': 'A supported workflow has confirmed its successful outcome',
  'on-page:': 'Current URL path matches the given value (e.g. on-page:/explore)',
  'has-feature:': 'A Grafana feature toggle is enabled (e.g. has-feature:publicDashboards)',
  'in-environment:': 'Running in a specific environment (e.g. in-environment:cloud)',
  'min-version:': 'Grafana version is at least the given semver (e.g. min-version:11.0.0)',
  'section-completed:': 'A previous tutorial section is marked complete (e.g. section-completed:setup)',
  'var-': 'A guide variable matches an expected value (e.g. var-policyAccepted:true)',
  'renderer:': 'Renderer context matches (e.g. renderer:pathfinder)',
  'coda-exit-zero:':
    "A command exits 0 against the user's active challenge VM (e.g. coda-exit-zero:curl -sf localhost:9090/-/healthy)",
  'exists:': "An element matching the selector is on the page (e.g. exists:[data-testid='checks empty-state'])",
});

/** One requirement token as an authoring surface publishes it. */
export interface RequirementTokenDoc {
  /**
   * The canonical token string: a whole token for a fixed requirement,
   * or the prefix including its trailing `:` or `-` for a parameterized one.
   */
  token: string;
  kind: 'fixed' | 'parameterized';
  description: string;
  /** A copyable token. A fixed requirement is its own example. */
  example: string;
}

/**
 * The whole requirement vocabulary, as a publishable list.
 *
 * Enumerated from the enums rather than written out, so a new
 * `FixedRequirementType` or `ParameterizedRequirementPrefix` member appears here
 * — and in every surface that publishes this — without a second edit. A member
 * with no `REQUIREMENT_DESCRIPTIONS` entry publishes a blank description; a prefix
 * with no `PARAMETERIZED_REQUIREMENT_EXAMPLES` entry publishes the `<prefix><value>`
 * placeholder below, which reads as an example and is not one. Both are gaps
 * `requirements.types.test.ts` fails on rather than gaps a reader has to notice.
 */
export const REQUIREMENT_TOKEN_CATALOGUE: readonly RequirementTokenDoc[] = Object.freeze([
  ...FIXED_REQUIREMENTS.map((token) => ({
    token,
    kind: 'fixed' as const,
    description: REQUIREMENT_DESCRIPTIONS[token] ?? '',
    example: token,
  })),
  ...PARAMETERIZED_REQUIREMENT_PREFIXES.map((token) => ({
    token,
    kind: 'parameterized' as const,
    description: REQUIREMENT_DESCRIPTIONS[token] ?? '',
    example: PARAMETERIZED_REQUIREMENT_EXAMPLES.find((entry) => entry.prefix === token)?.example ?? `${token}<value>`,
  })),
]);

/**
 * Levenshtein distance, capped at `max` for early-exit.
 */
function levenshteinDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) {
    return max + 1;
  }
  const m = a.length;
  const n = b.length;
  if (m === 0) {
    return n;
  }
  if (n === 0) {
    return m;
  }
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = new Array<number>(n + 1);
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
      if (curr[j]! < rowMin) {
        rowMin = curr[j]!;
      }
    }
    if (rowMin > max) {
      return max + 1;
    }
    prev = curr;
  }
  return prev[n]!;
}

/**
 * Suggest the closest valid requirement token for an unknown one.
 * - For tokens that look parameterized (`prefix:value`), suggest a known prefix
 *   if the user got the prefix wrong (e.g., `is-amdin:foo` → `has-role:foo`).
 * - For bare tokens, find the nearest fixed requirement within Levenshtein ≤2.
 * Returns `null` when nothing is close enough.
 */
export function suggestRequirement(token: string): string | null {
  if (!token) {
    return null;
  }
  // Parameterized-looking input: split on first `:` or treat `var-` / `on-page:` style.
  const colonIdx = token.indexOf(':');
  if (colonIdx > 0) {
    const prefix = token.slice(0, colonIdx + 1);
    const value = token.slice(colonIdx + 1);
    let best: { prefix: string; dist: number } | null = null;
    for (const p of PARAMETERIZED_REQUIREMENT_PREFIXES) {
      const d = levenshteinDistance(prefix, p, 3);
      if (d <= 2 && (best === null || d < best.dist)) {
        best = { prefix: p, dist: d };
      }
    }
    if (best && best.prefix !== prefix) {
      return `${best.prefix}${value}`;
    }
    return null;
  }
  // Bare token: closest fixed.
  let best: { token: string; dist: number } | null = null;
  for (const fixed of FIXED_REQUIREMENTS) {
    const d = levenshteinDistance(token, fixed, 2);
    if (d <= 2 && (best === null || d < best.dist)) {
      best = { token: fixed, dist: d };
    }
  }
  return best ? best.token : null;
}

/**
 * Build the canonical "Unknown requirement …" message used by schema
 * refinements and CLI errors. Centralizing here keeps wording stable across
 * the schema layer, the CLI, and the future MCP `pathfinder_help` surface.
 */
export function unknownRequirementMessage(token: string): string {
  const suggestion = suggestRequirement(token);
  const head = `Unknown requirement "${token}"`;
  const tail = `Run "pathfinder-cli requirements list" for valid tokens.`;
  return suggestion ? `${head} — did you mean "${suggestion}"? ${tail}` : `${head}. ${tail}`;
}
