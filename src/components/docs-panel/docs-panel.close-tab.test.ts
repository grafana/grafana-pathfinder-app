/**
 * Tests for CombinedLearningJourneyPanel.closeTab focus adjacency.
 *
 * Recommendations uses the left-rail icon (not a strip slot). Adjacency walks
 * strip-visible tabs via getGuideStripTabs, otherwise focus can land on a tab
 * with no visible active marker.
 */

// ---------------------------------------------------------------------------
// Mocks — must be declared before any import that triggers docs-panel.tsx
// ---------------------------------------------------------------------------

jest.mock('@grafana/scenes', () => {
  class SceneObjectBase {
    state: Record<string, unknown>;
    constructor(state: Record<string, unknown>) {
      this.state = { ...state };
    }
    setState(partial: Record<string, unknown>) {
      this.state = { ...this.state, ...partial };
    }
  }
  return { SceneObjectBase, SceneComponentProps: {} };
});

jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: { id: 1 } } },
  getAppEvents: jest.fn(() => ({ publish: jest.fn(), subscribe: jest.fn() })),
  locationService: { push: jest.fn(), getLocation: jest.fn(() => ({ pathname: '/', search: '' })) },
}));

jest.mock('@grafana/data', () => ({
  GrafanaTheme2: {},
  usePluginContext: jest.fn(() => ({ meta: { jsonData: {} } })),
}));

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

jest.mock('@grafana/ui', () => ({
  IconButton: 'IconButton',
  Alert: 'Alert',
  Icon: 'Icon',
  useStyles2: jest.fn(() => ({})),
  Button: 'Button',
  ButtonGroup: 'ButtonGroup',
  Dropdown: 'Dropdown',
  Menu: 'Menu',
}));

jest.mock('./context-panel', () => ({
  ContextPanel: class MockContextPanel {},
}));

jest.mock('../../docs-retrieval', () => ({
  fetchContent: jest.fn(),
  ContentRenderer: jest.fn(),
  getNextMilestoneUrlFromContent: jest.fn(),
  getPreviousMilestoneUrlFromContent: jest.fn(),
  getNextMilestoneIdFromContent: jest.fn(),
  getPreviousMilestoneIdFromContent: jest.fn(),
  getJourneyProgress: jest.fn(),
  setJourneyCompletionPercentage: jest.fn(),
  getMilestoneSlug: jest.fn(),
  markMilestoneDone: jest.fn(),
  isLastMilestone: jest.fn(),
  setPackageResolver: jest.fn(),
  injectJourneyExtrasIntoJsonGuide: jest.fn(),
  isPackageContentUrl: jest.fn(() => false),
  fetchPackageInfoFromUrl: jest.fn(async () => undefined),
}));

jest.mock('../../package-engine', () => ({
  createCompositeResolver: jest.fn(),
}));

jest.mock('../../lib/user-storage', () => ({
  tabStorage: {
    getTabs: jest.fn(),
    setTabs: jest.fn(),
    getActiveTab: jest.fn(),
    setActiveTab: jest.fn(),
    clear: jest.fn(),
  },
  useUserStorage: jest.fn(() => ({ value: null, setValue: jest.fn() })),
  interactiveStepStorage: { countAllCompleted: jest.fn(() => 0) },
}));

jest.mock('../../lib/analytics', () => ({
  setupScrollTracking: jest.fn(),
  reportAppInteraction: jest.fn(),
  createInteractionName: jest.fn((type: string) => `pathfinder_${type}`),
  UserInteraction: { DocsPanelInteraction: 'docs_panel_interaction' },
  getContentTypeForAnalytics: jest.fn(),
}));

jest.mock('../../interactive-engine', () => ({
  useInteractiveElements: jest.fn(() => ({ elements: [], cleanup: jest.fn() })),
  NavigationManager: class {},
}));

jest.mock('./keyboard-shortcuts.hook', () => ({
  useKeyboardShortcuts: jest.fn(),
}));

jest.mock('./link-handler.hook', () => ({
  useLinkClickHandler: jest.fn(() => jest.fn()),
}));

jest.mock('../../security', () => ({
  parseUrlSafely: jest.fn((url: string) => {
    try {
      return new URL(url);
    } catch {
      return null;
    }
  }),
}));

jest.mock('../../global-state/link-interception', () => ({
  linkInterceptionState: { addToQueue: jest.fn() },
}));

jest.mock('../../lib/telemetry', () => ({
  recordPanelReady: jest.fn(),
}));

jest.mock('../../global-state/panel-mode', () => ({
  panelModeManager: { getMode: jest.fn(() => 'sidebar'), setMode: jest.fn() },
}));

