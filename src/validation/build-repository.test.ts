/**
 * Build Repository Integration Tests (Layer 1)
 *
 * Tests the build-repository command against sample package trees.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { buildRepository } from '../cli/commands/build-repository';
import { COMMANDER_COMMANDS } from '../cli/cli-commands';
import { GuideTargetingSchema, RepositoryEntrySchema, RepositoryJsonSchema } from '../types/package.schema';

const buildRepositoryCommand = COMMANDER_COMMANDS.get('build-repository')!;

jest.mock('prettier', () => ({
  resolveConfig: async () => ({}),
  format: async (source: string) => source,
}));

function createTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-build-repo-'));
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

/** Known dropped targeting fields; keep this shrink-only baseline explicit. */
const KNOWN_DROPPED_TARGETING_FIELDS: readonly string[] = [];

describe('buildRepository', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = createTmpDir();
  });

  afterEach(async () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should return empty repository for empty directory', async () => {
    const { repository, warnings, errors, duplicateIds } = await buildRepository(tmpDir);
    expect(Object.keys(repository)).toHaveLength(0);
    expect(warnings.length).toBeGreaterThan(0);
    expect(errors).toHaveLength(0);
    expect(duplicateIds).toEqual([]);
  });

  it.each(['mismatched ID', 'missing content', 'invalid content'] as const)(
    'indexes build errors by declared IDs and capabilities for a package with %s',
    async (failure) => {
      const packageDir = path.join(tmpDir, 'renamed-directory');
      writeJson(path.join(packageDir, 'manifest.json'), {
        id: 'manifest-id',
        type: 'guide',
        provides: ['dashboard-ready'],
      });
      if (failure === 'mismatched ID') {
        writeJson(path.join(packageDir, 'content.json'), { id: 'content-id', title: 'Mismatched content', blocks: [] });
      } else if (failure === 'invalid content') {
        fs.writeFileSync(path.join(packageDir, 'content.json'), '{');
      }

      const { repository, errors, errorsByReference } = await buildRepository(tmpDir);

      expect(repository).toEqual({});
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('renamed-directory:');
      expect([...errorsByReference.keys()].sort()).toEqual(
        failure === 'mismatched ID'
          ? ['content-id', 'dashboard-ready', 'manifest-id']
          : ['dashboard-ready', 'manifest-id']
      );
      for (const messages of errorsByReference.values()) {
        expect(messages).toEqual(errors);
      }
    }
  );

  it.each([
    ['missing content and an unreadable manifest', undefined, '{'],
    ['invalid content and a manifest without an ID', '{', JSON.stringify({ type: 'guide' })],
  ] as const)(
    'keeps the errors of a package with %s apart from the ones an ID can name',
    async (_, content, manifest) => {
      const packageDir = path.join(tmpDir, 'nested', 'broken');
      fs.mkdirSync(packageDir, { recursive: true });
      fs.writeFileSync(path.join(packageDir, 'manifest.json'), manifest);
      if (content !== undefined) {
        fs.writeFileSync(path.join(packageDir, 'content.json'), content);
      }
      writeJson(path.join(tmpDir, 'identified', 'manifest.json'), { id: 'identified', type: 'guide' });

      const { errors, errorsByReference, unidentifiedErrors } = await buildRepository(tmpDir);

      expect(errors).toHaveLength(2);
      expect([...errorsByReference.keys()]).toEqual(['identified']);
      expect(unidentifiedErrors).toEqual([expect.stringMatching(/^nested\/broken: .*content\.json/)]);
      expect(errors).toContain(unidentifiedErrors[0]);
    }
  );

  it('should skip content-only directories without manifest.json', async () => {
    writeJson(path.join(tmpDir, 'welcome-to-grafana', 'content.json'), {
      id: 'welcome-to-grafana',
      title: 'Welcome to Grafana',
      blocks: [{ type: 'markdown', content: '# Welcome' }],
    });

    writeJson(path.join(tmpDir, 'first-dashboard', 'content.json'), {
      id: 'first-dashboard',
      title: 'Create your first dashboard',
      blocks: [],
    });

    const { repository, warnings, errors } = await buildRepository(tmpDir);

    expect(errors).toHaveLength(0);
    expect(Object.keys(repository)).toHaveLength(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('should build repository from packages with manifest.json', async () => {
    writeJson(path.join(tmpDir, 'prometheus-101', 'content.json'), {
      id: 'prometheus-101',
      title: 'Prometheus & Grafana 101',
      blocks: [],
    });

    writeJson(path.join(tmpDir, 'prometheus-101', 'manifest.json'), {
      id: 'prometheus-101',
      type: 'guide',
      description: 'Learn Prometheus and Grafana',
      category: 'data-availability',
      startingLocation: '/connections',
      depends: ['welcome-to-grafana'],
      provides: ['datasource-configured'],
    });

    const { repository, errors, duplicateIds } = await buildRepository(tmpDir);

    expect(errors).toHaveLength(0);
    expect(duplicateIds).toEqual([]);
    expect(Object.keys(repository)).toHaveLength(1);

    const entry = repository['prometheus-101'];
    expect(entry).toBeDefined();
    expect(entry!.type).toBe('guide');
    expect(entry!.description).toBe('Learn Prometheus and Grafana');
    expect(entry!.category).toBe('data-availability');
    expect(entry!.depends).toEqual(['welcome-to-grafana']);
    expect(entry!.provides).toEqual(['datasource-configured']);
  });

  it('should round-trip every declared targeting field into repository entries', async () => {
    const targeting = Object.fromEntries(
      Object.keys(GuideTargetingSchema.shape).map((field) => [field, { tripwire: field }])
    );

    writeJson(path.join(tmpDir, 'targeting-tripwire', 'content.json'), {
      id: 'targeting-tripwire',
      title: 'Targeting tripwire',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'targeting-tripwire', 'manifest.json'), {
      id: 'targeting-tripwire',
      type: 'guide',
      targeting,
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const emitted = repository['targeting-tripwire']?.targeting as Record<string, unknown> | undefined;
    expect(emitted).toBeDefined();

    const dropped = Object.keys(targeting).filter((field) => !Object.hasOwn(emitted ?? {}, field));
    expect(dropped).toEqual(KNOWN_DROPPED_TARGETING_FIELDS);

    for (const [field, value] of Object.entries(targeting)) {
      if (!KNOWN_DROPPED_TARGETING_FIELDS.includes(field)) {
        expect(emitted).toHaveProperty(field, value);
      }
    }
  });

  it('should denormalize manifest metadata into repository entries', async () => {
    writeJson(path.join(tmpDir, 'test-guide', 'content.json'), {
      id: 'test-guide',
      title: 'Test guide',
      blocks: [],
    });

    writeJson(path.join(tmpDir, 'test-guide', 'manifest.json'), {
      id: 'test-guide',
      type: 'guide',
      description: 'A test guide',
      category: 'testing',
      startingLocation: '/test',
      depends: ['dep-a', ['dep-b', 'dep-c']],
      recommends: ['rec-a'],
      suggests: ['sug-a'],
      provides: ['test-capability'],
      conflicts: ['old-test'],
      replaces: ['legacy-test'],
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const entry = repository['test-guide'];
    expect(entry).toBeDefined();
    expect(entry!.description).toBe('A test guide');
    expect(entry!.category).toBe('testing');
    expect(entry!.startingLocation).toBe('/test');
    expect(entry!.depends).toEqual(['dep-a', ['dep-b', 'dep-c']]);
    expect(entry!.recommends).toEqual(['rec-a']);
    expect(entry!.suggests).toEqual(['sug-a']);
    expect(entry!.provides).toEqual(['test-capability']);
    expect(entry!.conflicts).toEqual(['old-test']);
    expect(entry!.replaces).toEqual(['legacy-test']);
  });

  it('preserves omitted and explicit root starting locations', async () => {
    for (const id of ['omitted-location', 'explicit-root']) {
      writeJson(path.join(tmpDir, id, 'content.json'), {
        id,
        title: id,
        blocks: [],
      });
    }
    writeJson(path.join(tmpDir, 'omitted-location', 'manifest.json'), {
      id: 'omitted-location',
      type: 'guide',
    });
    writeJson(path.join(tmpDir, 'explicit-root', 'manifest.json'), {
      id: 'explicit-root',
      type: 'guide',
      startingLocation: '/',
    });

    const { repository, errors } = await buildRepository(tmpDir);

    expect(errors).toHaveLength(0);
    expect(repository['omitted-location']).not.toHaveProperty('startingLocation');
    expect(repository['explicit-root']?.startingLocation).toBe('/');
  });

  it('should error on ID mismatch between content and manifest', async () => {
    writeJson(path.join(tmpDir, 'mismatched', 'content.json'), {
      id: 'content-id',
      title: 'Test',
      blocks: [],
    });

    writeJson(path.join(tmpDir, 'mismatched', 'manifest.json'), {
      id: 'manifest-id',
      type: 'guide',
    });

    const { errors } = await buildRepository(tmpDir);
    expect(errors.some((e) => e.includes('ID mismatch'))).toBe(true);
  });

  it('should error on duplicate package IDs', async () => {
    writeJson(path.join(tmpDir, 'pkg-a', 'content.json'), {
      id: 'duplicate-id',
      title: 'Package A',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'pkg-a', 'manifest.json'), {
      id: 'duplicate-id',
      type: 'guide',
    });

    writeJson(path.join(tmpDir, 'pkg-b', 'content.json'), {
      id: 'duplicate-id',
      title: 'Package B',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'pkg-b', 'manifest.json'), {
      id: 'duplicate-id',
      type: 'guide',
    });

    writeJson(path.join(tmpDir, 'pkg-c', 'content.json'), {
      id: 'duplicate-id',
      title: 'Package C',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'pkg-c', 'manifest.json'), {
      id: 'duplicate-id',
      type: 'guide',
    });

    const { errors, duplicateIds } = await buildRepository(tmpDir);
    expect(errors).toEqual([
      'Duplicate package ID "duplicate-id" in pkg-b',
      'Duplicate package ID "duplicate-id" in pkg-c',
    ]);
    expect(duplicateIds).toEqual(['duplicate-id']);
  });

  it('should warn on invalid manifest but still include content-only entry', async () => {
    writeJson(path.join(tmpDir, 'bad-manifest', 'content.json'), {
      id: 'bad-manifest',
      title: 'Guide with bad manifest',
      blocks: [],
    });

    writeJson(path.join(tmpDir, 'bad-manifest', 'manifest.json'), {
      type: 'invalid-type',
    });

    const { repository, warnings } = await buildRepository(tmpDir);
    expect(warnings.length).toBeGreaterThan(0);
    expect(repository['bad-manifest']).toBeDefined();
    expect(repository['bad-manifest']!.type).toBe('guide');
  });

  it('should skip non-directory entries', async () => {
    writeJson(path.join(tmpDir, 'guide-a', 'content.json'), {
      id: 'guide-a',
      title: 'Guide A',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-a', 'manifest.json'), {
      id: 'guide-a',
      type: 'guide',
    });

    fs.writeFileSync(path.join(tmpDir, 'stray-file.json'), '{}', 'utf-8');

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(Object.keys(repository)).toHaveLength(1);
    expect(repository['guide-a']).toBeDefined();
  });

  it('should skip directories without manifest.json', async () => {
    fs.mkdirSync(path.join(tmpDir, 'empty-dir'));
    writeJson(path.join(tmpDir, 'valid-guide', 'content.json'), {
      id: 'valid-guide',
      title: 'Valid guide',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'valid-guide', 'manifest.json'), {
      id: 'valid-guide',
      type: 'guide',
    });
    writeJson(path.join(tmpDir, 'content-only', 'content.json'), {
      id: 'content-only',
      title: 'Content only',
      blocks: [],
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(Object.keys(repository)).toHaveLength(1);
  });

  it('should discover package directories recursively and emit nested relative paths', async () => {
    writeJson(path.join(tmpDir, 'journeys', 'infra-alerting', 'content.json'), {
      id: 'infra-alerting',
      title: 'Infrastructure alerting',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'journeys', 'infra-alerting', 'manifest.json'), {
      id: 'infra-alerting',
      type: 'journey',
      milestones: ['infra-alerting-find-data'],
    });

    writeJson(path.join(tmpDir, 'journeys', 'infra-alerting', 'steps', 'find-data', 'content.json'), {
      id: 'infra-alerting-find-data',
      title: 'Find data',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'journeys', 'infra-alerting', 'steps', 'find-data', 'manifest.json'), {
      id: 'infra-alerting-find-data',
      type: 'guide',
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(repository['infra-alerting']?.path).toBe('journeys/infra-alerting/');
    expect(repository['infra-alerting-find-data']?.path).toBe('journeys/infra-alerting/steps/find-data/');
  });

  it('should not recurse into assets subdirectories when discovering manifests', async () => {
    writeJson(path.join(tmpDir, 'guide-a', 'content.json'), {
      id: 'guide-a',
      title: 'Guide A',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-a', 'manifest.json'), {
      id: 'guide-a',
      type: 'guide',
    });

    // If assets/ were traversed, this would be picked up and cause a missing content.json error.
    writeJson(path.join(tmpDir, 'guide-a', 'assets', 'shadow', 'manifest.json'), {
      id: 'shadow',
      type: 'guide',
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(repository['guide-a']).toBeDefined();
    expect(repository['shadow']).toBeUndefined();
  });

  it('should handle path-type packages with milestones', async () => {
    writeJson(path.join(tmpDir, 'getting-started', 'content.json'), {
      id: 'getting-started',
      title: 'Getting started path',
      blocks: [],
    });

    writeJson(path.join(tmpDir, 'getting-started', 'manifest.json'), {
      id: 'getting-started',
      type: 'path',
      milestones: ['welcome-to-grafana', 'first-dashboard'],
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const entry = repository['getting-started'];
    expect(entry).toBeDefined();
    expect(entry!.type).toBe('path');
    expect(entry!.milestones).toEqual(['welcome-to-grafana', 'first-dashboard']);
  });

  it('should omit empty dependency arrays from entries', async () => {
    writeJson(path.join(tmpDir, 'no-deps', 'content.json'), {
      id: 'no-deps',
      title: 'No dependencies',
      blocks: [],
    });

    writeJson(path.join(tmpDir, 'no-deps', 'manifest.json'), {
      id: 'no-deps',
      type: 'guide',
      depends: [],
      recommends: [],
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const entry = repository['no-deps'];
    expect(entry).toBeDefined();
    expect(entry!.depends).toBeUndefined();
    expect(entry!.recommends).toBeUndefined();
  });

  it('should forward unknown top-level manifest keys into the repository entry', async () => {
    writeJson(path.join(tmpDir, 'guide-with-extensions', 'content.json'), {
      id: 'guide-with-extensions',
      title: 'Guide with extensions',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-with-extensions', 'manifest.json'), {
      id: 'guide-with-extensions',
      type: 'guide',
      priority: 15,
      owningTeam: 'enablement',
      flags: ['beta', 'internal'],
    });

    const { repository, warnings, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const entry = repository['guide-with-extensions'];
    expect(entry).toBeDefined();
    expect(entry!.priority).toBe(15);
    expect(entry!.owningTeam).toBe('enablement');
    expect(entry!.flags).toEqual(['beta', 'internal']);
    expect(warnings).toHaveLength(0);
  });

  // `stats` and `estimatedMinutes` were this suite's examples of unknown keys
  // until #1682 and this branch's own manifest-schema change respectively
  // declared them on the manifest schema. They are now NAMED fields, so the
  // extension forwarding skips them and `build-repository` has to carry them
  // deliberately — the case that silently dropped the stamp from
  // repository.json when only half of that landed.
  it('should carry a well-formed estimatedMinutes value onto the entry as a named field', async () => {
    writeJson(path.join(tmpDir, 'guide-with-estimate', 'content.json'), {
      id: 'guide-with-estimate',
      title: 'Guide with an estimate',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-with-estimate', 'manifest.json'), {
      id: 'guide-with-estimate',
      type: 'guide',
      estimatedMinutes: 15,
    });

    const { repository, info, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(repository['guide-with-estimate']?.estimatedMinutes).toBe(15);
    // Named, so it is not announced as a forwarded extension field.
    expect(info).toEqual([]);
  });

  it('should carry minGrafanaVersion onto the entry as a named field', async () => {
    writeJson(path.join(tmpDir, 'guide-with-floor', 'content.json'), {
      id: 'guide-with-floor',
      title: 'Guide with a floor',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-with-floor', 'manifest.json'), {
      id: 'guide-with-floor',
      type: 'guide',
      minGrafanaVersion: '13.2.0',
    });

    const { repository, info, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(repository['guide-with-floor']?.minGrafanaVersion).toBe('13.2.0');
    // Named, so it is not announced as a forwarded extension field.
    expect(info).toEqual([]);
  });

  it('should not copy the advisory manifest translations list into the entry, and report it as info', async () => {
    writeJson(path.join(tmpDir, 'guide-with-translations', 'content.json'), {
      id: 'guide-with-translations',
      title: 'Guide with translations',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-with-translations', 'manifest.json'), {
      id: 'guide-with-translations',
      type: 'guide',
      translations: ['ja'],
    });

    const { repository, info, errors, compiled } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(repository['guide-with-translations']).not.toHaveProperty('translations');
    expect(compiled).toEqual([
      { packageDir: path.join(tmpDir, 'guide-with-translations'), files: new Map(), hasSidecars: false },
    ]);
    expect(info).toEqual([
      'guide-with-translations: manifest translations lists "ja", which is not available; the build is authoritative',
    ]);
  });

  it('should carry a well-formed stats stamp onto the entry as a named field', async () => {
    const stamp = {
      version: 1,
      blockCount: 12,
      sectionCount: 3,
      completableBlockCount: 7,
      finalCompletablePosition: 11,
    };
    writeJson(path.join(tmpDir, 'guide-with-stats-stamp', 'content.json'), {
      id: 'guide-with-stats-stamp',
      title: 'Guide with a stats stamp',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-with-stats-stamp', 'manifest.json'), {
      id: 'guide-with-stats-stamp',
      type: 'guide',
      stats: stamp,
    });

    const { repository, info, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(repository['guide-with-stats-stamp']?.stats).toEqual(stamp);
    // Named, so it is not announced as a forwarded extension field.
    expect(info).toEqual([]);
  });

  // The manifest schema catches a malformed stamp, so a wrong denominator never
  // reaches repository.json in the first place.
  it('should drop a malformed stats stamp rather than publishing a wrong denominator', async () => {
    writeJson(path.join(tmpDir, 'guide-with-bad-stats', 'content.json'), {
      id: 'guide-with-bad-stats',
      title: 'Guide with a bad stats stamp',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-with-bad-stats', 'manifest.json'), {
      id: 'guide-with-bad-stats',
      type: 'guide',
      stats: { steps: 4, blocks: 12, sections: 3 },
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(repository['guide-with-bad-stats']?.stats).toBeUndefined();
  });

  it('should survive a repository.json serialization round-trip with unknown keys intact', async () => {
    writeJson(path.join(tmpDir, 'guide-with-stats', 'content.json'), {
      id: 'guide-with-stats',
      title: 'Guide with stats',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'guide-with-stats', 'manifest.json'), {
      id: 'guide-with-stats',
      type: 'guide',
      owningTeam: 'enablement',
    });

    writeJson(path.join(tmpDir, 'journey-with-stats', 'content.json'), {
      id: 'journey-with-stats',
      title: 'Journey with stats',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'journey-with-stats', 'manifest.json'), {
      id: 'journey-with-stats',
      type: 'journey',
      milestones: ['guide-with-stats'],
      owningTeam: { name: 'enablement', slack: '#enablement' },
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const roundTripped = RepositoryJsonSchema.parse(JSON.parse(JSON.stringify(repository)));
    expect(roundTripped['guide-with-stats']?.owningTeam).toBe('enablement');
    expect(roundTripped['journey-with-stats']?.owningTeam).toEqual({ name: 'enablement', slack: '#enablement' });
  });

  it('should leave the entry free of extension keys when the manifest has none', async () => {
    writeJson(path.join(tmpDir, 'no-extensions', 'content.json'), {
      id: 'no-extensions',
      title: 'No extensions',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'no-extensions', 'manifest.json'), {
      id: 'no-extensions',
      type: 'guide',
    });

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const entry = repository['no-extensions'];
    expect(entry).toBeDefined();
    expect(entry!.stats).toBeUndefined();

    const declaredEntryFields = new Set(Object.keys(RepositoryEntrySchema.shape));
    expect(Object.keys(entry!).filter((key) => !declaredEntryFields.has(key))).toEqual([]);
  });

  it('should report the extension fields it forwarded so a typo is visible in the build log', async () => {
    writeJson(path.join(tmpDir, 'noisy', 'content.json'), {
      id: 'noisy',
      title: 'Noisy',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'noisy', 'manifest.json'), {
      id: 'noisy',
      type: 'guide',
      owningTeam: 'enablement',
      priority: 15,
    });

    const { info, warnings, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);
    expect(warnings).toHaveLength(0);
    expect(info).toEqual(['noisy: forwarding 2 extension field(s): owningTeam, priority']);
  });

  it('should surface a misspelled known field as a forwarded extension field', async () => {
    writeJson(path.join(tmpDir, 'typo', 'content.json'), {
      id: 'typo',
      title: 'Typo',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'typo', 'manifest.json'), {
      id: 'typo',
      type: 'guide',
      startingLocaton: '/a/grafana-pathfinder-app/foo',
    });

    const { repository, info } = await buildRepository(tmpDir);

    // The typo'd key ships as plausible-looking metadata while the real field
    // never lands at all, which is exactly why the info line matters.
    expect(repository['typo']?.startingLocaton).toBe('/a/grafana-pathfinder-app/foo');
    expect(repository['typo']?.startingLocation).toBeUndefined();
    expect(info).toEqual(['typo: forwarding 1 extension field(s): startingLocaton']);
  });

  it('should report no info line when the manifest carries no extension fields', async () => {
    writeJson(path.join(tmpDir, 'plain', 'content.json'), {
      id: 'plain',
      title: 'Plain',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'plain', 'manifest.json'), {
      id: 'plain',
      type: 'guide',
    });

    const { info } = await buildRepository(tmpDir);
    expect(info).toEqual([]);
  });

  it('should not let manifest keys named after computed entry fields overwrite them', async () => {
    writeJson(path.join(tmpDir, 'collider', 'content.json'), {
      id: 'collider',
      title: 'Title from content.json',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'collider', 'manifest.json'), {
      id: 'collider',
      type: 'guide',
      path: '../../../etc/passwd',
      title: 'Title from manifest.json',
      safeExtension: 'kept',
    });

    const { repository, warnings, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const entry = repository['collider'];
    expect(entry).toBeDefined();
    expect(entry!.path).toBe('collider/');
    expect(entry!.title).toBe('Title from content.json');
    expect(entry!.safeExtension).toBe('kept');
    expect(warnings.filter((w) => w.includes('"path"'))).toHaveLength(1);
    expect(warnings.filter((w) => w.includes('"title"'))).toHaveLength(1);
  });

  it('should not let a manifest __proto__ key pollute the entry prototype', async () => {
    writeJson(path.join(tmpDir, 'proto-manifest', 'content.json'), {
      id: 'proto-manifest',
      title: 'Proto manifest',
      blocks: [],
    });
    fs.writeFileSync(
      path.join(tmpDir, 'proto-manifest', 'manifest.json'),
      '{"id":"proto-manifest","type":"guide","__proto__":{"polluted":true},"safeExtension":"kept"}',
      'utf-8'
    );

    const { repository, errors } = await buildRepository(tmpDir);
    expect(errors).toHaveLength(0);

    const entry = repository['proto-manifest'];
    expect(entry).toBeDefined();
    expect(entry!.safeExtension).toBe('kept');
    // zod's loose parse drops the __proto__ own-key before forwarding, so the
    // reserved-field refusal never has to fire and nothing is polluted.
    expect(Object.getPrototypeOf(entry!)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('should keep known manifest fields validated and their entry mapping unchanged', async () => {
    writeJson(path.join(tmpDir, 'bad-type', 'content.json'), {
      id: 'bad-type',
      title: 'Bad type',
      blocks: [],
    });
    writeJson(path.join(tmpDir, 'bad-type', 'manifest.json'), {
      id: 'bad-type',
      type: 'not-a-package-type',
      anythingGoes: 'here',
    });

    const { repository, warnings } = await buildRepository(tmpDir);

    // A known field that fails validation still degrades to content.json only —
    // the loose top level does not make `type` unvalidated.
    expect(repository['bad-type']?.type).toBe('guide');
    expect(repository['bad-type']?.anythingGoes).toBeUndefined();
    expect(warnings.some((w) => w.includes('manifest.json validation failed'))).toBe(true);
  });

  it('should still reject invalid nested guide content', async () => {
    writeJson(path.join(tmpDir, 'bad-blocks', 'content.json'), {
      id: 'bad-blocks',
      title: 'Bad blocks',
      blocks: [{ type: 'markdown' }],
    });
    writeJson(path.join(tmpDir, 'bad-blocks', 'manifest.json'), {
      id: 'bad-blocks',
      type: 'guide',
      stats: { steps: 1 },
    });

    const { repository, errors } = await buildRepository(tmpDir);

    expect(errors.some((e) => e.includes('content.json validation failed'))).toBe(true);
    expect(repository['bad-blocks']).toBeUndefined();
  });

  it('should handle non-existent root directory', async () => {
    const { repository, warnings } = await buildRepository('/nonexistent/path');
    expect(Object.keys(repository)).toHaveLength(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  describe('exclude option', () => {
    it('should exclude a subtree so its packages are not discovered', async () => {
      writeJson(path.join(tmpDir, 'my-guide', 'content.json'), {
        id: 'my-guide',
        title: 'My guide',
        blocks: [],
      });
      writeJson(path.join(tmpDir, 'my-guide', 'manifest.json'), {
        id: 'my-guide',
        type: 'guide',
      });

      writeJson(path.join(tmpDir, 'vendor', 'other', 'content.json'), {
        id: 'other',
        title: 'Other guide',
        blocks: [],
      });
      writeJson(path.join(tmpDir, 'vendor', 'other', 'manifest.json'), {
        id: 'other',
        type: 'guide',
      });

      const { repository, errors } = await buildRepository(tmpDir, { exclude: ['vendor'] });
      expect(errors).toHaveLength(0);
      expect(Object.keys(repository)).toHaveLength(1);
      expect(repository['my-guide']).toBeDefined();
      expect(repository['other']).toBeUndefined();
    });

    it('should allow multiple excludes', async () => {
      writeJson(path.join(tmpDir, 'keep-a', 'content.json'), { id: 'keep-a', title: 'A', blocks: [] });
      writeJson(path.join(tmpDir, 'keep-a', 'manifest.json'), { id: 'keep-a', type: 'guide' });

      writeJson(path.join(tmpDir, 'skip-one', 'pkg', 'content.json'), { id: 'pkg-one', title: 'One', blocks: [] });
      writeJson(path.join(tmpDir, 'skip-one', 'pkg', 'manifest.json'), { id: 'pkg-one', type: 'guide' });

      writeJson(path.join(tmpDir, 'skip-two', 'pkg', 'content.json'), { id: 'pkg-two', title: 'Two', blocks: [] });
      writeJson(path.join(tmpDir, 'skip-two', 'pkg', 'manifest.json'), { id: 'pkg-two', type: 'guide' });

      const { repository, errors } = await buildRepository(tmpDir, {
        exclude: ['skip-one', 'skip-two'],
      });
      expect(errors).toHaveLength(0);
      expect(Object.keys(repository)).toHaveLength(1);
      expect(repository['keep-a']).toBeDefined();
      expect(repository['pkg-one']).toBeUndefined();
      expect(repository['pkg-two']).toBeUndefined();
    });

    it('should avoid duplicate ID when excluding the other tree', async () => {
      writeJson(path.join(tmpDir, 'first-dashboard', 'content.json'), {
        id: 'first-dashboard',
        title: 'First dashboard (local)',
        blocks: [],
      });
      writeJson(path.join(tmpDir, 'first-dashboard', 'manifest.json'), {
        id: 'first-dashboard',
        type: 'guide',
      });

      writeJson(path.join(tmpDir, 'pathfinder-app', 'src', 'bundled-interactives', 'first-dashboard', 'content.json'), {
        id: 'first-dashboard',
        title: 'First dashboard (bundled)',
        blocks: [],
      });
      writeJson(
        path.join(tmpDir, 'pathfinder-app', 'src', 'bundled-interactives', 'first-dashboard', 'manifest.json'),
        {
          id: 'first-dashboard',
          type: 'guide',
        }
      );

      const withoutExclude = await buildRepository(tmpDir);
      expect(withoutExclude.errors.some((e) => e.includes('Duplicate package ID'))).toBe(true);

      const withExclude = await buildRepository(tmpDir, { exclude: ['pathfinder-app'] });
      expect(withExclude.errors).toHaveLength(0);
      expect(Object.keys(withExclude.repository)).toHaveLength(1);
      expect(withExclude.repository['first-dashboard']?.title).toBe('First dashboard (local)');
    });

    it('should treat exclude as relative to root', async () => {
      writeJson(path.join(tmpDir, 'included', 'content.json'), { id: 'included', title: 'Included', blocks: [] });
      writeJson(path.join(tmpDir, 'included', 'manifest.json'), { id: 'included', type: 'guide' });

      writeJson(path.join(tmpDir, 'nested', 'excluded', 'content.json'), {
        id: 'excluded',
        title: 'Excluded',
        blocks: [],
      });
      writeJson(path.join(tmpDir, 'nested', 'excluded', 'manifest.json'), { id: 'excluded', type: 'guide' });

      const { repository, errors } = await buildRepository(tmpDir, { exclude: ['nested/excluded'] });
      expect(errors).toHaveLength(0);
      expect(repository['included']).toBeDefined();
      expect(repository['excluded']).toBeUndefined();
    });

    it('should not descend into excluded directory but may include siblings', async () => {
      writeJson(path.join(tmpDir, 'sibling-a', 'content.json'), { id: 'sibling-a', title: 'A', blocks: [] });
      writeJson(path.join(tmpDir, 'sibling-a', 'manifest.json'), { id: 'sibling-a', type: 'guide' });

      writeJson(path.join(tmpDir, 'excluded-tree', 'deep', 'pkg', 'content.json'), {
        id: 'deep-pkg',
        title: 'Deep',
        blocks: [],
      });
      writeJson(path.join(tmpDir, 'excluded-tree', 'deep', 'pkg', 'manifest.json'), {
        id: 'deep-pkg',
        type: 'guide',
      });

      writeJson(path.join(tmpDir, 'sibling-b', 'content.json'), { id: 'sibling-b', title: 'B', blocks: [] });
      writeJson(path.join(tmpDir, 'sibling-b', 'manifest.json'), { id: 'sibling-b', type: 'guide' });

      const { repository, errors } = await buildRepository(tmpDir, { exclude: ['excluded-tree'] });
      expect(errors).toHaveLength(0);
      expect(Object.keys(repository)).toHaveLength(2);
      expect(repository['sibling-a']).toBeDefined();
      expect(repository['sibling-b']).toBeDefined();
      expect(repository['deep-pkg']).toBeUndefined();
    });
  });
});

describe('buildRepositoryCommand streams', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should keep stdout parseable JSON and put the forwarded-keys line on stderr', async () => {
    writeJson(path.join(tmpDir, 'noisy', 'content.json'), { id: 'noisy', title: 'Noisy', blocks: [] });
    writeJson(path.join(tmpDir, 'noisy', 'manifest.json'), {
      id: 'noisy',
      type: 'guide',
      owningTeam: 'enablement',
    });

    const stdoutChunks: string[] = [];
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      stdoutChunks.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write);
    const logSpy = jest.spyOn(console, 'log').mockImplementation((line: unknown) => {
      stdoutLines.push(String(line));
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation((line: unknown) => {
      stderrLines.push(String(line));
    });

    try {
      await buildRepositoryCommand.parseAsync([tmpDir], { from: 'user' });
    } finally {
      stdoutSpy.mockRestore();
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }

    expect(JSON.parse(stdoutChunks.join(''))).toEqual((await buildRepository(tmpDir)).repository);
    expect(stdoutLines).toEqual([]);
    expect(stderrLines.join('\n')).toContain('noisy: forwarding 1 extension field(s): owningTeam');
  });
});
