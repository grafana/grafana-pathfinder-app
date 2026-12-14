jest.mock('../../utils/openfeature', () => ({ useBooleanFlag: () => true }));

/**
 * Tests for the cover-page launch routing: every URL-based path launch from
 * My Learning lands on its own cover page (base URL / milestone 0), fresh or
 * resumed alike. The cover's own CTA (LearningPathTableOfContents) is what
 * resolves the current module from there, using real completion data.
 */

import React from 'react';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { MyLearningTab } from './MyLearningTab';
import { prepareGuideLaunch, type PrepareGuideLaunchResult } from '../docs-panel/utils/prepare-guide-launch';
import { openGuideInSidebar } from '../docs-panel/utils/open-prepared-guide';
import { testIds } from '../../constants/testIds';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';

jest.mock('../docs-panel/utils/open-prepared-guide', () => ({ openGuideInSidebar: jest.fn() }));
jest.mock('../docs-panel/utils/open-catalog-browser', () => ({ openCatalogBrowser: jest.fn() }));
jest.mock('../../package-engine', () => ({ AppPlatformPackageResolver: jest.fn() }));

jest.mock('../docs-panel/utils/prepare-guide-launch', () => ({
  prepareGuideLaunch: jest.fn(),
}));

jest.mock('@grafana/runtime', () => ({ getAppEvents: () => ({ publish: jest.fn() }) }));
jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    vars ? fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k])) : fallback,
}));
jest.mock('@grafana/ui', () => ({
  Button: ({ children, icon: _icon, size: _size, variant: _variant, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
  useStyles2: () => new Proxy({}, { get: () => 'style' }),
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
  ConfirmModal: ({ isOpen }: { isOpen: boolean }) => (isOpen ? <div role="dialog" /> : null),
}));

const pathBaseUrl = 'https://grafana.com/docs/learning-paths/path-1/';
const moduleUrl = 'https://grafana.com/docs/learning-paths/path-1/guide-1/';

// Mutable so each test picks the path's progress before rendering.
let pathProgress = 0;

jest.mock('../../learning-paths', () => ({
  catalogIdentity: jest.requireActual('../../learning-paths/catalog-learning-core').catalogIdentity,
  selectGuideAssignmentEntries: jest.requireActual('../../learning-paths/guide-assignment-entries')
    .selectGuideAssignmentEntries,
  selectLearningPathEntries: jest.requireActual('../../learning-paths/learning-path-entries').selectLearningPathEntries,
  selectPathAssignmentEntries: jest.requireActual('../../learning-paths/learning-path-entries')
    .selectPathAssignmentEntries,
  BADGES: [],
  pathCatalogIdentities: jest.requireActual('../../learning-paths/catalog-learning-core').pathCatalogIdentities,
  selectContinueLearning: jest.requireActual('../../learning-paths/catalog-learning-core').selectContinueLearning,
  useCatalogProgress: () => new Map(),
  getPathsData: () => ({ guideMetadata: {} }),
  useDiscoverMore: () => ({
    items: [{ id: 'discover-path-1', title: 'First path', contentUrl: pathBaseUrl, milestoneCount: 1 }],
    isLoading: false,
    catalog: { items: [], scope: 'test' },
  }),
  useLearningPaths: () => ({
    paths: [{ id: 'path-1', title: 'First path', guides: ['guide-1'], url: pathBaseUrl }],
    badgesWithStatus: [],
    progress: { completedGuides: [], earnedBadges: [], streakDays: 0 },
    getPathGuides: () => [{ id: 'guide-1', title: 'Guide one', completed: false, isCurrent: true }],
    getPathProgress: () => pathProgress,
    getPathProgressRollup: () => ({ percent: pathProgress, complete: false }),
    isPathCompleted: () => false,
    getGuideUrlForPath: () => moduleUrl,
    resetPath: jest.fn(),
    streakInfo: { days: 0 },
    isLoading: false,
  }),
  useMyAssignments: ({ getPathGuides }: { getPathGuides: unknown }) => ({
    items: [],
    notDone: [],
    assignmentByTargetId: new Map(),
    onlinePaths: [],
    getPathGuides,
  }),
  daysUntilDue: jest.requireActual('../../learning-paths/assignments-core').daysUntilDue,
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
  interactiveStepStorage: { clearAll: jest.fn() },
  interactiveCompletionStorage: { clearAll: jest.fn() },
}));
jest.mock('../../global-state/completion-store', () => ({ evictAllContentCaches: jest.fn() }));

const prepareMock = prepareGuideLaunch as jest.MockedFunction<typeof prepareGuideLaunch>;
const reportMock = reportAppInteraction as jest.MockedFunction<typeof reportAppInteraction>;

const okResult: PrepareGuideLaunchResult = {
  ok: true,
  launch: {
    url: pathBaseUrl,
    title: 'First path',
    type: 'learning-journey',
    source: 'home_page',
    preparedContent: {
      content: '{}',
      metadata: { title: 'First path' },
      type: 'learning-journey',
      url: pathBaseUrl,
      lastFetched: '2026-07-29T00:00:00.000Z',
    },
    requiresGrafanaUi: false,
  },
} as PrepareGuideLaunchResult;

describe('MyLearningTab cover-page launch routing', () => {
  beforeEach(() => jest.clearAllMocks());

  it('lands a fresh path on the cover page (base URL) via Discover more', async () => {
    pathProgress = 0;
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId(testIds.learningPaths.discoverMoreStart('discover-path-1')));
    });

    await waitFor(() => expect(prepareMock).toHaveBeenCalledTimes(1));
    expect(prepareMock).toHaveBeenCalledWith(pathBaseUrl, expect.objectContaining({ title: 'First path' }));
    expect(openGuideInSidebar).toHaveBeenCalledWith(okResult.ok ? okResult.launch : undefined);
    expect(reportMock).toHaveBeenCalledWith(UserInteraction.OpenResourceClick, {
      content_title: 'First path',
      content_url: pathBaseUrl,
      content_type: 'LearningJourney',
      interaction_location: 'my_learning_discover_more',
    });
  });

  it('resuming an in-progress path also lands on the cover page', async () => {
    pathProgress = 40;
    prepareMock.mockResolvedValue(okResult);

    render(<MyLearningTab onOpenGuide={jest.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId(testIds.learningPaths.continueButton('path-1')));
    });

    await waitFor(() => expect(prepareMock).toHaveBeenCalledTimes(1));
    expect(prepareMock).toHaveBeenCalledWith(pathBaseUrl, expect.objectContaining({ title: 'First path' }));
    expect(reportMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ launch_target: 'cover_page' })
    );
  });
});
