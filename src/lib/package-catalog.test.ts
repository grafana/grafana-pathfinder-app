import {
  bundledCatalog,
  eligibleCatalog,
  eligibleDiscoveryCatalog,
  filterCatalog,
  filterLibrary,
  libraryCatalog,
  mergeCatalog,
  onlineCatalog,
  organizationCatalog,
  withoutPathMembers,
} from './package-catalog';
import type { CatalogPackage } from '../types/package-catalog.types';
import type { RepositoryJson } from '../types/package.types';
import { GUIDE_STATS_VERSION } from './guide-stats/summary';
import bundledRepository from '../bundled-interactives/repository.json';
import legacyIndex from '../bundled-interactives/index.json';

const stats = {
  version: GUIDE_STATS_VERSION,
  blockCount: 10,
  sectionCount: 2,
  completableBlockCount: 4,
  finalCompletablePosition: 8,
};
const repository: RepositoryJson = {
  intro: { type: 'guide', path: 'intro/', title: 'Introduction', stats },
  'e2e-framework-test': { type: 'guide', path: 'test/', title: 'Fixture' },
  unknown: { type: 'guide', path: 'unknown/', title: 'Unknown counts', stats: { ...stats, version: 999 } },
};

describe('package catalog', () => {
  it('uses eligible IDs as the authority for bundled and curated discovery', () => {
    const bundled = bundledCatalog(repository, {});
    const online = eligibleCatalog([
      {
        id: 'intro',
        title: 'Introduction',
        repository: 'interactive-tutorials',
        contentUrl: 'https://interactive-learning.grafana.net/packages/intro/content.json',
        manifestUrl: 'https://interactive-learning.grafana.net/packages/intro/manifest.json',
        manifest: { id: 'intro', type: 'guide', estimatedMinutes: 4, stats },
      },
    ]);
    const curated: CatalogPackage[] = [
      {
        key: 'curated:valid',
        id: 'valid',
        title: 'Valid path',
        format: 'path',
        source: 'grafana',
        url: '',
        memberIds: ['intro'],
      },
      {
        key: 'curated:invalid',
        id: 'invalid',
        title: 'Invalid path',
        format: 'path',
        source: 'grafana',
        url: '',
        memberIds: ['intro', 'unknown'],
      },
    ];
    expect(online[0]).toMatchObject({ estimatedMinutes: 4, activityCount: 4 });
    expect(eligibleDiscoveryCatalog(bundled, online, curated).map((item) => item.key)).toEqual([
      'bundled:intro',
      'curated:valid',
    ]);
    expect(eligibleDiscoveryCatalog(bundled, [], curated)).toEqual([]);
  });

  it('excludes eligible-catalog fixtures and paths that reference them', () => {
    const entry = (id: string, type: 'guide' | 'path', category?: string, milestones?: string[]) => ({
      id,
      title: id,
      repository: 'interactive-tutorials',
      contentUrl: `https://interactive-learning.grafana.net/packages/${id}/content.json`,
      manifestUrl: `https://interactive-learning.grafana.net/packages/${id}/manifest.json`,
      manifest: { id, type, category, milestones },
    });
    const online = eligibleCatalog([
      entry('healthy', 'guide'),
      entry('e2e-framework-test', 'guide'),
      entry('json-guide-demo', 'guide'),
      entry('other-fixture', 'guide', 'testing'),
      entry('path-to-fixture', 'path', undefined, ['healthy', 'other-fixture']),
    ]);
    expect(online.map((item) => item.id)).toEqual(['healthy', 'path-to-fixture']);
    const bundled = bundledCatalog(
      {
        'path-to-fixture': { type: 'path', path: 'path-to-fixture/', milestones: ['healthy', 'other-fixture'] },
      },
      {}
    );
    const curated: CatalogPackage[] = [
      {
        key: 'curated:fixture',
        id: 'curated-fixture',
        title: 'Fixture path',
        format: 'path',
        source: 'grafana',
        url: '',
        memberIds: ['json-guide-demo'],
      },
    ];
    expect(eligibleDiscoveryCatalog(bundled, online, curated).map((item) => item.id)).toEqual(['healthy']);
  });

  it.each(['', '../malformed', 'x'.repeat(254)])(
    'omits a public path with malformed track-only member ID %p',
    (memberId) => {
      const entry = (id: string, manifest: Record<string, unknown>) => ({
        id,
        title: id,
        repository: 'interactive-tutorials',
        contentUrl: `https://interactive-learning.grafana.net/packages/${id}/content.json`,
        manifestUrl: `https://interactive-learning.grafana.net/packages/${id}/manifest.json`,
        manifest: { id, ...manifest },
      });
      const online = eligibleCatalog([
        entry('healthy', { type: 'guide' }),
        entry('broken-path', {
          type: 'path',
          milestones: ['healthy'],
          tracks: [{ trackId: 'extra', label: 'Extra', guides: [memberId] }],
        }),
        entry('nested', { type: 'journey', milestones: ['broken-path'] }),
      ]);
      expect(online.map((item) => item.id)).toEqual(['healthy', 'nested']);
      const bundled = bundledCatalog(
        {
          'broken-path': {
            type: 'path',
            path: 'broken-path/',
            milestones: ['healthy'],
            tracks: [{ trackId: 'extra', label: 'Extra', guides: [memberId] }],
          },
          nested: { type: 'journey', path: 'nested/', milestones: ['broken-path'] },
        },
        {}
      );
      const curated: CatalogPackage[] = [
        {
          key: 'curated:parent',
          id: 'parent',
          title: 'Parent',
          format: 'path',
          source: 'grafana',
          url: '',
          memberIds: ['nested'],
        },
      ];
      expect(eligibleDiscoveryCatalog(bundled, online, curated).map((item) => item.id)).toEqual(['healthy']);
    }
  );

  it('does not substitute a bundled path that would restore an ineligible milestone', () => {
    const path: CatalogPackage = {
      key: 'official:path',
      id: 'path',
      title: 'Path',
      format: 'path',
      source: 'grafana',
      url: 'https://interactive-learning.grafana.net/path/content.json',
    };
    const bundledPath = { ...path, key: 'bundled:path', memberIds: ['excluded-guide'] };
    expect(eligibleDiscoveryCatalog([bundledPath], [path], [])).toEqual([path]);
  });

  it.each(['path', 'journey'] as const)(
    'excludes online %s with ineligible milestones or track guides while keeping eligible paths',
    (type) => {
      const entry = (id: string, manifest: Record<string, unknown>) => ({
        id,
        title: id,
        repository: 'interactive-tutorials',
        contentUrl: `https://interactive-learning.grafana.net/packages/${id}/content.json`,
        manifestUrl: `https://interactive-learning.grafana.net/packages/${id}/manifest.json`,
        manifest: { id, ...manifest },
      });
      const online = eligibleCatalog([
        entry('healthy', { type: 'guide' }),
        entry('valid', { type, milestones: ['healthy'] }),
        entry('excluded-milestone', { type, milestones: ['healthy', 'unhealthy'] }),
        entry('excluded-track', {
          type,
          milestones: ['healthy'],
          tracks: [{ trackId: 'extra', label: 'Extra', guides: ['unhealthy'] }],
        }),
      ]);
      const bundled = online.map((item) => ({ ...item, key: `bundled:${item.id}` }));
      const curated: CatalogPackage[] = [
        { ...online[1]!, key: 'curated:valid', id: 'curated-valid', packageInfo: undefined },
        { ...online[2]!, key: 'curated:excluded', id: 'curated-excluded', packageInfo: undefined },
      ];
      expect(eligibleDiscoveryCatalog(bundled, online, curated).map((item) => item.key)).toEqual([
        'bundled:healthy',
        'bundled:valid',
        'curated:valid',
      ]);
    }
  );

  it('excludes nested online, bundled, and curated paths with an ineligible descendant', () => {
    const entry = (id: string, type: 'guide' | 'path' | 'journey', milestones: string[]) => ({
      id,
      title: id,
      repository: 'interactive-tutorials',
      contentUrl: `https://interactive-learning.grafana.net/packages/${id}/content.json`,
      manifestUrl: `https://interactive-learning.grafana.net/packages/${id}/manifest.json`,
      manifest: { id, type, milestones },
    });
    const online = eligibleCatalog([
      entry('healthy', 'guide', []),
      entry('broken', 'path', ['unhealthy']),
      entry('nested', 'journey', ['broken']),
      entry('valid', 'path', ['healthy']),
    ]);
    const bundled: CatalogPackage[] = [
      { ...online[2]!, key: 'bundled:nested' },
      { ...online[3]!, key: 'bundled:valid' },
    ];
    const curated: CatalogPackage[] = [
      { ...online[2]!, id: 'curated-broken', key: 'curated:broken', packageInfo: undefined },
      {
        ...online[2]!,
        id: 'curated-parent',
        key: 'curated:parent',
        memberIds: ['curated-broken'],
        packageInfo: undefined,
      },
      {
        ...online[3]!,
        id: 'curated-valid',
        key: 'curated:valid',
        packageInfo: undefined,
      },
      {
        ...online[3]!,
        id: 'curated-valid-parent',
        key: 'curated:valid-parent',
        memberIds: ['curated-valid'],
        packageInfo: undefined,
      },
      {
        ...online[3]!,
        id: 'curated-to-broken',
        key: 'curated:to-broken',
        memberIds: ['broken'],
        packageInfo: undefined,
      },
    ];
    expect(eligibleDiscoveryCatalog(bundled, online, curated).map((item) => item.key)).toEqual([
      'bundled:valid',
      'interactive-tutorials:healthy',
      'curated:valid',
      'curated:valid-parent',
    ]);
  });

  it.each(['future', 42, { future: true }, 'markdown'])(
    'preserves path metadata and exact prerequisite labels for format %p',
    (format) => {
      const label = '  Literal <b> & **syntax**  ';
      const [entry] = onlineCatalog({
        baseUrl: 'https://interactive-learning.grafana.net/packages/',
        packages: [
          {
            id: 'test-path',
            path: 'test-path/',
            title: 'Path',
            type: 'path',
            manifest: {
              id: 'test-path',
              type: 'path',
              milestones: ['first', 'second'],
              prerequisites: [{ id: ' notice ', label, format }],
            },
          },
        ],
      });
      expect(entry).toMatchObject({
        format: 'path',
        memberIds: ['first', 'second'],
        packageInfo: {
          packageId: 'test-path',
          packageManifest: {
            id: 'test-path',
            type: 'path',
            milestones: ['first', 'second'],
            prerequisites: [{ id: ' notice ', label, ...(format === 'markdown' ? { format } : {}) }],
          },
        },
      });
    }
  );

  it.each([
    [
      [
        { id: 'duplicate', label: 'First' },
        { id: 'duplicate', label: 'Second' },
      ],
    ],
    [[null]],
    [[{ id: 'numeric-label', label: 42 }]],
    [{ id: 'not-an-array', label: 'Setup' }],
  ])('retains path navigation despite invalid prerequisites %p', (prerequisites) => {
    const [entry] = onlineCatalog({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'test-path',
          path: 'test-path/',
          type: 'path',
          manifest: {
            id: 'test-path',
            type: 'path',
            milestones: ['first', 'second'],
            prerequisites,
          },
        },
      ],
    });
    expect(entry).toMatchObject({
      format: 'path',
      memberIds: ['first', 'second'],
      packageInfo: { packageManifest: { id: 'test-path', type: 'path', milestones: ['first', 'second'] } },
    });
    expect(entry?.packageInfo?.packageManifest?.prerequisites).toBeUndefined();
  });

  it('uses existing bundled estimates and supported activity counts, and excludes fixtures', () => {
    const entries = bundledCatalog(repository, { intro: { title: 'Introduction', estimatedMinutes: 5 } });
    expect(entries.map((entry) => entry.id)).toEqual(['intro', 'unknown']);
    expect(entries[0]).toMatchObject({ estimatedMinutes: 5, activityCount: 4, url: 'bundled:intro/content.json' });
    expect(entries[1]?.activityCount).toBeUndefined();
    expect(entries[1]?.estimatedMinutes).toBeUndefined();
  });

  it('uses a loadable package URL for guides that are absent from the legacy index', () => {
    expect(legacyIndex.interactives.some((entry) => entry.id === 'block-editor-tutorial')).toBe(false);
    const guide = bundledCatalog(bundledRepository as RepositoryJson, {}).find(
      (entry) => entry.id === 'block-editor-tutorial'
    );
    expect(guide).toMatchObject({
      key: 'bundled:block-editor-tutorial',
      url: 'bundled:block-editor-tutorial/content.json',
      packageInfo: { repository: 'bundled', packageManifest: { id: 'block-editor-tutorial' } },
    });
  });

  it('retains sparse published organization content with trusted private identity', () => {
    const entries = organizationCatalog([
      {
        id: 'intro',
        name: 'intro',
        title: 'Private introduction',
        status: 'published',
        manifest: { repository: 'bundled', type: 'guide' },
      },
      { id: 'draft', name: 'draft', status: 'draft' },
      { id: '../unsafe', name: '../unsafe', status: 'published' },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      key: 'app-platform:intro',
      url: 'backend-guide:intro',
      source: 'organization',
      packageInfo: { repository: 'app-platform', packageManifest: { repository: 'app-platform' } },
    });
    expect(entries[0]?.activityCount).toBeUndefined();
  });

  it('deduplicates public IDs by resolver precedence while preserving private collisions', () => {
    const local = bundledCatalog(repository, {});
    const online = onlineCatalog({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [{ id: 'intro', path: 'intro', title: 'Online introduction', type: 'guide' }],
    });
    const privateEntries = organizationCatalog([
      { id: 'intro', name: 'intro', title: 'Private introduction', status: 'published' },
    ]);
    expect(
      mergeCatalog(local, online, privateEntries)
        .filter((entry) => entry.id === 'intro')
        .map((entry) => entry.url)
    ).toEqual(['bundled:intro/content.json', 'backend-guide:intro']);
  });

  it('rejects unsafe online content URLs and retains missing manifests without inventing counts', () => {
    const entries = [{ id: 'intro', path: 'intro', title: 'Introduction', type: 'path' }];
    expect(onlineCatalog({ baseUrl: 'https://untrusted.example/packages/', packages: entries })).toEqual([]);
    const allowed = onlineCatalog({ baseUrl: 'https://interactive-learning.grafana.net/packages/', packages: entries });
    expect(allowed[0]).toMatchObject({ format: 'path' });
    expect(allowed[0]?.memberIds).toBeUndefined();
    expect(allowed[0]?.estimatedMinutes).toBeUndefined();
  });

  it('searches all terms, ranks matching titles first, and keeps uncategorized content discoverable', () => {
    const entries: CatalogPackage[] = [
      {
        key: 'a',
        id: 'a',
        title: 'Metrics',
        description: 'Build your first dashboard',
        format: 'guide',
        source: 'grafana',
        url: 'bundled:a',
        category: 'metrics',
      },
      { key: 'b', id: 'b', title: 'First dashboard', format: 'guide', source: 'organization', url: 'backend-guide:b' },
    ];
    const all = { query: 'first dashboard', format: 'all', source: 'all', category: 'all' } as const;
    expect(filterCatalog(entries, all).map((entry) => entry.key)).toEqual(['b', 'a']);
    expect(filterCatalog(entries, { ...all, query: '', category: 'uncategorized' }).map((entry) => entry.key)).toEqual([
      'b',
    ]);
    expect(filterCatalog(entries, { ...all, source: 'grafana' }).map((entry) => entry.key)).toEqual(['a']);
  });

  it('omits guides that are milestones of a path from the same source', () => {
    const guide = (key: string, id: string, source: CatalogPackage['source']): CatalogPackage => ({
      key,
      id,
      title: id,
      format: 'guide',
      source,
      url: `bundled:${id}`,
    });
    const entries: CatalogPackage[] = [
      { ...guide('path', 'path', 'grafana'), format: 'path', memberIds: ['member', 'missing'] },
      guide('member', 'member', 'grafana'),
      guide('org-member', 'member', 'organization'),
      guide('standalone', 'standalone', 'grafana'),
    ];
    expect(withoutPathMembers(entries).map((entry) => entry.key)).toEqual(['path', 'org-member', 'standalone']);
  });

  it('lists legacy organization members as modules and omits every path member from browse', () => {
    const entries = organizationCatalog([
      {
        id: 'team-path',
        name: 'team-path',
        status: 'published',
        manifest: {
          type: 'path',
          milestones: ['foundation', 'team.guide_v1'],
          tracks: [{ trackId: 'deep-dive', label: 'Deep dive', guides: ['track-only-guide'] }],
        },
      },
      {
        id: 'canonical-path',
        name: 'canonical-path',
        status: 'published',
        manifest: {
          type: 'path',
          milestones: ['canonical-member'],
          tracks: [{ trackId: 'extras', label: 'Extras', guides: ['canonical-track-guide'] }],
        },
      },
      ...[
        'foundation',
        'team.guide_v1',
        'track-only-guide',
        'canonical-member',
        'canonical-track-guide',
        'standalone',
      ].map((id) => ({
        id,
        name: id,
        status: 'published',
        manifest: { type: 'guide' as const },
      })),
    ]);
    expect(entries[0]?.memberIds).toEqual(['foundation', 'team.guide_v1']);
    expect(entries[1]?.memberIds).toEqual(['canonical-member']);
    expect(withoutPathMembers(entries).map((entry) => entry.id)).toEqual(['team-path', 'canonical-path', 'standalone']);
  });
});

