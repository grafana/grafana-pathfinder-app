jest.mock('../../utils/openfeature', () => ({ useBooleanFlag: jest.fn(() => true) }));

/**
 * Tests for MyLearningTab:
 *  - the launch flow: the pending affordance while `prepareGuideLaunch` runs,
 *    and the unmount guard that stops a resolved launch from navigating the
 *    user after they've left the page;
 *  - the My Courses / Completed repartition and Discover More launching;
 *  - guide-open URL resolution — App Platform path members (RFC
 *    CUSTOM-GUIDE-PACKAGES.md §6.11) launch via their `backend-guide:` URL
 *    (resolved through getGuideUrlForPath), falling through to `bundled:<id>`
 *    only when nothing else resolves.
 * Badge/path presentation is covered by badge-utils tests.
 */

import React from 'react';
import type { AssignmentEntry } from '../../lib/assignments-client';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import { reportPathfinderSurface } from '../../lib/telemetry/surface';
import { finishGuideLoad } from '../../lib/telemetry/guide-load';
import { recordGuideRender } from '../../lib/telemetry/facade';
import { MyLearningTab } from './MyLearningTab';
import { prepareGuideLaunch, type PrepareGuideLaunchResult } from '../docs-panel/utils/prepare-guide-launch';
import { pushFaroLog } from '../../lib/telemetry/bridge';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { openGuideInSidebar, openPreparedGuide } from '../docs-panel/utils/open-prepared-guide';
import { panelModeManager } from '../../global-state/panel-mode';
import { guideLaunchStore } from '../../global-state/guide-launch';
import { locationService } from '@grafana/runtime';
import { openCatalogBrowser } from '../docs-panel/utils/open-catalog-browser';
import type { CatalogPackage } from '../../types/package-catalog.types';
import type { Badge } from '../../types';
import { testIds } from '../../constants/testIds';
import {
  guideCompletionMarkStorage,
  learningProgressStorage,
  milestoneCompletionStorage,
  learnJourneyRecordStorage,
} from '../../lib/user-storage';
import {
  discardQueuedAchievementEvents,
  discardQueuedCompletionWrites,
  invalidateAllEmittedCompletions,
} from '../../completion-records';

jest.mock('../../lib/telemetry/facade', () => ({
  ...jest.requireActual('../../lib/telemetry/facade'),
  recordGuideRender: jest.fn(),
  recordGuideRequest: jest.fn(),
}));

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
jest.mock('../docs-panel/utils/open-catalog-browser', () => ({ openCatalogBrowser: jest.fn() }));
jest.mock('../PackageBrowser/CatalogDetails', () => ({ CatalogDetails: () => <p>Module list</p> }));
jest.mock('../../package-engine', () => ({ AppPlatformPackageResolver: jest.fn() }));

jest.mock('../docs-panel/utils/prepare-guide-launch', () => ({
  prepareGuideLaunch: jest.fn(),
}));

// The discard behaviour itself (queue and storage emptied, nothing left to
// drain) is covered in completion-write-hook.test.ts; here the contract is that
// reset reaches it at all.
jest.mock('../../completion-records', () => ({
  discardQueuedCompletionWrites: jest.fn(),
  discardQueuedAchievementEvents: jest.fn(),
  invalidateAllEmittedCompletions: jest.fn(),
}));

// Not mocking `lib/logging`: the assertion below is about what the real
// logger-to-Faro bridge emits, so only the bridge sink is replaced.
jest.mock('../../lib/telemetry/bridge', () => ({
  pushFaroError: jest.fn(),
  pushFaroLog: jest.fn(),
  pushFaroUserAction: jest.fn(),
  registerTelemetryBridge: jest.fn(),
}));

const resolvePackageNavLinksMock = jest.fn();
const listCompletedLearnJourneysMock = jest.fn();
const resolveLearnJourneyTitleMock = jest.fn();
jest.mock('../../docs-retrieval', () => ({
  resolvePackageNavLinks: (...args: unknown[]) => resolvePackageNavLinksMock(...args),
  listCompletedLearnJourneys: () => listCompletedLearnJourneysMock(),
  resolveLearnJourneyTitle: (...args: unknown[]) => resolveLearnJourneyTitleMock(...args),
}));

const publishMock = jest.fn();
jest.mock('@grafana/runtime', () => ({
  getAppEvents: () => ({ publish: publishMock }),
  locationService: {
    push: jest.fn(),
    getLocation: () => ({ pathname: '/a/grafana-pathfinder-app', search: '', hash: '' }),
  },
}));

jest.mock('@grafana/i18n', () => ({
  Trans: jest.fn(({ children }: { children: React.ReactNode }) => <>{children}</>),
  t: (key: string, fallback: string, vars?: Record<string, unknown>) => {
    const one =
      vars?.count === 1
        ? { 'myLearning.discoverMoreMilestones': '{{count}} milestone', 'myLearning.dueDayCount': '{{count}} day' }[key]
        : undefined;
    const template = one ?? fallback;
    return vars ? template.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k])) : template;
  },
}));

