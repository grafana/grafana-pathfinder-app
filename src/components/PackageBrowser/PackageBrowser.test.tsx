import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LearningPath, PathGuide, GuideMetadataEntry } from '../../types/learning-paths.types';
import type { CatalogPackage } from '../../types/package-catalog.types';
import { PackageBrowser } from './PackageBrowser';
import { getCatalogView, updateCatalogView } from '../../global-state/package-browser';
import { prepareGuideLaunch } from '../docs-panel/utils/prepare-guide-launch';
import { AppPlatformPackageResolver } from '../../package-engine';
import { finishGuideLoad } from '../../lib/telemetry/guide-load';
import { openGuideInSidebar, openPreparedGuide } from '../docs-panel/utils/open-prepared-guide';
import { panelModeManager } from '../../global-state/panel-mode';
import { locationService } from '@grafana/runtime';
import { createPreparedContent } from '../../lib/guide-counting-source';
import { organizationCatalog } from '../../lib/package-catalog';
import { DiscoverMoreCard } from '../LearningPaths/DiscoverMoreCard';

jest.mock('../docs-panel/utils/open-prepared-guide', () => ({
  ...jest.requireActual('../docs-panel/utils/open-prepared-guide'),
  openGuideInSidebar: jest.fn(),
}));
jest.mock('../../global-state/panel-mode', () => ({
  panelModeManager: {
    getMode: jest.fn(() => 'sidebar'),
    setModeTransient: jest.fn(),
    setPendingGuide: jest.fn(),
    capturePriorPath: jest.fn(),
  },
}));
jest.mock('../../global-state/sidebar', () => ({
  sidebarState: {
    getIsSidebarMounted: jest.fn(() => true),
    setIsSidebarMounted: jest.fn(),
    setPendingOpenSource: jest.fn(),
    openSidebar: jest.fn(),
  },
}));
jest.mock('../../global-state/guide-launch', () => ({ guideLaunchStore: { stage: jest.fn(() => 'launch-key') } }));
jest.mock('../../global-state/link-interception', () => ({ linkInterceptionState: { addToQueue: jest.fn() } }));
jest.mock('../../lib/storage/extension-sidebar', () => ({ isExtensionSidebarOwnedByOther: jest.fn(() => false) }));

jest.mock('@grafana/scenes', () => ({
  ControlsLabel: ({ label, htmlFor }: { label: string; htmlFor?: string }) => <label htmlFor={htmlFor}>{label}</label>,
}));

const mockItems: CatalogPackage[] = [
  {
    key: 'bundled:dashboard',
    id: 'dashboard',
    title: 'Build a dashboard',
    description: 'Turn metrics into a dashboard.',
    format: 'guide',
    source: 'grafana',
    category: 'dashboards',
    url: 'bundled:dashboard',
    estimatedMinutes: 10,
    activityCount: 14,
  },
  {
    key: 'app-platform:team',
    id: 'team',
    title: 'Team guide',
    format: 'guide',
    source: 'organization',
    url: 'backend-guide:team',
    packageInfo: { packageId: 'team', repository: 'app-platform' },
  },
];
let mockScope = 'test';
let mockProgress = new Map<string, { percent: number }>();
let mockLocalPaths: LearningPath[] = [];
let mockLocalGuides: PathGuide[] = [];
let mockGuideMetadata: Record<string, GuideMetadataEntry> = {};
let mockLocalPercent = 0;
let mockRequiresGrafanaUi = false;
const mockRetry = jest.fn();
const mockResolve = jest.fn();
const originalObserver = global.IntersectionObserver;
let canvasSpy: jest.SpyInstance;
beforeAll(() => {
  canvasSpy = jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ measureText: () => ({ width: 100 }) } as unknown as CanvasRenderingContext2D);
  global.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});
afterAll(() => {
  global.IntersectionObserver = originalObserver;
  canvasSpy.mockRestore();
});

jest.mock('../../hooks/usePathfinderPluginConfig', () => ({
  usePathfinderPluginConfig: () => ({
    isResolved: true,
    config: { acceptedTermsAndConditions: true, recommenderServiceUrl: 'https://recommender.grafana.com' },
  }),
}));

jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));

