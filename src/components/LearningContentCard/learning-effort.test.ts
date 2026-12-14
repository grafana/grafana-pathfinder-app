import { availablePathModuleCount, catalogModuleCountText, learningEffort } from './learning-effort';
import type { CatalogPackage } from '../../types/package-catalog.types';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, values?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key] ?? '')),
}));

describe('learningEffort', () => {
  it('shows only resolved module counts and retains the time estimate', () => {
    const manifest = { milestones: ['a', 'b', 'c'], estimatedMinutes: 30 };
    expect(learningEffort(manifest, 'path')).toBe('About 30 min');
    expect(learningEffort(manifest, 'path', 2)).toBe('2 modules · About 30 min');
    expect(learningEffort({ milestones: [] }, 'path', 0)).toBe('0 modules');
  });
});

describe('availablePathModuleCount', () => {
  it('counts available modules in the default or assigned sequence', () => {
    const manifest = {
      milestones: ['setup', 'agents', 'draft'],
      tracks: [
        { trackId: 'metrics', label: 'Metrics', guides: ['setup', 'agents', 'm-1', 'm-2'] },
        { trackId: 'logs', label: 'Logs', guides: ['setup', 'agents', 'l-1', 'l-2'] },
      ],
    };

    const available = ['setup', 'agents', 'm-1', 'l-1', 'l-2'];
    expect(availablePathModuleCount(manifest, available)).toBe(2);
    expect(availablePathModuleCount(manifest, available, 'metrics')).toBe(3);
  });

  it('uses the first available track for paths that only define tracks', () => {
    const manifest = { tracks: [{ trackId: 'ops', label: 'Ops', guides: ['a', 'draft'] }] };
    expect(availablePathModuleCount(manifest, ['a'])).toBe(1);
  });
});

it('shows a public count when the catalog confirms the modules are available', () => {
  const path: CatalogPackage = { id: 'path', key: 'path', title: 'Path', format: 'path', source: 'grafana', url: '' };
  const base: CatalogPackage = { ...path, id: 'base', key: 'base', format: 'guide' };
  const listedPath: CatalogPackage = {
    ...path,
    memberIds: ['base', 'alt'],
    packageInfo: { packageId: 'path', packageManifest: { milestones: ['base'] } },
  };
  expect(catalogModuleCountText(listedPath, [])).toBeUndefined();
  expect(catalogModuleCountText(listedPath, [{ ...base, source: 'organization' }])).toBeUndefined();
  expect(catalogModuleCountText(listedPath, [base])).toBe('1 module');
  expect(catalogModuleCountText({ ...listedPath, format: 'guide' }, [base])).toBeUndefined();
});

it('uses the published members of the assigned track for an organization course', () => {
  const path: CatalogPackage = {
    id: 'path',
    key: 'path',
    title: 'Path',
    format: 'path',
    source: 'organization',
    url: 'backend-guide:path',
    publishedMemberIds: ['intro', 'setup', 'practice'],
    packageInfo: {
      packageId: 'path',
      trackId: 'ops',
      packageManifest: {
        milestones: ['intro'],
        tracks: [{ trackId: 'ops', label: 'Ops', guides: ['setup', 'practice', 'draft'] }],
      },
    },
  };
  expect(catalogModuleCountText(path, [])).toBe('2 modules');
});