// Style keys come back as their own names so tests can assert on composition.
jest.mock('@grafana/ui', () => ({
  Portal: jest.requireActual('@grafana/ui').Portal,
  Tooltip: jest.requireActual('@grafana/ui').Tooltip,
  InteractiveTable: ({ columns, data, getRowId }: any) => (
    <table>
      <thead>
        <tr>
          {columns.map((column: any) => (
            <th key={column.id}>{column.header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.map((entry: any) => (
          <tr key={getRowId(entry)}>
            {columns.map((column: any) => (
              <td key={column.id}>{column.cell?.({ row: { original: entry } })}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
  Badge: ({ text }: any) => <span>{text}</span>,
  LinkButton: ({ children, href }: any) => <a href={href}>{children}</a>,
  Button: ({ children, icon: _icon, size: _size, variant: _variant, fullWidth: _fullWidth, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
  useStyles2: () => new Proxy({}, { get: (_target, prop) => String(prop) }),
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
  ConfirmModal: ({ isOpen, body, confirmText, dismissText, onConfirm, onDismiss }: any) =>
    isOpen ? (
      <div role="dialog">
        {body}
        <button onClick={onConfirm}>{confirmText}</button>
        <button onClick={onDismiss}>{dismissText}</button>
      </div>
    ) : null,
}));

// Mutable so individual tests can shape the paths and URL resolution the
// component reads through the learning-paths hook.
let mockPaths: any[] = [];
let mockGuideMetadata: Record<string, any> = {};
let mockCompletedGuides: string[] = [];
let mockBadges: any[] = [];
let mockBadgeDefinitions: Badge[] = [];
const mockGetPathGuides = jest.fn();
const mockGetPathProgress = jest.fn();
const mockIsPathCompleted = jest.fn();
const mockGetGuideUrlForPath = jest.fn();
const mockResetPathGuides = jest.fn();
let mockCatalogItems: CatalogPackage[] = [];
let mockCatalogProgress = new Map<string, { percent: number }>();
let mockDiscoverItems: Array<{
  id: string;
  title: string;
  contentUrl: string;
  milestoneCount?: number;
  description?: string;
  manifest?: Record<string, unknown>;
  catalogPackage?: CatalogPackage;
}> = [];
let mockDiscoverExcludeIdentities: Set<string> | undefined;
type MockAssignment = {
  ruleId?: string;
  targetSource?: string;
  targetType: string;
  targetId: string;
  title: string;
  trackId?: string;
  trackLabel?: string;
  assignedBy?: string;
  assignedAt?: string;
  dueAt?: string;
  overdue: boolean;
  satisfied: boolean;
  progress: number;
  guides?: Array<{ guideId: string; completed: boolean }>;
};
let mockAssignments: MockAssignment[] = [];
let mockGuideAssignments: AssignmentEntry[] = [];
let mockAssignedCompleted: MockAssignment[] = [];
let mockOnlinePaths: any[] = [];
let mockAssignmentsLoading = false;
let mockAssignmentsError = false;
const mockRetryAssignments = jest.fn();

jest.mock('../../learning-paths', () => ({
  pathSequences: jest.requireActual('../../learning-paths/path-sequences').pathSequences,
  catalogIdentity: jest.requireActual('../../learning-paths/catalog-learning-core').catalogIdentity,
  selectGuideAssignmentEntries: jest.requireActual('../../learning-paths/guide-assignment-entries')
    .selectGuideAssignmentEntries,
  selectLearningPathEntries: jest.requireActual('../../learning-paths/learning-path-entries').selectLearningPathEntries,
  selectPathAssignmentEntries: jest.requireActual('../../learning-paths/learning-path-entries')
    .selectPathAssignmentEntries,
  get BADGES() {
    return mockBadgeDefinitions;
  },
  pathCatalogIdentities: jest.requireActual('../../learning-paths/catalog-learning-core').pathCatalogIdentities,
  selectContinueLearning: jest.requireActual('../../learning-paths/catalog-learning-core').selectContinueLearning,
  useCatalogProgress: () => mockCatalogProgress,
  getPathsData: () => ({ guideMetadata: mockGuideMetadata }),
  useDiscoverMore: ({ excludeIdentities }: { excludeIdentities?: Set<string> }) => {
    mockDiscoverExcludeIdentities = excludeIdentities;
    return { items: mockDiscoverItems, isLoading: false, catalog: { items: mockCatalogItems, scope: 'test' } };
  },
  useLearningPaths: () => ({
    paths: mockPaths,
    badgesWithStatus: mockBadges,
    progress: { completedGuides: mockCompletedGuides, earnedBadges: [], streakDays: 0 },
    getPathGuides: mockGetPathGuides,
    getPathProgress: mockGetPathProgress,
    getPathProgressRollup: (id: string) => ({ percent: mockGetPathProgress(id), complete: mockIsPathCompleted(id) }),
    isPathCompleted: mockIsPathCompleted,
    getGuideUrlForPath: mockGetGuideUrlForPath,
    resetPath: jest.fn(),
    resetPathGuides: mockResetPathGuides,
    streakInfo: { days: 0 },
    isLoading: false,
  }),
  useMyAssignments: () => {
    const items = [...mockAssignments, ...mockAssignedCompleted];
    const assignmentByTargetId = new Map<string, MockAssignment>();
    for (const item of items) {
      if (!assignmentByTargetId.has(item.targetId)) {
        assignmentByTargetId.set(item.targetId, item);
      }
    }
    return {
      items,
      guideAssignments: mockGuideAssignments,
      pathAssignments: items.map((item) => ({ ...item, targetType: 'path', lifecycle: 'active' })),
      notDone: mockAssignments,
      assignmentByTargetId,
      onlinePaths: mockOnlinePaths,
      getPathGuides: mockGetPathGuides,
      isLoading: mockAssignmentsLoading,
      hasError: mockAssignmentsError,
      retry: mockRetryAssignments,
    };
  },
  daysUntilDue: jest.requireActual('../../learning-paths/assignments-core').daysUntilDue,
  getDueStatus: jest.requireActual('../../learning-paths/assignments-core').getDueStatus,
  formatDueDate: jest.requireActual('../../learning-paths/assignments-core').formatDueDate,
  compareResolvedAssignments: jest.requireActual('../../learning-paths/assignments-core').compareResolvedAssignments,
  getAssignmentGuideState: jest.requireActual('../../learning-paths/assignments-core').getAssignmentGuideState,
  getPathAssignment: jest.requireActual('../../learning-paths/assignments-core').getPathAssignment,
  markCurrentGuide: jest.requireActual('../../learning-paths/mark-current-guide').markCurrentGuide,
}));

jest.mock('../SkeletonLoader', () => ({ SkeletonLoader: () => null }));
jest.mock('../FeedbackButton/FeedbackButton', () => ({ FeedbackButton: () => null }));
jest.mock('../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: new Proxy({}, { get: (_t, p) => String(p) }),
  AnalyticsContentType: new Proxy({}, { get: (_t, p) => String(p) }),
}));
jest.mock('../../lib/user-storage', () => ({
  learningProgressStorage: { clear: jest.fn() },
  journeyCompletionStorage: { getAll: jest.fn(async () => ({})), clear: jest.fn() },
  learnJourneyRecordStorage: { clearAll: jest.fn() },
  interactiveStepStorage: { clearAll: jest.fn() },
  interactiveCompletionStorage: { clearAll: jest.fn(), peekAll: jest.fn(() => ({})) },
  milestoneCompletionStorage: { clearAll: jest.fn() },
  guideCompletionMarkStorage: { clearAllWithPrefix: jest.fn() },
}));
jest.mock('../../global-state/completion-store', () => ({ evictAllContentCaches: jest.fn() }));
const mockLegacyBadgesHidden = jest.fn(() => false);
jest.mock('../Achievements/useLegacyBadgesHidden', () => ({ useLegacyBadgesHidden: () => mockLegacyBadgesHidden() }));
jest.mock('../Achievements/AchievementsSection', () => ({
  AchievementsSection: () => <section data-testid="my-learning-achievements-section" />,
  HomeAchievementsShelf: () => <aside data-testid="home-achievements-shelf" />,
}));

const prepareMock = prepareGuideLaunch as jest.MockedFunction<typeof prepareGuideLaunch>;
const pushFaroLogMock = pushFaroLog as jest.Mock;

function deferred() {
  let resolve!: (r: PrepareGuideLaunchResult) => void;
  const promise = new Promise<PrepareGuideLaunchResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const okResult: PrepareGuideLaunchResult = {
  ok: true,
  launch: {
    url: 'https://grafana.com/docs/learning-paths/path-1/guide-1/',
    title: 'Guide one',
    type: 'learning-journey',
    source: 'home_page',
    preparedContent: {
      content: '{}',
      metadata: { title: 'Guide one' },
      type: 'learning-journey',
      url: 'https://grafana.com/docs/learning-paths/path-1/guide-1/',
      lastFetched: '2026-07-29T00:00:00.000Z',
    },
    requiresGrafanaUi: false,
  },
} as PrepareGuideLaunchResult;

beforeEach(() => {
  jest.requireMock('../../utils/openfeature').useBooleanFlag.mockReturnValue(true);
  jest.clearAllMocks();
  listCompletedLearnJourneysMock.mockResolvedValue([]);
  resolveLearnJourneyTitleMock.mockResolvedValue(undefined);
  prepareMock.mockImplementation(async (url, context) =>
    okResult.ok
      ? {
          ok: true,
          launch: {
            ...okResult.launch,
            url,
            title: context.title,
            source: context.source,
            packageInfo: context.packageInfo,
          },
        }
      : okResult
  );
  // Default: the repartition fixture — one URL-based path in progress, two at
  // the 1%/99% boundaries, one untouched, one complete.
  mockPaths = [
    {
      id: 'path-1',
      title: 'Started path',
      guides: ['guide-1'],
      url: 'https://grafana.com/docs/learning-paths/path-1/',
    },
    { id: 'path-new', title: 'New path', guides: ['guide-new'] },
    { id: 'edge-low', title: 'Barely started', guides: ['guide-1'] },
    { id: 'edge-high', title: 'Almost done', guides: ['guide-1'] },
    { id: 'path-done', title: 'Done path', guides: ['guide-2'] },
  ];
  mockGuideMetadata = {};
  mockCompletedGuides = ['guide-2'];
  mockBadges = [];
  mockBadgeDefinitions = [];
  mockDiscoverItems = [];
  mockCatalogItems = [];
  mockCatalogProgress = new Map();
  mockDiscoverExcludeIdentities = undefined;
  mockAssignments = [];
  mockGuideAssignments = [];
  mockAssignedCompleted = [];
  mockAssignmentsLoading = false;
  mockAssignmentsError = false;
  mockGetPathGuides.mockImplementation((id: string) =>
    id === 'path-done'
      ? [{ id: 'guide-2', title: 'Guide two', completed: true, isCurrent: false }]
      : id === 'path-new'
        ? [{ id: 'guide-new', title: 'New guide', completed: false, isCurrent: true }]
        : [{ id: 'guide-1', title: 'Guide one', completed: false, isCurrent: true }]
  );
  mockGetPathProgress.mockImplementation((id: string) =>
    id === 'path-done' ? 100 : id === 'path-1' ? 50 : id === 'edge-low' ? 1 : id === 'edge-high' ? 99 : 0
  );
  mockIsPathCompleted.mockImplementation((id: string) => id === 'path-done');
  mockGetGuideUrlForPath.mockReturnValue('https://grafana.com/docs/learning-paths/path-1/guide-1/');
  mockResetPathGuides.mockResolvedValue(undefined);
  resolvePackageNavLinksMock.mockResolvedValue([]);
});

afterEach(() => {
  for (const [, context] of prepareMock.mock.calls) {
    finishGuideLoad(context.loadContext, 'cancelled');
  }
  jest.useRealTimers();
});

describe('MyLearningTab launch flow', () => {
  it('shows a pending affordance on the launching card and re-enables after resolve', async () => {
    const { promise, resolve } = deferred();
    prepareMock.mockReturnValue(promise);
    const onOpenGuide = jest.fn();

    render(<MyLearningTab onOpenGuide={onOpenGuide} />);
    const continueButton = screen.getByTestId(testIds.learningPaths.continueButton('path-1'));
    fireEvent.click(continueButton);

    expect(continueButton).toBeDisabled();
    expect(continueButton).toHaveTextContent('Opening…');

    await act(async () => resolve(okResult));

    await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
    expect(continueButton).not.toBeDisabled();
    expect(continueButton).not.toHaveTextContent('Opening…');
  });

  it('cancels an unmounted launch before preparation resolves and suppresses late outcomes', async () => {
    jest.useFakeTimers();
    const { promise, resolve } = deferred();
    prepareMock.mockReturnValue(promise);
    const onOpenGuide = jest.fn();

    const { unmount } = render(<MyLearningTab onOpenGuide={onOpenGuide} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('path-1')));
    const loadContext = prepareMock.mock.calls[0]![1].loadContext;
    unmount();
    expect(recordGuideRender).toHaveBeenCalledWith(loadContext, 'cancelled', expect.any(Number), undefined);
    act(() => jest.advanceTimersByTime(60_000));

    await act(async () => resolve(okResult));
    finishGuideLoad(loadContext, 'error', { source: 'docs', stage: 'prepare', reason: 'unexpected-error' });
    expect(recordGuideRender).toHaveBeenCalledTimes(1);

    expect(onOpenGuide).not.toHaveBeenCalled();
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('hands the attempt to the destination without cancelling it when the launcher unmounts', async () => {
    const { promise, resolve } = deferred();
    prepareMock.mockReturnValue(promise);
    const onOpenGuide = jest.fn();
    const { unmount } = render(<MyLearningTab onOpenGuide={onOpenGuide} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('path-1')));
    const loadContext = prepareMock.mock.calls[0]![1].loadContext;
    if (!okResult.ok) {
      throw new Error('Expected successful fixture');
    }
    const launch = { ...okResult.launch, preparedContent: { ...okResult.launch.preparedContent, loadContext } };
    await act(async () => resolve({ ok: true, launch }));
    expect(onOpenGuide).toHaveBeenCalledWith(launch);
    unmount();
    expect(recordGuideRender).not.toHaveBeenCalled();
    finishGuideLoad(loadContext, 'rendered');
    expect(recordGuideRender).toHaveBeenCalledWith(loadContext, 'rendered', expect.any(Number), undefined);
  });

  it('surfaces a failed prepare as an error alert without opening a guide', async () => {
    prepareMock.mockResolvedValue({ ok: false, error: 'Failed to load content', errorCode: 'fetch-failed' });
    const onOpenGuide = jest.fn();

    render(<MyLearningTab onOpenGuide={onOpenGuide} />);
    const continueButton = screen.getByTestId(testIds.learningPaths.continueButton('path-1'));
    fireEvent.click(continueButton);

    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
    expect(publishMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'alert-error' }));
    expect(onOpenGuide).not.toHaveBeenCalled();
    // The alert replaces the pending pill: a dead click that only cleared the
    // pending state is the failure this path exists to rule out.
    expect(continueButton).not.toBeDisabled();
    expect(continueButton).not.toHaveTextContent('Opening…');
  });

  it('keeps launch-URL secrets and forwarded error text out of logger and Faro context', async () => {
    // The cover url (path-1's own .url, now what actually gets launched) is
    // where a secret would leak from, not the resolved-milestone url.
    mockPaths = mockPaths.map((path) =>
      path.id === 'path-1'
        ? { ...path, url: 'https://grafana.com/docs/learning-paths/path-1/?token=url-secret#fragment-secret' }
        : path
    );
    // Shaped like the fetch tier's forwarded Zod message (content-fetcher's
    // `Invalid guide: ${message}`), which interpolates the authored token.
    prepareMock.mockResolvedValue({
      ok: false,
      error:
        'Invalid guide: Unknown requirement "authored-token-secret". See https://grafana.com/docs/x?leak=free-text-secret',
      errorCode: 'fetch-failed',
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation();

    try {
      render(<MyLearningTab onOpenGuide={jest.fn()} />);
      fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('path-1')));

      await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
      const expectedContext = {
        content_url: 'grafana.com/docs/learning-paths/path-1/',
        error_code: 'fetch-failed',
      };
      expect(consoleError).toHaveBeenCalledWith('[MyLearning] Guide launch preparation failed', expectedContext);
      expect(pushFaroLogMock).toHaveBeenCalledWith(
        'error',
        '[MyLearning] Guide launch preparation failed',
        expectedContext
      );
      const emittedContext = JSON.stringify({ console: consoleError.mock.calls, faro: pushFaroLogMock.mock.calls });
      expect(emittedContext).not.toContain('url-secret');
      expect(emittedContext).not.toContain('fragment-secret');
      expect(emittedContext).not.toContain('authored-token-secret');
      expect(emittedContext).not.toContain('free-text-secret');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('keeps every not-yet-complete path in My Courses and only 100% in Completed', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const myCourses = screen.getByTestId(testIds.learningPaths.myCoursesSection);
    const completed = screen.getByTestId(testIds.learningPaths.completedSection);

    // Not-started (0%), boundary (1%/99%), and mid-progress (50%) all stay in My
    // Courses so a first-time user's bundled onboarding paths never disappear.
    expect(myCourses).toHaveTextContent('New path');
    expect(myCourses).toHaveTextContent('Barely started');
    expect(myCourses).toHaveTextContent('Started path');
    expect(myCourses).toHaveTextContent('Almost done');
    expect(myCourses).not.toHaveTextContent('Done path');

    expect(completed).toHaveTextContent('Done path');
    expect(completed).toHaveTextContent('Done');
    expect(completed).not.toHaveTextContent('New path');
    expect(completed).not.toHaveTextContent('Almost done');

    // Everything shown in My Courses / Completed is suppressed from Discover
    // More, so a bundled path never double-lists.
    expect(mockDiscoverExcludeIdentities).toEqual(
      new Set(['grafana:path-new', 'grafana:edge-low', 'grafana:path-1', 'grafana:edge-high', 'grafana:path-done'])
    );
  });

  it('keeps an unsatisfied assigned path in My Courses even at 100% local progress, alongside Completed', () => {
    // Without the Learn journeys flag the sidebar keeps its original Completed definition.
    jest
      .requireMock('../../utils/openfeature')
      .useBooleanFlag.mockImplementation((flag: string) => flag !== 'pathfinder.learn-journey-mode');
    // An outstanding assignment stays visible regardless of local-progress drift.
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-done',
        title: 'Done path',
        overdue: false,
        satisfied: false,
        progress: 100,
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const myCourses = screen.getByTestId(testIds.learningPaths.myCoursesSection);
    const completed = screen.getByTestId(testIds.learningPaths.completedSection);
    expect(myCourses).toHaveTextContent('Done path');
    expect(completed).toHaveTextContent('Done path');
  });

  it('lists an unsatisfied assigned path only in My Courses under the Learn journeys flag, as the Learn home does', () => {
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-done',
        title: 'Done path',
        overdue: false,
        satisfied: false,
        progress: 100,
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    expect(screen.getByTestId(testIds.learningPaths.myCoursesSection)).toHaveTextContent('Done path');
    expect(screen.getByTestId(testIds.learningPaths.completedSection)).not.toHaveTextContent('Done path');
  });

  it("sources a card's guide breakout and progress from the assignment's own guides, not local completion", async () => {
    // Local and assignment guide lists disagree; the card must follow the assignment.
    // path-new (not URL-based) so Continue resolves a per-guide title.
    mockGetPathGuides.mockImplementation((id: string) =>
      id === 'path-new'
        ? [
            { id: 'guide-1', title: 'Guide one', completed: true, isCurrent: false },
            { id: 'guide-2', title: 'Guide two', completed: false, isCurrent: true },
          ]
        : []
    );
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-new',
        title: 'New path',
        overdue: false,
        satisfied: false,
        progress: 50,
        guides: [
          { guideId: 'guide-1', completed: false },
          { guideId: 'guide-2', completed: true },
        ],
      },
    ];
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const card = screen.getByTestId(testIds.learningPaths.card('path-new'));
    expect(card).toHaveTextContent('2 modules');
    // guide-1 is locally done but not credited; Continue must warn before resetting it.
    fireEvent.click(within(card).getByTestId(testIds.learningPaths.continueButton('path-new')));
    expect(prepareMock).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Guide one');

    fireEvent.click(within(dialog).getByText('Reset and continue'));
    await waitFor(() =>
      expect(mockResetPathGuides).toHaveBeenCalledWith('path-new', [expect.objectContaining({ id: 'guide-1' })])
    );
    // After reset, guide-1 (outstanding) is current, not guide-2.
    await waitFor(() =>
      expect(prepareMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ title: 'Guide one' }))
    );
  });

  it('cancels the assignment reset dialog without launching or resetting anything', () => {
    mockGetPathGuides.mockImplementation((id: string) =>
      id === 'path-new'
        ? [
            { id: 'guide-1', title: 'Guide one', completed: true, isCurrent: false },
            { id: 'guide-2', title: 'Guide two', completed: false, isCurrent: true },
          ]
        : []
    );
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-new',
        title: 'New path',
        overdue: false,
        satisfied: false,
        progress: 50,
        guides: [
          { guideId: 'guide-1', completed: false },
          { guideId: 'guide-2', completed: true },
        ],
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const card = screen.getByTestId(testIds.learningPaths.card('path-new'));
    fireEvent.click(within(card).getByTestId(testIds.learningPaths.continueButton('path-new')));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByText('Cancel'));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockResetPathGuides).not.toHaveBeenCalled();
    expect(prepareMock).not.toHaveBeenCalled();
  });

  it('leaves a satisfied assignment out of My Courses once local progress also says done', () => {
    mockAssignedCompleted = [
      {
        targetType: 'path',
        targetId: 'path-done',
        title: 'Done path',
        overdue: false,
        satisfied: true,
        progress: 100,
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const myCourses = screen.getByTestId(testIds.learningPaths.myCoursesSection);
    const completed = screen.getByTestId(testIds.learningPaths.completedSection);
    expect(myCourses).not.toHaveTextContent('Done path');
    expect(completed).toHaveTextContent('Done path');
  });

  it('renders the stable My Learning section landmarks', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    expect(screen.getByTestId(testIds.learningPaths.myCoursesSection)).toBeInTheDocument();
    expect(screen.getByTestId(testIds.learningPaths.badgesSection)).toBeInTheDocument();
    expect(screen.getByTestId(testIds.learningPaths.discoverMoreSection)).toBeInTheDocument();
    expect(screen.getByTestId(testIds.learningPaths.completedSection)).toBeInTheDocument();
  });

  it('keeps the legacy badges and shows no achievements while achievements are not available', () => {
    mockLegacyBadgesHidden.mockReturnValue(false);
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    expect(screen.getByTestId(testIds.learningPaths.badgesSection)).toBeInTheDocument();
    expect(screen.getByText('Badges earned')).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.achievements.hubSection)).not.toBeInTheDocument();
  });

  it('replaces the legacy badges section and badge count with achievements once they are available', () => {
    mockLegacyBadgesHidden.mockReturnValue(true);
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    expect(screen.queryByTestId(testIds.learningPaths.badgesSection)).not.toBeInTheDocument();
    expect(screen.queryByText('Badges earned')).not.toBeInTheDocument();
    expect(screen.getByTestId(testIds.achievements.hubSection)).toBeInTheDocument();
    mockLegacyBadgesHidden.mockReturnValue(false);
  });

  it('keeps the legacy badge shelf on the Learn home while achievements are not available', () => {
    mockLegacyBadgesHidden.mockReturnValue(false);
    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    expect(screen.getByTestId(testIds.learningPaths.badgesSection)).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.achievements.homeShelf)).not.toBeInTheDocument();
  });

  it('puts the achievements shelf in the badge shelf slot on the Learn home once achievements are available', () => {
    mockLegacyBadgesHidden.mockReturnValue(true);
    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    expect(screen.queryByTestId(testIds.learningPaths.badgesSection)).not.toBeInTheDocument();
    expect(screen.getByTestId(testIds.achievements.homeShelf)).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.achievements.hubSection)).not.toBeInTheDocument();
    mockLegacyBadgesHidden.mockReturnValue(false);
  });

  it('shows the assigned track, counts guides over it, and launches the cover on that track', async () => {
    mockPaths = [
      {
        id: 'path-track',
        isPrivate: true,
        title: 'Track path',
        guides: ['g-foundation', 'g-ops-1', 'g-ops-2'],
        manifest: { type: 'path', milestones: ['g-foundation'] },
      },
    ];
    mockGetPathGuides.mockImplementation((id: string) =>
      id === 'path-track'
        ? [
            { id: 'g-ops-1', title: 'Ops one', completed: true, isCurrent: false },
            { id: 'g-ops-2', title: 'Ops two', completed: false, isCurrent: true },
          ]
        : []
    );
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-track',
        title: 'Track path',
        trackId: 'ops',
        trackLabel: 'Ops engineers',
        overdue: false,
        satisfied: false,
        progress: 50,
        guides: [
          { guideId: 'g-ops-1', completed: true },
          { guideId: 'g-ops-2', completed: false },
        ],
      },
    ];
    resolvePackageNavLinksMock.mockResolvedValue([
      { packageId: 'path-track', title: 'Track path', contentUrl: 'backend-guide:path-track' },
    ]);
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const card = within(screen.getByTestId(testIds.learningPaths.myCoursesSection)).getByTestId(
      testIds.learningPaths.card('path-track')
    );
    expect(card).toHaveTextContent('2 modules');
    expect(card.querySelector('.expandable')).toHaveTextContent('Track Ops engineers');

    fireEvent.click(within(card).getByTestId(testIds.learningPaths.continueButton('path-track')));

    await waitFor(() =>
      expect(prepareMock).toHaveBeenCalledWith(
        'backend-guide:path-track',
        expect.objectContaining({ packageInfo: expect.objectContaining({ packageId: 'path-track', trackId: 'ops' }) })
      )
    );
  });

  it('puts the due badge on the header meta and assigned-by in the expanded details', () => {
    mockPaths = [
      {
        id: 'path-1',
        title: 'Started path',
        guides: ['guide-1'],
        estimatedMinutes: 20,
      },
      { id: 'path-new', title: 'New path', guides: ['guide-new'] },
    ];
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-1',
        title: 'Started path',
        assignedBy: 'Org Admin',
        dueAt: '2099-01-15T00:00:00Z',
        overdue: false,
        satisfied: false,
        progress: 50,
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const assigned = screen.getByTestId(testIds.learningPaths.card('path-1'));
    const header = assigned.querySelector('.header');
    const details = assigned.querySelector('.expandable');

    expect(header).toHaveTextContent('Assigned');
    expect(header).toHaveTextContent(/\d+ days/);
    expect(header).not.toHaveTextContent('left');
    expect(header).toHaveTextContent('1 module');
    expect(header).not.toHaveTextContent('min');
    expect(header).not.toHaveTextContent('Assigned by');
    expect(details).toHaveTextContent('Assigned by');
    expect(details).toHaveTextContent('Org Admin');
    expect(details).toHaveTextContent(/Due .+ — \d+ days left/);
    expect(assigned).not.toHaveTextContent('Next:');

    const unassigned = screen.getByTestId(testIds.learningPaths.card('path-new'));
    expect(unassigned).not.toHaveTextContent('Started by you');
    expect(unassigned).not.toHaveTextContent('Assigned by');
    expect(unassigned).not.toHaveTextContent('Next:');
  });

  it('paints today yellow, overdue red, and later dates as the default badge', () => {
    const dueAt = (daysFromToday: number) => {
      const date = new Date();
      date.setHours(12, 0, 0, 0);
      date.setDate(date.getDate() + daysFromToday);
      return date.toISOString();
    };

    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-new',
        title: 'New path',
        assignedBy: 'Org Admin',
        dueAt: dueAt(0),
        overdue: false,
        satisfied: false,
        progress: 0,
      },
      {
        targetType: 'path',
        targetId: 'edge-low',
        title: 'Barely started',
        assignedBy: 'Org Admin',
        dueAt: dueAt(1),
        overdue: false,
        satisfied: false,
        progress: 1,
      },
      {
        targetType: 'path',
        targetId: 'path-1',
        title: 'Started path',
        assignedBy: 'Org Admin',
        dueAt: dueAt(-4),
        overdue: true,
        satisfied: false,
        progress: 50,
      },
      {
        targetType: 'path',
        targetId: 'edge-high',
        title: 'Almost done',
        assignedBy: 'Org Admin',
        dueAt: dueAt(7),
        overdue: false,
        satisfied: false,
        progress: 99,
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const today = screen.getByTestId(testIds.learningPaths.card('path-new'));
    const tomorrow = screen.getByTestId(testIds.learningPaths.card('edge-low'));
    const overdue = screen.getByTestId(testIds.learningPaths.card('path-1'));
    const later = screen.getByTestId(testIds.learningPaths.card('edge-high'));

    expect(today).toHaveTextContent('Assigned');
    expect(today).toHaveTextContent('Today');
    expect(today.className).toContain('cardUpcoming');
    expect(tomorrow).toHaveTextContent('1 day');
    expect(tomorrow).toHaveTextContent('1 day left');
    expect(tomorrow.className).not.toContain('cardUpcoming');
    expect(overdue).toHaveTextContent('Overdue');
    expect(overdue.className).toContain('cardOverdue');
    expect(overdue.className).not.toContain('cardUpcoming');
    expect(later).toHaveTextContent('7 days');
    expect(later).toHaveTextContent('7 days left');
    expect(later.className).not.toContain('cardUpcoming');
    expect(later.className).not.toContain('cardOverdue');
  });

  it('lifts assigned courses above unassigned ones, soonest due first', () => {
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-new',
        title: 'New path',
        assignedBy: 'Org Admin',
        dueAt: '2099-06-01T00:00:00Z',
        overdue: false,
        satisfied: false,
        progress: 0,
      },
      {
        targetType: 'path',
        targetId: 'path-1',
        title: 'Started path',
        assignedBy: 'Org Admin',
        dueAt: '2099-01-15T00:00:00Z',
        overdue: false,
        satisfied: false,
        progress: 50,
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const cards = [
      ...screen
        .getByTestId(testIds.learningPaths.myCoursesSection)
        .querySelectorAll('[data-testid^="learning-path-card-"]'),
    ].map((el) => el.getAttribute('data-testid'));

    expect(cards.slice(0, 2)).toEqual(['learning-path-card-path-1', 'learning-path-card-path-new']);
    expect(cards).toContain('learning-path-card-edge-low');
    expect(cards.indexOf('learning-path-card-path-new')).toBeLessThan(cards.indexOf('learning-path-card-edge-low'));
  });

  it('shows the more urgent assignment when two active rules target the same path', () => {
    // The backend keeps two rows for one path; the due-dated row must win.
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-1',
        title: 'Started path',
        assignedBy: 'Onboarding',
        dueAt: '2099-01-15T00:00:00Z',
        overdue: false,
        satisfied: false,
        progress: 50,
      },
      {
        targetType: 'path',
        targetId: 'path-1',
        title: 'Started path',
        assignedBy: 'Seller Track',
        overdue: false,
        satisfied: false,
        progress: 50,
      },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const card = screen.getByTestId('learning-path-card-path-1');
    expect(card).toHaveTextContent('Onboarding');
    expect(card).not.toHaveTextContent('Seller Track');
  });

  it('labels Discover more path contents consistently as modules', () => {
    mockDiscoverItems = [
      { id: 'pkg-1', title: 'Package one', contentUrl: 'https://cdn.example/pkg-1/content.json', milestoneCount: 1 },
      { id: 'pkg-2', title: 'Package two', contentUrl: 'https://cdn.example/pkg-2/content.json', milestoneCount: 2 },
    ];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const firstCard = screen.getByTestId(testIds.learningPaths.discoverMoreCard('pkg-1'));
    const secondCard = screen.getByTestId(testIds.learningPaths.discoverMoreCard('pkg-2'));
    expect(firstCard).toHaveTextContent('1 module');
    expect(secondCard).toHaveTextContent('2 modules');
    expect(firstCard).not.toHaveTextContent('guide');
    expect(secondCard).not.toHaveTextContent('guide');
  });

  it('lists every course and badge inline instead of behind a view-all toggle', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    // Four in-progress paths, all rendered: the sections scroll rather than
    // truncate, so a fifth path can never hide behind an expand affordance.
    const myCourses = screen.getByTestId(testIds.learningPaths.myCoursesSection);
    expect(myCourses.querySelectorAll('[data-testid^="learning-path-card-"]')).toHaveLength(4);
    expect(screen.queryByText('View all (4)')).not.toBeInTheDocument();
    expect(screen.queryByText('Show less')).not.toBeInTheDocument();
  });

  it('describes what Discover more offers under its title', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    expect(screen.getByTestId(testIds.learningPaths.discoverMoreSection)).toHaveTextContent(
      'Structured paths to help you master Grafana step by step'
    );
  });

  it('shows short Discover descriptions directly without an empty disclosure', () => {
    mockDiscoverItems = [
      {
        id: 'pkg-described',
        title: 'Package one',
        contentUrl: 'https://cdn.example/pkg-1/content.json',
        description: 'Ship your first dashboard',
      },
    ];
    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    expect(screen.getByTestId(testIds.learningPaths.discoverMoreCard('pkg-described'))).toHaveTextContent(
      'Ship your first dashboard'
    );
    expect(screen.queryByTestId(testIds.learningPaths.discoverMoreExpand('pkg-described'))).not.toBeInTheDocument();
  });

  it.each([false, true])(
    'keeps badge details outside the page layout and supports dismissal (homepage=%s)',
    (homepage) => {
      mockBadges = [
        {
          id: 'first-steps',
          title: 'First steps',
          description: 'Complete a guide',
          earnedAt: 1,
          trigger: { type: 'guide-completed' },
        },
      ];
      const { container } = render(<MyLearningTab homepage={homepage} onOpenGuide={jest.fn()} />);
      expect(screen.getByTestId(testIds.learningPaths.badgesSection)).toBeInTheDocument();
      fireEvent.click(screen.getByTestId(testIds.learningPaths.badgeItem('first-steps')));
      const details = screen.getByTestId(testIds.learningPaths.badgesModal);
      expect(details).toHaveTextContent('First steps');
      expect(container).not.toContainElement(details);
      fireEvent.click(screen.getByTestId(testIds.learningPaths.badgesModalClose));
      expect(screen.queryByTestId(testIds.learningPaths.badgesModal)).not.toBeInTheDocument();
    }
  );

  it('toggles a My paths card from the keyboard without firing its actions', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    // 'path-new' is collapsed by default (only the first in-progress path auto-expands).
    const chevron = screen.getByTestId(testIds.learningPaths.expandButton('path-new'));
    expect(chevron).toHaveAttribute('aria-expanded', 'false');

    // Enter on the chevron used to toggle twice — once from the keydown bubbling
    // to the header, once from the button's activation click — cancelling out.
    fireEvent.keyDown(chevron, { key: 'Enter' });
    fireEvent.click(chevron);
    expect(chevron).toHaveAttribute('aria-expanded', 'true');

    // Enter on Continue must launch only, never also collapse the card.
    fireEvent.keyDown(screen.getByTestId(testIds.learningPaths.continueButton('path-new')), { key: 'Enter' });
    expect(chevron).toHaveAttribute('aria-expanded', 'true');
  });

  it('exposes the My paths card actions to assistive tech', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    const card = screen.getByTestId(testIds.learningPaths.card('path-new'));

    // `role="button"` on the header would be Children Presentational, hiding the
    // nested Continue and chevron controls.
    expect(card.querySelector('[role="button"]')).toBeNull();

    const chevron = screen.getByTestId(testIds.learningPaths.expandButton('path-new'));
    const region = card.querySelector(`#${CSS.escape(chevron.getAttribute('aria-controls')!)}`);
    expect(region).toHaveAttribute('aria-hidden', 'true');

    fireEvent.click(chevron);
    expect(region).toHaveAttribute('aria-hidden', 'false');
  });

  it('expands modules in place without launching and keeps Start accessible', () => {
    mockDiscoverItems = [
      {
        id: 'pkg-1',
        title: 'Package one',
        contentUrl: 'https://cdn.example/pkg-1/content.json',
        catalogPackage: {
          id: 'pkg-1',
          key: 'online-cdn:pkg-1',
          title: 'Package one',
          source: 'grafana',
          format: 'path',
          url: 'https://cdn.example/pkg-1/content.json',
          memberIds: ['module-1'],
        },
      },
    ];
    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    const card = screen.getByTestId(testIds.learningPaths.discoverMoreCard('pkg-1'));
    const expand = within(card).getByRole('button', { name: /Show modules/ });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(expand).toHaveAttribute('aria-expanded', 'true');
    expect(card).toHaveTextContent('Module list');
    expect(within(card).getByRole('button', { name: 'Start path' })).toBeInTheDocument();
    expect(prepareMock).not.toHaveBeenCalled();
  });

  it('hides the Discover Browse entry point when the browser flag is off', () => {
    jest.requireMock('../../utils/openfeature').useBooleanFlag.mockReturnValue(false);
    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Browse all' })).not.toBeInTheDocument();
    expect(openCatalogBrowser).not.toHaveBeenCalled();
  });

  it('opens Browse all in the sidebar', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Browse all' }));
    expect(openCatalogBrowser).toHaveBeenCalledWith({ source: 'my_learning_discover_more' });
  });

  it('surfaces arbitrary incomplete official content without duplicating courses or minting attempts', async () => {
    const entry = (
      id: string,
      format: 'guide' | 'path',
      source: 'grafana' | 'organization' = 'grafana'
    ): CatalogPackage => ({
      id,
      key: `${source}:${id}`,
      title: `Catalog ${id}`,
      source,
      format,
      url: `https://cdn.example/${id}/content.json`,
    });
    mockCatalogItems = [
      entry('new-guide', 'guide'),
      entry('new-path', 'path'),
      entry('third-guide', 'guide'),
      entry('path-1', 'path'),
      entry('done', 'guide'),
      entry('untouched', 'path'),
      entry('private', 'guide', 'organization'),
    ];
    mockCatalogProgress = new Map([
      ['grafana:new-guide', { percent: 20 }],
      ['grafana:new-path', { percent: 40 }],
      ['grafana:third-guide', { percent: 30 }],
      ['grafana:path-1', { percent: 50 }],
      ['grafana:done', { percent: 100 }],
      ['organization:private', { percent: 60 }],
    ]);
    prepareMock.mockResolvedValue(okResult);
    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    const shelf = screen.getByTestId('continue-learning-section');
    expect(shelf).toHaveTextContent('Catalog new-guide');
    expect(shelf).toHaveTextContent('Catalog new-path');
    expect(shelf).toHaveTextContent('Catalog third-guide');
    expect(shelf.querySelector('.scrollRegion')).toContainElement(within(shelf).getAllByRole('article')[2]!);
    expect(within(shelf).getAllByRole('article')).toHaveLength(3);
    expect(shelf).not.toHaveTextContent('Catalog path-1');
    expect(shelf).not.toHaveTextContent('Catalog done');
    expect(shelf).not.toHaveTextContent('Catalog untouched');
    expect(shelf).not.toHaveTextContent('Catalog private');
    expect(prepareMock).not.toHaveBeenCalled();
    fireEvent.click(within(shelf).getAllByRole('button', { name: 'Resume' })[0]!);
    await waitFor(() => expect(openGuideInSidebar).toHaveBeenCalledWith(okResult.ok ? okResult.launch : undefined));
  });

  it('launches a Discover More item through prepareGuideLaunch', async () => {
    mockDiscoverItems = [{ id: 'pkg-1', title: 'Package one', contentUrl: 'https://cdn.example/pkg-1/content.json' }];
    prepareMock.mockResolvedValue(okResult);
    const onOpenGuide = jest.fn();

    render(<MyLearningTab onOpenGuide={onOpenGuide} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.discoverMoreStart('pkg-1')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalledTimes(1));
    expect(prepareMock).toHaveBeenCalledWith(
      'https://cdn.example/pkg-1/content.json',
      expect.objectContaining({ title: 'Package one', packageInfo: undefined, source: 'package_browser' })
    );
    expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.OpenResourceClick, {
      content_title: 'Package one',
      content_url: 'https://cdn.example/pkg-1/content.json',
      content_type: 'LearningJourney',
      interaction_location: 'my_learning_discover_more',
    });
  });

  it('threads the inlined manifest through as packageInfo so the item resolves its milestone context', async () => {
    mockDiscoverItems = [
      {
        id: 'pkg-1',
        title: 'Package one',
        contentUrl: 'https://cdn.example/pkg-1/content.json',
        manifest: { type: 'path', milestones: ['m1', 'm2'] },
      },
    ];
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.discoverMoreStart('pkg-1')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalledTimes(1));
    expect(prepareMock).toHaveBeenCalledWith(
      'https://cdn.example/pkg-1/content.json',
      expect.objectContaining({
        packageInfo: {
          packageId: 'pkg-1',
          packageManifest: { type: 'path', milestones: ['m1', 'm2'], id: 'pkg-1' },
        },
      })
    );
  });
});

