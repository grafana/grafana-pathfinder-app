/**
 * @jest-environment node
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RULE_ID = 'pathfinder/no-grafana-13-3-typography-variants';
const PROBE_PATH = 'src/typography-compat-lint-probe.ts';

const VIOLATING_SOURCE = `
import type { GrafanaTheme2, ThemeTypography } from '@grafana/data';

const KEY = 'lg' as const;

export function reads(theme: GrafanaTheme2, typography: ThemeTypography) {
  const spread = { ...theme.typography.sm };
  const size = theme.typography.md.fontSize;
  const optional = theme.typography?.xl;
  const bracket = theme.typography['base'];
  const template = theme.typography[\`md\`];
  const constKey = theme.typography[KEY];
  const bare = typography.lg;
  const { xxl } = theme.typography;
  const {
    typography: { base },
  } = theme;
  let assigned;
  ({ sm: assigned } = theme.typography);
  const alias = theme.typography;
  const viaAlias = alias.sm;
  return [spread, size, optional, bracket, template, constKey, bare, xxl, base, assigned, viaAlias];
}

export function parameter({ xl }: ThemeTypography, { md } = typographyOf()) {
  return [xl, md];
}

export function copies(theme: GrafanaTheme2, list: ThemeTypography[], key: 'sm' | 'xl') {
  const { fontSize, ...rest } = theme.typography;
  const {
    typography: { ...nestedRest },
  } = theme;
  const spreadCopy = { ...theme.typography };
  const [{ md }] = list;
  return [fontSize, rest.md, nestedRest.sm, spreadCopy.lg, md, theme.typography[key]];
}

export function picked(typography: Pick<ThemeTypography, 'sm'>, [{ lg }]: ThemeTypography[]) {
  return [typography.sm, lg];
}

export function generic<K extends 'sm' | 'md'>(theme: GrafanaTheme2, key: K) {
  return theme.typography[key];
}

declare function typographyOf(): ThemeTypography;
`;
const VIOLATION_COUNT = 21;

const CLEAN_SOURCE = `
import type { GrafanaTheme2 } from '@grafana/data';
import { typographyVariant, type HostTypography } from './styles/typography-compat';

export function optionalViews(host: HostTypography, partial: Partial<GrafanaTheme2['typography']>, key: 'sm' | 'xl') {
  return [host[key], host.md, partial.lg, partial[key]];
}

export function reads(theme: GrafanaTheme2) {
  const sizes = { sm: '12px', md: '14px' };
  return [
    typographyVariant(theme, 'sm'),
    theme.typography.size.sm,
    theme.typography.body,
    theme.typography.bodySmall,
    theme.typography.code,
    theme.typography.fontSize,
    theme.spacing.gridSize,
    sizes.sm,
    sizes.md,
  ];
}
`;

// Jest cannot import eslint.config.mjs without --experimental-vm-modules, so ESLint runs in a child process.
const RUNNER = `
import { ESLint } from 'eslint';

const eslint = new ESLint({
  cwd: process.cwd(),
  overrideConfig: {
    languageOptions: {
      parserOptions: {
        project: null,
        projectService: { allowDefaultProject: [process.env.PROBE_PATH] },
      },
    },
  },
});

const sources = JSON.parse(process.env.PROBE_SOURCES);
const results = {};
for (const [name, source] of Object.entries(sources)) {
  const [result] = await eslint.lintText(source, { filePath: process.env.PROBE_PATH });
  results[name] = result.messages;
}
process.stdout.write(JSON.stringify(results));
`;

type LintMessage = { ruleId: string | null; severity: number; message: string; fatal?: boolean };

function lintProbes<K extends string>(sources: Record<K, string>): Record<K, LintMessage[]> {
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', RUNNER], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, PROBE_SOURCES: JSON.stringify(sources), PROBE_PATH },
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : sourceFiles(full);
    }
    return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) ? [full] : [];
  });
}

const SOURCE_DIRS = ['src', 'tests', 'scripts'];

function repositorySources(): string[] {
  return SOURCE_DIRS.map((dir) => path.join(REPO_ROOT, dir))
    .filter((dir) => fs.existsSync(dir))
    .flatMap(sourceFiles);
}

// The resolver catches a later config block that narrows the rule away by files or ignores; linting the files
// with only this rule enabled surfaces any inline directive that hides one of its reports as a suppressed message.
const SEVERITY_RUNNER = `
import { ESLint } from 'eslint';

const resolver = new ESLint({ cwd: process.cwd() });
const linter = new ESLint({ cwd: process.cwd(), ruleFilter: ({ ruleId }) => ruleId === process.env.RULE_ID });
const missing = [];
const configured = [];
const input = await new Promise((resolve) => {
  let data = '';
  process.stdin.on('data', (chunk) => (data += chunk));
  process.stdin.on('end', () => resolve(data));
});
for (const file of JSON.parse(input)) {
  if (await resolver.isPathIgnored(file)) {
    missing.push(file);
    continue;
  }
  const entry = (await resolver.calculateConfigForFile(file)).rules?.[process.env.RULE_ID];
  const severity = Array.isArray(entry) ? entry[0] : entry;
  if (severity !== 2 && severity !== 'error') {
    missing.push(file);
  } else {
    configured.push(file);
  }
}
const silenced = [];
for (const result of await linter.lintFiles(configured)) {
  if (result.suppressedMessages.some((message) => message.ruleId === process.env.RULE_ID)) {
    silenced.push(result.filePath);
  }
}
process.stdout.write(JSON.stringify({ missing, silenced }));
`;

function ruleCoverage(): { missing: string[]; silenced: string[] } {
  const files = repositorySources().filter((file) => /\.(ts|tsx)$/.test(file));
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', SEVERITY_RUNNER], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    input: JSON.stringify(files),
    env: { ...process.env, RULE_ID },
    maxBuffer: 8 * 1024 * 1024,
  });
  const relative = (files: string[]) => files.map((file) => path.relative(REPO_ROOT, file));
  const parsed = JSON.parse(stdout) as { missing: string[]; silenced: string[] };
  return { missing: relative(parsed.missing), silenced: relative(parsed.silenced) };
}

describe('Grafana 13.3 typography variant lint rule', () => {
  let violations: LintMessage[];
  let clean: LintMessage[];

  beforeAll(() => {
    const results = lintProbes({ violations: VIOLATING_SOURCE, clean: CLEAN_SOURCE });
    violations = results.violations;
    clean = results.clean;
  }, 180_000);

  it('parses both probes', () => {
    expect([...violations, ...clean].filter((message) => message.fatal)).toEqual([]);
  });

  it('reports every direct read of a 13.3-only variant as an error', () => {
    const reported = violations.filter((message) => message.ruleId === RULE_ID);

    expect(reported).toHaveLength(VIOLATION_COUNT);
    expect(reported.every((message) => message.severity === 2)).toBe(true);
    expect(reported[0]?.message).toContain('src/styles/typography-compat.ts');
  });

  it('leaves the helper, variants older hosts have, and unrelated objects alone', () => {
    expect(clean.filter((message) => message.ruleId === RULE_ID)).toEqual([]);
  });

  it('applies the rule as an unsilenced error to every source file', () => {
    expect(ruleCoverage()).toEqual({ missing: [], silenced: [] });
  }, 180_000);
});
