/**
 * @jest-environment node
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { validatePackage, validatePackageTree } from '../../validation/validate-package';
import { runValidateCli, ValidateCliCommand } from '../commands/validate';

const GOLDEN = path.join(
  __dirname,
  '..',
  '..',
  'lib',
  'guide-translation',
  'fixtures',
  'packages',
  'translation-golden'
);
const BUNDLED = path.join(__dirname, '..', '..', 'bundled-interactives');

let root: string;
let lines: string[];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-coverage-'));
  lines = [];
  jest.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function copyGolden(name = 'translation-golden'): string {
  const dir = path.join(root, name);
  fs.cpSync(GOLDEN, dir, { recursive: true });
  return dir;
}

function editSidecar(dir: string, tag: string, edit: (sidecar: Record<string, any>) => void): void {
  const file = path.join(dir, 'i18n', `${tag}.json`);
  const sidecar = JSON.parse(fs.readFileSync(file, 'utf-8'));
  edit(sidecar);
  fs.writeFileSync(file, JSON.stringify(sidecar));
}

/** ja loses its review of `intro` and its latch; ja-JP keeps its latch. */
function unreviewIntro(dir: string): void {
  editSidecar(dir, 'ja', (sidecar) => {
    sidecar.blocks.intro.reviewed = false;
    delete sidecar._available;
  });
}

async function run(args: Record<string, unknown>) {
  return runValidateCli(ValidateCliCommand.parse(args));
}

function jsonOutput(): any {
  return JSON.parse(lines.join('\n'));
}

describe('validate --package translation coverage', () => {
  it('prints one line per locale under the package line', async () => {
    const dir = copyGolden();
    unreviewIntro(dir);

    const outcome = await run({ package: dir });

    const header = lines.findIndex((line) => line.includes('translation-golden (translation-golden)'));
    expect(lines.slice(header + 1, header + 3)).toEqual([
      '  ja: 13/13 translated, 12 reviewed, 0 stale, available: no',
      '  ja-JP: 13/13 translated, 12 reviewed, 0 stale, available: yes (kept by _available)',
    ]);
    expect(outcome.status).toBe('ok');
  });

  it('adds the same data to the JSON result as structured fields', async () => {
    const dir = copyGolden();
    unreviewIntro(dir);

    await run({ package: dir, format: 'json' });

    expect(jsonOutput().translationCoverage).toStrictEqual([
      { locale: 'ja', units: 13, translated: 13, reviewed: 12, stale: 0, missingFields: 0, available: 'no' },
      { locale: 'ja-JP', units: 13, translated: 13, reviewed: 12, stale: 0, missingFields: 0, available: 'latched' },
    ]);
  });

  it.each([false, true])('changes nothing else in the result, with strict %s', async (strict) => {
    const dir = copyGolden();
    unreviewIntro(dir);

    const outcome = await run({ package: dir, format: 'json', strict });

    const { translationCoverage, ...rest } = jsonOutput();
    expect(translationCoverage).toHaveLength(2);
    expect(rest).toEqual(JSON.parse(JSON.stringify(validatePackage(dir, { strict }))));
    expect(rest.isValid).toBe(true);
    expect(outcome.status).toBe('ok');
  });

  it('keeps a failing package failing and leaves out a sidecar that cannot be read', async () => {
    const dir = copyGolden();
    fs.writeFileSync(path.join(dir, 'i18n', 'ko.json'), '{ not json');

    const outcome = await run({ package: dir, format: 'json' });

    const result = jsonOutput();
    expect(result.isValid).toBe(false);
    expect(result.errors.map((error: { code: string }) => error.code)).toEqual(['sidecar_unreadable']);
    expect(result.translationCoverage.map((entry: { locale: string }) => entry.locale)).toEqual(['ja', 'ja-JP']);
    expect(outcome.status).toBe('error');
  });
});

describe('validate --packages translation coverage', () => {
  it('reports coverage only for packages that ship a sidecar', async () => {
    copyGolden();
    const plain = copyGolden('plain');
    fs.rmSync(path.join(plain, 'i18n'), { recursive: true });

    await run({ packages: root, format: 'json' });

    const results = jsonOutput();
    expect(results['translation-golden'].translationCoverage).toHaveLength(2);
    expect(results.plain).not.toHaveProperty('translationCoverage');
  });

  it('prints the bundled packages, which ship no sidecar, exactly as validatePackageTree reports them', async () => {
    await run({ packages: BUNDLED, format: 'json' });
    const json = lines.join('\n');
    lines = [];
    await run({ packages: BUNDLED });

    expect(json).toBe(JSON.stringify(Object.fromEntries(validatePackageTree(BUNDLED)), null, 2));
    expect(lines.filter((line) => /: \d+\/\d+ translated, /.test(line))).toEqual([]);
  });
});