jest.mock('../../learning-paths', () => ({
  pathSequences: jest.requireActual('../../learning-paths/path-sequences').pathSequences,
  catalogIdentity: jest.requireActual('../../learning-paths/catalog-learning-core').catalogIdentity,
  selectLearningPathEntries: jest.requireActual('../../learning-paths/learning-path-entries').selectLearningPathEntries,
  useCatalogProgress: () => mockProgress,
  getPathsData: () => ({ guideMetadata: mockGuideMetadata }),
  useLearningPaths: () => ({
    paths: mockLocalPaths,
    getPathProgress: () => mockLocalPercent,
    getPathProgressRollup: () => ({
      percent: mockLocalPercent,
      complete: mockLocalPercent === 100,
      completion: mockLocalGuides.length
        ? { completed: mockLocalGuides.filter((guide) => guide.completed).length, total: mockLocalGuides.length }
        : undefined,
    }),
    getPathGuides: () => [],
    progress: { completedGuides: [] },
  }),
  useMyAssignments: () => ({ onlinePaths: [], assignmentByTargetId: new Map(), getPathGuides: () => mockLocalGuides }),
  usePackageCatalog: () => ({
    scope: mockScope,
    items: mockItems,
    loading: false,
    publicUnavailable: false,
    privateUnavailable: false,
    retry: mockRetry,
  }),
}));
jest.mock('../../docs-retrieval', () => ({ resolvePackageMilestones: jest.fn(async () => []) }));
jest.mock('../../package-engine', () => ({
  AppPlatformPackageResolver: jest.fn().mockImplementation(() => ({ resolve: mockResolve })),
}));
jest.mock('../docs-panel/utils/prepare-guide-launch', () => ({ prepareGuideLaunch: jest.fn() }));
jest.mock('../../lib/telemetry/guide-load', () => ({
  beginGuideLoad: jest.fn(() => ({ id: 'load-test' })),
  finishGuideLoad: jest.fn(),
}));
jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: {} } },
  locationService: {
    push: jest.fn(),
    getLocation: () => ({ pathname: '/a/grafana-pathfinder-app/browse', search: '?view=all', hash: '' }),
  },
}));
jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, values?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key] ?? '')),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockRequiresGrafanaUi = false;
  jest.mocked(prepareGuideLaunch).mockImplementation(async (url, context) => {
    const guide = { id: 'test', title: context.title, blocks: [] };
    return {
      ok: true,
      launch: {
        url,
        title: context.title,
        source: context.source,
        type: 'docs',
        packageInfo: context.packageInfo,
        requiresGrafanaUi: mockRequiresGrafanaUi,
        preparedContent: createPreparedContent({
          fetched: { content: '{}', metadata: { title: context.title }, type: 'single-doc', url, lastFetched: '' },
          countingGuide: guide,
          expandedGuide: guide,
        }),
      },
    };
  });
  mockScope = 'test';
  mockProgress = new Map();
  mockLocalPaths = [];
  mockLocalGuides = [];
  mockGuideMetadata = {};
  mockLocalPercent = 0;
  mockItems.splice(2);
  mockItems[0] = { ...mockItems[0]!, format: 'guide' };
  updateCatalogView('test', {
    mode: 'all',
    query: '',
    format: 'all',
    source: 'all',
    category: 'all',
    expandedKeys: [],
    focusKey: null,
    scrollTop: 0,
    visibleCount: 24,
  });
});

it('renders a bounded batch while search covers the entire catalog', () => {
  for (let index = 0; index < 65; index++) {
    mockItems.push({
      key: `extra:${index}`,
      id: `extra-${index}`,
      title: `Extra guide ${index}`,
      format: 'guide',
      source: 'grafana',
      url: `bundled:extra-${index}`,
    });
  }
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  expect(screen.getAllByRole('article')).toHaveLength(24);
  fireEvent.click(screen.getByText('Show more'));
  expect(screen.getAllByRole('article')).toHaveLength(48);
  fireEvent.change(screen.getByLabelText('Search guides and learning paths'), { target: { value: 'Extra guide 64' } });
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getByText('Extra guide 64')).toBeInTheDocument();
});

it.each([
  { page: false, granted: false },
  { page: false, granted: true },
  { page: true, granted: false },
  { page: true, granted: true },
])('shows the private source only with granted entries (page=$page, granted=$granted)', async ({ page, granted }) => {
  if (granted) {
    mockItems.push({
      key: 'private-cdn:builders-observability-foundations',
      id: 'builders-observability-foundations',
      title: 'Granted guide',
      format: 'guide',
      source: 'private-cdn',
      url: 'private-cdn:builders-observability-foundations',
    });
  }
  render(<PackageBrowser page={page} onOpenGuide={jest.fn()} />);
  if (page) {
    const source = screen.getByRole('combobox', { name: 'Source' });
    fireEvent.keyDown(source, { key: 'ArrowDown' });
    await act(async () => {});
    fireEvent.keyDown(source, { key: 'End' });
    fireEvent.keyDown(source, { key: 'Enter' });
    expect(source).toHaveValue(granted ? 'Private guides' : 'Your organization');
  } else if (granted) {
    expect(screen.getByRole('button', { name: 'Private guides' })).toBeInTheDocument();
  } else {
    expect(screen.queryByRole('button', { name: 'Private guides' })).not.toBeInTheDocument();
  }
});