jest.mock('../LearningPaths', () => ({
  BadgeUnlockedToast: 'BadgeUnlockedToast',
  getBadgeById: jest.fn(),
}));

jest.mock('../../learning-paths', () => ({
  getBadgeById: jest.fn(),
}));

jest.mock('../../styles/docs-panel.styles', () => ({
  getStyles: jest.fn(() => ({})),
  addGlobalModalStyles: jest.fn(),
}));

jest.mock('../../styles/content-html.styles', () => ({
  journeyContentHtml: jest.fn(() => ''),
  docsContentHtml: jest.fn(() => ''),
}));

jest.mock('../../styles/interactive.styles', () => ({
  getInteractiveStyles: jest.fn(() => ({})),
}));

jest.mock('../../styles/prism.styles', () => ({
  getPrismStyles: jest.fn(() => ''),
}));

jest.mock('../LiveSession', () => ({
  PresenterControls: 'PresenterControls',
  AttendeeJoin: 'AttendeeJoin',
  HandRaiseButton: 'HandRaiseButton',
  HandRaiseIndicator: 'HandRaiseIndicator',
  HandRaiseQueue: 'HandRaiseQueue',
}));

jest.mock('../../integrations/workshop', () => ({
  SessionProvider: 'SessionProvider',
  useSession: jest.fn(() => ({})),
  ActionReplaySystem: 'ActionReplaySystem',
  ActionCaptureSystem: 'ActionCaptureSystem',
}));

jest.mock('../../integrations/workshop/flags', () => ({
  FOLLOW_MODE_ENABLED: false,
}));

jest.mock('./components', () => ({
  LoadingIndicator: 'LoadingIndicator',
  ErrorDisplay: 'ErrorDisplay',
  TabBarActions: 'TabBarActions',
  ModalBackdrop: 'ModalBackdrop',
}));

jest.mock('./utils', () => ({
  ...jest.requireActual('./utils/tab-gates'),
  isDocsLikeTab: jest.fn(),
  shouldUseDocsLoader: jest.fn(),
  getTranslatedTitle: jest.fn((t: string) => t),
  restoreTabsFromStorage: jest.fn(),
  restoreActiveTabFromStorage: jest.fn(),
  mergeRestoredTabsWithExisting: jest.requireActual('./utils/tab-storage-restore').mergeRestoredTabsWithExisting,
  isGrafanaDocsUrl: jest.fn(),
  cleanDocsUrl: jest.fn((url: string) => url),
  loadDocsTabContentResult: jest.fn(),
  ...jest.requireActual('./utils/tab-kinds'),
  ...jest.requireActual('./utils/tab-state-transitions'),
  ...jest.requireActual('./utils/docs-load-finalizer'),
}));

jest.mock('./hooks', () => ({
  useBadgeCelebrationQueue: jest.fn(() => []),
  useTabOverflow: jest.fn(() => ({ showLeft: false, showRight: false })),
  useScrollPositionPreservation: jest.fn(),
  useContentReset: jest.fn(),
}));

jest.mock('../../utils/dev-mode', () => ({
  isDevModeEnabled: jest.fn(() => true),
}));

jest.mock('../SkeletonLoader', () => ({
  SkeletonLoader: 'SkeletonLoader',
}));

jest.mock('../../constants/testIds', () => ({
  testIds: { docsPanel: {} },
}));

jest.mock('../../types/package.types', () => ({
  getPackageRenderType: jest.fn(),
}));

jest.mock('../../hooks', () => ({}));

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

jest.mock('../../lib/telemetry/facade', () => ({ recordGuideRender: jest.fn(), recordGuideRequest: jest.fn() }));

import { recordGuideRender } from '../../lib/telemetry/facade';
import { CombinedLearningJourneyPanel } from './docs-panel';
import { tabStorage } from '../../lib/user-storage';
import type { LearningJourneyTab } from '../../types/content-panel.types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function tab(id: string, type: LearningJourneyTab['type']): LearningJourneyTab {
  return {
    id,
    type,
    title: id,
    baseUrl: '',
    currentUrl: '',
    content: null,
    isLoading: false,
    error: null,
  };
}

/**
 * Seeds tab state directly. Tabs are always appended in open order with
 * recommendations first, so the arrays below are reachable orderings.
 */
function panelWith(tabs: LearningJourneyTab[], activeTabId: string) {
  const panel = new CombinedLearningJourneyPanel();
  (panel as any).setState({ tabs, activeTabId });
  return panel;
}