describe('MyLearningTab — private paths split', () => {
  const privatePath = { id: 'ap-path', title: 'Alerting enablement', guides: ['fe-alerting-01'], isPrivate: true };

  it('omits the Private paths section entirely when the namespace has none', () => {
    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    expect(screen.queryByTestId(testIds.learningPaths.privatePathsSection)).not.toBeInTheDocument();
  });

  it('routes an in-progress private path to Private paths and out of My paths', () => {
    mockPaths = [...mockPaths, privatePath];

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const privateSection = screen.getByTestId(testIds.learningPaths.privatePathsSection);
    expect(privateSection).toHaveTextContent('Alerting enablement');
    expect(privateSection).toHaveTextContent('Paths published for your organization');

    const myCourses = screen.getByTestId(testIds.learningPaths.myCoursesSection);
    expect(myCourses).not.toHaveTextContent('Alerting enablement');
    expect(myCourses).toHaveTextContent('Started path');

    // Still suppressed from Discover more — the split must not reopen the
    // double-listing the exclude set exists to prevent.
    expect(mockDiscoverExcludeIdentities).toContain('organization:ap-path');
  });

  it('moves a completed private path to Completed rather than keeping it in Private paths', () => {
    mockPaths = [...mockPaths, privatePath];
    mockGetPathProgress.mockImplementation((id: string) => (id === 'ap-path' || id === 'path-done' ? 100 : 0));
    mockIsPathCompleted.mockImplementation((id: string) => id === 'ap-path' || id === 'path-done');

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    expect(screen.queryByTestId(testIds.learningPaths.privatePathsSection)).not.toBeInTheDocument();
    expect(screen.getByTestId(testIds.learningPaths.completedSection)).toHaveTextContent('Alerting enablement');
  });
});