it('searches and filters sparse organization content without readiness badges', async () => {
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('combobox', { name: 'Format' })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Topic' })).toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Source' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('14 activities · About 10 min')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Your organization' }));
  expect(screen.getByRole('button', { name: 'Your organization' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByText('Build a dashboard')).not.toBeInTheDocument();
  expect(screen.getByText('Team guide')).toBeInTheDocument();
  expect(screen.queryByText('Requirements unknown')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search guides and learning paths'), { target: { value: 'missing' } });
  expect(screen.getByText('No guides match these filters')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Clear filters'));
  expect(screen.getByText('Build a dashboard')).toBeInTheDocument();
});

it('shows four available modules in Discover more and Browse when a fifth is unpublished', () => {
  const availableIds = ['intro', 'setup', 'practice', 'review'];
  const [course, ...guides] = organizationCatalog([
    {
      id: 'training',
      name: 'training',
      title: 'Team training',
      status: 'published',
      manifest: { type: 'path', milestones: [...availableIds, 'draft-module'] },
    },
    ...availableIds.map((id) => ({ id, name: id, status: 'published' })),
    { id: 'draft-module', name: 'draft-module', status: 'draft' },
  ]);
  mockItems.push(course!, ...guides);

  render(
    <>
      <DiscoverMoreCard
        item={{ id: course!.id, title: course!.title, contentUrl: course!.url, catalogPackage: course }}
        items={mockItems}
        onStart={jest.fn()}
        isStarting={false}
        startDisabled={false}
      />
      <PackageBrowser onOpenGuide={jest.fn()} />
    </>
  );

  const browse = within(screen.getByTestId('package-browser'));
  fireEvent.change(browse.getByLabelText('Search guides and learning paths'), { target: { value: 'Team training' } });
  expect(browse.getByText('4 modules')).toBeInTheDocument();
  expect(screen.getAllByText('4 modules')).toHaveLength(2);
  expect(screen.queryByText('5 modules')).not.toBeInTheDocument();
});

it('expands path details in the card without preparing content or moving scroll and focus', async () => {
  mockItems.push({
    key: 'curated:path',
    id: 'path',
    title: 'Dashboard path',
    format: 'path',
    source: 'grafana',
    url: '',
    memberIds: ['dashboard'],
    curatedPath: {
      id: 'path',
      title: 'Dashboard path',
      guides: ['dashboard'],
      description: 'Dashboard basics',
      badgeId: 'dashboard',
    },
  });
  const { unmount } = render(<PackageBrowser onOpenGuide={jest.fn()} />);
  fireEvent.change(screen.getByLabelText('Search guides and learning paths'), { target: { value: 'Dashboard path' } });
  const container = screen.getByTestId('package-browser');
  container.scrollTop = 420;
  fireEvent.scroll(container);
  const toggle = screen.getByRole('button', { name: 'Show modules' });
  toggle.focus();
  fireEvent.click(toggle);
  const details = await screen.findByRole('region', { name: 'Details for Dashboard path' });
  expect(details.closest('article')).toBe(screen.getByRole('article'));
  expect(prepareGuideLaunch).not.toHaveBeenCalled();
  expect(container.scrollTop).toBe(420);
  expect(toggle).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Start path' })).toBeEnabled();
  unmount();
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  expect(screen.getByLabelText('Search guides and learning paths')).toHaveValue('Dashboard path');
  expect(screen.getByRole('button', { name: 'Hide modules' })).toHaveAttribute('aria-expanded', 'true');
});

it('omits path milestones from the list and search while keeping them in path details', async () => {
  mockItems.push({
    key: 'curated:path',
    id: 'path',
    title: 'Dashboard path',
    format: 'path',
    source: 'grafana',
    url: '',
    memberIds: ['dashboard'],
  });
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  expect(screen.queryByRole('heading', { name: 'Build a dashboard' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search guides and learning paths'), {
    target: { value: 'Build a dashboard' },
  });
  expect(screen.getByText('No guides match these filters')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search guides and learning paths'), { target: { value: 'Dashboard path' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show modules' }));
  const details = await screen.findByRole('region', { name: 'Details for Dashboard path' });
  expect(within(details).getByText('Build a dashboard')).toBeInTheDocument();
});

it('refuses stale unpublished private content before preparing or launching it', async () => {
  mockResolve.mockResolvedValue({ ok: false, error: { code: 'not-found' } });
  const onOpen = jest.fn();
  render(<PackageBrowser onOpenGuide={onOpen} />);
  const privateCard = screen.getByText('Team guide').closest('article')!;
  fireEvent.click(within(privateCard).getByText('Start guide'));
  await waitFor(() => expect(screen.getByText(/Could not open this guide/)).toBeInTheDocument());
  expect(AppPlatformPackageResolver).toHaveBeenCalled();
  expect(mockResolve).toHaveBeenCalledWith('team', { loadContent: 'metadata-only' });
  expect(prepareGuideLaunch).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
});

it('blocks duplicate launches and preserves the prepared launch payload', async () => {
  let finish: (value: unknown) => void = () => {};
  jest.mocked(prepareGuideLaunch).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve as (value: unknown) => void;
      })
  );
  const onOpen = jest.fn();
  render(<PackageBrowser onOpenGuide={onOpen} />);
  const button = within(screen.getByText('Build a dashboard').closest('article')!).getByText('Start guide');
  fireEvent.click(button);
  fireEvent.click(button);
  expect(prepareGuideLaunch).toHaveBeenCalledTimes(1);
  const launch = { url: 'bundled:dashboard', source: 'package_browser', preparedContent: { content: '{}' } };
  await act(async () => {
    finish({ ok: true, launch });
  });
  expect(onOpen).toHaveBeenCalledWith(launch);
});

