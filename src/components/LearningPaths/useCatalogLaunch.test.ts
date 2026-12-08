import { act, renderHook } from '@testing-library/react';
import { useCatalogLaunch } from './useCatalogLaunch';
import { prepareGuideLaunch } from '../docs-panel/utils/prepare-guide-launch';
import { openGuideInSidebar } from '../docs-panel/utils/open-prepared-guide';
import { finishGuideLoad } from '../../lib/telemetry/guide-load';
import { signPrivateGuide } from '../../lib/private-guide-client';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import type { CatalogPackage } from '../../types/package-catalog.types';

jest.mock('../docs-panel/utils/prepare-guide-launch', () => ({ prepareGuideLaunch: jest.fn() }));
jest.mock('../docs-panel/utils/open-prepared-guide', () => ({ openGuideInSidebar: jest.fn() }));
jest.mock('../../lib/private-guide-client', () => ({ signPrivateGuide: jest.fn() }));
jest.mock('../../lib/telemetry/guide-load', () => ({
  beginGuideLoad: jest.fn(() => ({ id: 'load' })),
  finishGuideLoad: jest.fn(),
}));
jest.mock('../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: { OpenResourceClick: 'open_resource_click' },
  AnalyticsContentType: { InteractiveGuide: 'interactive-guide', LearningJourney: 'learning-journey' },
}));
const mockResolve = jest.fn();
const mockResolveNavLinks = jest.fn();
let mockGuideMetadata: Record<string, { title: string; url?: string }> = {};
jest.mock('../../docs-retrieval', () => ({
  resolvePackageNavLinks: (...args: unknown[]) => mockResolveNavLinks(...args),
}));
jest.mock('../../learning-paths', () => ({
  getPathsData: () => ({ guideMetadata: mockGuideMetadata }),
}));
jest.mock('../../package-engine', () => ({
  AppPlatformPackageResolver: jest.fn().mockImplementation(() => ({ resolve: mockResolve })),
}));

const entry: CatalogPackage = {
  key: 'online-cdn:guide',
  id: 'guide',
  title: 'Guide',
  source: 'grafana',
  format: 'guide',
  url: 'https://cdn.example/guide/content.json',
};
const prepareMock = prepareGuideLaunch as jest.Mock;
const launch = { url: entry.url, title: entry.title, source: 'package_browser' };
const progress = new Map();
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  jest.clearAllMocks();
  mockGuideMetadata = {};
  mockResolveNavLinks.mockResolvedValue([]);
  prepareMock.mockResolvedValue({ ok: true, launch });
});

it('signs a private CDN guide only when launched and does not report the bearer URL', async () => {
  const privateEntry: CatalogPackage = {
    key: 'private-cdn:guide',
    id: 'guide',
    title: 'Private guide',
    format: 'guide',
    source: 'private-cdn',
    url: 'private-cdn:guide',
  };
  jest
    .mocked(signPrivateGuide)
    .mockResolvedValue('http://localhost:8765/docs/private/guide/content.json?e=123&s=secret');
  const { result } = renderHook(() => useCatalogLaunch([privateEntry], 'org:1', progress));
  expect(signPrivateGuide).not.toHaveBeenCalled();
  await act(async () => {
    await result.current.launch(privateEntry);
  });
  expect(signPrivateGuide).toHaveBeenCalledWith('guide');
  expect(prepareMock).toHaveBeenCalledWith(
    'http://localhost:8765/docs/private/guide/content.json?e=123&s=secret',
    expect.objectContaining({ title: 'Private guide' })
  );
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.OpenResourceClick,
    expect.not.objectContaining({ content_url: expect.anything() })
  );
});

it('does not open a private guide if signing is denied', async () => {
  const privateEntry: CatalogPackage = { ...entry, source: 'private-cdn', url: 'private-cdn:guide' };
  jest.mocked(signPrivateGuide).mockRejectedValue(new Error('denied'));
  const { result } = renderHook(() => useCatalogLaunch([privateEntry], 'org:1', progress));
  await act(async () => {
    await result.current.launch(privateEntry);
  });
  expect(prepareMock).not.toHaveBeenCalled();
  expect(openGuideInSidebar).not.toHaveBeenCalled();
  expect(result.current.launchError?.message).toContain('Could not open this guide');
});