describe('MyLearningTab — online course package cover launch', () => {
  it('resolves and lands a fresh public/CDN package path on its own cover page', async () => {
    mockPaths = [
      {
        id: 'core-grafana-concepts-lj',
        title: 'Core Grafana concepts',
        guides: ['core-grafana-concepts-data-sources'],
        manifest: { type: 'path', milestones: ['core-grafana-concepts-data-sources'] },
      },
    ];
    mockGetPathProgress.mockReturnValue(0);
    resolvePackageNavLinksMock.mockResolvedValue([
      {
        packageId: 'core-grafana-concepts-lj',
        title: 'Core Grafana concepts',
        contentUrl: 'bundled:core-grafana-concepts-lj/content.json',
      },
    ]);
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('core-grafana-concepts-lj')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalled());
    expect(resolvePackageNavLinksMock).toHaveBeenCalledWith(['core-grafana-concepts-lj']);
    // A real navLink.contentUrl resolved, so this is a genuine cover launch —
    // contrasts with the 'first_guide_fallback' case below.
    expect(reportAppInteraction).toHaveBeenCalledWith(
      'OpenResourceClick',
      expect.objectContaining({ launch_target: 'cover_page' })
    );
    expect(prepareMock).toHaveBeenCalledWith('bundled:core-grafana-concepts-lj/content.json', {
      title: 'Core Grafana concepts',
      source: 'home_page',
      loadContext: expect.objectContaining({ loadId: expect.any(String) }),
      packageInfo: {
        packageId: 'core-grafana-concepts-lj',
        packageManifest: {
          type: 'path',
          milestones: ['core-grafana-concepts-data-sources'],
          id: 'core-grafana-concepts-lj',
        },
      },
    });
  });

  it('resuming an in-progress public/CDN package path also lands on its cover page', async () => {
    mockPaths = [
      {
        id: 'core-grafana-concepts-lj',
        title: 'Core Grafana concepts',
        guides: ['core-grafana-concepts-data-sources'],
        manifest: { type: 'path', milestones: ['core-grafana-concepts-data-sources'] },
      },
    ];
    mockGetPathProgress.mockReturnValue(40);
    resolvePackageNavLinksMock.mockResolvedValue([
      {
        packageId: 'core-grafana-concepts-lj',
        title: 'Core Grafana concepts',
        contentUrl: 'bundled:core-grafana-concepts-lj/content.json',
      },
    ]);
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('core-grafana-concepts-lj')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalled());
    expect(resolvePackageNavLinksMock).toHaveBeenCalledWith(['core-grafana-concepts-lj']);
    expect(prepareMock).toHaveBeenCalledWith('bundled:core-grafana-concepts-lj/content.json', {
      title: 'Core Grafana concepts',
      source: 'home_page',
      loadContext: expect.objectContaining({ loadId: expect.any(String) }),
      packageInfo: {
        packageId: 'core-grafana-concepts-lj',
        packageManifest: {
          type: 'path',
          milestones: ['core-grafana-concepts-data-sources'],
          id: 'core-grafana-concepts-lj',
        },
      },
    });
  });

  // Regression test (Cursor Bugbot, "Cover launch lock starts too late"): the
  // in-flight lock used to be acquired inside `launch`, which only runs after
  // resolvePackageNavLinks resolves — leaving the Continue button clickable
  // (launchingId stays null) for that whole window. A second click during
  // the resolve could start a second resolve/launch, potentially opening a
  // different path if the second click hit another path's Continue button.
  it('does not start a second resolve/launch when clicked again while resolvePackageNavLinks is still pending', async () => {
    mockPaths = [
      {
        id: 'core-grafana-concepts-lj',
        title: 'Core Grafana concepts',
        guides: ['core-grafana-concepts-data-sources'],
        manifest: { type: 'path', milestones: ['core-grafana-concepts-data-sources'] },
      },
    ];
    mockGetPathProgress.mockReturnValue(0);
    let resolveNavLinks!: (value: Array<{ packageId: string; title: string; contentUrl: string }>) => void;
    resolvePackageNavLinksMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveNavLinks = resolve;
      })
    );
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    const continueButton = screen.getByTestId(testIds.learningPaths.continueButton('core-grafana-concepts-lj'));
    fireEvent.click(continueButton);
    await waitFor(() => expect(resolvePackageNavLinksMock).toHaveBeenCalledTimes(1));

    // Second click while the resolve is still pending — the lock must
    // already be held at this point, before resolvePackageNavLinks settles.
    fireEvent.click(continueButton);
    expect(resolvePackageNavLinksMock).toHaveBeenCalledTimes(1);

    resolveNavLinks([
      {
        packageId: 'core-grafana-concepts-lj',
        title: 'Core Grafana concepts',
        contentUrl: 'bundled:core-grafana-concepts-lj/content.json',
      },
    ]);

    await waitFor(() => expect(prepareMock).toHaveBeenCalledTimes(1));
  });

  // Regression test (Cursor Bugbot, "Empty cover URL still launches"):
  // openPathCover used to call launch unconditionally even when
  // resolvePackageNavLinks resolved with no contentUrl, sending an empty URL
  // through prepareGuideLaunch to fail with only a generic error toast.
  it('falls back to the first member guide when resolvePackageNavLinks resolves with no contentUrl', async () => {
    mockPaths = [
      {
        id: 'core-grafana-concepts-lj',
        title: 'Core Grafana concepts',
        guides: ['core-grafana-concepts-data-sources'],
        manifest: { type: 'path', milestones: ['core-grafana-concepts-data-sources'] },
      },
    ];
    mockGetPathProgress.mockReturnValue(0);
    resolvePackageNavLinksMock.mockResolvedValue([]);
    mockGetGuideUrlForPath.mockReturnValue('https://grafana.com/docs/core-grafana-concepts-data-sources/');
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('core-grafana-concepts-lj')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalled());
    expect(mockGetGuideUrlForPath).toHaveBeenCalledWith(
      'core-grafana-concepts-data-sources',
      'core-grafana-concepts-lj',
      expect.objectContaining({ id: 'core-grafana-concepts-lj' })
    );
    // Regression test (Cursor Bugbot, "Fallback launch mislabeled cover"):
    // this fallback opens the first member guide, not the cover — the
    // analytics discriminator must reflect what actually opened.
    expect(reportAppInteraction).toHaveBeenCalledWith(
      'OpenResourceClick',
      expect.objectContaining({ launch_target: 'first_guide_fallback' })
    );
    expect(prepareMock).toHaveBeenCalledWith(
      'https://grafana.com/docs/core-grafana-concepts-data-sources/',
      expect.objectContaining({ title: 'Core Grafana concepts' })
    );
  });
});

describe('MyLearningTab — App Platform guide launch', () => {
  it('lands a fresh App Platform path on its own cover page, same as any other package path', async () => {
    mockPaths = [
      {
        id: 'ap-path',
        isPrivate: true,
        title: 'Alerting enablement',
        guides: ['fe-alerting-01'],
        manifest: { type: 'path', repository: 'app-platform', milestones: ['fe-alerting-01', 'fe-alerting-02'] },
      },
    ];
    mockGetPathProgress.mockReturnValue(0);
    resolvePackageNavLinksMock.mockResolvedValue([
      { packageId: 'ap-path', title: 'Alerting enablement', contentUrl: 'backend-guide:ap-path' },
    ]);
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('ap-path')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalled());
    expect(resolvePackageNavLinksMock).not.toHaveBeenCalled();
    expect(prepareMock).toHaveBeenCalledWith('backend-guide:ap-path', {
      title: 'Alerting enablement',
      source: 'home_page',
      loadContext: expect.objectContaining({ loadId: expect.any(String) }),
      packageInfo: {
        packageId: 'ap-path',
        packageManifest: {
          type: 'path',
          repository: 'app-platform',
          milestones: ['fe-alerting-01', 'fe-alerting-02'],
          id: 'ap-path',
        },
      },
    });
  });

  it('resuming an in-progress App Platform path still lands on its cover page', async () => {
    mockPaths = [
      {
        id: 'ap-path',
        isPrivate: true,
        title: 'Alerting enablement',
        guides: ['fe-alerting-01'],
        manifest: { type: 'path', repository: 'app-platform', milestones: ['fe-alerting-01', 'fe-alerting-02'] },
      },
    ];
    mockGetPathProgress.mockReturnValue(40);
    resolvePackageNavLinksMock.mockResolvedValue([
      { packageId: 'ap-path', title: 'Alerting enablement', contentUrl: 'backend-guide:ap-path' },
    ]);
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('ap-path')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalled());
    // Same cover-launch outcome as the fresh case above — the cover's own CTA
    // (LearningPathTableOfContents) is what resolves the current milestone,
    // not this launch call.
    expect(resolvePackageNavLinksMock).not.toHaveBeenCalled();
    expect(prepareMock).toHaveBeenCalledWith('backend-guide:ap-path', {
      title: 'Alerting enablement',
      source: 'home_page',
      loadContext: expect.objectContaining({ loadId: expect.any(String) }),
      packageInfo: {
        packageId: 'ap-path',
        packageManifest: {
          type: 'path',
          repository: 'app-platform',
          milestones: ['fe-alerting-01', 'fe-alerting-02'],
          id: 'ap-path',
        },
      },
    });
  });

  it('falls back to bundled:<id> with no packageInfo when no manifest/URL resolves', async () => {
    mockPaths = [{ id: 'bundled-path', title: 'Bundled path', guides: ['bundled-guide'] }];
    mockGetPathGuides.mockReturnValue([
      { id: 'bundled-guide', title: 'Bundled guide', completed: false, isCurrent: true },
    ]);
    mockGetGuideUrlForPath.mockReturnValue(undefined);
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('bundled-path')));

    await waitFor(() => expect(prepareMock).toHaveBeenCalled());
    expect(prepareMock).toHaveBeenCalledWith('bundled:bundled-guide', {
      title: expect.any(String),
      source: 'home_page',
      loadContext: expect.objectContaining({ loadId: expect.any(String) }),
      packageInfo: undefined,
    });
  });
});