it('cancels an unmounted launch without opening or leaving the load pending', async () => {
  let finish: (value: unknown) => void = () => {};
  jest.mocked(prepareGuideLaunch).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve as (value: unknown) => void;
      })
  );
  const onOpen = jest.fn();
  const { unmount } = render(<PackageBrowser onOpenGuide={onOpen} />);
  fireEvent.click(within(screen.getByText('Build a dashboard').closest('article')!).getByText('Start guide'));
  unmount();
  await act(async () => {
    finish({ ok: true, launch: { url: 'bundled:dashboard' } });
  });
  expect(onOpen).not.toHaveBeenCalled();
  expect(finishGuideLoad).toHaveBeenCalledWith({ id: 'load-test' }, 'cancelled');
});

it('starts with curated introductions and topic shortcuts rather than the full catalog', () => {
  const starter: CatalogPackage = {
    key: 'curated:getting-started',
    id: 'getting-started',
    title: 'Getting started with Grafana',
    format: 'path',
    source: 'grafana',
    url: '',
    memberIds: ['dashboard'],
    curatedPath: {
      id: 'getting-started',
      title: 'Getting started with Grafana',
      description: 'Basics',
      guides: ['dashboard'],
      badgeId: 'basics',
    },
  };
  mockItems.push(starter, {
    key: 'bundled:alerts',
    id: 'alerts',
    title: 'Create an alert',
    format: 'guide',
    source: 'grafana',
    category: 'alerting',
    url: 'bundled:alerts',
  });
  updateCatalogView('test', { mode: 'explore' });
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'Start with the essentials', level: 3 })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Getting started with Grafana' })).toBeInTheDocument();
  expect(screen.getByText('Guided introductions')).toBeInTheDocument();
  expect(screen.getByText('A good place to start')).toBeInTheDocument();
  expect(screen.getByText('Prefer a single guide?')).toBeInTheDocument();
  expect(screen.getByText('3 to explore')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Explore learning' })).toBeInTheDocument();
  expect(screen.getByText('Browse all guides and learning paths.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Explore by topic' })).toBeInTheDocument();
  expect(screen.queryByText('Team guide')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Format' })).not.toBeInTheDocument();
  expect(screen.queryByText('Expand catalog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'All content' }));
  expect(screen.getByText('Team guide')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Format' })).toBeInTheDocument();
});

it('topic shortcuts include category aliases and retain their selection on return', () => {
  mockItems.push({
    key: 'alias:dashboard',
    id: 'alias-dashboard',
    title: 'Dashboard visualizations',
    format: 'guide',
    source: 'grafana',
    category: 'visualizations',
    url: 'bundled:alias-dashboard',
  });
  updateCatalogView('test', { mode: 'explore' });
  const { unmount } = render(<PackageBrowser onOpenGuide={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Dashboards 2 guides and learning paths' }));
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.queryByText('Team guide')).not.toBeInTheDocument();
  const container = screen.getByTestId('package-browser');
  container.scrollTop = 240;
  fireEvent.scroll(container);
  unmount();
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'All content' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.getByTestId('package-browser').scrollTop).toBe(240);
});

it('search from Explore searches the whole catalog and opens All content', () => {
  updateCatalogView('test', { mode: 'explore' });
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  fireEvent.change(screen.getByLabelText('Search guides and learning paths'), { target: { value: 'Team' } });
  expect(screen.getByText('Team guide')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'All content' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('heading', { name: 'Explore by topic' })).not.toBeInTheDocument();
});

it('hides launch failures from the previous identity and ignores late scope launches', async () => {
  jest.mocked(prepareGuideLaunch).mockResolvedValue({ ok: false, error: 'unavailable', errorCode: 'fetch-failed' });
  const onOpen = jest.fn();
  const { rerender } = render(<PackageBrowser onOpenGuide={onOpen} />);
  fireEvent.click(within(screen.getByText('Build a dashboard').closest('article')!).getByText('Start guide'));
  await waitFor(() => expect(screen.getByText(/Could not open this guide/)).toBeInTheDocument());
  mockScope = 'test:other-user';
  updateCatalogView(mockScope, { mode: 'all' });
  rerender(<PackageBrowser onOpenGuide={onOpen} />);
  expect(screen.queryByText(/Could not open this guide/)).not.toBeInTheDocument();
  let finish: (value: unknown) => void = () => {};
  jest.mocked(prepareGuideLaunch).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve as (value: unknown) => void;
      })
  );
  fireEvent.click(within(screen.getByText('Build a dashboard').closest('article')!).getByText('Start guide'));
  expect(screen.getByRole('button', { name: 'Opening…' })).toBeDisabled();
  mockScope = 'test:other-org';
  updateCatalogView(mockScope, { mode: 'all' });
  rerender(<PackageBrowser onOpenGuide={onOpen} />);
  expect(screen.queryByRole('button', { name: 'Opening…' })).not.toBeInTheDocument();
  await act(async () => {
    finish({ ok: true, launch: { url: 'bundled:dashboard' } });
  });
  expect(onOpen).not.toHaveBeenCalled();
});

