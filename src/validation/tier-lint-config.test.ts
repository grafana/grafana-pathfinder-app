/**
 * @jest-environment node
 *
 * ESLint import-boundary rules vs the tier map.
 *
 * eslint.config.mjs builds its `no-restricted-imports` rules from
 * frontend-tiers.json, the same file TIER_MAP reads. These tests ask ESLint for
 * the config it resolves for a file in each tier directory and check that the
 * forbidden imports are exactly the upward and cross-engine (Tier 2 lateral)
 * ones the tier map implies, so a rule that is dropped, widened or reordered
 * fails here.
 */

import { execFileSync } from 'child_process';

import { REPO_ROOT, TIER_MAP } from './import-graph';

type RestrictedImports = Record<string, Record<string, string>>;

/**
 * Jest cannot dynamic-import `eslint.config.mjs` without
 * --experimental-vm-modules, so ESLint runs in a child Node process. For each
 * tier directory it records, per target directory, the message of the first
 * restricted-import pattern that matches a relative import of that target.
 */
const RUNNER = `
import { ESLint } from 'eslint';

const eslint = new ESLint({ cwd: process.cwd() });
const targets = [...JSON.parse(process.env.TIER_DIRS), 'test-utils'];
const restricted = {};
for (const source of JSON.parse(process.env.TIER_DIRS)) {
  const config = await eslint.calculateConfigForFile('src/' + source + '/example.ts');
  const [severity, options] = config.rules['no-restricted-imports'];
  restricted[source] = {};
  if (severity !== 2) continue;
  for (const target of targets) {
    const pattern = options.patterns.find((p) => new RegExp(p.regex).test('../../' + target + '/file'));
    if (pattern) restricted[source][target] = pattern.message;
  }
}
process.stdout.write(JSON.stringify(restricted));
`;

function resolveRestrictedImports(): RestrictedImports {
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', RUNNER], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, TIER_DIRS: JSON.stringify(Object.keys(TIER_MAP)) },
  });
  return JSON.parse(stdout);
}

function isForbidden(source: string, target: string): boolean {
  const sourceTier = TIER_MAP[source]!;
  const targetTier = TIER_MAP[target]!;
  return targetTier > sourceTier || (sourceTier === 2 && targetTier === 2 && source !== target);
}

describe('ESLint import boundaries match the tier map', () => {
  let restricted: RestrictedImports;

  beforeAll(() => {
    restricted = resolveRestrictedImports();
  }, 120_000);

  it('forbids exactly the upward and cross-engine imports, plus test-utils', () => {
    const actual: string[] = [];
    const expected: string[] = [];
    for (const source of Object.keys(TIER_MAP)) {
      for (const target of Object.keys(restricted[source]!)) {
        actual.push(`${source} -> ${target}`);
      }
      expected.push(`${source} -> test-utils`);
      for (const target of Object.keys(TIER_MAP)) {
        if (isForbidden(source, target)) {
          expected.push(`${source} -> ${target}`);
        }
      }
    }

    expect(actual.sort()).toEqual(expected.sort());
  });

  it('explains each restriction with its tier-specific message', () => {
    const wrong: string[] = [];
    for (const source of Object.keys(TIER_MAP)) {
      const sourceTier = TIER_MAP[source]!;
      for (const [target, message] of Object.entries(restricted[source]!)) {
        if (target === 'test-utils') {
          continue;
        }
        const targetTier = TIER_MAP[target]!;
        const expectedSnippets = [`Tier ${sourceTier}`];
        if (sourceTier === 2) {
          expectedSnippets.push(targetTier === 2 ? 'ALLOWED_LATERAL_VIOLATIONS' : 'ALLOWED_VERTICAL_VIOLATIONS');
        }
        for (const snippet of expectedSnippets) {
          if (!message.includes(snippet)) {
            wrong.push(`${source} -> ${target}: message lacks "${snippet}": ${message}`);
          }
        }
      }
    }

    expect(wrong).toEqual([]);
  });
});