describe('MyLearningTab — reset all learning progress', () => {
  it('drops milestone checklists so a single later completion cannot re-complete a course', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(milestoneCompletionStorage.clearAll).toHaveBeenCalledTimes(1));
    confirmSpy.mockRestore();
  });

  it('drops every finished Learn journey, so a reset learner is not listed as having completed one', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(learnJourneyRecordStorage.clearAll).toHaveBeenCalledTimes(1));
    confirmSpy.mockRestore();
  });

  it('drops every guide completion mark, so a marked guide comes back unmarked', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(guideCompletionMarkStorage.clearAllWithPrefix).toHaveBeenCalledTimes(1));
    confirmSpy.mockRestore();
  });

  it('leaves milestone checklists alone when the confirmation is declined', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(milestoneCompletionStorage.clearAll).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('discards queued completion writes, so the queue cannot mint records for the guides just cleared', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(discardQueuedCompletionWrites).toHaveBeenCalledTimes(1));
    confirmSpy.mockRestore();
  });

  // Reset-then-re-mark defect: without this, a guide re-completed after
  // "Reset all learning progress" dedupes against a completion this reset
  // just erased and gets no durable record.
  it('lifts the completion-recorder dedupe guard for every guide', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(invalidateAllEmittedCompletions).toHaveBeenCalledTimes(1));
    confirmSpy.mockRestore();
  });

  it('discards before the first awaited clear, so a drain cannot fire mid-reset', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(learningProgressStorage.clear).toHaveBeenCalledTimes(1));
    const discardOrder = (discardQueuedCompletionWrites as jest.Mock).mock.invocationCallOrder[0]!;
    const achievementDiscardOrder = (discardQueuedAchievementEvents as jest.Mock).mock.invocationCallOrder[0]!;
    const firstClearOrder = (learningProgressStorage.clear as jest.Mock).mock.invocationCallOrder[0]!;
    expect(discardOrder).toBeLessThan(firstClearOrder);
    expect(achievementDiscardOrder).toBeLessThan(firstClearOrder);
    confirmSpy.mockRestore();
  });

  it('keeps queued completion writes when the confirmation is declined', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(discardQueuedCompletionWrites).not.toHaveBeenCalled();
    expect(discardQueuedAchievementEvents).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  function resetEvents(): unknown[][] {
    return jest.mocked(reportAppInteraction).mock.calls.filter(([type]) => type === UserInteraction.ResetProgressClick);
  }

  it('reports one all-scope reset from the footer when confirmed', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(learningProgressStorage.clear).toHaveBeenCalledTimes(1));
    expect(resetEvents()).toEqual([
      [UserInteraction.ResetProgressClick, { reset_scope: 'all', interaction_location: 'my_learning_footer' }],
    ]);
    confirmSpy.mockRestore();
  });

  it('reports no reset when the confirmation is declined', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    fireEvent.click(screen.getByTestId(testIds.learningPaths.resetProgressButton));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(resetEvents()).toHaveLength(0);
    confirmSpy.mockRestore();
  });
});

describe('homepage path launches', () => {
  it.each(
    (['path', 'assignment', 'catalogue path', 'guide'] as const).flatMap((origin) =>
      [false, true].map((requiresGrafanaUi) => ({ origin, requiresGrafanaUi }))
    )
  )(
    'routes a Home $origin click using the prepared content classification (requires Grafana: $requiresGrafanaUi)',
    async ({ origin, requiresGrafanaUi }) => {
      const url = 'https://grafana.com/docs/learning-paths/path-1/';
      const title = 'Home learning';
      mockPaths =
        origin === 'path' || origin === 'assignment' ? [{ id: 'path-1', title, guides: ['guide-1'], url }] : [];
      mockAssignments =
        origin === 'assignment'
          ? [{ targetType: 'path', targetId: 'path-1', title, overdue: false, satisfied: false, progress: 50 }]
          : [];
      mockCatalogItems =
        origin === 'catalogue path' || origin === 'guide'
          ? [
              {
                key: 'online-cdn:home',
                id: 'home',
                title,
                source: 'grafana',
                format: origin === 'guide' ? 'guide' : 'path',
                url,
              },
            ]
          : [];
      mockCatalogProgress = new Map([['online-cdn:home', { percent: 50 }]]);
      prepareMock.mockImplementation(async (launchUrl, context) =>
        okResult.ok
          ? {
              ok: true,
              launch: {
                ...okResult.launch,
                url: launchUrl,
                title: context.title,
                source: context.source,
                requiresGrafanaUi,
              },
            }
          : okResult
      );
      render(<MyLearningTab homepage onOpenGuide={openPreparedGuide} />);

      fireEvent.click(screen.getByRole('button', { name: title }));

      const surface = requiresGrafanaUi ? 'sidebar' : 'fullscreen';
      await waitFor(() => expect(panelModeManager.setModeTransient).toHaveBeenCalledWith(surface));
      expect(prepareMock).toHaveBeenCalledTimes(1);
      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.GuideLaunchSurfaceChosen,
        expect.objectContaining({ surface, requires_grafana_ui: requiresGrafanaUi })
      );
      if (requiresGrafanaUi) {
        expect(guideLaunchStore.stage).toHaveBeenCalledWith(
          expect.objectContaining({ url, preparedContent: expect.anything() })
        );
        expect(locationService.push).not.toHaveBeenCalled();
      } else {
        expect(locationService.push).toHaveBeenCalledTimes(1);
        expect(panelModeManager.setPendingGuide).toHaveBeenCalledWith(
          expect.objectContaining({ url, preparedContent: expect.anything() })
        );
        expect(guideLaunchStore.stage).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['resolution', 'preparation'])('shows a retryable catalogue path error when %s fails', async (failure) => {
    mockPaths = [];
    mockCatalogItems = [
      {
        key: 'online-cdn:catalogue-path',
        id: 'catalogue-path',
        title: 'Catalogue path',
        source: 'grafana',
        format: 'path',
        url: '',
        memberIds: ['guide-1'],
        curatedPath: {
          id: 'catalogue-path',
          title: 'Catalogue path',
          description: '',
          guides: ['guide-1'],
          badgeId: '',
          manifest: { type: 'path' },
        },
      },
    ];
    mockCatalogProgress = new Map([['online-cdn:catalogue-path', { percent: 25 }]]);
    const cover = [
      { contentUrl: 'https://grafana.com/docs/learning-paths/catalogue-path/', repository: 'interactive-tutorials' },
    ];
    resolvePackageNavLinksMock.mockResolvedValue(cover);
    if (failure === 'resolution') {
      resolvePackageNavLinksMock.mockRejectedValueOnce(new Error('private resolution details'));
    } else {
      prepareMock.mockResolvedValueOnce({ ok: false, error: 'private preparation details', errorCode: 'fetch-failed' });
    }
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
    const title = screen.getByRole('button', { name: 'Catalogue path' });

    fireEvent.click(title);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not open this guide. It may have been removed or unpublished. Try again.'
    );
    expect(title).toBeEnabled();
    expect(screen.queryByText(/private .* details/)).not.toBeInTheDocument();
    expect(onOpenGuide).not.toHaveBeenCalled();

    fireEvent.click(title);

    await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows an assignment as opening and disables competing row and card launches until preparation settles', async () => {
    mockAssignments = [
      { targetType: 'path', targetId: 'path-1', title: 'Started path', overdue: false, satisfied: false, progress: 50 },
      { targetType: 'path', targetId: 'path-new', title: 'New path', overdue: false, satisfied: false, progress: 0 },
    ];
    const pending = deferred();
    prepareMock.mockReturnValueOnce(pending.promise);
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
    const assigned = within(screen.getByRole('region', { name: 'Your assignments' }));
    const first = assigned.getByRole('button', { name: 'Started path' });
    const other = assigned.getByRole('button', { name: 'New path' });
    const path = screen.getByRole('button', { name: 'Almost done' });

    fireEvent.click(first);

    expect(assigned.getByRole('status')).toHaveTextContent('Opening…');
    expect(first).toHaveAttribute('aria-busy', 'true');
    expect(first).toBeDisabled();
    expect(other).toBeDisabled();
    expect(path).toBeDisabled();
    fireEvent.click(other.closest('tr')!.querySelectorAll('td')[2]!);
    fireEvent.click(path.closest('[data-learning-card]')!);
    expect(prepareMock).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(okResult));

    await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
    expect(first).toBeEnabled();
    expect(other).toBeEnabled();
    expect(path).toBeEnabled();
    expect(assigned.queryByRole('status')).not.toBeInTheDocument();
  });

  it.each(['Known path', 'Catalogue path'])(
    'blocks competing launches while %s is resolving, then releases the lock',
    async (firstTitle) => {
      mockPaths = [
        { id: 'path-1', title: 'Known path', guides: ['guide-1'], manifest: { id: 'path-1', type: 'path' } },
      ];
      mockCatalogItems = [
        {
          key: 'cdn:catalogue-path',
          id: 'catalogue-path',
          title: 'Catalogue path',
          format: 'path',
          source: 'grafana',
          url: '',
          memberIds: ['catalogue-guide'],
          curatedPath: {
            id: 'catalogue-path',
            title: 'Catalogue path',
            description: '',
            guides: ['catalogue-guide'],
            badgeId: '',
            manifest: { id: 'catalogue-path', type: 'path' },
          },
        },
        {
          key: 'cdn:catalogue-guide',
          id: 'catalogue-guide',
          title: 'Catalogue guide',
          format: 'guide',
          source: 'grafana',
          url: 'bundled:catalogue-guide',
        },
      ];
      mockCatalogProgress = new Map([
        ['cdn:catalogue-path', { percent: 25 }],
        ['cdn:catalogue-guide', { percent: 25 }],
      ]);
      const cover = [
        { contentUrl: 'https://grafana.com/docs/learning-paths/test/', repository: 'interactive-tutorials' },
      ];
      let finishResolve!: (value: typeof cover) => void;
      resolvePackageNavLinksMock.mockReturnValueOnce(
        new Promise<typeof cover>((resolve) => {
          finishResolve = resolve;
        })
      );
      const onOpenGuide = jest.fn();
      render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
      const secondTitle = firstTitle === 'Known path' ? 'Catalogue path' : 'Known path';

      fireEvent.click(screen.getByRole('button', { name: firstTitle }));
      fireEvent.click(screen.getByRole('button', { name: secondTitle }));

      expect(screen.getByRole('button', { name: firstTitle })).toBeDisabled();
      expect(screen.getByRole('button', { name: secondTitle })).toBeDisabled();
      expect(screen.getByText('Opening…')).toBeInTheDocument();
      expect(resolvePackageNavLinksMock).toHaveBeenCalledTimes(1);
      expect(onOpenGuide).not.toHaveBeenCalled();
      await act(async () => finishResolve(cover));
      await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
      expect(onOpenGuide).toHaveBeenCalledWith(expect.objectContaining({ title: firstTitle }));

      resolvePackageNavLinksMock.mockResolvedValue(cover);
      fireEvent.click(screen.getByRole('button', { name: secondTitle }));
      await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(2));
    }
  );

  it('resumes a coverless bundled path at its next incomplete guide', async () => {
    mockPaths = [{ id: 'path-1', title: 'Started path', guides: ['first', 'next'] }];
    mockGetPathGuides.mockReturnValue([
      { id: 'first', title: 'First guide', completed: true, isCurrent: false },
      { id: 'next', title: 'Next guide', completed: false, isCurrent: true },
    ]);
    mockGetGuideUrlForPath.mockImplementation((id: string) => `bundled:${id}`);
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));

    await waitFor(() =>
      expect(onOpenGuide).toHaveBeenCalledWith(expect.objectContaining({ url: 'bundled:next', title: 'Next guide' }))
    );
  });

  it.each(['title', 'resume'])('tracks a URL-based path once when opened from its %s', async (target) => {
    const url = 'https://grafana.com/docs/learning-paths/path-1/';
    mockPaths = [{ id: 'path-1', title: 'Started path', guides: ['guide-1'], url }];
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);

    fireEvent.click(screen.getByRole('button', { name: target === 'title' ? 'Started path' : 'Resume' }));

    await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
    expect(onOpenGuide).toHaveBeenCalledWith(
      expect.objectContaining({
        url,
        title: 'Started path',
        source: 'home_page',
        packageInfo: undefined,
      })
    );
    expect(
      jest.mocked(reportAppInteraction).mock.calls.filter(([type]) => type === UserInteraction.OpenResourceClick)
    ).toEqual([
      [
        UserInteraction.OpenResourceClick,
        {
          content_title: 'Started path',
          content_url: url,
          content_type: 'LearningJourney',
          interaction_location: 'my_learning_tab',
          launch_target: 'cover_page',
        },
      ],
    ]);
    expect(prepareMock).toHaveBeenCalledTimes(1);
  });

  it('does not track or open a duplicate click while a Home launch is pending', async () => {
    mockPaths = [mockPaths[0]];
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
    const title = screen.getByRole('button', { name: 'Started path' });

    await act(async () => {
      fireEvent.click(title);
      fireEvent.click(title);
    });

    expect(onOpenGuide).toHaveBeenCalledTimes(1);
    expect(
      jest.mocked(reportAppInteraction).mock.calls.filter(([type]) => type === UserInteraction.OpenResourceClick)
    ).toHaveLength(1);
  });

  it('prepares the first bundled guide when the path has no cover', async () => {
    mockPaths = [{ id: 'path-new', title: 'New path', guides: ['guide-new'] }];
    mockGetGuideUrlForPath.mockReturnValue(undefined);
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);

    fireEvent.click(screen.getByRole('button', { name: 'New path' }));

    await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
    expect(onOpenGuide).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'bundled:guide-new',
        title: 'New guide',
        source: 'home_page',
        packageInfo: undefined,
      })
    );
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(reportAppInteraction).toHaveBeenCalledWith(
      UserInteraction.OpenResourceClick,
      expect.objectContaining({ content_url: 'bundled:guide-new' })
    );
  });

  it('reports an error without launching or tracking a path with no cover or guides', () => {
    mockPaths = [{ id: 'empty-path', title: 'Empty path', guides: [] }];
    mockGetPathGuides.mockReturnValue([]);
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);

    fireEvent.click(screen.getByRole('button', { name: 'Empty path' }));

    expect(onOpenGuide).not.toHaveBeenCalled();
    expect(prepareMock).not.toHaveBeenCalled();
    expect(onOpenGuide).not.toHaveBeenCalled();
    expect(reportAppInteraction).not.toHaveBeenCalled();
    expect(publishMock).toHaveBeenCalledWith({
      type: 'alert-error',
      payload: ['Could not open the guide', 'Something went wrong while loading the guide. Please try again.'],
    });
  });

  it('opens a path cover even before its guide list has loaded', async () => {
    const url = 'https://grafana.com/docs/learning-paths/path-1/';
    mockPaths = [{ id: 'path-1', title: 'Started path', guides: [], url }];
    mockGetPathGuides.mockReturnValue([]);
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);

    fireEvent.click(screen.getByRole('button', { name: 'Started path' }));

    await waitFor(() =>
      expect(onOpenGuide).toHaveBeenCalledWith(expect.objectContaining({ url, title: 'Started path' }))
    );
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('opens the selected organization path when a public path has the same ID', async () => {
    const manifest = { id: 'path-1', type: 'path', milestones: ['guide-1'] };
    mockPaths = [
      {
        id: 'path-1',
        title: 'Public path',
        guides: ['guide-1'],
        url: 'https://grafana.com/docs/learning-paths/path-1/',
      },
      { id: 'path-1', title: 'Organization path', guides: ['guide-1'], isPrivate: true, manifest },
    ];
    resolvePackageNavLinksMock.mockResolvedValue([
      { packageId: 'path-1', title: 'Organization path', contentUrl: 'backend-guide:path-1' },
    ]);
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);

    fireEvent.click(screen.getByRole('button', { name: 'Organization path' }));

    await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
    expect(onOpenGuide).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'backend-guide:path-1',
        title: 'Organization path',
        source: 'home_page',
        packageInfo: { packageId: 'path-1', packageManifest: manifest, trackId: undefined },
      })
    );
  });
});

