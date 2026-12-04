/**
 * @jest-environment node
 */

import { execFileSync } from 'node:child_process';

import { REPO_ROOT, TIER_MAP } from './import-graph';

describe('editor import boundaries', () => {
  it('enforces the same vertical and cross-engine boundaries as the import graph', () => {
    const runner = `
      import { ESLint } from 'eslint';
      import tiers from './src/validation/frontend-tiers.json' with { type: 'json' };
      const eslint = new ESLint();
      const violations = [];
      for (const source of Object.keys(tiers)) {
        const config = await eslint.calculateConfigForFile('src/' + source + '/example.ts');
        const [severity, options] = config.rules['no-restricted-imports'];
        for (const target of [...Object.keys(tiers), 'test-utils']) {
          if (severity === 2 && options.patterns.some(p => new RegExp(p.regex).test('../../' + target + '/file'))) {
            violations.push(source + ' -> ' + target);
          }
        }
      }
      process.stdout.write(JSON.stringify(violations));
    `;
    const actual: string[] = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', runner], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
    );
    const expected: string[] = [];
    for (const [source, sourceTier] of Object.entries(TIER_MAP)) {
      expected.push(`${source} -> test-utils`);
      for (const [target, targetTier] of Object.entries(TIER_MAP)) {
        if (sourceTier < targetTier || (sourceTier === 2 && targetTier === 2 && source !== target)) {
          expected.push(`${source} -> ${target}`);
        }
      }
    }
    expect(actual.sort()).toEqual(expected.sort());
  });
});
