import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { buildRepository, compilePackageLocale } from './build-repository';

describe('buildRepository prerequisites', () => {
  let root: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-repository-'));
  });

  afterEach(async () => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('serializes prerequisite declarations in repository entries in source order', async () => {
    const packageDir = path.join(root, 'guide');
    fs.mkdirSync(packageDir);
    fs.writeFileSync(
      path.join(packageDir, 'content.json'),
      JSON.stringify({ id: 'guide', title: 'Guide', blocks: [] })
    );
    const prerequisites = [
      { id: 'first', label: 'Literal **text**' },
      { id: 'second', label: '<strong>text</strong>', format: 'markdown' },
    ];
    fs.writeFileSync(
      path.join(packageDir, 'manifest.json'),
      JSON.stringify({ id: 'guide', type: 'guide', prerequisites })
    );

    const result = await buildRepository(root);

    expect(result.errors).toEqual([]);
    expect(result.repository.guide?.prerequisites).toEqual(prerequisites);
    expect(JSON.parse(JSON.stringify(result.repository)).guide.prerequisites).toEqual(prerequisites);
  });

  it.each([undefined, []])('omits missing or empty prerequisites from the catalog: %s', async (prerequisites) => {
    const packageDir = path.join(root, 'guide');
    fs.mkdirSync(packageDir);
    fs.writeFileSync(
      path.join(packageDir, 'content.json'),
      JSON.stringify({ id: 'guide', title: 'Guide', blocks: [] })
    );
    fs.writeFileSync(
      path.join(packageDir, 'manifest.json'),
      JSON.stringify({ id: 'guide', type: 'guide', prerequisites })
    );

    const result = await buildRepository(root);

    expect(result.errors).toEqual([]);
    expect(result.repository.guide?.prerequisites).toBeUndefined();
    expect(JSON.parse(JSON.stringify(result.repository)).guide).not.toHaveProperty('prerequisites');
  });
});

describe('buildRepository author inheritance', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-repository-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writePackage(dir: string, manifest: Record<string, unknown>): void {
    const packageDir = path.join(root, dir);
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(
      path.join(packageDir, 'content.json'),
      JSON.stringify({ id: manifest.id, title: String(manifest.id), blocks: [] })
    );
    fs.writeFileSync(path.join(packageDir, 'manifest.json'), JSON.stringify(manifest));
  }

  it('gives a nested step without author.name the name of its learning path', async () => {
    writePackage('learn', {
      id: 'learn',
      type: 'path',
      milestones: ['learn-step'],
      author: { name: 'path-author', team: 'Path team' },
    });
    writePackage('learn/step', { id: 'learn-step', type: 'guide', author: { team: 'Step team' } });
    writePackage('learn/intro', { id: 'learn-intro', type: 'guide' });

    const result = await buildRepository(root);

    expect(result.errors).toEqual([]);
    expect(result.repository['learn-step']?.author).toEqual({ name: 'path-author', team: 'Step team' });
    expect(result.repository['learn-intro']?.author).toEqual({ name: 'path-author', team: 'Path team' });
  });

  it('keeps a step author and leaves packages outside a path unchanged', async () => {
    writePackage('learn', { id: 'learn', type: 'path', milestones: [], author: { name: 'path-author' } });
    writePackage('learn/step', { id: 'learn-step', type: 'guide', author: { name: 'step-author' } });
    writePackage('standalone', { id: 'standalone', type: 'guide' });

    const result = await buildRepository(root);

    expect(result.repository['learn-step']?.author).toEqual({ name: 'step-author' });
    expect(result.repository.standalone?.author).toBeUndefined();
  });
});

describe('compilePackageLocale', () => {
  const fixture = path.join(__dirname, '../../lib/guide-translation/fixtures/packages/translation-golden');
  let root: string;
  let packageDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-compile-locale-'));
    packageDir = path.join(root, 'translation-golden');
    fs.cpSync(fixture, packageDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function editJapaneseBlocks(edit: (blocks: Record<string, Record<string, unknown>>) => void): void {
    const sidecarPath = path.join(packageDir, 'i18n', 'ja.json');
    const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf-8'));
    delete sidecar._available;
    edit(sidecar.blocks);
    fs.writeFileSync(sidecarPath, JSON.stringify(sidecar));
  }

  it.each(['ja', 'ja-JP'])('returns the text the build writes for %s', async (locale) => {
    const built = await buildRepository(root);
    const expected = built.compiled[0]?.files.get(`content.${locale}.json`);

    expect(expected).toBeDefined();
    await expect(compilePackageLocale(packageDir, locale)).resolves.toBe(expected);
  });

  it('matches the tag exactly and lists the available locales', async () => {
    fs.rmSync(path.join(packageDir, 'i18n', 'ja-JP.json'));

    await expect(compilePackageLocale(packageDir, 'ja-JP')).rejects.toThrow(
      'the package has no i18n/ja-JP.json (available locales: ja)'
    );
  });

  it('says how many entries are not reviewed', async () => {
    editJapaneseBlocks((blocks) => {
      blocks.intro!.reviewed = false;
    });

    await expect(compilePackageLocale(packageDir, 'ja')).rejects.toThrow(
      'Locale is not available. ja: 1 entry not reviewed'
    );
  });

  it('says how many entries are not fully translated', async () => {
    editJapaneseBlocks((blocks) => {
      delete blocks.intro;
      delete blocks['add-panel'];
    });

    await expect(compilePackageLocale(packageDir, 'ja')).rejects.toThrow('ja: 2 entries not fully translated');
  });

  it('stops at a broken sidecar of another locale, as the build does', async () => {
    fs.writeFileSync(path.join(packageDir, 'i18n', 'es.json'), '{');

    await expect(compilePackageLocale(packageDir, 'ja')).rejects.toThrow(/Cannot compile .*locale es/);
  });

  it('needs a manifest', async () => {
    fs.rmSync(path.join(packageDir, 'manifest.json'));

    await expect(compilePackageLocale(packageDir, 'ja')).rejects.toThrow('the package has no manifest.json');
  });

  it.each(['{', '{"id": 5}'])('compiles like the build when the manifest is %s', async (manifest) => {
    fs.writeFileSync(path.join(packageDir, 'manifest.json'), manifest);
    const built = await buildRepository(root);
    const expected = built.compiled[0]?.files.get('content.ja.json');

    expect(built.errors).toEqual([]);
    expect(expected).toBeDefined();
    await expect(compilePackageLocale(packageDir, 'ja')).resolves.toBe(expected);
  });

  it('says when a package has no translations', async () => {
    fs.rmSync(path.join(packageDir, 'i18n'), { recursive: true });

    await expect(compilePackageLocale(packageDir, 'ja')).rejects.toThrow('the package has no translations in i18n/');
  });
});