describe('homepage assignment progress mismatch', () => {
  beforeEach(() => {
    mockPaths = [{ id: 'path-new', title: 'Assigned path', guides: ['guide-1', 'guide-2'] }];
    mockGetPathGuides.mockReturnValue([
      { id: 'guide-1', title: 'Guide one', completed: true, isCurrent: false },
      { id: 'guide-2', title: 'Guide two', completed: false, isCurrent: true },
    ]);
    mockGetGuideUrlForPath.mockImplementation((id: string) => `bundled:${id}`);
    mockAssignments = [
      {
        targetType: 'path',
        targetId: 'path-new',
        title: 'Assigned path',
        overdue: false,
        satisfied: false,
        progress: 50,
        guides: [
          { guideId: 'guide-1', completed: false },
          { guideId: 'guide-2', completed: true },
        ],
      },
    ];
  });

  it('lets the learner cancel without resetting or opening anything', () => {
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Assigned path' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Guide one');
    expect(onOpenGuide).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(mockResetPathGuides).not.toHaveBeenCalled();
    expect(onOpenGuide).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('waits for one confirmed reset before opening the assignment’s incomplete guide', async () => {
    let finishReset!: () => void;
    mockResetPathGuides.mockReturnValue(
      new Promise<void>((resolve) => {
        finishReset = resolve;
      })
    );
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Assigned path' }));
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Reset and continue' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mockResetPathGuides).toHaveBeenCalledTimes(1);
    expect(mockResetPathGuides).toHaveBeenCalledWith('path-new', [expect.objectContaining({ id: 'guide-1' })]);
    expect(onOpenGuide).not.toHaveBeenCalled();

    await act(async () => finishReset());

    await waitFor(() =>
      expect(onOpenGuide).toHaveBeenCalledWith(expect.objectContaining({ url: 'bundled:guide-1', title: 'Guide one' }))
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the confirmation open and does not launch when reset fails', async () => {
    mockResetPathGuides.mockRejectedValue(new Error('Reset failed'));
    const onOpenGuide = jest.fn();
    render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Assigned path' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reset and continue' }));

    await waitFor(() => expect(publishMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'alert-error' })));
    expect(onOpenGuide).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

it('homepage separates started paths from the restored available path list', () => {
  mockPaths.push({ id: 'private-new', title: 'Private new', guides: [], isPrivate: true });
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'Find your next learning path' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Started path' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'New path' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Private new' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Private paths' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Discover more' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: /^Explore all/ })).toHaveAttribute(
    'href',
    expect.stringContaining('view=all')
  );
});

it('homepage keeps badges above topics and updates Explore links with the browsing flag', () => {
  mockCatalogItems = [
    {
      key: 'bundled:topic-guide',
      id: 'topic-guide',
      title: 'Dashboard guide',
      format: 'guide',
      source: 'grafana',
      category: 'dashboards',
      url: 'bundled:topic-guide',
    },
  ];
  const { rerender } = render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const topic = screen.getByRole('link', { name: /Dashboards 1 guides and learning paths/ });
  expect(topic).toHaveAttribute('href', expect.stringContaining('topic=dashboards'));
  const explore = screen.getByRole('heading', { name: 'What would you like to learn?' });
  const badges = screen.getByRole('region', { name: 'Badges' });
  expect(badges.compareDocumentPosition(explore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  jest.requireMock('../../utils/openfeature').useBooleanFlag.mockReturnValue(false);
  rerender(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'Your assignments' })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Badges' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'What would you like to learn?' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /^Explore all/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Dashboards 1 guides and learning paths/ })).not.toBeInTheDocument();
});

it('homepage retains an unstarted assigned path alongside started paths', () => {
  mockAssignments = [
    { targetType: 'path', targetId: 'path-new', title: 'New path', overdue: false, satisfied: false, progress: 0 },
  ];
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'Started path' })).toBeInTheDocument();
  expect(
    within(screen.getByRole('region', { name: 'Your assignments' })).getByRole('button', { name: 'New path' })
  ).toBeInTheDocument();
});

it('homepage puts outstanding assignments first, ordered by urgency, without repeating them in other rows', () => {
  mockPaths.push({ id: 'available', title: 'Available path', guides: [] });
  mockAssignments = [
    {
      targetType: 'path',
      targetId: 'path-new',
      title: 'New path',
      assignedBy: 'Learning team',
      assignedAt: '2026-10-15T12:00:00Z',
      dueAt: '2099-06-01T00:00:00Z',
      overdue: false,
      satisfied: false,
      progress: 0,
    },
    {
      targetType: 'path',
      targetId: 'path-1',
      title: 'Started path',
      assignedBy: 'Course manager',
      assignedAt: '2026-10-16T12:00:00Z',
      dueAt: '2000-01-15T00:00:00Z',
      overdue: true,
      satisfied: false,
      progress: 50,
    },
  ];
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const assigned = screen.getByRole('region', { name: 'Your assignments' });
  const continuation = screen.getByRole('heading', { name: 'Pick up where you left off' }).closest('section')!;
  const available = screen.getByRole('region', { name: 'Find your next learning path' });
  expect(assigned.compareDocumentPosition(continuation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    within(assigned)
      .getAllByRole('button', { name: /^(Started path|New path)$/ })
      .map((button) => button.textContent)
  ).toEqual(['Started path', 'New path']);
  expect(within(assigned).getByText('Course manager')).toBeInTheDocument();
  expect(within(assigned).getByText('Learning team')).toBeInTheDocument();
  expect(assigned.querySelector('time[datetime="2026-10-15T12:00:00Z"]')).toHaveTextContent(/2026/);
  expect(assigned.querySelector('time[datetime="2000-01-15T00:00:00Z"]')).toHaveTextContent(/2000/);
  expect(within(assigned).getByText('Overdue')).toBeInTheDocument();
  expect(within(assigned).queryByRole('button', { name: /^(Start|Resume)$/ })).not.toBeInTheDocument();
  expect(
    within(assigned)
      .getAllByRole('columnheader')
      .map((header) => header.textContent)
  ).toEqual(['Assignment', 'Progress', 'Assigned', 'Due', 'Assigned by']);
  for (const title of ['Started path', 'New path']) {
    expect(within(continuation).queryByRole('heading', { name: title })).not.toBeInTheDocument();
    expect(within(available).queryByRole('heading', { name: title })).not.toBeInTheDocument();
  }
});

it('homepage omits missing assignment details and shows an empty state when there are no outstanding assignments', () => {
  mockAssignments = [
    { targetType: 'path', targetId: 'path-new', title: 'New path', overdue: false, satisfied: false, progress: 0 },
  ];
  const { rerender } = render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const assigned = screen.getByRole('region', { name: 'Your assignments' });
  const cells = within(assigned).getAllByRole('cell');
  expect(cells[4]).toHaveTextContent('—');
  expect(cells[2]).toHaveTextContent('—');
  expect(cells[3]).toHaveTextContent('—');
  expect(assigned.querySelector('time')).not.toBeInTheDocument();
  mockAssignedCompleted = [{ ...mockAssignments[0]!, satisfied: true, progress: 100 }];
  mockAssignments = [];
  rerender(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'Your assignments' })).toBeInTheDocument();
  expect(screen.getByText('You’re all clear!')).toBeInTheDocument();
  const emptyTable = within(screen.getByRole('region', { name: 'Your assignments' })).getByRole('table');
  expect(within(emptyTable).queryByRole('columnheader')).not.toBeInTheDocument();
  expect(within(emptyTable).getByRole('cell')).toHaveAttribute('colspan', '5');
  expect(
    within(emptyTable).getByText('No assignments right now. Explore a guide or learning path while you’re here.')
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole('region', { name: 'Your assignments' })).queryByRole('heading')
  ).not.toBeInTheDocument();
});

it('waits for assignments and shows a retryable failure instead of claiming the user is all clear', () => {
  mockAssignmentsLoading = true;
  const { rerender } = render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('status', { name: 'Loading assignments…' })).toBeInTheDocument();
  expect(screen.queryByText('You’re all clear!')).not.toBeInTheDocument();
  mockAssignmentsLoading = false;
  mockAssignmentsError = true;
  rerender(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Assignments couldn’t be loaded.');
  expect(screen.queryByText('You’re all clear!')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(mockRetryAssignments).toHaveBeenCalledTimes(1);
  mockAssignmentsError = false;
  rerender(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByText('You’re all clear!')).toBeInTheDocument();
});

it('keeps the last assignments visible when a refresh fails', () => {
  mockAssignments = [
    { targetType: 'path', targetId: 'path-1', title: 'Started path', overdue: false, satisfied: false, progress: 50 },
  ];
  mockAssignmentsError = true;
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const assigned = within(screen.getByRole('region', { name: 'Your assignments' }));
  expect(assigned.getByRole('button', { name: 'Started path' })).toBeInTheDocument();
  expect(assigned.getByRole('alert')).toHaveTextContent('Assignments couldn’t be loaded.');
  expect(assigned.queryByText('You’re all clear!')).not.toBeInTheDocument();
});

it('opens the assigned path from any row cell, preserves its track, and clears selection when the panel closes', async () => {
  mockPaths = [
    {
      id: 'path-1',
      isPrivate: true,
      title: 'Started path',
      guides: ['guide-1'],
      manifest: {
        id: 'path-1',
        type: 'path',
        milestones: ['guide-1'],
        tracks: [{ trackId: 'builder', label: 'Builder', guides: ['guide-1'] }],
      },
    },
  ];
  mockAssignments = [
    {
      targetType: 'path',
      targetId: 'path-1',
      title: 'Started path',
      trackId: 'builder',
      trackLabel: 'Builder',
      overdue: false,
      satisfied: false,
      progress: 50,
    },
  ];
  const coverUrl = 'backend-guide:path-1';
  resolvePackageNavLinksMock.mockResolvedValue([{ packageId: 'path-1', title: 'Started path', contentUrl: coverUrl }]);
  const onOpenGuide = jest.fn();
  render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
  const assigned = within(screen.getByRole('region', { name: 'Your assignments' }));
  const title = assigned.getByRole('button', { name: 'Started path' });
  fireEvent.click(assigned.getAllByRole('cell')[2]!);
  expect(title).toHaveAttribute('aria-current', 'true');
  await waitFor(() =>
    expect(onOpenGuide).toHaveBeenCalledWith(
      expect.objectContaining({
        url: coverUrl,
        packageInfo: expect.objectContaining({ packageId: 'path-1', trackId: 'builder' }),
      })
    )
  );
  act(() => reportPathfinderSurface('sidebar'));
  expect(title).toHaveAttribute('aria-current', 'true');
  act(() => reportPathfinderSurface('closed'));
  expect(title).not.toHaveAttribute('aria-current');
  fireEvent.click(title);
  expect(title).toHaveAttribute('aria-current', 'true');
  await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(2));
});