function stateOf(panel: CombinedLearningJourneyPanel) {
  const { tabs, activeTabId } = (panel as any).state as { tabs: LearningJourneyTab[]; activeTabId: string };
  return { tabIds: tabs.map((t) => t.id), activeTabId };
}

const RECOMMENDATIONS = tab('recommendations', 'recommendations');
const DEVTOOLS = tab('devtools', 'devtools');
const EDITOR = tab('editor', 'editor');

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CombinedLearningJourneyPanel.closeTab — focus adjacency', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('inherits the strip tab on the right, including Dev Tools', () => {
    // Open order: guide, Dev Tools, editor.
    const panel = panelWith([RECOMMENDATIONS, tab('guide-1', 'learning-journey'), DEVTOOLS, EDITOR], 'guide-1');

    panel.closeTab('guide-1');

    expect(stateOf(panel)).toEqual({ tabIds: ['recommendations', 'devtools', 'editor'], activeTabId: 'devtools' });
  });

  it('inherits the previous strip tab when the last guide closes and Dev Tools remains', () => {
    const panel = panelWith([RECOMMENDATIONS, DEVTOOLS, tab('guide-1', 'learning-journey')], 'guide-1');

    panel.closeTab('guide-1');

    expect(stateOf(panel)).toEqual({ tabIds: ['recommendations', 'devtools'], activeTabId: 'devtools' });
  });

  it('falls back to recommendations when the last strip tab closes', () => {
    const panel = panelWith([RECOMMENDATIONS, tab('guide-1', 'learning-journey')], 'guide-1');

    panel.closeTab('guide-1');

    expect(stateOf(panel)).toEqual({ tabIds: ['recommendations'], activeTabId: 'recommendations' });
  });

  it('leaves focus alone when a background tab closes', () => {
    // Closing a guide from the overflow menu while Dev Tools is open must not
    // yank the user out of the view they are actually looking at.
    const panel = panelWith([RECOMMENDATIONS, DEVTOOLS, tab('guide-1', 'learning-journey')], 'devtools');

    panel.closeTab('guide-1');

    expect(stateOf(panel)).toEqual({ tabIds: ['recommendations', 'devtools'], activeTabId: 'devtools' });
  });

  it('inherits the previous strip tab when the active last strip tab closes', () => {
    const panel = panelWith(
      [RECOMMENDATIONS, tab('guide-1', 'learning-journey'), tab('guide-2', 'learning-journey'), DEVTOOLS],
      'devtools'
    );

    panel.closeTab('devtools');

    expect(stateOf(panel)).toEqual({
      tabIds: ['recommendations', 'guide-1', 'guide-2'],
      activeTabId: 'guide-2',
    });
  });

  it('does not commit or persist when the tab is missing', () => {
    const panel = panelWith([RECOMMENDATIONS, tab('guide-1', 'docs')], 'guide-1');
    const setState = jest.spyOn(panel as any, 'setState');
    const saveTabs = jest.spyOn(panel, 'saveTabsToStorage');

    panel.closeTab('missing');

    expect(setState).not.toHaveBeenCalled();
    expect(saveTabs).not.toHaveBeenCalled();
  });

  it('does not commit or persist when a recommendations-kind tab is closed', () => {
    const recommendations = tab('noncanonical-recommendations-id', 'recommendations');
    const panel = panelWith([recommendations, tab('guide-1', 'docs')], 'guide-1');
    const setState = jest.spyOn(panel as any, 'setState');
    const saveTabs = jest.spyOn(panel, 'saveTabsToStorage');

    panel.closeTab(recommendations.id);

    expect(setState).not.toHaveBeenCalled();
    expect(saveTabs).not.toHaveBeenCalled();
  });

  it('commits and requests persistence once for a valid close', () => {
    const panel = panelWith([RECOMMENDATIONS, tab('guide-1', 'docs')], 'guide-1');
    const setState = jest.spyOn(panel as any, 'setState');
    const saveTabs = jest.spyOn(panel, 'saveTabsToStorage');

    panel.closeTab('guide-1');

    expect(setState).toHaveBeenCalledTimes(1);
    expect(saveTabs).toHaveBeenCalledTimes(1);
  });
});

describe('CombinedLearningJourneyPanel.setActiveTrackId', () => {
  it('persists a changed selection, including a return to Foundations', () => {
    const panel = panelWith([RECOMMENDATIONS, tab('path-1', 'learning-journey')], 'path-1');
    const saveTabs = jest.spyOn(panel, 'saveTabsToStorage').mockResolvedValue();

    panel.setActiveTrackId('path-1', 'builder', [], 'path-a');
    panel.setActiveTrackId('path-1', null, null, 'path-a');

    expect(saveTabs).toHaveBeenCalledTimes(2);
  });
});