describe('search analytics', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const searchEvents = () =>
    jest.mocked(reportAppInteraction).mock.calls.filter(([, properties]) => properties?.action === 'search');
  const edit = (value: string) =>
    fireEvent.change(screen.getByLabelText('Search guides and learning paths'), { target: { value } });
  const commit = () => fireEvent.keyDown(screen.getByLabelText('Search guides and learning paths'), { key: 'Enter' });

  it('waits for Enter or blur even during slow typing, then reports once without raw text', () => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    for (const value of ['l', 'lo', 'log', 'logs', 'logs ']) {
      edit(value);
      act(() => jest.advanceTimersByTime(6000));
    }
    expect(searchEvents()).toHaveLength(0);
    commit();
    fireEvent.blur(screen.getByLabelText('Search guides and learning paths'));
    act(() => jest.advanceTimersByTime(10000));
    expect(searchEvents()).toEqual([
      [
        UserInteraction.CatalogInteraction,
        {
          action: 'search',
          interaction_location: 'package_browser',
          search_topic: 'logs',
        },
      ],
    ]);
  });

  it('reports an unmatched committed query only as other', () => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('dashboard for alice@example.com');
    act(() => jest.advanceTimersByTime(10000));
    expect(searchEvents()).toHaveLength(0);
    fireEvent.blur(screen.getByLabelText('Search guides and learning paths'));
    expect(searchEvents()).toEqual([
      [
        UserInteraction.CatalogInteraction,
        {
          action: 'search',
          interaction_location: 'package_browser',
          search_topic: 'other',
        },
      ],
    ]);
  });

  it('suppresses consecutive same-topic commits, including aliases and whitespace edits', () => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    for (const value of ['log', 'logs', ' LOGS ', 'loki']) {
      edit(value);
      commit();
      act(() => jest.advanceTimersByTime(6000));
    }
    expect(searchEvents()).toHaveLength(1);
  });

  it('coalesces rapid commits into the latest topic after a five-second cooldown', () => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('logs');
    commit();
    act(() => jest.advanceTimersByTime(1000));
    edit('metrics');
    commit();
    act(() => jest.advanceTimersByTime(1000));
    edit('tempo');
    commit();
    fireEvent.blur(screen.getByLabelText('Search guides and learning paths'));
    act(() => jest.advanceTimersByTime(2999));
    expect(searchEvents()).toHaveLength(1);
    act(() => jest.advanceTimersByTime(1));
    expect(searchEvents().map(([, properties]) => properties?.search_topic)).toEqual(['logs', 'traces']);
    act(() => jest.advanceTimersByTime(10000));
    expect(searchEvents()).toHaveLength(2);
  });

  it('cancels a queued commit when typing resumes until the new edit is committed', () => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('logs');
    commit();
    edit('metrics');
    commit();
    edit('tempo');
    act(() => jest.advanceTimersByTime(10000));
    expect(searchEvents()).toHaveLength(1);
    commit();
    expect(searchEvents().map(([, properties]) => properties?.search_topic)).toEqual(['logs', 'traces']);
  });

  it('clearing cancels queued reporting and resets topic deduplication without bypassing cooldown', () => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('logs');
    commit();
    edit('metrics');
    fireEvent.blur(screen.getByLabelText('Search guides and learning paths'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    edit('logs');
    commit();
    act(() => jest.advanceTimersByTime(4999));
    expect(searchEvents()).toHaveLength(1);
    act(() => jest.advanceTimersByTime(1));
    expect(searchEvents().map(([, properties]) => properties?.search_topic)).toEqual(['logs', 'logs']);
  });

  it.each(['delete', 'clear filters', 'explore'])('cancels a queued search on %s', (action) => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('logs');
    commit();
    edit('metrics');
    commit();
    if (action === 'delete') {
      edit('');
    } else {
      fireEvent.click(screen.getByRole('button', { name: action === 'explore' ? 'Explore' : 'Clear filters' }));
    }
    act(() => jest.advanceTimersByTime(10000));
    expect(searchEvents()).toHaveLength(1);
  });

  it('does not commit Enter used for input composition', () => {
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('logs');
    fireEvent.keyDown(screen.getByLabelText('Search guides and learning paths'), { key: 'Enter', isComposing: true });
    expect(searchEvents()).toHaveLength(0);
    commit();
    expect(searchEvents()).toHaveLength(1);
  });

  it('does not report restored searches or queries deleted before committing', () => {
    updateCatalogView('test', { query: 'metrics' });
    render(<PackageBrowser onOpenGuide={jest.fn()} />);
    fireEvent.blur(screen.getByLabelText('Search guides and learning paths'));
    edit('tempo');
    edit('');
    commit();
    act(() => jest.advanceTimersByTime(10000));
    expect(searchEvents()).toHaveLength(0);
  });

  it('cancels queued committed searches on unmount', () => {
    const { unmount } = render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('logs');
    commit();
    edit('metrics');
    commit();
    unmount();
    act(() => jest.advanceTimersByTime(10000));
    expect(searchEvents()).toHaveLength(1);
  });

  it('cancels queued committed searches when organization scope changes', () => {
    const { rerender } = render(<PackageBrowser onOpenGuide={jest.fn()} />);
    edit('logs');
    commit();
    edit('metrics');
    commit();
    mockScope = 'test:search-other-org';
    updateCatalogView(mockScope, { mode: 'all', query: 'tempo' });
    rerender(<PackageBrowser onOpenGuide={jest.fn()} />);
    act(() => jest.advanceTimersByTime(10000));
    fireEvent.blur(screen.getByLabelText('Search guides and learning paths'));
    expect(searchEvents()).toHaveLength(1);
  });
});