it('transfers selection between assignments and learning cards while the panel stays open', async () => {
  mockAssignments = [
    { targetType: 'path', targetId: 'path-1', title: 'Started path', overdue: false, satisfied: false, progress: 50 },
  ];
  mockCatalogItems = [
    {
      key: 'bundled:other',
      id: 'other',
      title: 'Another guide',
      format: 'guide',
      source: 'grafana',
      url: 'bundled:other',
    },
  ];
  mockCatalogProgress = new Map([['bundled:other', { percent: 25 }]]);
  const onOpenGuide = jest.fn();
  render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
  const assignment = within(screen.getByRole('region', { name: 'Your assignments' })).getByRole('button', {
    name: 'Started path',
  });
  const guide = screen.getByRole('button', { name: 'Another guide' });
  act(() => reportPathfinderSurface('sidebar'));
  fireEvent.click(assignment);
  expect(assignment).toHaveAttribute('aria-current', 'true');
  await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(1));
  fireEvent.click(guide);
  expect(assignment).not.toHaveAttribute('aria-current');
  expect(guide).toHaveAttribute('aria-current', 'true');
  await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(2));
  fireEvent.click(assignment);
  expect(guide).not.toHaveAttribute('aria-current');
  expect(assignment).toHaveAttribute('aria-current', 'true');
  await waitFor(() => expect(onOpenGuide).toHaveBeenCalledTimes(3));
});

it('uses completed guides for badge progress instead of partial course progress', () => {
  const badge: Badge = {
    id: 'course-badge',
    title: 'Course badge',
    description: 'Complete the course',
    icon: 'rocket',
    trigger: { type: 'path-completed', pathId: 'path-1' },
  };
  mockBadgeDefinitions = [badge];
  mockBadges = [badge];
  mockPaths = [{ id: 'path-1', title: 'Started path', guides: ['first', 'second'] }];
  mockCompletedGuides = [];
  mockGetPathProgress.mockReturnValue(25);
  mockGetPathGuides.mockReturnValue([
    { id: 'first', title: 'First guide', completed: false, isCurrent: true },
    { id: 'second', title: 'Second guide', completed: false, isCurrent: false },
  ]);
  const { rerender } = render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.queryByRole('progressbar', { name: 'Course badge' })).not.toBeInTheDocument();
  mockCompletedGuides = ['first'];
  mockGetPathProgress.mockReturnValue(75);
  rerender(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const progress = screen.getByRole('progressbar', { name: 'Course badge' });
  expect(progress).toHaveAttribute('aria-valuenow', '1');
  expect(progress).toHaveAttribute('aria-valuemax', '2');
  expect(progress.firstElementChild).toHaveStyle({ width: '50%' });
});

it.each(['production', 'development'])('uses only real assignments in %s', (mode) => {
  const environment = jest.replaceProperty(process.env, 'NODE_ENV', mode);
  const { rerender } = render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByText('You’re all clear!')).toBeInTheDocument();
  mockAssignments = [
    {
      targetType: 'path',
      targetId: 'path-new',
      title: 'New path',
      assignedBy: 'Real assigning team',
      overdue: false,
      satisfied: false,
      progress: 0,
    },
  ];
  rerender(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const assigned = within(screen.getByRole('region', { name: 'Your assignments' }));
  expect(assigned.getByText('Real assigning team')).toBeInTheDocument();
  expect(assigned.getAllByRole('button')).toHaveLength(1);
  environment.restore();
});

it('homepage puts started catalogue paths from both sources in Continue without duplicates', () => {
  mockCatalogItems = [
    {
      key: 'cdn:remote',
      id: 'remote',
      title: 'Started public catalogue path',
      format: 'path',
      source: 'grafana',
      url: 'https://example.com/path',
      memberIds: ['remote-guide'],
    },
    {
      key: 'org:remote',
      id: 'remote',
      title: 'Started organisation catalogue path',
      format: 'path',
      source: 'organization',
      url: 'backend-guide:remote',
      memberIds: ['org-guide'],
    },
    {
      key: 'curated:path-1',
      id: 'path-1',
      title: 'Started path',
      format: 'path',
      source: 'grafana',
      url: 'https://grafana.com/docs/learning-paths/path-1/',
    },
  ];
  mockCatalogProgress = new Map([
    ['cdn:remote', { percent: 14 }],
    ['org:remote', { percent: 20 }],
    ['curated:path-1', { percent: 50 }],
  ]);
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const continued = screen.getByRole('heading', { name: 'Pick up where you left off' }).closest('section')!;
  expect(within(continued).getByRole('heading', { name: 'Started public catalogue path' })).toBeInTheDocument();
  expect(within(continued).getByRole('heading', { name: 'Started organisation catalogue path' })).toBeInTheDocument();
  expect(screen.getAllByRole('heading', { name: 'Started path' })).toHaveLength(1);
  const available = screen.getByRole('heading', { name: 'Find your next learning path' }).closest('section')!;
  expect(within(available).queryByRole('heading', { name: 'Started public catalogue path' })).not.toBeInTheDocument();
  expect(within(available).getByRole('heading', { name: 'New path' })).toBeInTheDocument();
});

it('homepage includes in-progress guides from both sources in Continue learning', () => {
  mockCatalogItems = ['grafana', 'organization'].map((source) => ({
    key: `${source}:guide`,
    id: `${source}-guide`,
    title: `${source} guide in progress`,
    format: 'guide',
    source: source as 'grafana' | 'organization',
    url: 'bundled:guide',
  }));
  mockCatalogProgress = new Map(mockCatalogItems.map((item) => [item.key, { percent: 16 }]));
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const continued = screen.getByRole('heading', { name: 'Pick up where you left off' }).closest('section')!;
  for (const item of mockCatalogItems) {
    expect(within(continued).getByRole('heading', { name: item.title })).toBeInTheDocument();
  }
});

it('homepage counts completed catalogue guides without duplicating legacy completions', () => {
  mockCompletedGuides = ['guide-2'];
  mockCatalogItems = [
    {
      key: 'bundled:guide-2',
      id: 'guide-2',
      title: 'Existing completion',
      format: 'guide',
      source: 'grafana',
      url: 'bundled:guide-2',
    },
    {
      key: 'cdn:another',
      id: 'another',
      title: 'Catalogue completion',
      format: 'guide',
      source: 'grafana',
      url: 'bundled:another',
    },
    {
      key: 'org:another',
      id: 'another',
      title: 'Organisation completion',
      format: 'guide',
      source: 'organization',
      url: 'backend-guide:another',
    },
  ];
  mockCatalogProgress = new Map(mockCatalogItems.map((item) => [item.key, { percent: 100 }]));
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const calls = jest.requireMock('@grafana/i18n').Trans.mock.calls;
  expect(calls[calls.length - 1][0].values.guidesCompleted).toBe(3);
});

it('homepage reports completed learning paths separately without duplicate catalogue entries', () => {
  mockPaths = [];
  mockCatalogItems = [
    {
      key: 'cdn:path',
      id: 'finished-path',
      title: 'Completed path',
      format: 'path',
      source: 'grafana',
      url: 'bundled:finished-path',
      memberIds: [],
    },
    {
      key: 'curated:path',
      id: 'finished-path',
      title: 'Completed path',
      format: 'path',
      source: 'grafana',
      url: 'bundled:finished-path',
      memberIds: [],
    },
  ];
  mockCatalogProgress = new Map(mockCatalogItems.map((item) => [item.key, { percent: 100 }]));
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const calls = jest.requireMock('@grafana/i18n').Trans.mock.calls;
  expect(calls[calls.length - 1][0].values.pathsCompleted).toBe(1);
});

it('homepage gives one active course a Resume action and keeps every other course accessible without descriptions', () => {
  mockPaths = Array.from({ length: 8 }, (_, index) => ({
    id: `active-${index}`,
    title: `Active path ${index}`,
    description: `Path overview ${index}`,
    guides: [],
    badgeId: '',
  }));
  mockGetPathProgress.mockReturnValue(50);
  mockCatalogItems = ['grafana', 'organization'].map((source) => ({
    key: `${source}:active-guide`,
    id: `${source}-active-guide`,
    title: `${source} active guide`,
    description: `${source} guide overview`,
    format: 'guide',
    source: source as 'grafana' | 'organization',
    url: 'bundled:guide',
  }));
  mockCatalogProgress = new Map(mockCatalogItems.map((item) => [item.key, { percent: 25 }]));
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const section = screen.getByRole('heading', { name: 'Pick up where you left off' }).closest('section')!;
  const resumed = within(section);
  expect(resumed.getAllByRole('button', { name: 'Resume' })).toHaveLength(1);
  expect(resumed.getAllByRole('heading', { level: 3 })).toHaveLength(10);
  for (const item of mockCatalogItems) {
    expect(resumed.getByRole('heading', { name: item.title })).toBeInTheDocument();
    expect(resumed.queryByText(item.description!)).not.toBeInTheDocument();
  }
  for (let index = 0; index < 8; index++) {
    expect(resumed.getByRole('button', { name: `Active path ${index}` })).toBeInTheDocument();
    expect(resumed.queryByText(`Path overview ${index}`)).not.toBeInTheDocument();
  }
});

it('homepage only hides member guides when their path is shown in Continue', () => {
  mockCatalogItems = [
    {
      key: 'bundled:guide-1',
      id: 'guide-1',
      title: 'Member guide',
      format: 'guide',
      source: 'grafana',
      url: 'bundled:guide-1',
    },
    {
      key: 'bundled:standalone',
      id: 'standalone',
      title: 'Standalone guide',
      format: 'guide',
      source: 'grafana',
      url: 'bundled:standalone',
    },
    {
      key: 'bundled:guide-2',
      id: 'guide-2',
      title: 'Revisited guide',
      format: 'guide',
      source: 'grafana',
      url: 'bundled:guide-2',
    },
    {
      key: 'bundled:guide-new',
      id: 'guide-new',
      title: 'Started guide from an available path',
      format: 'guide',
      source: 'grafana',
      url: 'bundled:guide-new',
    },
  ];
  mockCatalogProgress = new Map(mockCatalogItems.map((item) => [item.key, { percent: 25 }]));
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'Started path' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Standalone guide' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Revisited guide' })).toBeInTheDocument();
  const continuation = screen.getByRole('heading', { name: 'Pick up where you left off' }).closest('section')!;
  expect(
    within(continuation).getByRole('heading', { name: 'Started guide from an available path' })
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole('region', { name: 'Find your next learning path' })).getByRole('heading', {
      name: 'New path',
    })
  ).toBeInTheDocument();
  expect(within(continuation).queryByRole('heading', { name: 'New path' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Member guide' })).not.toBeInTheDocument();
});

it.each([false, true])(
  'homepage orders Continue guides by progress while keeping paths first (started path: %s)',
  (hasStartedPath) => {
    mockPaths = hasStartedPath ? [{ id: 'active-path', title: 'Active path', guides: [] }] : [];
    mockGetPathProgress.mockReturnValue(30);
    mockGetPathGuides.mockReturnValue([]);
    const guideProgress = [
      { id: 'low', title: 'Less complete guide', percent: 20 },
      { id: 'high', title: 'Most complete guide', percent: 80 },
      { id: 'tied', title: 'Equally complete guide', percent: 80 },
      { id: 'middle', title: 'Halfway guide', percent: 50 },
    ];
    mockCatalogItems = guideProgress.map(({ id, title }) => ({
      key: `bundled:${id}`,
      id,
      title,
      format: 'guide',
      source: 'grafana',
      url: `bundled:${id}`,
    }));
    mockCatalogProgress = new Map(guideProgress.map(({ id, percent }) => [`bundled:${id}`, { percent }]));

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
    const continuation = screen.getByRole('heading', { name: 'Pick up where you left off' }).closest('section')!;
    const expectedOrder = [
      ...(hasStartedPath ? ['Active path'] : []),
      'Most complete guide',
      'Equally complete guide',
      'Halfway guide',
      'Less complete guide',
    ];
    expect(
      within(continuation)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)
    ).toEqual(expectedOrder);
    const featuredCard = within(continuation).getByRole('button', { name: 'Resume' }).closest('[data-learning-card]')!;
    expect(within(featuredCard as HTMLElement).getByRole('heading', { name: expectedOrder[0] })).toBeInTheDocument();
  }
);

it('homepage displays and opens a directly assigned guide through its catalogue URL', async () => {
  jest.requireMock('../../package-engine').AppPlatformPackageResolver.mockImplementation(() => ({
    resolve: async () => ({ ok: true, manifest: { id: 'private-guide', type: 'guide' } }),
  }));
  const onOpenGuide = jest.fn();
  mockGuideAssignments = [
    {
      targetType: 'guide',
      targetId: 'private-guide',
      targetSource: 'app-platform',
      ruleId: 'rule',
      satisfied: false,
      lifecycle: 'active',
      guides: [{ guideId: 'private-guide', guideSource: 'app-platform', completed: false }],
    },
  ];
  mockCatalogItems = [
    {
      key: 'app-platform:private-guide',
      id: 'private-guide',
      title: 'Assigned private guide',
      source: 'organization',
      format: 'guide',
      url: 'backend-guide:private-guide',
    },
  ];
  render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
  const assigned = within(screen.getByRole('region', { name: 'Your assignments' }));
  expect(assigned.getByText('0%')).toBeInTheDocument();
  fireEvent.click(assigned.getByRole('button', { name: 'Assigned private guide' }));
  await waitFor(() =>
    expect(onOpenGuide).toHaveBeenCalledWith(expect.objectContaining({ url: 'backend-guide:private-guide' }))
  );
});