it('keeps legacy private resource identifiers without a manifest migration', () => {
  expect(organizationCatalog([{ id: 'team.guide_v1', name: 'team.guide_v1', status: 'published' }])[0]?.url).toBe(
    'backend-guide:team.guide_v1'
  );
});

describe('block editor library', () => {
  const all = { query: '', format: 'all', topic: '', status: 'all' } as const;
  const library = libraryCatalog([
    {
      id: 'onboarding',
      name: 'onboarding-v2',
      title: 'Team onboarding',
      status: 'published',
      creationTimestamp: '2026-01-02T03:04:05Z',
      manifest: { type: 'path', description: 'First week checklist', category: 'getting-started' },
    },
    {
      id: 'latency',
      name: 'latency',
      title: 'Latency panels',
      status: 'draft',
      manifest: { type: 'guide', category: 'visualization' },
    },
    { id: 'untitled', name: 'untitled' },
  ]);
  const LABELS: Record<string, string> = {
    dashboards: 'Dashboards',
    loki: 'Logs',
    logs: 'Logs',
    uncategorized: 'Other',
  };
  const topicLabel = (topic: string) => LABELS[topic] ?? topic;
  const names = (filters: Partial<Parameters<typeof filterLibrary>[1]>) =>
    filterLibrary(library, { ...all, ...filters }, topicLabel).map((guide) => guide.resourceName);

  it('lists drafts and guides without a status, title, or manifest', () => {
    expect(names({})).toEqual(['latency', 'onboarding-v2', 'untitled']);
    expect(library.map(({ status }) => status)).toEqual(['published', 'draft', 'draft']);
    expect(library[2]).toMatchObject({ title: 'untitled', format: 'guide', topic: 'uncategorized' });
  });

  it('keeps resources that share a guide id apart, and guides whose id the public catalog would reject', () => {
    const guides = libraryCatalog([
      { id: 'same', name: 'first' },
      { id: 'same', name: 'second' },
      { id: '', name: 'no-id' },
      { id: 'has spaces', name: 'odd-id' },
    ]);

    expect(guides.map(({ resourceName }) => resourceName)).toEqual(['first', 'second', 'no-id', 'odd-id']);
    expect(new Set(guides.map(({ key }) => key)).size).toBe(4);
  });

  it.each([
    ['title', 'ONBOARDING team', ['onboarding-v2']],
    ['description', 'checklist', ['onboarding-v2']],
    ['the stored category', 'visualization', ['latency']],
    ['the topic label its card shows', 'dashboards', ['latency']],
    ['nothing', 'kubernetes', []],
    ['nothing when only the word uncategorized would match', 'categ', []],
  ])('searches by %s', (_field, query, expected) => {
    expect(names({ query })).toEqual(expected);
  });

  it('finds a guide by the resource name its card shows', () => {
    expect(names({ query: 'onboarding-v2' })).toEqual(['onboarding-v2']);
    expect(filterLibrary(library, { ...all, query: 'onboarding-v2' }, topicLabel)).toEqual([library[0]]);
  });

  it('filters by format, topic, and status, and combines them', () => {
    expect(names({ format: 'path' })).toEqual(['onboarding-v2']);
    expect(names({ topic: 'Dashboards' })).toEqual(['latency']);
    expect(names({ status: 'draft' })).toEqual(['latency', 'untitled']);
    expect(names({ status: 'published' })).toEqual(['onboarding-v2']);
    expect(names({ status: 'draft', format: 'path' })).toEqual([]);
  });

  it('reads an author-typed category that is also an Object property name as plain text', () => {
    const [guide] = libraryCatalog([{ id: 'g', name: 'g', manifest: { type: 'guide', category: 'constructor' } }]);
    expect(guide?.topic).toBe('constructor');
  });

  it('treats topics that share a label as one', () => {
    const guides = libraryCatalog(
      ['loki', 'logs', 'k6'].map((category) => ({
        id: category,
        name: category,
        manifest: { type: 'guide', category },
      }))
    );
    const logs = filterLibrary(guides, { ...all, topic: 'Logs' }, topicLabel);
    expect(logs.map((guide) => guide.resourceName)).toEqual(['logs', 'loki']);
  });

  it('treats a journey as a path', () => {
    expect(libraryCatalog([{ id: 'j', name: 'j', manifest: { type: 'journey' } }])[0]?.format).toBe('path');
  });
});