it('reports explicit source and view changes and topic shortcuts', () => {
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  for (const label of ['Official', 'Official', 'Your organization', 'All']) {
    fireEvent.click(screen.getByRole('button', { name: label }));
  }
  expect(jest.mocked(reportAppInteraction).mock.calls.map(([, properties]) => properties)).toEqual([
    {
      action: 'source',
      content_source: 'grafana',
      previous_content_source: 'all',
      interaction_location: 'package_browser',
    },
    {
      action: 'source',
      content_source: 'organization',
      previous_content_source: 'grafana',
      interaction_location: 'package_browser',
    },
    {
      action: 'source',
      content_source: 'all',
      previous_content_source: 'organization',
      interaction_location: 'package_browser',
    },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Explore' }));
  expect(reportAppInteraction).toHaveBeenLastCalledWith(UserInteraction.CatalogInteraction, {
    action: 'view',
    view: 'explore',
    previous_view: 'all',
    interaction_location: 'package_browser',
  });
  fireEvent.click(screen.getByRole('button', { name: /Dashboards.*guides and learning paths/ }));
  expect(reportAppInteraction).toHaveBeenLastCalledWith(UserInteraction.CatalogInteraction, {
    action: 'topic',
    topic: 'dashboards',
    control: 'shortcut',
    interaction_location: 'package_browser',
  });
});

it('reports no view change for reselecting the active view or for the switch a search makes', () => {
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'All content' }));
  expect(reportAppInteraction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Explore' }));
  jest.mocked(reportAppInteraction).mockClear();
  fireEvent.change(screen.getByLabelText('Search guides and learning paths'), { target: { value: 'dashboard' } });
  expect(screen.getByRole('button', { name: 'All content' })).toHaveAttribute('aria-pressed', 'true');
  expect(jest.mocked(reportAppInteraction).mock.calls.some(([, properties]) => properties?.action === 'view')).toBe(
    false
  );
});

it('reports a topic chosen from the filter as a filter selection', async () => {
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  const topic = screen.getByRole('combobox', { name: 'Topic' });
  fireEvent.change(topic, { target: { value: 'Dashboards' } });
  await act(async () => {});
  fireEvent.keyDown(topic, { key: 'ArrowDown' });
  fireEvent.keyDown(topic, { key: 'Enter' });
  expect(reportAppInteraction).toHaveBeenLastCalledWith(UserInteraction.CatalogInteraction, {
    action: 'topic',
    topic: 'dashboards',
    control: 'filter',
    interaction_location: 'package_browser',
  });
});

it('reports official catalog topics as-is and organization-only topics as other', async () => {
  mockItems.push(
    {
      key: 'bundled:play-demo',
      id: 'play-demo',
      title: 'Tour a play demo',
      format: 'guide',
      source: 'grafana',
      category: 'play-demos',
      url: 'bundled:play-demo',
    },
    {
      key: 'app-platform:payments',
      id: 'payments',
      title: 'Payments runbook',
      format: 'guide',
      source: 'organization',
      category: 'payments-team',
      url: 'backend-guide:payments',
      packageInfo: { packageId: 'payments', repository: 'app-platform' },
    }
  );
  render(<PackageBrowser onOpenGuide={jest.fn()} />);
  const topic = screen.getByRole('combobox', { name: 'Topic' });
  const selectTopic = async (label: string) => {
    fireEvent.change(topic, { target: { value: label } });
    await act(async () => {});
    fireEvent.keyDown(topic, { key: 'ArrowDown' });
    fireEvent.keyDown(topic, { key: 'Enter' });
  };
  await selectTopic('play demos');
  expect(reportAppInteraction).toHaveBeenLastCalledWith(UserInteraction.CatalogInteraction, {
    action: 'topic',
    topic: 'play-demos',
    control: 'filter',
    interaction_location: 'package_browser',
  });
  await selectTopic('payments team');
  expect(reportAppInteraction).toHaveBeenLastCalledWith(UserInteraction.CatalogInteraction, {
    action: 'topic',
    topic: 'other',
    control: 'filter',
    interaction_location: 'package_browser',
  });
});