describe('direct guide assignment re-completion', () => {
  it.each(['cancel', 'failure', 'success'] as const)(
    'handles %s without losing the reset boundary',
    async (outcome) => {
      jest.requireMock('../../package-engine').AppPlatformPackageResolver.mockImplementation(() => ({
        resolve: async () => ({ ok: true, manifest: { id: 'private-guide', type: 'guide' } }),
      }));
      const onOpenGuide = jest.fn();
      mockGuideAssignments = [
        {
          targetType: 'guide',
          targetId: 'private-guide',
          targetSource: 'app-platform',
          ruleId: 'rule',
          satisfied: false,
          lifecycle: 'active',
          guides: [{ guideId: 'private-guide', guideSource: 'app-platform', completed: false }],
        },
      ];
      mockCatalogItems = [
        {
          key: 'app-platform:private-guide',
          id: 'private-guide',
          title: 'Assigned private guide',
          source: 'organization',
          format: 'guide',
          url: 'backend-guide:private-guide',
        },
      ];

      mockCatalogProgress = new Map([['app-platform:private-guide', { percent: 100 }]]);
      if (outcome === 'failure') {
        mockResetPathGuides.mockRejectedValue(new Error('Reset failed'));
      }
      let finishReset!: () => void;
      if (outcome === 'success') {
        mockResetPathGuides.mockReturnValue(
          new Promise<void>((resolve) => {
            finishReset = resolve;
          })
        );
      }
      render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
      fireEvent.click(
        within(screen.getByRole('region', { name: 'Your assignments' })).getByRole('button', {
          name: 'Assigned private guide',
        })
      );
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveTextContent('Assigned private guide');
      expect(onOpenGuide).not.toHaveBeenCalled();
      if (outcome === 'cancel') {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(mockResetPathGuides).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        return;
      }
      const confirm = within(dialog).getByRole('button', { name: 'Reset and continue' });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      expect(mockResetPathGuides).toHaveBeenCalledTimes(1);
      expect(mockResetPathGuides).toHaveBeenCalledWith(
        'private-guide',
        [expect.objectContaining({ id: 'private-guide', url: 'backend-guide:private-guide' })],
        null
      );
      expect(onOpenGuide).not.toHaveBeenCalled();
      if (outcome === 'failure') {
        await waitFor(() => expect(publishMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'alert-error' })));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(onOpenGuide).not.toHaveBeenCalled();
      } else {
        await act(async () => finishReset());
        await waitFor(() =>
          expect(onOpenGuide).toHaveBeenCalledWith(expect.objectContaining({ url: 'backend-guide:private-guide' }))
        );
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      }
    }
  );
});

it('homepage retains an unavailable assigned guide without borrowing local progress or another source', () => {
  mockGuideAssignments = [
    {
      targetType: 'guide',
      targetId: 'missing-guide',
      targetSource: 'app-platform',
      ruleId: 'rule',
      satisfied: false,
      lifecycle: 'active',
    },
  ];
  mockCatalogItems = [
    {
      key: 'bundled:missing-guide',
      id: 'missing-guide',
      title: 'Different public guide',
      source: 'grafana',
      format: 'guide',
      url: 'bundled:missing-guide',
    },
  ];
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  const assigned = within(screen.getByRole('region', { name: 'Your assignments' }));
  expect(assigned.getByRole('button', { name: 'missing-guide' })).toBeDisabled();
  expect(assigned.getByText('Guide unavailable')).toBeInTheDocument();
  expect(assigned.getByText('Cannot check')).toBeInTheDocument();
  expect(assigned.queryByText('0%')).not.toBeInTheDocument();
});

it('homepage retains unavailable paths and distinct rules for the same path', () => {
  mockAssignments = [
    {
      targetType: 'path',
      targetId: 'path-new',
      ruleId: 'one',
      title: 'New path',
      overdue: false,
      satisfied: false,
      progress: 0,
    },
    {
      targetType: 'path',
      targetId: 'path-new',
      ruleId: 'two',
      title: 'New path',
      overdue: false,
      satisfied: false,
      progress: 0,
    },
    {
      targetType: 'path',
      targetId: 'missing-private',
      targetSource: 'app-platform',
      title: 'Missing',
      overdue: false,
      satisfied: false,
      progress: 0,
    },
  ];
  const onOpenGuide = jest.fn();
  render(<MyLearningTab homepage onOpenGuide={onOpenGuide} />);
  const section = within(screen.getByRole('region', { name: 'Your assignments' }));
  expect(section.getAllByRole('button', { name: 'New path' })).toHaveLength(2);
  const unavailable = section.getByRole('button', { name: 'missing-private' });
  expect(unavailable).toBeDisabled();
  expect(section.getByText('Path unavailable')).toBeInTheDocument();
  fireEvent.click(unavailable.closest('tr')!.querySelectorAll('td')[2]!);
  expect(onOpenGuide).not.toHaveBeenCalled();
  expect(section.queryByText('You’re all clear!')).not.toBeInTheDocument();
});

it('launches an assigned organization path directly despite a same-ID public cover', async () => {
  mockPaths = [
    { id: 'collision', title: 'Public path', guides: ['public'], manifest: { type: 'path', milestones: ['public'] } },
    {
      id: 'collision',
      title: 'Private path',
      isPrivate: true,
      guides: ['private'],
      manifest: { type: 'path', milestones: ['private'] },
    },
  ];
  mockAssignments = [
    {
      targetType: 'path',
      targetId: 'collision',
      targetSource: 'app-platform',
      title: 'Private path',
      overdue: false,
      satisfied: false,
      progress: 0,
    },
  ];
  resolvePackageNavLinksMock.mockResolvedValue([
    { packageId: 'collision', contentUrl: 'https://interactive-learning.grafana.net/packages/collision/content.json' },
  ]);
  render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Your assignments' })).getByRole('button', { name: 'Private path' })
  );
  await waitFor(() => expect(prepareMock).toHaveBeenCalled());
  expect(prepareMock).toHaveBeenCalledWith(
    'backend-guide:collision',
    expect.objectContaining({ title: 'Private path' })
  );
  expect(resolvePackageNavLinksMock).not.toHaveBeenCalled();
});

it('does not launch an organization cover returned for a public path', async () => {
  mockPaths = [
    { id: 'public-collision', title: 'Public collision', guides: [], manifest: { type: 'path', milestones: [] } },
  ];
  mockGetPathProgress.mockReturnValue(0);
  mockGetGuideUrlForPath.mockReturnValue(undefined);
  resolvePackageNavLinksMock.mockResolvedValue([
    { packageId: 'public-collision', contentUrl: 'backend-guide:public-collision' },
  ]);
  render(<MyLearningTab onOpenGuide={jest.fn()} />);
  fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('public-collision')));
  await waitFor(() => expect(resolvePackageNavLinksMock).toHaveBeenCalled());
  expect(prepareMock).not.toHaveBeenCalled();
});

describe('without the Learn journeys flag', () => {
  const alerting = {
    id: 'basic-alerting',
    url: 'https://grafana.com/docs/learning-hub/basic-alerting',
  };
  const pathsCompleted = () => {
    const calls = jest.requireMock('@grafana/i18n').Trans.mock.calls;
    return calls[calls.length - 1][0].values.pathsCompleted;
  };
  const finishedCatalogPath: (typeof mockCatalogItems)[number] = {
    key: 'cdn:path',
    id: 'finished-path',
    title: 'Completed path',
    format: 'path',
    source: 'grafana',
    url: 'bundled:finished-path',
    memberIds: [],
  };

  beforeEach(() => {
    jest
      .requireMock('../../utils/openfeature')
      .useBooleanFlag.mockImplementation((flag: string) => flag !== 'pathfinder.learn-journey-mode');
  });

  it('counts paths completed as every path at 100% on the Learn home, finished Learn journeys excluded', async () => {
    mockPaths = [];
    mockCatalogItems = [finishedCatalogPath];
    mockCatalogProgress = new Map([['cdn:path', { percent: 100 }]]);
    listCompletedLearnJourneysMock.mockResolvedValue([alerting]);

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    expect(pathsCompleted()).toBe(1);
    expect(listCompletedLearnJourneysMock).not.toHaveBeenCalled();
  });

  it('keeps counting an unsatisfied assignment at 100% as the count always did', () => {
    mockAssignments = [
      { targetType: 'path', targetId: 'path-new', title: 'New path', overdue: false, satisfied: false, progress: 100 },
    ];

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    expect(pathsCompleted()).toBe(2);
  });

  it('shows no Completed section on the Learn home', () => {
    mockPaths = [];
    mockCatalogItems = [finishedCatalogPath];
    mockCatalogProgress = new Map([['cdn:path', { percent: 100 }]]);

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    expect(screen.queryByTestId(testIds.learningPaths.completedSection)).not.toBeInTheDocument();
  });

  it('keeps the sidebar Completed section without finished Learn journeys', async () => {
    listCompletedLearnJourneysMock.mockResolvedValue([alerting]);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const completed = screen.getByTestId(testIds.learningPaths.completedSection);
    expect(completed).toHaveTextContent('Done path');
    expect(completed).not.toHaveTextContent('Basic Alerting');
    expect(listCompletedLearnJourneysMock).not.toHaveBeenCalled();
  });
});

describe('finished Grafana Learn journeys', () => {
  const alerting = {
    id: 'basic-alerting',
    url: 'https://grafana.com/docs/learning-hub/basic-alerting',
  };

  it('counts a finished Learn journey as a completed learning path on the Learn home', async () => {
    mockPaths = [];
    mockCatalogItems = [];
    mockCatalogProgress = new Map();
    listCompletedLearnJourneysMock.mockResolvedValue([alerting]);

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    await waitFor(() => {
      const calls = jest.requireMock('@grafana/i18n').Trans.mock.calls;
      expect(calls[calls.length - 1][0].values.pathsCompleted).toBe(1);
    });
  });

  it('lists a finished Learn journey by its website title with the other completed paths', async () => {
    listCompletedLearnJourneysMock.mockResolvedValue([alerting]);
    resolveLearnJourneyTitleMock.mockResolvedValue('Introduction to Grafana Alerting');

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    const completed = screen.getByTestId(testIds.learningPaths.completedSection);
    await waitFor(() => expect(completed).toHaveTextContent('Introduction to Grafana Alerting'));
    expect(completed).toHaveTextContent('Done path');
    expect(resolveLearnJourneyTitleMock).toHaveBeenCalledWith(alerting.url);
  });

  it('lists a finished Learn journey on the Learn home, where the count is shown', async () => {
    mockPaths = [];
    mockCatalogItems = [];
    mockCatalogProgress = new Map();
    listCompletedLearnJourneysMock.mockResolvedValue([alerting]);
    resolveLearnJourneyTitleMock.mockResolvedValue('Introduction to Grafana Alerting');

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    const completed = await screen.findByTestId(testIds.learningPaths.completedSection);
    await waitFor(() => expect(completed).toHaveTextContent('Introduction to Grafana Alerting'));
    expect(completed).toHaveTextContent('Done');
  });

  it('lists finished paths with finished Learn journeys on the Learn home, matching the paths-completed count', async () => {
    mockPaths = [];
    mockCatalogItems = [
      {
        key: 'cdn:path',
        id: 'finished-path',
        title: 'Completed path',
        format: 'path',
        source: 'grafana',
        url: 'bundled:finished-path',
        memberIds: [],
      },
    ];
    mockCatalogProgress = new Map([['cdn:path', { percent: 100 }]]);
    listCompletedLearnJourneysMock.mockResolvedValue([alerting]);
    resolveLearnJourneyTitleMock.mockResolvedValue('Introduction to Grafana Alerting');

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    const completed = await screen.findByTestId(testIds.learningPaths.completedSection);
    await waitFor(() => expect(completed).toHaveTextContent('Introduction to Grafana Alerting'));
    expect(completed).toHaveTextContent('Completed path');
    const listed = within(completed).getAllByText('Done').length;
    expect(listed).toBe(2);
    const calls = jest.requireMock('@grafana/i18n').Trans.mock.calls;
    expect(calls[calls.length - 1][0].values.pathsCompleted).toBe(listed);
  });

  describe('which assigned paths the Learn home calls finished', () => {
    const assignedNew = (overrides: Partial<MockAssignment>): MockAssignment => ({
      targetType: 'path',
      targetId: 'path-new',
      title: 'New path',
      overdue: false,
      satisfied: false,
      progress: 100,
      ...overrides,
    });
    const pathsCompleted = () => {
      const calls = jest.requireMock('@grafana/i18n').Trans.mock.calls;
      return calls[calls.length - 1][0].values.pathsCompleted;
    };

    it('does not list or count an assignment that rounds to 100 while it is still unsatisfied', async () => {
      mockAssignments = [assignedNew({ satisfied: false, progress: 100 })];

      render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

      const completed = await screen.findByTestId(testIds.learningPaths.completedSection);
      expect(completed).toHaveTextContent('Done path');
      expect(completed).not.toHaveTextContent('New path');
      expect(pathsCompleted()).toBe(1);
    });

    it('does not list or count a satisfied assignment for a track when the full path is not complete', async () => {
      mockAssignedCompleted = [assignedNew({ satisfied: true, progress: 100, trackId: 'basics' })];

      render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

      const completed = await screen.findByTestId(testIds.learningPaths.completedSection);
      expect(completed).not.toHaveTextContent('New path');
      expect(pathsCompleted()).toBe(1);
    });

    it('lists and counts a satisfied assignment once the full path is complete', async () => {
      mockAssignedCompleted = [assignedNew({ satisfied: true, progress: 100 })];
      mockIsPathCompleted.mockImplementation((id: string) => id === 'path-done' || id === 'path-new');

      render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

      const completed = await screen.findByTestId(testIds.learningPaths.completedSection);
      expect(completed).toHaveTextContent('New path');
      expect(pathsCompleted()).toBe(2);
    });
  });

  it('shows no completed list on the Learn home while no Learn journey is finished', async () => {
    mockPaths = [];
    mockCatalogItems = [];
    mockCatalogProgress = new Map();

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    await waitFor(() => expect(listCompletedLearnJourneysMock).toHaveBeenCalled());
    expect(screen.queryByTestId(testIds.learningPaths.completedSection)).not.toBeInTheDocument();
  });

  it('lists the journey by a readable name when the Learn directory has no title for it', async () => {
    listCompletedLearnJourneysMock.mockResolvedValue([alerting]);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);

    await waitFor(() =>
      expect(screen.getByTestId(testIds.learningPaths.completedSection)).toHaveTextContent('Basic Alerting')
    );
  });

  it('counts nothing when no Learn journey has a completion record', async () => {
    mockPaths = [];
    mockCatalogItems = [];
    mockCatalogProgress = new Map();

    render(<MyLearningTab homepage onOpenGuide={jest.fn()} />);

    await waitFor(() => expect(listCompletedLearnJourneysMock).toHaveBeenCalled());
    const calls = jest.requireMock('@grafana/i18n').Trans.mock.calls;
    expect(calls[calls.length - 1][0].values.pathsCompleted).toBe(0);
  });
});