it('prepares once and hands the prepared result directly to the sidebar', async () => {
  const pending = deferred();
  prepareMock.mockReturnValue(pending.promise);
  const { result } = renderHook(() => useCatalogLaunch([entry], 'org:1', progress));
  let first!: Promise<void>;
  act(() => {
    first = result.current.launch(entry);
  });
  await act(async () => {
    await result.current.launch(entry);
  });
  expect(prepareMock).toHaveBeenCalledTimes(1);
  expect(reportAppInteraction).toHaveBeenCalledTimes(1);
  expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.OpenResourceClick, {
    interaction_location: 'my_learning_continue',
    content_type: 'interactive-guide',
    content_title: entry.title,
    content_url: entry.url,
  });
  await act(async () => {
    pending.resolve({ ok: true, launch });
    await first;
  });
  expect(openGuideInSidebar).toHaveBeenCalledWith(launch);
  expect(result.current.launchingKey).toBeNull();
});

it('does not open late prepared content after the user or organization changes', async () => {
  const pending = deferred();
  prepareMock.mockReturnValue(pending.promise);
  const { result, rerender } = renderHook(({ scope }) => useCatalogLaunch([entry], scope, progress), {
    initialProps: { scope: 'org:1:user:1' },
  });
  let first!: Promise<void>;
  act(() => {
    first = result.current.launch(entry);
  });
  rerender({ scope: 'org:2:user:2' });
  expect(result.current.launchingKey).toBeNull();
  await act(async () => {
    pending.resolve({ ok: true, launch });
    await first;
  });
  expect(openGuideInSidebar).not.toHaveBeenCalled();
  expect(finishGuideLoad).toHaveBeenCalledWith(expect.anything(), 'cancelled');
});

it('freshly validates a private package and rejects unpublished content without a public fallback', async () => {
  mockResolve.mockResolvedValue({ ok: false });
  const privateEntry = {
    ...entry,
    source: 'organization' as const,
    key: 'app-platform:guide',
    url: 'backend-guide:guide',
  };
  const { result } = renderHook(() => useCatalogLaunch([entry, privateEntry], 'org:1', progress));
  await act(async () => {
    await result.current.launch(privateEntry);
  });
  expect(mockResolve).toHaveBeenCalledWith('guide', { loadContent: 'metadata-only' });
  expect(prepareMock).not.toHaveBeenCalled();
  expect(openGuideInSidebar).not.toHaveBeenCalled();
  expect(result.current.launchError?.key).toBe('app-platform:guide');
});

it('resumes the next existing curated member without writing enrollment or progress', async () => {
  const path: CatalogPackage = {
    ...entry,
    key: 'curated:path',
    id: 'path',
    format: 'path',
    url: '',
    memberIds: ['first', 'guide'],
    curatedPath: { id: 'path', title: 'Path', description: '', guides: ['first', 'guide'], badgeId: 'badge' },
  };
  const { result } = renderHook(() =>
    useCatalogLaunch([path, entry], 'org:1', new Map([[path.key, { percent: 50, nextId: 'guide' }]]))
  );
  await act(async () => {
    await result.current.launch(path);
  });
  expect(prepareMock).toHaveBeenCalledWith(
    entry.url,
    expect.objectContaining({ title: entry.title, source: 'package_browser' })
  );
  expect(openGuideInSidebar).toHaveBeenCalledWith(launch);
});

it('reports Discover and Browse separately while omitting organization identities', async () => {
  const privateEntry = {
    ...entry,
    source: 'organization' as const,
    key: 'app-platform:private',
    id: 'private',
    url: 'backend-guide:private',
    title: 'Private title',
  };
  mockResolve.mockResolvedValue({ ok: true, manifest: { id: 'private' } });
  const { result } = renderHook(() =>
    useCatalogLaunch([entry, privateEntry], 'org:1', progress, { interactionLocation: 'package_browser' })
  );
  await act(async () => {
    await result.current.launch(privateEntry);
  });
  expect(reportAppInteraction).toHaveBeenLastCalledWith(UserInteraction.OpenResourceClick, {
    interaction_location: 'package_browser',
    content_type: 'interactive-guide',
  });
  await act(async () => {
    await result.current.launch({ ...entry, format: 'path' }, 'my_learning_discover_more');
  });
  expect(reportAppInteraction).toHaveBeenLastCalledWith(UserInteraction.OpenResourceClick, {
    interaction_location: 'my_learning_discover_more',
    content_type: 'learning-journey',
    content_title: entry.title,
    content_url: entry.url,
  });
});

it('hides old scope errors and ignores late failures after identity changes', async () => {
  prepareMock.mockResolvedValue({ ok: false });
  const { result, rerender } = renderHook(({ scope }) => useCatalogLaunch([entry], scope, progress), {
    initialProps: { scope: 'org:1:user:1' },
  });
  await act(async () => {
    await result.current.launch(entry);
  });
  expect(result.current.launchError?.key).toBe(entry.key);
  rerender({ scope: 'org:2:user:2' });
  expect(result.current.launchError).toBeNull();
  const pending = deferred();
  prepareMock.mockReturnValue(pending.promise);
  let first!: Promise<void>;
  act(() => {
    first = result.current.launch(entry);
  });
  rerender({ scope: 'org:3:user:3' });
  await act(async () => {
    pending.resolve({ ok: false });
    await first;
  });
  expect(result.current.launchError).toBeNull();
  expect(result.current.launchingKey).toBeNull();
});