describe('CombinedLearningJourneyPanel.saveTabsToStorage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('writes the exact persisted projection with the active tab in the same save', async () => {
    const packageInfo = { packageId: 'package-1', packageManifest: { id: 'package-1' } };
    const guide: LearningJourneyTab = {
      ...tab('guide-1', 'learning-journey'),
      title: 'Guide one',
      baseUrl: 'https://example.com/guide',
      currentUrl: 'https://example.com/guide/milestone-2',
      packageInfo,
      content: {
        content: '{}',
        metadata: { title: 'Guide one' },
        type: 'learning-journey',
        url: 'https://example.com/guide/milestone-2',
        lastFetched: '2026-08-27T00:00:00.000Z',
      },
      isLoading: true,
      error: 'runtime-only',
      pathContext: {
        learningJourney: {
          currentMilestone: 1,
          totalMilestones: 1,
          milestones: [],
          baseUrl: 'https://example.com/guide',
        },
      },
      pendingAlignment: {
        startingLocation: '/connections',
        currentPath: '/explore',
        launchSource: 'home_page',
        decidedAt: 123,
      },
    };
    const panel = panelWith([RECOMMENDATIONS, guide], guide.id);
    const stateBefore = (panel as any).state;
    let resolveTabs!: () => void;
    let resolveActiveTab!: () => void;
    (tabStorage.setTabs as jest.Mock).mockReturnValueOnce(new Promise<void>((resolve) => (resolveTabs = resolve)));
    (tabStorage.setActiveTab as jest.Mock).mockReturnValueOnce(
      new Promise<void>((resolve) => (resolveActiveTab = resolve))
    );

    let settled = false;
    const save = panel.saveTabsToStorage().then(() => {
      settled = true;
    });

    expect(tabStorage.setTabs).toHaveBeenCalledTimes(1);
    expect(tabStorage.setActiveTab).toHaveBeenCalledTimes(1);
    expect(tabStorage.setTabs).toHaveBeenCalledWith([
      {
        id: guide.id,
        title: guide.title,
        baseUrl: guide.baseUrl,
        currentUrl: guide.currentUrl,
        type: guide.type,
        packageInfo,
      },
    ]);
    expect(tabStorage.setActiveTab).toHaveBeenCalledWith(guide.id);
    const persistedGuide = (tabStorage.setTabs as jest.Mock).mock.calls[0][0][0];
    expect(Object.keys(persistedGuide).sort()).toEqual(['baseUrl', 'currentUrl', 'id', 'packageInfo', 'title', 'type']);
    expect(persistedGuide.packageInfo).toBe(packageInfo);
    expect((panel as any).state).toBe(stateBefore);

    resolveTabs();
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveActiveTab();
    await save;
    expect(settled).toBe(true);
  });
});

describe('closing the active tab resumes the visible load budget', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([false, true])('respects pending alignment: %s', (pending) => {
    const a = { ...tab('guide-a', 'docs'), isLoading: true };
    if (pending) {
      a.pendingAlignment = {
        startingLocation: '/d/start',
        currentPath: '/',
        launchSource: 'content_link',
        decidedAt: 0,
      };
    }
    const b: LearningJourneyTab = {
      ...tab('guide-b', 'docs'),
      content: {
        content: '{}',
        metadata: { title: 'B' },
        type: 'single-doc',
        url: 'https://grafana.com/docs/',
        lastFetched: '2026-09-23T00:00:00Z',
      },
    };
    const panel = panelWith([RECOMMENDATIONS, a, b], a.id);
    jest.spyOn(panel as any, 'loadDocsTabContent').mockImplementation(() => new Promise(() => {}));
    void panel.loadTab(a.id, 'https://grafana.com/docs/grafana/latest/');
    jest.advanceTimersByTime(10_000);
    panel.setActiveTab('guide-b');
    jest.advanceTimersByTime(120_000);
    expect(recordGuideRender).not.toHaveBeenCalled();
    panel.closeTab('guide-b');
    expect(stateOf(panel).activeTabId).toBe(a.id);
    jest.advanceTimersByTime(49_999);
    expect(recordGuideRender).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    if (pending) {
      expect(recordGuideRender).not.toHaveBeenCalled();
    } else {
      expect(recordGuideRender).toHaveBeenCalledWith(
        expect.anything(),
        'timeout',
        60_000,
        expect.objectContaining({ reason: 'timeout' })
      );
    }
    panel.closeTab(a.id);
  });
});