it('page exploration keeps its filters separate from the sidebar', () => {
  updateCatalogView(mockScope, { query: 'team', mode: 'all' });
  render(<PackageBrowser page onOpenGuide={jest.fn()} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Search guides and learning paths' }), {
    target: { value: 'dashboard' },
  });
  expect(screen.getByRole('textbox', { name: 'Search guides and learning paths' })).toHaveValue('dashboard');
  expect(getCatalogView(mockScope).query).toBe('team');
  expect(screen.getByRole('heading', { name: 'Explore learning', level: 1 })).toBeInTheDocument();
});

it('reports full-page search submission and Source and Topic selections exactly once each', async () => {
  render(<PackageBrowser page onOpenGuide={jest.fn()} />);
  const search = screen.getByRole('textbox', { name: 'Search guides and learning paths' });
  fireEvent.change(search, { target: { value: 'dashboard' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  fireEvent.blur(search);
  expect(screen.getByRole('heading', { name: 'Build a dashboard' })).toBeInTheDocument();

  for (const [name, value] of [
    ['Source', 'Official'],
    ['Topic', 'Dashboards'],
  ]) {
    const filter = screen.getByRole('combobox', { name });
    fireEvent.change(filter, { target: { value } });
    await act(async () => {});
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    fireEvent.keyDown(filter, { key: 'Enter' });
    expect(filter).toHaveValue(value);
  }

  expect(jest.mocked(reportAppInteraction).mock.calls).toEqual([
    [
      UserInteraction.CatalogInteraction,
      {
        action: 'search',
        interaction_location: 'package_browser',
        search_topic: 'dashboards',
      },
    ],
    [
      UserInteraction.CatalogInteraction,
      {
        action: 'source',
        interaction_location: 'package_browser',
        content_source: 'grafana',
        previous_content_source: 'all',
      },
    ],
    [
      UserInteraction.CatalogInteraction,
      {
        action: 'topic',
        interaction_location: 'package_browser',
        topic: 'dashboards',
        control: 'filter',
      },
    ],
  ]);
});

it('keeps page scrolling out of React updates and resets scroll when searching', () => {
  mockProgress = new Map([['bundled:dashboard', { percent: 25 }]]);
  const onRender = jest.fn();
  render(
    <React.Profiler id="explore" onRender={onRender}>
      <PackageBrowser page onOpenGuide={jest.fn()} />
    </React.Profiler>
  );
  const container = screen.getByTestId('package-browser');
  const renders = onRender.mock.calls.length;

  for (const scrollTop of [120, 240, 420]) {
    container.scrollTop = scrollTop;
    fireEvent.scroll(container);
    expect(container.scrollTop).toBe(scrollTop);
  }

  expect(onRender).toHaveBeenCalledTimes(renders);
  fireEvent.change(screen.getByRole('textbox', { name: 'Search guides and learning paths' }), {
    target: { value: 'team' },
  });
  expect(container.scrollTop).toBe(0);
  expect(screen.getByRole('heading', { name: 'Team guide' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Build a dashboard' })).not.toBeInTheDocument();

  fireEvent.change(screen.getByRole('textbox', { name: 'Search guides and learning paths' }), {
    target: { value: '' },
  });
  container.scrollTop = 240;
  fireEvent.scroll(container);
  fireEvent.click(screen.getByRole('radio', { name: 'In progress' }));
  expect(container.scrollTop).toBe(0);
  expect(screen.getByRole('heading', { name: 'Build a dashboard' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Team guide' })).not.toBeInTheDocument();
});

it('opens a topic link directly in the page catalogue', () => {
  window.history.replaceState({}, '', '/?topic=dashboards');
  render(<PackageBrowser page onOpenGuide={jest.fn()} />);
  expect(screen.queryByRole('group', { name: 'Browse view' })).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Topic' })).toHaveValue('Dashboards');
  window.history.replaceState({}, '', '/');
});

it('page catalogue shows filters immediately without the extra landing tabs', () => {
  render(<PackageBrowser page onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('combobox', { name: 'Format' })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Source' })).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Browse view' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Start with the essentials' })).not.toBeInTheDocument();
});

it('filters the page by recorded progress without affecting the sidebar', () => {
  mockProgress = new Map([
    ['bundled:dashboard', { percent: 25 }],
    ['app-platform:team', { percent: 100 }],
  ]);
  render(<PackageBrowser page onOpenGuide={jest.fn()} />);
  fireEvent.click(screen.getByRole('radio', { name: 'In progress' }));
  expect(screen.getByRole('heading', { name: 'Build a dashboard' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Team guide' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'Completed' }));
  expect(screen.getByRole('heading', { name: 'Team guide' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Build a dashboard' })).not.toBeInTheDocument();
  expect(within(screen.getByRole('article')).getByText('Completed')).toBeInTheDocument();
  expect(within(screen.getByRole('article')).getByText('Guide', { exact: true })).toBeInTheDocument();
});

it('includes started and completed path-member guides in the page status views', () => {
  mockItems.push({
    key: 'bundled:parent',
    id: 'parent',
    title: 'Parent path',
    format: 'path',
    source: 'grafana',
    url: 'bundled:parent',
    memberIds: ['dashboard'],
  });
  mockProgress = new Map([['bundled:dashboard', { percent: 25 }]]);
  const { rerender } = render(<PackageBrowser page onOpenGuide={jest.fn()} />);
  expect(screen.queryByRole('heading', { name: 'Build a dashboard' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'In progress' }));
  expect(screen.getByRole('heading', { name: 'Build a dashboard' })).toBeInTheDocument();
  mockProgress = new Map([['bundled:dashboard', { percent: 100 }]]);
  rerender(<PackageBrowser page onOpenGuide={jest.fn()} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Completed' }));
  expect(screen.getByRole('heading', { name: 'Build a dashboard' })).toBeInTheDocument();
});

it('uses the same local path progress as the homepage even when catalogue progress is missing', () => {
  mockLocalPaths = [
    {
      id: 'local-path',
      title: 'Started local path',
      description: 'A local path',
      guides: ['dashboard'],
      badgeId: '',
      estimatedMinutes: 15,
    },
  ];
  mockLocalPercent = 28;
  render(<PackageBrowser page onOpenGuide={jest.fn()} />);
  fireEvent.click(screen.getByRole('radio', { name: 'In progress' }));
  expect(screen.getByRole('heading', { name: 'Started local path' })).toBeInTheDocument();
  expect(screen.getByText('28%')).toBeInTheDocument();
  expect(screen.getByText('15 min')).toBeInTheDocument();
});

it.each([undefined, 25])('uses the Home course estimate when the Explore catalog estimate is %s', (catalogEstimate) => {
  mockLocalPaths = [
    {
      id: 'local-path',
      title: 'Local course',
      description: '',
      guides: [],
      badgeId: '',
      estimatedMinutes: 15,
    },
  ];
  mockItems.push({
    key: 'bundled:local-path',
    id: 'local-path',
    title: 'Catalog course',
    format: 'path',
    source: 'grafana',
    url: 'bundled:local-path',
    estimatedMinutes: catalogEstimate,
  });

  render(<PackageBrowser page onOpenGuide={jest.fn()} />);

  const card = screen.getByRole('heading', { name: 'Catalog course' }).closest('article')!;
  expect(within(card).getByText('15 min')).toBeInTheDocument();
  expect(within(card).queryByText('25 min')).not.toBeInTheDocument();
});

it('shows lesson completion counts and resumes a local path whose guides are missing from the catalog', async () => {
  mockLocalPaths = [{ id: 'local-path', title: 'Local course', description: '', guides: ['old', 'next'], badgeId: '' }];
  mockLocalGuides = [
    { id: 'old', title: 'Completed guide', completed: true, isCurrent: false },
    { id: 'next', title: 'Next guide', completed: false, isCurrent: true },
  ];
  mockGuideMetadata = { next: { title: 'Next guide', estimatedMinutes: 5 } };
  mockLocalPercent = 50;
  const onOpen = jest.fn();
  render(<PackageBrowser page onOpenGuide={onOpen} />);

  expect(screen.getByText('1 of 2 completed')).toBeInTheDocument();
  expect(screen.getByText('50%')).toBeInTheDocument();
  expect(screen.queryByText('2 modules')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Local course' }));

  await waitFor(() =>
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ url: 'bundled:next', title: 'Next guide' }))
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('opens a missing-catalog organization path instead of a public guide with a matching member ID', async () => {
  const manifest = { id: 'team-path', type: 'path', milestones: ['dashboard'] };
  mockLocalPaths = [
    {
      id: 'team-path',
      title: 'Team course',
      description: '',
      guides: ['dashboard'],
      badgeId: '',
      isPrivate: true,
      manifest,
    },
  ];
  mockResolve.mockResolvedValue({ ok: true, manifest });
  const onOpen = jest.fn();
  render(<PackageBrowser page onOpenGuide={onOpen} />);

  fireEvent.click(screen.getByRole('button', { name: 'Team course' }));

  await waitFor(() =>
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'backend-guide:team-path', title: 'Team course' })
    )
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it.each(
  (['guide', 'path'] as const).flatMap((format) =>
    [false, true].map((requiresGrafanaUi) => ({ format, requiresGrafanaUi }))
  )
)(
  'routes an Explore $format click using its prepared content classification (requires Grafana: $requiresGrafanaUi)',
  async ({ format, requiresGrafanaUi }) => {
    mockItems[0] = { ...mockItems[0]!, format };
    mockRequiresGrafanaUi = requiresGrafanaUi;
    render(<PackageBrowser page onOpenGuide={openPreparedGuide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Build a dashboard' }));
    await waitFor(() =>
      expect(panelModeManager.setModeTransient).toHaveBeenCalledWith(requiresGrafanaUi ? 'sidebar' : 'fullscreen')
    );
    expect(prepareGuideLaunch).toHaveBeenCalledTimes(1);
    if (!requiresGrafanaUi) {
      expect(locationService.push).toHaveBeenCalledWith(expect.stringContaining('/fullscreen?'));
    }
    expect(openGuideInSidebar).not.toHaveBeenCalled();
  }
);