it('opens a missing-catalog organization path on its own cover without a public member fallback', async () => {
  const manifest = { id: 'private-path', type: 'path', milestones: ['guide'] };
  const path: CatalogPackage = {
    key: 'assigned:organization:private-path',
    id: 'private-path',
    title: 'Private path',
    format: 'path',
    source: 'organization',
    url: '',
    memberIds: ['guide'],
    curatedPath: {
      id: 'private-path',
      title: 'Private path',
      description: '',
      guides: ['guide'],
      badgeId: '',
      manifest,
    },
    packageInfo: { packageId: 'private-path', repository: 'app-platform', trackId: 'builder' },
  };
  mockResolve.mockResolvedValue({ ok: true, manifest });
  const { result } = renderHook(() => useCatalogLaunch([path, entry], 'org:1', progress));

  await act(async () => result.current.launch(path));

  expect(prepareMock).toHaveBeenCalledWith(
    'backend-guide:private-path',
    expect.objectContaining({
      title: 'Private path',
      source: 'package_browser',
      packageInfo: {
        packageId: 'private-path',
        repository: 'app-platform',
        packageManifest: manifest,
        trackId: 'builder',
      },
    })
  );
  expect(openGuideInSidebar).toHaveBeenCalledWith(launch);
  expect(mockResolveNavLinks).not.toHaveBeenCalled();
  expect(result.current.launchError).toBeNull();
});

it('resolves a public manifest path to its cover when it is missing from the catalog', async () => {
  const manifest = { id: 'public-path', type: 'path', milestones: ['guide'] };
  const path: CatalogPackage = {
    ...entry,
    key: 'assigned:grafana:public-path',
    id: 'public-path',
    title: 'Public path',
    format: 'path',
    url: '',
    curatedPath: { id: 'public-path', title: 'Public path', description: '', guides: ['guide'], badgeId: '', manifest },
  };
  const url = 'https://grafana.com/docs/learning-paths/public-path/';
  mockResolveNavLinks.mockResolvedValue([
    { packageId: path.id, title: path.title, contentUrl: url, manifest, repository: 'online-cdn' },
  ]);
  const { result } = renderHook(() => useCatalogLaunch([path, entry], 'org:1', progress));

  await act(async () => result.current.launch(path));

  expect(prepareMock).toHaveBeenCalledWith(
    url,
    expect.objectContaining({
      title: path.title,
      source: 'package_browser',
      packageInfo: { packageId: path.id, packageManifest: manifest, repository: 'online-cdn' },
    })
  );
  expect(openGuideInSidebar).toHaveBeenCalledWith(launch);
  expect(mockResolve).not.toHaveBeenCalled();
  mockResolveNavLinks.mockResolvedValue([
    {
      packageId: path.id,
      title: 'Same-ID organization path',
      contentUrl: 'backend-guide:public-path',
      repository: 'app-platform',
    },
  ]);
  jest.mocked(openGuideInSidebar).mockClear();
  await act(async () => result.current.launch(path));
  expect(prepareMock).toHaveBeenCalledTimes(1);
  expect(openGuideInSidebar).not.toHaveBeenCalled();
  expect(result.current.launchError?.key).toBe(path.key);
});

it('opens a known bundled guide missing from the catalog and rejects an unknown member', async () => {
  const path: CatalogPackage = {
    ...entry,
    key: 'assigned:grafana:bundled-path',
    id: 'bundled-path',
    format: 'path',
    url: '',
    memberIds: ['bundled-next'],
    curatedPath: { id: 'bundled-path', title: 'Bundled path', description: '', guides: ['bundled-next'], badgeId: '' },
  };
  mockGuideMetadata = { 'bundled-next': { title: 'Next bundled guide' } };
  const { result } = renderHook(() => useCatalogLaunch([path], 'org:1', progress));

  await act(async () => result.current.launch(path));

  expect(prepareMock).toHaveBeenCalledWith(
    'bundled:bundled-next',
    expect.objectContaining({ title: 'Next bundled guide', source: 'package_browser', packageInfo: undefined })
  );
  expect(openGuideInSidebar).toHaveBeenCalledWith(launch);
  mockGuideMetadata = {};
  jest.mocked(openGuideInSidebar).mockClear();
  await act(async () => result.current.launch(path));
  expect(prepareMock).toHaveBeenCalledTimes(1);
  expect(openGuideInSidebar).not.toHaveBeenCalled();
  expect(result.current.launchError?.key).toBe(path.key);
});
