import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { buildRepository, runBuildRepository } from '../commands/build-repository';
import { contentDigest } from './e2e-reporter';
import { loadLocalRepositorySource, resolveLocalCloudGuide, resolveLocalMetapackage } from './e2e-local-package';

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

describe('local cloud catalog from a working checkout', () => {
  let root: string;
  let catalogPath: string;
  let rootDir: string;
  let prerequisiteDir: string;
  let stdout: jest.SpyInstance;
  let stderr: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let originalFetch: typeof fetch | undefined;
  let fetchSpy: jest.Mock;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pathfinder-cloud-catalog-'));
    catalogPath = join(root, 'repository.json');
    rootDir = join(root, 'renamed-directory');
    prerequisiteDir = join(root, 'prerequisite');
    mkdirSync(rootDir);
    mkdirSync(prerequisiteDir);
    writeJson(join(rootDir, 'manifest.json'), {
      id: 'cloud-root',
      type: 'guide',
      depends: ['prerequisite'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(rootDir, 'content.json'), {
      id: 'cloud-root',
      title: 'Working root',
      blocks: [{ type: 'markdown', content: 'Working root content' }],
    });
    writeJson(join(prerequisiteDir, 'content.json'), {
      id: 'prerequisite',
      title: 'Working prerequisite',
      blocks: [{ type: 'markdown', content: 'Working prerequisite content' }],
    });
    stdout = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    stderr = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    originalFetch = global.fetch;
    fetchSpy = jest.fn(() => {
      throw new Error('Remote content requested');
    });
    Object.defineProperty(global, 'fetch', { configurable: true, value: fetchSpy });
  });

  afterEach(() => {
    stdout.mockRestore();
    stderr.mockRestore();
    warn.mockRestore();
    if (originalFetch) {
      Object.defineProperty(global, 'fetch', { configurable: true, value: originalFetch });
    } else {
      delete (global as Partial<typeof global>).fetch;
    }
    rmSync(root, { recursive: true, force: true });
  });

  async function buildCurrentCatalog(): Promise<void> {
    const { repository, errors } = await buildRepository(root);
    expect(errors).toEqual([]);
    writeJson(catalogPath, repository);
  }

  function resolveRoot(repositoryPath = catalogPath) {
    return resolveLocalCloudGuide({
      packageDir: rootDir,
      repositoryPath,
      grafanaUrl: 'http://localhost:3000',
      currentTier: 'cloud',
      cloudUrl: 'https://learn.grafana.net/',
      verbose: false,
      cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
    });
  }

  function addDuplicatePackage(directory: string, id: string, provides?: string[]): void {
    const duplicateDir = join(root, directory);
    mkdirSync(duplicateDir);
    writeJson(join(duplicateDir, 'manifest.json'), {
      id,
      type: 'guide',
      ...(provides ? { provides } : {}),
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(duplicateDir, 'content.json'), {
      id,
      title: `Duplicate in ${directory}`,
      blocks: [{ type: 'markdown', content: 'Duplicate content' }],
    });
  }

  function addUnidentifiedPackage(directory: string): void {
    const brokenDir = join(root, directory);
    mkdirSync(brokenDir, { recursive: true });
    writeFileSync(join(brokenDir, 'manifest.json'), '{');
    writeFileSync(join(brokenDir, 'content.json'), '{');
  }

  function resolveSelected(type: 'guide' | 'path') {
    return type === 'guide'
      ? resolveRoot(root)
      : resolveLocalMetapackage({
          packageDir: rootDir,
          repositoryPath: root,
          grafanaUrl: 'http://localhost:3000',
          currentTier: 'cloud',
          cloudUrl: 'https://learn.grafana.net/',
          verbose: false,
          cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
        });
  }

  it('rejects a required guide that is not declared cloud-tier', () => {
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      testEnvironment: { tier: 'local' },
    });
    expect(() => resolveRoot(root)).toThrow(
      'Required local guide "prerequisite" must be declared cloud-tier in its manifest and repository.'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('takes required guide metadata from the checkout, not a stale catalog file', () => {
    writeJson(catalogPath, { 'cloud-root': { path: 'renamed-directory/', type: 'guide', depends: ['missing'] } });
    const resolution = resolveRoot(catalogPath);
    expect(resolution.executionPlan?.chains.flat().map((planned) => planned.id)).toEqual([
      'prerequisite',
      'cloud-root',
    ]);
  });

  it('rejects a duplicate selected root ID even when the selected directory is the first builder entry', () => {
    addDuplicatePackage('z-shadow-root', 'cloud-root');
    expect(loadLocalRepositorySource(root, true, true).duplicateIds).toEqual(new Set(['cloud-root']));
    expect(() => resolveRoot(root)).toThrow('Selected local cloud graph contains duplicate package ID "cloud-root"');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a duplicate required guide ID across renamed directories', () => {
    addDuplicatePackage('a-renamed-prerequisite', 'prerequisite');
    expect(loadLocalRepositorySource(root, true, true).duplicateIds).toEqual(new Set(['prerequisite']));
    expect(() => resolveRoot(root)).toThrow('Selected local cloud graph contains duplicate package ID "prerequisite"');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a duplicate provider ID for a required capability', () => {
    writeJson(join(rootDir, 'manifest.json'), {
      id: 'cloud-root',
      type: 'guide',
      depends: ['dashboard-ready'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      provides: ['dashboard-ready'],
      testEnvironment: { tier: 'cloud' },
    });
    addDuplicatePackage('z-renamed-provider', 'prerequisite', ['dashboard-ready']);
    expect(loadLocalRepositorySource(root, true, true).duplicateIds).toEqual(new Set(['prerequisite']));
    expect(() => resolveRoot(root)).toThrow('Selected local cloud graph contains duplicate package ID "prerequisite"');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a duplicate milestone package ID required by a selected path', () => {
    const pathDir = join(root, 'selected-path');
    mkdirSync(pathDir);
    writeJson(join(pathDir, 'manifest.json'), {
      id: 'selected-path',
      type: 'path',
      milestones: ['prerequisite'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(pathDir, 'content.json'), { id: 'selected-path', title: 'Selected path', blocks: [] });
    addDuplicatePackage('z-renamed-milestone', 'prerequisite');
    expect(() =>
      resolveLocalMetapackage({
        packageDir: pathDir,
        repositoryPath: root,
        grafanaUrl: 'http://localhost:3000',
        currentTier: 'cloud',
        cloudUrl: 'https://learn.grafana.net/',
        verbose: false,
        cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
      })
    ).toThrow('Selected local cloud graph contains duplicate package ID "prerequisite"');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not reject a duplicated capability provider when another provider is selected', () => {
    writeJson(join(rootDir, 'manifest.json'), {
      id: 'cloud-root',
      type: 'guide',
      depends: ['dashboard-ready'],
      testEnvironment: { tier: 'cloud' },
    });
    addDuplicatePackage('aaa-provider-directory', 'aaa-provider', ['dashboard-ready']);
    addDuplicatePackage('unused-provider-one', 'zzz-provider', ['dashboard-ready']);
    addDuplicatePackage('unused-provider-two', 'zzz-provider', ['dashboard-ready']);
    const ids = resolveRoot(root).guides.map((guide) => JSON.parse(guide.content).id);
    expect(ids).toContain('aaa-provider');
    expect(ids).not.toContain('zzz-provider');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not reject duplicates disconnected from the selected graph', () => {
    addDuplicatePackage('unrelated-one', 'unrelated');
    addDuplicatePackage('unrelated-two', 'unrelated');
    expect(resolveRoot(root).guides.map((guide) => JSON.parse(guide.content).id)).toEqual([
      'prerequisite',
      'cloud-root',
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('builds an in-memory catalog from a checkout directory without creating an index', () => {
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      testEnvironment: { tier: 'cloud', minVersion: '12.0.0' },
    });
    writeJson(join(prerequisiteDir, 'content.json'), {
      id: 'prerequisite',
      title: 'Uncommitted prerequisite',
      blocks: [{ type: 'markdown', content: 'Uncommitted content' }],
    });
    const rootEntries = readdirSync(root).sort();
    const resolution = resolveLocalCloudGuide({
      packageDir: rootDir,
      repositoryPath: root,
      grafanaUrl: 'http://localhost:3000',
      currentTier: 'cloud',
      cloudUrl: 'https://learn.grafana.net/',
      verbose: false,
      cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
    });

    expect(resolution.guides.map((guide) => JSON.parse(guide.content).id)).toEqual(['prerequisite', 'cloud-root']);
    expect(resolution.guides[0]?.content).toContain('Uncommitted content');
    expect(resolution.guides[0]?.content).toBe(readFileSync(join(prerequisiteDir, 'content.json'), 'utf8'));
    expect(resolution.packageMetaById.get('prerequisite')?.sourceUrl).toBe(join(prerequisiteDir, 'content.json'));
    expect(readdirSync(root).sort()).toEqual(rootEntries);
    expect(existsSync(catalogPath)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails closed with a checkout directory when the selected graph has a missing dependency', () => {
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      depends: ['missing-package'],
      testEnvironment: { tier: 'cloud' },
    });
    expect(() =>
      resolveLocalCloudGuide({
        packageDir: rootDir,
        repositoryPath: root,
        grafanaUrl: 'http://localhost:3000',
        currentTier: 'cloud',
        cloudUrl: 'https://learn.grafana.net/',
        verbose: false,
        cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
      })
    ).toThrow('does not resolve to a known package or capability');
    expect(existsSync(catalogPath)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('indexes uncommitted root and prerequisite bytes by manifest ID, not directory name or published content', async () => {
    await buildCurrentCatalog();
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
    expect(catalog['cloud-root'].path).toBe('renamed-directory/');
    expect(catalog['cloud-root'].depends).toEqual(['prerequisite']);

    const resolution = resolveRoot();
    expect(
      resolution.guides.map((guide) => ({
        id: JSON.parse(guide.content).id,
        digest: contentDigest(guide.content),
      }))
    ).toEqual([
      { id: 'prerequisite', digest: contentDigest(readFileSync(join(prerequisiteDir, 'content.json'), 'utf8')) },
      { id: 'cloud-root', digest: contentDigest(readFileSync(join(rootDir, 'content.json'), 'utf8')) },
    ]);
    expect(resolution.guides[0]?.content).toContain('Working prerequisite content');
    expect(resolution.guides[1]?.content).toContain('Working root content');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rebuilds changed prerequisite dependencies and target requirements from that checkout', async () => {
    const setupDir = join(root, 'setup');
    mkdirSync(setupDir);
    writeJson(join(setupDir, 'manifest.json'), {
      id: 'setup',
      type: 'guide',
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(setupDir, 'content.json'), {
      id: 'setup',
      title: 'Working setup',
      blocks: [{ type: 'markdown', content: 'Unpublished setup' }],
    });
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      depends: ['setup'],
      testEnvironment: { tier: 'cloud', minVersion: '12.0.0', plugins: ['required-plugin'] },
    });

    await buildCurrentCatalog();
    const resolution = resolveRoot();
    expect(resolution.guides.map((guide) => JSON.parse(guide.content).id)).toEqual([
      'setup',
      'prerequisite',
      'cloud-root',
    ]);
    expect(resolution.packageMetaById.get('prerequisite')?.plugins).toEqual(['required-plugin']);
    expect(resolution.guides[0]?.content).toContain('Unpublished setup');
    expect(JSON.parse(readFileSync(catalogPath, 'utf8'))['prerequisite']).toMatchObject({
      depends: ['setup'],
      testEnvironment: { minVersion: '12.0.0', plugins: ['required-plugin'] },
    });
  });

  it('refuses stale repository metadata rather than falling back to a remote dependency', async () => {
    await buildCurrentCatalog();
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      depends: ['unpublished-new-guide'],
      testEnvironment: { tier: 'cloud' },
    });
    const previousFetch = global.fetch;
    const fetchSpy = jest.fn(() => {
      throw new Error('Remote content requested');
    });
    Object.defineProperty(global, 'fetch', { configurable: true, value: fetchSpy });
    try {
      expect(resolveRoot).toThrow('does not resolve to a known package or capability');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (previousFetch) {
        Object.defineProperty(global, 'fetch', { configurable: true, value: previousFetch });
      } else {
        delete (global as Partial<typeof global>).fetch;
      }
    }
  });

  it('does not let stale provides metadata redirect the selected prerequisite', async () => {
    const decoyDir = join(root, 'decoy-provider');
    mkdirSync(decoyDir);
    writeJson(join(rootDir, 'manifest.json'), {
      id: 'cloud-root',
      type: 'guide',
      depends: ['database-ready'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(rootDir, 'content.json'), {
      id: 'cloud-root',
      title: 'Working root',
      blocks: [{ type: 'markdown', content: 'Working root content' }],
    });
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      provides: ['database-ready'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(decoyDir, 'manifest.json'), {
      id: 'decoy-provider',
      type: 'guide',
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(decoyDir, 'content.json'), {
      id: 'decoy-provider',
      title: 'Decoy provider',
      blocks: [{ type: 'markdown', content: 'Decoy content' }],
    });
    await buildCurrentCatalog();
    const staleCatalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Record<string, any>;
    staleCatalog.prerequisite.provides = [];
    staleCatalog['decoy-provider'].provides = ['database-ready'];
    writeJson(catalogPath, staleCatalog);

    const resolution = resolveRoot();

    expect(resolution.guides.map((guide) => JSON.parse(guide.content).id)).toContain('prerequisite');
    expect(resolution.guides.map((guide) => JSON.parse(guide.content).id)).not.toContain('decoy-provider');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resolves path milestones directly from a checkout directory without an index', () => {
    const pathDir = join(root, 'selected-path');
    mkdirSync(pathDir);
    writeJson(join(pathDir, 'manifest.json'), {
      id: 'selected-path',
      type: 'path',
      milestones: ['prerequisite'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(pathDir, 'content.json'), { id: 'selected-path', title: 'Selected path', blocks: [] });

    const resolution = resolveLocalMetapackage({
      packageDir: pathDir,
      repositoryPath: root,
      grafanaUrl: 'http://localhost:3000',
      currentTier: 'cloud',
      cloudUrl: 'https://learn.grafana.net/',
      verbose: false,
      cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
    });
    expect(resolution?.guides.map((guide) => JSON.parse(guide.content).id)).toEqual(['prerequisite']);
    expect(existsSync(catalogPath)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not let stale nested path milestones select a different local leaf', async () => {
    const pathDir = join(root, 'selected-path');
    const nestedPathDir = join(root, 'nested-path');
    const decoyDir = join(root, 'stale-leaf');
    mkdirSync(pathDir);
    mkdirSync(nestedPathDir);
    mkdirSync(decoyDir);
    writeJson(join(pathDir, 'manifest.json'), {
      id: 'selected-path',
      type: 'path',
      milestones: ['nested-path'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(pathDir, 'content.json'), { id: 'selected-path', title: 'Selected path', blocks: [] });
    writeJson(join(nestedPathDir, 'manifest.json'), {
      id: 'nested-path',
      type: 'path',
      milestones: ['prerequisite'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(nestedPathDir, 'content.json'), {
      id: 'nested-path',
      title: 'Nested path',
      blocks: [],
    });
    writeJson(join(decoyDir, 'manifest.json'), {
      id: 'stale-leaf',
      type: 'guide',
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(decoyDir, 'content.json'), {
      id: 'stale-leaf',
      title: 'Stale leaf',
      blocks: [{ type: 'markdown', content: 'Stale content' }],
    });
    await buildCurrentCatalog();
    const staleCatalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Record<string, any>;
    staleCatalog['nested-path'].milestones = ['stale-leaf'];
    writeJson(catalogPath, staleCatalog);

    const resolution = resolveLocalMetapackage({
      packageDir: pathDir,
      repositoryPath: catalogPath,
      grafanaUrl: 'http://localhost:3000',
      currentTier: 'cloud',
      cloudUrl: 'https://learn.grafana.net/',
      verbose: false,
      cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
    });

    expect(resolution?.guides.map((guide) => JSON.parse(guide.content).id)).toContain('prerequisite');
    expect(resolution?.guides.map((guide) => JSON.parse(guide.content).id)).not.toContain('stale-leaf');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not let stale startingLocation metadata replace the checkout manifest value', async () => {
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      testEnvironment: { tier: 'cloud' },
      startingLocation: '/working-checkout',
    });
    await buildCurrentCatalog();
    const staleCatalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Record<string, any>;
    staleCatalog.prerequisite.startingLocation = '/stale-index';
    writeJson(catalogPath, staleCatalog);

    const resolution = resolveRoot();

    expect(resolution.packageMetaById.get('prerequisite')?.startingLocation).toBe('/working-checkout');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['selected root', 'prerequisite'] as const)('reports the actual build error for a dropped %s', (selected) => {
    const dir = selected === 'selected root' ? rootDir : prerequisiteDir;
    const id = selected === 'selected root' ? 'cloud-root' : 'prerequisite';
    writeJson(join(dir, 'content.json'), { id: 'wrong-id', title: 'Wrong ID', blocks: [] });

    expect(() => resolveRoot(root)).toThrow(`ID mismatch: content.json has "wrong-id", manifest.json has "${id}"`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['ID mismatch', 'missing content', 'invalid content'] as const)(
    'does not replace a dependency with %s by an alternative',
    (failure) => {
      writeJson(join(rootDir, 'manifest.json'), {
        id: 'cloud-root',
        type: 'guide',
        depends: [['prerequisite', 'alternative']],
        testEnvironment: { tier: 'cloud' },
      });
      addDuplicatePackage('alternative-directory', 'alternative');
      if (failure === 'ID mismatch') {
        writeJson(join(prerequisiteDir, 'content.json'), { id: 'wrong-id', title: 'Wrong ID', blocks: [] });
      } else if (failure === 'missing content') {
        rmSync(join(prerequisiteDir, 'content.json'));
      } else {
        writeFileSync(join(prerequisiteDir, 'content.json'), '{');
      }

      expect(() => resolveRoot(root)).toThrow(/prerequisite: .*content.json/);
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it('does not replace a dropped capability provider with another provider', () => {
    writeJson(join(rootDir, 'manifest.json'), {
      id: 'cloud-root',
      type: 'guide',
      depends: ['dashboard-ready'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(prerequisiteDir, 'manifest.json'), {
      id: 'prerequisite',
      type: 'guide',
      provides: ['dashboard-ready'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(prerequisiteDir, 'content.json'), { id: 'wrong-id', title: 'Wrong ID', blocks: [] });
    addDuplicatePackage('alternative-directory', 'alternative', ['dashboard-ready']);

    expect(() => resolveRoot(root)).toThrow(
      'ID mismatch: content.json has "wrong-id", manifest.json has "prerequisite"'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['guide', 'path', 'journey'] as const)(
    'rejects build errors in a transitive dependency alternative of a selected %s',
    (type) => {
      writeJson(join(rootDir, 'manifest.json'), {
        id: 'cloud-root',
        type,
        ...(type === 'guide' ? { depends: ['prerequisite'] } : { milestones: ['prerequisite'] }),
        testEnvironment: { tier: 'cloud' },
      });
      writeJson(join(prerequisiteDir, 'manifest.json'), {
        id: 'prerequisite',
        type: 'guide',
        depends: [['broken', 'alternative']],
        testEnvironment: { tier: 'cloud' },
      });
      addDuplicatePackage('alternative-directory', 'alternative');
      addDuplicatePackage('broken-directory', 'broken');
      writeJson(join(root, 'broken-directory', 'content.json'), { id: 'wrong-id', title: 'Wrong ID', blocks: [] });
      const resolveSelected = () =>
        type === 'guide'
          ? resolveRoot(root)
          : resolveLocalMetapackage({
              packageDir: rootDir,
              repositoryPath: root,
              grafanaUrl: 'http://localhost:3000',
              currentTier: 'cloud',
              cloudUrl: 'https://learn.grafana.net/',
              verbose: false,
              cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
            });

      expect(resolveSelected).toThrow('broken-directory: ID mismatch');
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it.each(['content ID', 'manifest ID'] as const)(
    'rejects a selected ID also named as the %s of a dropped package',
    (identity) => {
      const brokenDir = join(root, 'broken-package');
      mkdirSync(brokenDir);
      writeJson(join(brokenDir, 'manifest.json'), {
        id: identity === 'manifest ID' ? 'cloud-root' : 'other-id',
        type: 'guide',
        testEnvironment: { tier: 'cloud' },
      });
      writeJson(join(brokenDir, 'content.json'), {
        id: identity === 'content ID' ? 'cloud-root' : 'other-id',
        title: 'Broken package',
        blocks: [],
      });

      expect(() => resolveRoot(root)).toThrow('broken-package: ID mismatch');
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it.each(['path', 'journey'] as const)('reports a dropped nested milestone build error in a selected %s', (type) => {
    const pathDir = join(root, 'selected-path');
    const nestedDir = join(root, 'nested-path');
    mkdirSync(pathDir);
    mkdirSync(nestedDir);
    writeJson(join(pathDir, 'manifest.json'), {
      id: 'selected-path',
      type,
      milestones: ['nested-path'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(pathDir, 'content.json'), { id: 'selected-path', title: 'Selected path', blocks: [] });
    writeJson(join(nestedDir, 'manifest.json'), {
      id: 'nested-path',
      type: 'path',
      milestones: ['prerequisite'],
      testEnvironment: { tier: 'cloud' },
    });
    writeJson(join(nestedDir, 'content.json'), { id: 'nested-path', title: 'Nested path', blocks: [] });
    writeJson(join(prerequisiteDir, 'content.json'), { id: 'wrong-id', title: 'Wrong ID', blocks: [] });

    expect(() =>
      resolveLocalMetapackage({
        packageDir: pathDir,
        repositoryPath: root,
        grafanaUrl: 'http://localhost:3000',
        currentTier: 'cloud',
        cloudUrl: 'https://learn.grafana.net/',
        verbose: false,
        cloudTargetCapabilities: { sharedStackUrls: [], isolatedStack: true },
      })
    ).toThrow('ID mismatch: content.json has "wrong-id", manifest.json has "prerequisite"');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores unrelated package build errors when the selected checkout graph is valid', async () => {
    const unrelatedDir = join(root, 'unrelated-invalid-package');
    mkdirSync(unrelatedDir);
    writeJson(join(unrelatedDir, 'manifest.json'), { id: 'unrelated-invalid', type: 'guide' });
    const { repository, errors } = await buildRepository(root);
    expect(errors).toHaveLength(1);
    writeJson(catalogPath, repository);

    const resolution = resolveRoot();

    expect(resolution.guides.map((guide) => JSON.parse(guide.content).id)).toEqual(['prerequisite', 'cloud-root']);
    expect(warn).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['guide', 'path'] as const)(
    'warns about an alternative without a usable ID and runs the other one for a selected %s',
    (type) => {
      writeJson(join(rootDir, 'manifest.json'), {
        id: 'cloud-root',
        type,
        ...(type === 'guide' ? { depends: [['broken', 'prerequisite']] } : { milestones: ['leaf'] }),
        testEnvironment: { tier: 'cloud' },
      });
      if (type === 'path') {
        addDuplicatePackage('leaf', 'leaf');
        writeJson(join(root, 'leaf', 'manifest.json'), {
          id: 'leaf',
          type: 'guide',
          depends: [['broken', 'prerequisite']],
          testEnvironment: { tier: 'cloud' },
        });
      }
      addUnidentifiedPackage('a-broken');

      const ids = resolveSelected(type)?.guides.map((guide) => JSON.parse(guide.content).id);

      expect(ids).toEqual(['prerequisite', type === 'guide' ? 'cloud-root' : 'leaf']);
      expect(warn.mock.calls).toEqual([
        [
          '⚠️  1 package in this checkout has no usable ID and was not checked:\n' +
            `   a-broken: Invalid JSON in: ${join(root, 'a-broken', 'content.json')}`,
        ],
      ]);
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it('runs a valid package whose ID is the directory name of a broken one', () => {
    addUnidentifiedPackage('cloud-root');

    expect(resolveRoot(root).guides.map((guide) => JSON.parse(guide.content).id)).toEqual([
      'prerequisite',
      'cloud-root',
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0].split('\n')).toEqual([
      '⚠️  1 package in this checkout has no usable ID and was not checked:',
      `   cloud-root: Invalid JSON in: ${join(root, 'cloud-root', 'content.json')}`,
    ]);
  });

  it.each([
    [10, []],
    [15, ['   ...and 5 more']],
  ])('lists at most 10 of %i packages without a usable ID', (count, tail) => {
    for (let index = 0; index < count; index++) {
      addUnidentifiedPackage(`broken-${String(index).padStart(2, '0')}`);
    }

    resolveRoot(root);

    const lines: string[] = warn.mock.calls[0][0].split('\n');
    expect(lines[0]).toBe(`⚠️  ${count} packages in this checkout have no usable ID and were not checked:`);
    expect(lines.slice(1, 11).map((line) => line.split(':')[0]?.trim())).toEqual(
      Array.from({ length: 10 }, (_, index) => `broken-0${index}`)
    );
    expect(lines.slice(11)).toEqual(tail);
  });

  it.each(['guide', 'path'] as const)(
    'keeps the plan failure of a selected %s first and limits the build errors after it',
    (type) => {
      writeJson(join(rootDir, 'manifest.json'), {
        id: 'cloud-root',
        type,
        ...(type === 'guide' ? { depends: ['missing-package'] } : { milestones: ['missing-package'] }),
        testEnvironment: { tier: 'cloud' },
      });
      for (let index = 0; index < 12; index++) {
        addUnidentifiedPackage(`broken-${String(index).padStart(2, '0')}`);
      }

      let message = '';
      try {
        resolveSelected(type);
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toMatch(/^Failed to plan guide execution: [^;]*missing-package[^;]*; broken-00: /);
      expect(message).toMatch(/; broken-09: [^;]*; \.\.\.and 2 more$/);
      expect(message).not.toContain('broken-10');
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it('limits the build errors after a root package that is missing from the index', () => {
    const outsideCatalog = join(root, 'scripts', 'selected');
    mkdirSync(outsideCatalog, { recursive: true });
    writeJson(join(outsideCatalog, 'manifest.json'), {
      id: 'outside-catalog',
      type: 'guide',
      testEnvironment: { tier: 'cloud' },
    });
    for (let index = 0; index < 12; index++) {
      addUnidentifiedPackage(`broken-${String(index).padStart(2, '0')}`);
    }
    rootDir = outsideCatalog;

    expect(() => resolveRoot(root)).toThrow(
      /^Root package "outside-catalog" is missing from the repository index\.\nbroken-00: [\s\S]*\nbroken-09: .*\n\.\.\.and 2 more$/
    );
  });

  it('does not write an executable catalog when the trusted builder finds an invalid selected package', async () => {
    writeJson(join(prerequisiteDir, 'content.json'), {
      id: 'unexpected-id',
      title: 'Mismatched prerequisite',
      blocks: [],
    });
    const built = await buildRepository(root);
    expect(built.errors).toContain(
      'prerequisite: ID mismatch: content.json has "unexpected-id", manifest.json has "prerequisite"'
    );
    const result = await runBuildRepository({ root, output: catalogPath, exclude: [] });
    expect(result).toMatchObject({ status: 'error', code: 'BUILD_FAILED' });
    expect(existsSync(catalogPath)).toBe(false);
    expect(resolveRoot).toThrow('Repository index not found');
  });
});
