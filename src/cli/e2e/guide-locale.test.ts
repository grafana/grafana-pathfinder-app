/** @jest-environment node */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolveGuideLocale } from './guide-locale';

describe('resolveGuideLocale', () => {
  let root: string;

  function packageDir(name: string, manifest?: Record<string, unknown>): string {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'content.json'), JSON.stringify({ id: name, title: name, blocks: [] }));
    if (manifest) {
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: name, ...manifest }));
    }
    return dir;
  }

  function options(overrides: Partial<Parameters<typeof resolveGuideLocale>[0]>) {
    return { locale: 'ja', files: [], bundled: false, remote: false, ...overrides };
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pathfinder-guide-locale-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('leaves every input alone without --locale', () => {
    expect(resolveGuideLocale(options({ locale: undefined, bundled: true }))).toBeUndefined();
  });

  it.each([
    ['a guide package', { type: 'guide' }],
    ['a package without a manifest', undefined],
  ])('accepts %s in a local directory', (_name, manifest) => {
    expect(resolveGuideLocale(options({ package: packageDir('guide', manifest) }))).toBe('ja');
  });

  it.each([
    ['ja-jp', 'ja-JP'],
    [' PT-br ', 'pt-BR'],
    ['ZH-hant-tw', 'zh-Hant-TW'],
  ])('puts "%s" in canonical form', (locale, expected) => {
    expect(resolveGuideLocale(options({ locale, package: packageDir('guide') }))).toBe(expected);
  });

  it.each(['', 'ja_JP', 'not a tag'])('rejects "%s" as a language tag', (locale) => {
    expect(() => resolveGuideLocale(options({ locale, package: packageDir('guide') }))).toThrow(
      `--locale "${locale}" is not a language tag`
    );
  });

  it.each([
    ['--remote', { remote: true }, 'does not work with --remote'],
    ['--bundled', { bundled: true }, 'does not work with --bundled'],
    ['loose guide files', { files: ['guide.json'] }, 'does not work with guide files'],
    ['no input', {}, 'needs a guide package'],
    ['a bare package ID', { package: 'some-package-id' }, 'does not work with a package ID'],
  ])('rejects %s', (_name, input, message) => {
    expect(() => resolveGuideLocale(options(input))).toThrow(message);
  });

  it.each(['path', 'journey'])('rejects a %s directory', (type) => {
    const dir = packageDir(type, { type, milestones: ['first'] });

    expect(() => resolveGuideLocale(options({ package: dir }))).toThrow(`does not work with a ${type}`);
  });
});
