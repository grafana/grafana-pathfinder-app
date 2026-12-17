/**
 * The golden translation fixture against today's disk-facing tooling: a
 * package that ships `i18n/` validates and indexes as any other package, and
 * its sidecars read back through the one sidecar reader.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { buildRepository, runBuildRepository } from '../cli/commands/build-repository';
import { readPackageSidecars } from '../cli/utils/package-io';
import { serializeJson } from '../cli/utils/package-io/disk';
import { validatePackage } from './validate-package';

jest.mock('prettier', () => ({
  resolveConfig: async () => ({}),
  format: async (source: string) => source,
}));

const FIXTURES = path.join(__dirname, '..', 'lib', 'guide-translation', 'fixtures');
const PACKAGES = path.join(FIXTURES, 'packages');
const PACKAGE_DIR = path.join(PACKAGES, 'translation-golden');

describe('golden translation fixture package', () => {
  it('validates with no errors or warnings, even in strict mode', () => {
    const result = validatePackage(PACKAGE_DIR, { strict: true });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.isValid).toBe(true);
  });

  it('indexes to the expected repository.json', async () => {
    const { repository, errors, warnings } = await buildRepository(PACKAGES);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected', 'repository.json'), 'utf-8'));
    expect(JSON.parse(JSON.stringify(repository))).toEqual(expected);
  });

  it('reads both sidecars through the sidecar reader', () => {
    const results = readPackageSidecars(PACKAGE_DIR);
    expect(results.map((result) => [result.tag, result.ok])).toEqual([
      ['ja', true],
      ['ja-JP', true],
    ]);
  });

  it('stores each sidecar exactly as the sidecar writer would', () => {
    for (const tag of ['ja', 'ja-JP']) {
      const raw = fs.readFileSync(path.join(PACKAGE_DIR, 'i18n', `${tag}.json`), 'utf-8');
      expect(serializeJson(JSON.parse(raw))).toBe(raw);
    }
  });
});

describe('golden translation fixture package: compile on build', () => {
  let work: string;

  beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-build-'));
    fs.cpSync(PACKAGE_DIR, path.join(work, 'translation-golden'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(work, { recursive: true, force: true });
  });

  const readExpected = (name: string): unknown =>
    JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected', name), 'utf-8'));

  it('writes the expected compiled files and lists their locales', async () => {
    const out = path.join(work, 'repository.json');
    const outcome = await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(outcome.status).toBe('ok');

    const dir = path.join(work, 'translation-golden');
    for (const locale of ['ja', 'ja-JP']) {
      const written = JSON.parse(fs.readFileSync(path.join(dir, `content.${locale}.json`), 'utf-8'));
      expect(written).toEqual(readExpected(`content.${locale}.json`));
    }
    expect(JSON.parse(fs.readFileSync(out, 'utf-8'))).toEqual(readExpected('repository.json'));
  });

  it('is idempotent and removes a compiled file whose locale is no longer available', async () => {
    const out = path.join(work, 'repository.json');
    const dir = path.join(work, 'translation-golden');
    await runBuildRepository({ root: work, output: out, exclude: [] });
    const first = fs.readFileSync(path.join(dir, 'content.ja.json'), 'utf-8');
    await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(fs.readFileSync(path.join(dir, 'content.ja.json'), 'utf-8')).toBe(first);

    fs.writeFileSync(path.join(dir, 'content.fr.json'), '{}');
    fs.rmSync(path.join(dir, 'i18n', 'ja-JP.json'));
    fs.writeFileSync(path.join(dir, 'content.ja-JP.json'), '{}');
    await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(fs.existsSync(path.join(dir, 'content.fr.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'content.ja-JP.json'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(out, 'utf-8'))['translation-golden'].translations).toEqual(['ja']);
  });

  it('keeps files whose names only look like generated locale files', async () => {
    const out = path.join(work, 'repository.json');
    const dir = path.join(work, 'translation-golden');
    const lookAlikes = ['content.fr.json#notes', 'content.fr.json?v=2', 'content.fr.json.bak'];
    for (const name of lookAlikes) {
      fs.writeFileSync(path.join(dir, name), 'keep me');
    }
    fs.writeFileSync(path.join(dir, 'content.fr.json'), '{}');

    const outcome = await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(outcome.status).toBe('ok');

    expect(fs.existsSync(path.join(dir, 'content.fr.json'))).toBe(false);
    for (const name of lookAlikes) {
      expect(fs.readFileSync(path.join(dir, name), 'utf-8')).toBe('keep me');
    }
  });

  it('removes compiled locale files when the last sidecar is removed, and keeps files it did not generate', async () => {
    const out = path.join(work, 'repository.json');
    const dir = path.join(work, 'translation-golden');
    await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(fs.existsSync(path.join(dir, 'content.ja.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'content.ja-JP.json'))).toBe(true);
    fs.writeFileSync(path.join(dir, 'content.fr.json'), '{"authored":true}');

    fs.rmSync(path.join(dir, 'i18n'), { recursive: true });
    const outcome = await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(outcome.status).toBe('ok');

    expect(fs.existsSync(path.join(dir, 'content.ja.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'content.ja-JP.json'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'content.fr.json'), 'utf-8')).toBe('{"authored":true}');
    expect(fs.existsSync(path.join(dir, 'content.json'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(out, 'utf-8'))['translation-golden']).not.toHaveProperty('translations');

    await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(fs.existsSync(path.join(dir, 'content.ja.json'))).toBe(false);
  });

  it('ignores an excluded i18n directory, even one holding a malformed sidecar', async () => {
    const out = path.join(work, 'repository.json');
    const dir = path.join(work, 'translation-golden');
    fs.writeFileSync(path.join(dir, 'i18n', 'es.json'), '{ not json');

    const failed = await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(failed.status).toBe('error');

    const outcome = await runBuildRepository({
      root: work,
      output: out,
      exclude: ['translation-golden/i18n'],
    });
    expect(outcome.status).toBe('ok');
    expect(JSON.parse(fs.readFileSync(out, 'utf-8'))['translation-golden']).not.toHaveProperty('translations');
  });

  it('keeps the previously advertised locale files when the index cannot be written', async () => {
    const out = path.join(work, 'repository.json');
    const dir = path.join(work, 'translation-golden');
    await runBuildRepository({ root: work, output: out, exclude: [] });
    fs.rmSync(path.join(dir, 'i18n', 'ja-JP.json'));

    const unwritable = path.join(work, 'missing-dir', 'repository.json');
    await expect(runBuildRepository({ root: work, output: unwritable, exclude: [] })).rejects.toThrow();

    expect(fs.existsSync(path.join(dir, 'content.ja-JP.json'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(out, 'utf-8'))['translation-golden'].translations).toEqual(['ja', 'ja-JP']);

    await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(fs.existsSync(path.join(dir, 'content.ja-JP.json'))).toBe(false);
  });

  it('replaces committed content.<locale>.json symlinks instead of writing through them', async () => {
    const out = path.join(work, 'repository.json');
    const dir = path.join(work, 'translation-golden');
    const outside = path.join(work, 'outside.json');
    const staleOutside = path.join(work, 'stale-outside.json');
    fs.writeFileSync(outside, 'untouched');
    fs.writeFileSync(staleOutside, 'untouched');
    fs.symlinkSync(outside, path.join(dir, 'content.ja.json'));
    fs.symlinkSync(staleOutside, path.join(dir, 'content.fr.json'));

    const outcome = await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(outcome.status).toBe('ok');

    expect(fs.readFileSync(outside, 'utf-8')).toBe('untouched');
    expect(fs.readFileSync(staleOutside, 'utf-8')).toBe('untouched');
    expect(fs.lstatSync(path.join(dir, 'content.ja.json')).isSymbolicLink()).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'content.ja.json'), 'utf-8'))).toEqual(
      readExpected('content.ja.json')
    );
    expect(fs.lstatSync(path.join(dir, 'content.fr.json'), { throwIfNoEntry: false })).toBeUndefined();
  });

  it('keeps authored fields the content schema does not model in the compiled file', async () => {
    const dir = path.join(work, 'translation-golden');
    const contentPath = path.join(dir, 'content.json');
    const content = JSON.parse(fs.readFileSync(contentPath, 'utf-8'));
    content.futureTopLevel = { kept: true };
    content.blocks[0].futureBlockField = 'kept';
    fs.writeFileSync(contentPath, JSON.stringify(content, null, 2));

    const outcome = await runBuildRepository({ root: work, output: path.join(work, 'repository.json'), exclude: [] });
    expect(outcome.status).toBe('ok');

    const compiled = JSON.parse(fs.readFileSync(path.join(dir, 'content.ja.json'), 'utf-8'));
    expect(compiled.futureTopLevel).toEqual({ kept: true });
    expect(compiled.blocks[0].futureBlockField).toBe('kept');
  });

  it('reports an unreadable sidecar as an error naming the package and locale, and writes nothing', async () => {
    const dir = path.join(work, 'translation-golden');
    fs.writeFileSync(path.join(dir, 'i18n', 'ja.json'), '{ not json');
    const out = path.join(work, 'repository.json');
    const outcome = await runBuildRepository({ root: work, output: out, exclude: [] });
    expect(outcome.status).toBe('error');
    expect(fs.existsSync(path.join(dir, 'content.ja-JP.json'))).toBe(false);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('reports a sidecar whose file name is not a canonical locale tag as an error, and compiles only canonical tags', async () => {
    const i18n = path.join(work, 'translation-golden', 'i18n');
    fs.renameSync(path.join(i18n, 'ja-JP.json'), path.join(i18n, 'ja-jp.json'));
    const { errors, repository, compiled } = await buildRepository(work);
    expect(errors).toEqual([
      'translation-golden: locale ja-jp: cannot compile, rename i18n/ja-jp.json to i18n/ja-JP.json',
    ]);
    expect(repository['translation-golden']?.translations).toEqual(['ja']);
    expect(compiled.flatMap((output) => [...output.files.keys()])).toEqual(['content.ja.json']);
  });

  it('reports advisory manifest locales that are not available as info, not errors', async () => {
    const manifestPath = path.join(work, 'translation-golden', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, translations: ['ja', 'de'] }));
    const { errors, info, repository } = await buildRepository(work);
    expect(errors).toEqual([]);
    expect(info.some((line) => line.includes('"de"') && line.includes('not available'))).toBe(true);
    expect(repository['translation-golden']?.translations).toEqual(['ja', 'ja-JP']);
  });
});
