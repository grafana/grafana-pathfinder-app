import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { checkBundleBudget } = require('../../scripts/check-bundle-budget') as {
  checkBundleBudget: (stats: unknown) => number;
};

const stats = (...sizes: number[]) => ({
  entrypoints: {
    module: { assets: sizes.map((size, index) => ({ name: `${index}.js`, size })) },
  },
});

it('allows an entry below the budget and rejects the exact limit', () => {
  expect(checkBundleBudget(stats(99_999))).toBe(99_999);
  expect(() => checkBundleBudget(stats(100_000))).toThrow('must be below');
});

it('counts every initial chunk instead of only module.js', () => {
  expect(() => checkBundleBudget(stats(60_000, 40_000))).toThrow('100000 bytes');
});

it('counts shared initial assets once and excludes asynchronous assets and source maps', () => {
  const shared = { name: 'shared.js?_cache=hash', size: 30_000 };
  expect(
    checkBundleBudget({
      entrypoints: {
        module: { assets: [shared, { name: 'module.js', size: 20_000 }, { name: 'module.js.map', size: 200_000 }] },
        other: { assets: [shared, { name: 'other.js', size: 10_000 }] },
      },
      assets: [{ name: 'lazy.js', size: 200_000 }],
    })
  ).toBe(60_000);
});

it.each([{}, { entrypoints: {} }, stats(), { ...stats(1), errors: ['build failed'] }, stats(NaN)])(
  'fails closed for invalid build statistics: %j',
  (input) => expect(() => checkBundleBudget(input)).toThrow()
);

describe.each([
  { name: 'valid', contents: JSON.stringify(stats(80_000)), usePath: true, mainBytes: 80_000 },
  { name: 'unavailable', contents: null, usePath: false, mainBytes: null },
  { name: 'missing file', contents: null, usePath: true, mainBytes: null },
  { name: 'malformed JSON', contents: '{', usePath: true, mainBytes: null },
  { name: 'invalid webpack stats', contents: '{}', usePath: true, mainBytes: null },
])('$name baseline', ({ contents, usePath, mainBytes }) => {
  it.each([
    { size: 99_999, exitCode: 0 },
    { size: 100_000, exitCode: 1 },
  ])('logs the report before exiting with status $exitCode at $size bytes', ({ size, exitCode }) => {
    const dir = mkdtempSync(join(tmpdir(), 'bundle-budget-'));

    try {
      const scriptPath = require.resolve('../../scripts/check-bundle-budget');
      const statsPath = join(dir, 'pr-stats.json');
      const baselinePath = join(dir, 'stats.json');
      const outputPath = join(dir, 'github-output');
      writeFileSync(statsPath, JSON.stringify(stats(size)));
      if (contents !== null) {
        writeFileSync(baselinePath, contents);
      }

      const result = spawnSync(process.execPath, [scriptPath, statsPath, usePath ? baselinePath : ''], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: outputPath },
      });

      expect(result.status).toBe(exitCode);
      expect(JSON.parse(result.stdout)).toEqual({
        event: 'bundle_stats',
        initialJsBytes: size,
        mainInitialJsBytes: mainBytes,
        deltaBytes: mainBytes === null ? null : size - mainBytes,
        budgetBytes: 100_000,
        withinBudget: exitCode === 0,
      });
      expect(readFileSync(outputPath, 'utf8').trim()).toBe(`baseline-available=${mainBytes !== null}`);
      if (mainBytes === null && usePath) {
        expect(result.stderr).toContain('Main bundle stats are invalid or unreadable');
      }
      if (exitCode === 1) {
        expect(result.stderr).toContain('Initial JavaScript is 100000 bytes; must be below 100000 bytes');
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
