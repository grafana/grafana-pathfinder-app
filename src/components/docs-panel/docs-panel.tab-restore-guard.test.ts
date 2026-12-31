jest.mock('../../utils/openfeature', () => ({ getFeatureFlagValue: jest.fn(() => true), useBooleanFlag: () => true }));
/**
 * Tests for CombinedLearningJourneyPanel tab restoration guard.
 *
 * Verifies that the _hasRestoredTabs guard allows each new panel instance
 * to restore tabs independently (e.g., after sidebar toggle off → on),
 * while still preventing double-restore within the same instance lifecycle
 * (React StrictMode).
 *
 * Refs: #782
 */

// ---------------------------------------------------------------------------
// Mocks — must be declared before any import that triggers docs-panel.tsx
// ---------------------------------------------------------------------------

const mockRestoreTabsFromStorage = jest.fn();
const mockRestoreActiveTabFromStorage = jest.fn();
const mockResolvePackageMilestones = jest.fn();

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
  resolveActiveMilestoneSequence: jest.requireActual('../../docs-retrieval/active-milestone-sequence')
    .resolveActiveMilestoneSequence,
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
  resolvePackageMilestones: (...args: unknown[]) => mockResolvePackageMilestones(...args),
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

jest.mock('../../global-state/panel-mode', () => ({
  panelModeManager: { getMode: jest.fn(() => 'sidebar'), setMode: jest.fn() },
  requestSidebarHandoffAndWait: jest.fn(async () => {}),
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
  isDocsLikeTab: jest.fn(),
  shouldUseDocsLoader: jest.fn(),
  getTranslatedTitle: jest.fn((t: string) => t),
  restoreTabsFromStorage: (...args: unknown[]) => mockRestoreTabsFromStorage(...args),
  restoreActiveTabFromStorage: (...args: unknown[]) => mockRestoreActiveTabFromStorage(...args),
  mergeRestoredTabsWithExisting: jest.requireActual('./utils/tab-storage-restore').mergeRestoredTabsWithExisting,
  isGrafanaDocsUrl: jest.fn(),
  cleanDocsUrl: jest.fn((url: string) => url),
  loadDocsTabContentResult: jest.fn(),
  ...jest.requireActual('./utils/tab-kinds'),
  ...jest.requireActual('./utils/tab-gates'),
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
  isDevModeEnabled: jest.fn(() => false),
}));

jest.mock('../SkeletonLoader', () => ({
  SkeletonLoader: 'SkeletonLoader',
}));

jest.mock('../../constants/testIds', () => ({
  testIds: { docsPanel: {} },
}));

jest.mock('../../types/package.types', () => ({
  getPackageRenderType: jest.fn(),
  getManifestTracks: jest.requireActual('../../types/package.types').getManifestTracks,
}));

jest.mock('../../hooks', () => ({}));

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

import { isDevModeEnabled } from '../../utils/dev-mode';
import { tabStorage } from '../../lib/user-storage';
import { CombinedLearningJourneyPanel } from './docs-panel';
import { closeCompanionGuide, getCompanionGuide } from '../../global-state/companion-guide';
import type { LearningJourneyTab } from '../../types/content-panel.types';
import { loadDocsTabContentResult, shouldUseDocsLoader } from './utils';
import { resolveActiveMilestoneSequence } from '../../docs-retrieval';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const RESTORED_TABS = [
  {
    id: 'recommendations',
    type: 'recommendations' as const,
    title: 'Recommendations',
    baseUrl: '',
    currentUrl: '',
    content: null,
    isLoading: false,
    error: null,
  },
  {
    id: 'tab-guide-1',
    title: 'My Active Guide',
    baseUrl: 'https://grafana.com/docs/grafana/latest/test/',
    currentUrl: 'https://grafana.com/docs/grafana/latest/test/page2/',
    content: null,
    isLoading: false,
    error: null,
    type: 'learning-journey' as const,
  },
];

function setupRestoreMocks() {
  mockRestoreTabsFromStorage.mockResolvedValue(RESTORED_TABS);
  mockRestoreActiveTabFromStorage.mockResolvedValue('tab-guide-1');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CombinedLearningJourneyPanel — tab restoration guard (#782)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.requireMock('../../utils/openfeature').getFeatureFlagValue.mockReturnValue(true);
    (isDevModeEnabled as jest.Mock).mockReturnValue(false);
    setupRestoreMocks();
  });

  it('does not switch to the editor for a stale authoring recommendation when disabled', async () => {
    jest
      .requireMock('../../utils/openfeature')
      .getFeatureFlagValue.mockImplementation((flag: string) => flag !== 'pathfinder.authoring-guide');
    const panel = new CombinedLearningJourneyPanel({}, { persistTabs: false });
    const before = panel.state;
    const openEditor = jest.spyOn(panel, 'openEditorTab');
    await (panel as any).openRecommendation(
      'bundled:create-your-first-guide',
      'Authoring lesson',
      'recommender',
      undefined,
      true
    );
    expect(panel.state).toBe(before);
    expect(openEditor).not.toHaveBeenCalled();
    expect(getCompanionGuide()).toBeNull();
  });

  it('blocks prefetched authoring content when disabled', async () => {
    jest
      .requireMock('../../utils/openfeature')
      .getFeatureFlagValue.mockImplementation((flag: string) => flag !== 'pathfinder.authoring-guide');
    const panel = new CombinedLearningJourneyPanel({}, { persistTabs: false });
    const url = 'bundled:create-your-first-guide/content.json';
    const tabId = await panel.openDocsPage(url, 'Authoring lesson', {
      preparedContent: {
        url,
        type: 'interactive',
        content: '{}',
        metadata: { title: 'Authoring lesson' },
        lastFetched: '',
        countingSource: {
          kind: 'pre-inlining',
          guideJson: '{"id":"create-your-first-guide","title":"Authoring lesson","blocks":[]}',
        },
      },
    });
    const tab = panel.state.tabs.find((item) => item.id === tabId)!;
    expect(tab.content).toBeNull();
    expect(tab.error).toBe('This guide is not available.');
    expect(loadDocsTabContentResult).not.toHaveBeenCalled();
  });

  it.each(['bundled:create-your-first-guide', 'bundled:create-your-first-guide/content.json'])(
    'opens the authoring recommendation beside the existing editor (%s)',
    async (url) => {
      const user = jest.requireMock('@grafana/runtime').config.bootData.user;
      const previousRole = user.orgRole;
      user.orgRole = 'Editor';
      closeCompanionGuide();
      try {
        const panel = new CombinedLearningJourneyPanel({}, { persistTabs: false });
        panel.openEditorTab();
        panel.updateEditorTabTitle('Existing draft');
        const tabs = panel.state.tabs;
        const openDocs = jest.spyOn(panel, 'openDocsPage');
        await (panel as any).openRecommendation(
          url,
          'Create your first interactive guide',
          'recommender',
          undefined,
          true
        );
        expect(panel.state.tabs).toBe(tabs);
        expect(panel.state.tabs.find((tab) => tab.id === panel.state.activeTabId)?.title).toBe('Existing draft');
        expect(openDocs).not.toHaveBeenCalled();
        expect(getCompanionGuide()?.currentUrl).toBe('bundled:create-your-first-guide/content.json');
      } finally {
        closeCompanionGuide();
        user.orgRole = previousRole;
      }
    }
  );

  it.each(['sidebar', 'floating', 'fullscreen'])(
    'waits for saved tabs before opening the authoring recommendation from %s',
    async (mode) => {
      const user = jest.requireMock('@grafana/runtime').config.bootData.user;
      const previousRole = user.orgRole;
      const { panelModeManager, requestSidebarHandoffAndWait } = jest.requireMock('../../global-state/panel-mode');
      user.orgRole = 'Editor';
      panelModeManager.getMode.mockReturnValue(mode);
      if (mode !== 'sidebar') {
        requestSidebarHandoffAndWait.mockImplementationOnce(async () => {
          panelModeManager.getMode.mockReturnValue('sidebar');
        });
      }
      closeCompanionGuide();

      let persistedTabs: Array<{ id: string }> = [...RESTORED_TABS];
      let finishRead!: () => void;
      const readBarrier = new Promise<void>((resolve) => {
        finishRead = resolve;
      });
      mockRestoreTabsFromStorage.mockImplementationOnce(async () => {
        await readBarrier;
        return persistedTabs;
      });
      jest.mocked(tabStorage.setTabs).mockImplementation(async (tabs) => {
        persistedTabs = [...tabs] as Array<{ id: string }>;
      });
      const panel = new CombinedLearningJourneyPanel();
      const restoring = panel.restoreTabsAsync();
      const opening = (panel as any).openRecommendation(
        'bundled:create-your-first-guide',
        'Authoring lesson',
        'recommender',
        undefined,
        true
      );
      try {
        await Promise.resolve();
        expect(tabStorage.setTabs).not.toHaveBeenCalled();
        expect(requestSidebarHandoffAndWait).not.toHaveBeenCalled();
        expect(getCompanionGuide()).toBeNull();
        expect(persistedTabs).toEqual(RESTORED_TABS);

        finishRead();
        await Promise.all([restoring, opening]);
        expect(panel.state.tabs.some((tab) => tab.id === 'tab-guide-1')).toBe(true);
        expect(persistedTabs.some((tab) => tab.id === 'tab-guide-1')).toBe(true);
        expect(persistedTabs.some((tab) => tab.id === 'editor')).toBe(true);
        expect(panel.state.activeTabId).toBe('editor');
        expect(getCompanionGuide()?.currentUrl).toBe('bundled:create-your-first-guide/content.json');
        expect(requestSidebarHandoffAndWait).toHaveBeenCalledTimes(mode === 'sidebar' ? 0 : 1);
      } finally {
        finishRead();
        await Promise.all([restoring, opening]);
        jest.mocked(tabStorage.setTabs).mockReset();
        panelModeManager.getMode.mockReturnValue('sidebar');
        user.orgRole = previousRole;
        closeCompanionGuide();
      }
    }
  );

  it.each(['floating', 'fullscreen'])(
    'does not create or report a hidden lesson when a handoff from %s does not reach the sidebar',
    async (mode) => {
      const user = jest.requireMock('@grafana/runtime').config.bootData.user;
      const previousRole = user.orgRole;
      const { panelModeManager, requestSidebarHandoffAndWait } = jest.requireMock('../../global-state/panel-mode');
      const { reportAppInteraction } = jest.requireMock('../../lib/analytics');
      user.orgRole = 'Editor';
      panelModeManager.getMode.mockReturnValue(mode);
      closeCompanionGuide();
      try {
        const panel = new CombinedLearningJourneyPanel({}, { persistTabs: false });
        await (panel as any).openRecommendation(
          'bundled:create-your-first-guide',
          'Authoring lesson',
          'recommender',
          undefined,
          true
        );
        expect(requestSidebarHandoffAndWait).toHaveBeenCalledTimes(1);
        expect(getCompanionGuide()).toBeNull();
        expect(reportAppInteraction).not.toHaveBeenCalled();
        panelModeManager.getMode.mockReturnValue('sidebar');
        expect(getCompanionGuide()).toBeNull();
      } finally {
        panelModeManager.getMode.mockReturnValue('sidebar');
        user.orgRole = previousRole;
        closeCompanionGuide();
      }
    }
  );

  it('keeps the editor active when an earlier reader restoration finishes late', async () => {
    let finish!: (id: string) => void;
    mockRestoreActiveTabFromStorage.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const panel = new CombinedLearningJourneyPanel();
    const restoring = panel.restoreTabsAsync();
    await Promise.resolve();
    panel.openEditorTab();
    finish('tab-guide-1');
    await restoring;
    expect(panel.state.activeTabId).toBe('editor');
    expect(panel.state.tabs.find((tab) => tab.id === 'tab-guide-1')).toBeDefined();
  });

  it('does not persist an ephemeral reader over the editor workspace', async () => {
    const panel = new CombinedLearningJourneyPanel({}, { persistTabs: false });
    await panel.saveTabsToStorage();
    expect(tabStorage.setTabs).not.toHaveBeenCalled();
    expect(tabStorage.setActiveTab).not.toHaveBeenCalled();
  });

  it('keeps normal workspace persistence enabled by default', async () => {
    const panel = new CombinedLearningJourneyPanel();
    await panel.saveTabsToStorage();
    expect(tabStorage.setTabs).toHaveBeenCalledTimes(1);
    expect(tabStorage.setActiveTab).toHaveBeenCalledTimes(1);
  });

  it('should restore tabs on the first call to restoreTabsAsync', async () => {
    const panel = new CombinedLearningJourneyPanel();

    await panel.restoreTabsAsync();

    expect(mockRestoreTabsFromStorage).toHaveBeenCalledTimes(1);
    expect((panel as any).state.activeTabId).toBe('tab-guide-1');
    expect((panel as any).state.tabs).toHaveLength(3);
    expect((panel as any).state.tabs[1].id).toBe('tab-guide-1');
  });

  it('should prevent double-restore on the same instance (StrictMode protection)', async () => {
    const panel = new CombinedLearningJourneyPanel();

    await panel.restoreTabsAsync();
    await panel.restoreTabsAsync();

    expect(mockRestoreTabsFromStorage).toHaveBeenCalledTimes(1);
  });

  it('keeps concurrent callers waiting until the shared workspace has finished restoring', async () => {
    let finish!: (tabs: typeof RESTORED_TABS) => void;
    mockRestoreTabsFromStorage.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const panel = new CombinedLearningJourneyPanel();
    const first = panel.restoreTabsAsync();
    let secondFinished = false;
    const second = panel.restoreTabsAsync().then(() => {
      secondFinished = true;
    });
    await Promise.resolve();
    expect(secondFinished).toBe(false);
    finish(RESTORED_TABS);
    await Promise.all([first, second]);
    expect(secondFinished).toBe(true);
    expect(mockRestoreTabsFromStorage).toHaveBeenCalledTimes(1);
    expect(panel.state.activeTabId).toBe('tab-guide-1');
  });

  it('allows restoration to retry after storage rejects', async () => {
    mockRestoreTabsFromStorage.mockRejectedValueOnce(new Error('storage unavailable'));
    const panel = new CombinedLearningJourneyPanel();
    await expect(panel.restoreTabsAsync()).rejects.toThrow('storage unavailable');
    await panel.restoreTabsAsync();
    expect(panel.state.activeTabId).toBe('tab-guide-1');
    expect(mockRestoreTabsFromStorage).toHaveBeenCalledTimes(2);
  });

  it('force-refreshes an existing model after another surface updates storage', async () => {
    // Fullscreen/floating own separate models. Without the force escape hatch
    // the returning sidebar keeps its pre-handoff snapshot and their tab work
    // looks discarded.
    const panel = new CombinedLearningJourneyPanel();
    await panel.restoreTabsAsync();
    mockRestoreTabsFromStorage.mockResolvedValueOnce([
      RESTORED_TABS[0],
      { ...RESTORED_TABS[1], id: 'tab-guide-2', title: 'Opened in full screen' },
    ]);
    mockRestoreActiveTabFromStorage.mockResolvedValueOnce('tab-guide-2');

    await panel.restoreTabsAsync({ force: true });

    expect(mockRestoreTabsFromStorage).toHaveBeenCalledTimes(2);
    expect((panel as any).state.activeTabId).toBe('tab-guide-2');
    expect((panel as any).state.tabs.map((tab: { id: string }) => tab.id)).toContain('tab-guide-2');
  });

  it('keeps loaded content on force restore when id and currentUrl still match', async () => {
    // Storage never persists content. Without a merge, every fullscreen/floating
    // round trip would blank the strip and refetch — same cost as a reload.
    const panel = new CombinedLearningJourneyPanel();
    await panel.restoreTabsAsync();

    const loadedContent = { content: '# still here', meta: {}, type: 'html' as const };
    (panel as any).setState({
      tabs: (panel as any).state.tabs.map((tab: { id: string }) =>
        tab.id === 'tab-guide-1'
          ? {
              ...tab,
              content: loadedContent,
              pathContext: { learningJourney: { milestones: [] } },
            }
          : tab
      ),
    });

    mockRestoreTabsFromStorage.mockResolvedValueOnce([
      RESTORED_TABS[0],
      { ...RESTORED_TABS[1], title: 'Renamed in full screen' },
    ]);
    mockRestoreActiveTabFromStorage.mockResolvedValueOnce('tab-guide-1');

    await panel.restoreTabsAsync({ force: true });

    const guide = (panel as any).state.tabs.find((tab: { id: string }) => tab.id === 'tab-guide-1');
    expect(guide.title).toBe('Renamed in full screen');
    expect(guide.content).toBe(loadedContent);
    expect(guide.pathContext).toEqual({ learningJourney: { milestones: [] } });
  });

  it('keeps the resolved interactive type when a guide finishes loading during restoration', async () => {
    const url = 'bundled:welcome-to-grafana';
    const tab: LearningJourneyTab = {
      id: 'startup-guide',
      title: 'Welcome to Grafana',
      baseUrl: url,
      currentUrl: url,
      type: 'docs',
      content: null,
      isLoading: true,
      error: null,
    };
    let finishActiveTabRead!: (id: string) => void;
    let signalSnapshotRead!: () => void;
    const snapshotRead = new Promise<void>((resolve) => {
      signalSnapshotRead = resolve;
    });
    mockRestoreTabsFromStorage.mockResolvedValueOnce([RESTORED_TABS[0], { ...tab }]);
    mockRestoreActiveTabFromStorage.mockImplementationOnce(() => {
      signalSnapshotRead();
      return new Promise<string>((resolve) => {
        finishActiveTabRead = resolve;
      });
    });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [panel.state.tabs[0]!, tab], activeTabId: tab.id });
    const restore = panel.restoreTabsAsync();
    await snapshotRead;

    (shouldUseDocsLoader as jest.Mock).mockReturnValueOnce(true);
    (loadDocsTabContentResult as jest.Mock).mockResolvedValueOnce({
      content: {
        content: '# Welcome to Grafana',
        metadata: { title: tab.title },
        type: 'interactive',
        url,
        lastFetched: '2026-01-01T00:00:00.000Z',
      },
    });
    await panel.loadTab(tab.id, url, { source: 'url_param' });
    const loaded = panel.state.tabs.find((candidate) => candidate.id === tab.id)!;
    expect(loaded.type).toBe('interactive');

    finishActiveTabRead(tab.id);
    await restore;

    const restored = panel.state.tabs.find((candidate) => candidate.id === tab.id)!;
    expect(restored.type).toBe('interactive');
    expect(restored.content).toBe(loaded.content);
    expect(restored.isLoading).toBe(false);
    expect(panel.state.activeTabId).toBe(tab.id);
    expect(loadDocsTabContentResult).toHaveBeenCalledTimes(1);
  });

  it('drops in-memory content on force restore when currentUrl changed in storage', async () => {
    const panel = new CombinedLearningJourneyPanel();
    await panel.restoreTabsAsync();

    (panel as any).setState({
      tabs: (panel as any).state.tabs.map((tab: { id: string }) =>
        tab.id === 'tab-guide-1' ? { ...tab, content: { content: '# stale page', meta: {}, type: 'html' } } : tab
      ),
    });

    mockRestoreTabsFromStorage.mockResolvedValueOnce([
      RESTORED_TABS[0],
      {
        ...RESTORED_TABS[1],
        currentUrl: 'https://grafana.com/docs/grafana/latest/test/other-page/',
      },
    ]);
    mockRestoreActiveTabFromStorage.mockResolvedValueOnce('tab-guide-1');

    await panel.restoreTabsAsync({ force: true });

    const guide = (panel as any).state.tabs.find((tab: { id: string }) => tab.id === 'tab-guide-1');
    expect(guide.content).toBeNull();
    expect(guide.currentUrl).toBe('https://grafana.com/docs/grafana/latest/test/other-page/');
  });

  it('waits for an in-flight save before restoring, so return paths that cannot flush still see the latest strip', async () => {
    // Covers fire-and-forget returns (Return to sidebar notice; auto-dock):
    // restore waits for the newest write already pending when the await
    // starts, not for a save issued after that.
    let writeLanded = false;
    let resolveWrite!: () => void;
    (tabStorage.setTabs as jest.Mock).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveWrite = () => {
          writeLanded = true;
          resolve();
        };
      })
    );
    mockRestoreTabsFromStorage.mockImplementation(async () =>
      writeLanded ? [RESTORED_TABS[0], { ...RESTORED_TABS[1], id: 'tab-from-fullscreen' }] : [RESTORED_TABS[0]]
    );
    mockRestoreActiveTabFromStorage.mockImplementation(async () =>
      writeLanded ? 'tab-from-fullscreen' : 'recommendations'
    );

    const outgoing = new CombinedLearningJourneyPanel();
    void outgoing.saveTabsToStorage();

    const sidebar = new CombinedLearningJourneyPanel();
    // Land the write a macrotask later so restore's own microtask-resolved
    // storage reads would win the race if the barrier were removed.
    const restore = sidebar.restoreTabsAsync({ force: true });
    setTimeout(resolveWrite, 0);
    await restore;

    expect((sidebar as any).state.tabs.map((tab: { id: string }) => tab.id)).toContain('tab-from-fullscreen');
  });

  it('should allow a NEW instance to restore tabs after the first instance already restored', async () => {
    // Simulate: sidebar mounts, panel A restores tabs
    const panelA = new CombinedLearningJourneyPanel();
    await panelA.restoreTabsAsync();
    expect(mockRestoreTabsFromStorage).toHaveBeenCalledTimes(1);

    // Simulate: sidebar unmounts (toggle off) then remounts (toggle on)
    // A new panel instance is created by SidebarContent's useMemo
    const panelB = new CombinedLearningJourneyPanel();

    await panelB.restoreTabsAsync();

    // BUG: with a static guard, panelB.restoreTabsAsync() bails out
    // because _hasRestoredTabs is still true from panelA.
    // The fix (instance-level guard) lets panelB restore independently.
    expect(mockRestoreTabsFromStorage).toHaveBeenCalledTimes(2);
    expect((panelB as any).state.activeTabId).toBe('tab-guide-1');
    expect((panelB as any).state.tabs).toHaveLength(3);
    expect((panelB as any).state.tabs[1].id).toBe('tab-guide-1');
  });

  it('should restore the previously active guide instead of leaving a remounted instance on recommendations', async () => {
    // Regression test for #782:
    // after sidebar toggle off → on, a newly created panel instance
    // should restore the user's active guide rather than staying
    // on the default "recommendations" tab.
    const panelA = new CombinedLearningJourneyPanel();
    await panelA.restoreTabsAsync();

    const panelB = new CombinedLearningJourneyPanel();
    await panelB.restoreTabsAsync();

    // Verify the remounted instance reflects restored state,
    // not the default single-tab recommendations state.
    const panelBTabs = (panelB as any).state.tabs;
    const panelBActiveTab = (panelB as any).state.activeTabId;
    expect(panelBActiveTab).not.toBe('recommendations');
    expect(panelBTabs.length).toBeGreaterThan(1);
  });

  it('strips restored gated tabs when the user lacks access, without rewriting storage', async () => {
    mockRestoreTabsFromStorage.mockResolvedValue([
      ...RESTORED_TABS,
      {
        id: 'editor',
        title: 'New Guide',
        baseUrl: '',
        currentUrl: '',
        content: null,
        isLoading: false,
        error: null,
        type: 'editor',
      },
      {
        id: 'devtools',
        title: 'Dev Tools',
        baseUrl: '',
        currentUrl: '',
        content: null,
        isLoading: false,
        error: null,
        type: 'devtools',
      },
    ]);
    mockRestoreActiveTabFromStorage.mockResolvedValue('editor');

    const { tabStorage } = require('../../lib/user-storage');
    const panel = new CombinedLearningJourneyPanel();
    await panel.restoreTabsAsync();

    const tabs = (panel as any).state.tabs;
    expect(tabs.some((t: { type?: string }) => t.type === 'editor')).toBe(false);
    expect(tabs.some((t: { type?: string }) => t.type === 'devtools')).toBe(false);
    expect((panel as any).state.activeTabId).toBe('recommendations');
    // Rendering fails closed, but the first gate read cannot tell "denied"
    // from "config not resolved yet", so it must not delete from storage.
    expect(tabStorage.setTabs).not.toHaveBeenCalled();
  });

  it('keeps restored Dev Tools when pluginConfig enables pathfinder-dev-mode', async () => {
    // Pins finding 3: empty construction config used to make prune drop an
    // authorized Dev Tools tab and persist the loss. Construction with real
    // config + isDevModeEnabled true must keep the tab.
    (isDevModeEnabled as jest.Mock).mockReturnValue(true);
    mockRestoreTabsFromStorage.mockResolvedValue([
      ...RESTORED_TABS,
      {
        id: 'devtools',
        title: 'Dev Tools',
        baseUrl: '',
        currentUrl: '',
        content: null,
        isLoading: false,
        error: null,
        type: 'devtools',
      },
    ]);
    mockRestoreActiveTabFromStorage.mockResolvedValue('devtools');

    const { tabStorage } = require('../../lib/user-storage');
    const panel = new CombinedLearningJourneyPanel({ devMode: true });
    await panel.restoreTabsAsync();

    const tabs = (panel as any).state.tabs as Array<{ type?: string }>;
    expect(tabs.some((t) => t.type === 'devtools')).toBe(true);
    expect((panel as any).state.activeTabId).toBe('devtools');
    expect(tabStorage.setTabs).not.toHaveBeenCalled();
  });
});

describe('CombinedLearningJourneyPanel — tab gate sync', () => {
  const DEVTOOLS_TAB = {
    id: 'devtools',
    title: 'Dev Tools',
    baseUrl: '',
    currentUrl: '',
    content: null,
    isLoading: false,
    error: null,
    type: 'devtools',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.requireMock('../../utils/openfeature').getFeatureFlagValue.mockReturnValue(true);
    (isDevModeEnabled as jest.Mock).mockReturnValue(false);
    setupRestoreMocks();
  });

  it('does not commit or persist when pruning is a no-op', () => {
    const panel = new CombinedLearningJourneyPanel();
    const setState = jest.spyOn(panel as any, 'setState');
    const saveTabs = jest.spyOn(panel, 'saveTabsToStorage');

    panel.pruneGatedTabs();

    expect(setState).not.toHaveBeenCalled();
    expect(saveTabs).not.toHaveBeenCalled();
  });

  it('commits once without persisting on the first unauthorized observation', () => {
    const panel = new CombinedLearningJourneyPanel();
    (panel as any).setState({ tabs: [...RESTORED_TABS, DEVTOOLS_TAB], activeTabId: 'devtools' });
    const setState = jest.spyOn(panel as any, 'setState');
    const saveTabs = jest.spyOn(panel, 'saveTabsToStorage');

    panel.pruneGatedTabs();

    expect(setState).toHaveBeenCalledTimes(1);
    expect(saveTabs).not.toHaveBeenCalled();
  });

  it('commits and persists once when an observed open gate closes', async () => {
    (isDevModeEnabled as jest.Mock).mockReturnValue(true);
    mockRestoreTabsFromStorage.mockResolvedValue([...RESTORED_TABS, DEVTOOLS_TAB]);
    mockRestoreActiveTabFromStorage.mockResolvedValue('devtools');
    const panel = new CombinedLearningJourneyPanel({ devMode: true, devModeUserIds: [1] });
    await panel.restoreTabsAsync();

    (isDevModeEnabled as jest.Mock).mockReturnValue(false);
    (panel as any).setState({ pluginConfig: { devMode: false } });
    const setState = jest.spyOn(panel as any, 'setState');
    const saveTabs = jest.spyOn(panel, 'saveTabsToStorage');

    panel.pruneGatedTabs();

    expect(setState).toHaveBeenCalledTimes(1);
    expect(saveTabs).toHaveBeenCalledTimes(1);
  });

  it('keeps Dev Tools when the renderer reports an unresolved plugin context', async () => {
    // The regression: an unresolved context produced getConfigWithDefaults({}),
    // which reads as "dev mode off" and stripped an authorized Dev Tools tab.
    (isDevModeEnabled as jest.Mock).mockReturnValue(true);
    mockRestoreTabsFromStorage.mockResolvedValue([...RESTORED_TABS, DEVTOOLS_TAB]);
    mockRestoreActiveTabFromStorage.mockResolvedValue('devtools');

    const panel = new CombinedLearningJourneyPanel({ devMode: true, devModeUserIds: [1] });
    await panel.restoreTabsAsync();

    panel.syncPluginConfig(null);

    const tabs = (panel as any).state.tabs as Array<{ type?: string }>;
    expect(tabs.some((t) => t.type === 'devtools')).toBe(true);
    expect((panel as any).state.pluginConfig).toEqual({ devMode: true, devModeUserIds: [1] });
  });

  it('persists the prune when a gate the model already observed as open closes', async () => {
    (isDevModeEnabled as jest.Mock).mockReturnValue(true);
    mockRestoreTabsFromStorage.mockResolvedValue([...RESTORED_TABS, DEVTOOLS_TAB]);
    mockRestoreActiveTabFromStorage.mockResolvedValue('devtools');

    const { tabStorage } = require('../../lib/user-storage');
    const panel = new CombinedLearningJourneyPanel({ devMode: true, devModeUserIds: [1] });
    await panel.restoreTabsAsync();
    expect((panel as any).state.tabs.some((t: { type?: string }) => t.type === 'devtools')).toBe(true);

    // Admin revokes dev mode mid-session; plugin meta refreshes.
    (isDevModeEnabled as jest.Mock).mockReturnValue(false);
    panel.syncPluginConfig({ devMode: false });

    const tabs = (panel as any).state.tabs as Array<{ type?: string }>;
    expect(tabs.some((t) => t.type === 'devtools')).toBe(false);
    expect((panel as any).state.activeTabId).toBe('recommendations');
    expect(tabStorage.setTabs).toHaveBeenCalled();
  });
});

describe('Browse feature gate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (isDevModeEnabled as jest.Mock).mockReturnValue(false);
    setupRestoreMocks();
  });

  it('restores Recommendations instead of a saved Browse tab when disabled', async () => {
    jest.requireMock('../../utils/openfeature').getFeatureFlagValue.mockReturnValue(false);
    mockRestoreActiveTabFromStorage.mockResolvedValue('browse');
    const panel = new CombinedLearningJourneyPanel();
    await panel.restoreTabsAsync();
    expect(panel.state.activeTabId).toBe('recommendations');
    expect(panel.state.tabs.some((tab) => tab.type === 'browse')).toBe(false);
  });

  it('ignores a pending Browse activation after the feature has been disabled', () => {
    jest.requireMock('../../utils/openfeature').getFeatureFlagValue.mockReturnValue(false);
    const panel = new CombinedLearningJourneyPanel();
    panel.setActiveTab('browse');
    expect(panel.state.activeTabId).toBe('recommendations');
    expect(panel.state.tabs.some((tab) => tab.type === 'browse')).toBe(false);
  });

  it('persists the fallback when Browse closes and recreates navigation when enabled', async () => {
    const { getFeatureFlagValue } = jest.requireMock('../../utils/openfeature');
    getFeatureFlagValue.mockReturnValue(true);
    mockRestoreActiveTabFromStorage.mockResolvedValue('browse');
    const panel = new CombinedLearningJourneyPanel();
    await panel.restoreTabsAsync();
    expect(panel.state.activeTabId).toBe('browse');
    getFeatureFlagValue.mockReturnValue(false);
    panel.pruneGatedTabs();
    expect(panel.state.activeTabId).toBe('recommendations');
    expect(panel.state.tabs.some((tab) => tab.type === 'browse')).toBe(false);
    await panel.saveTabsToStorage();
    expect(jest.requireMock('../../lib/user-storage').tabStorage.setActiveTab).toHaveBeenCalledWith('recommendations');
    getFeatureFlagValue.mockReturnValue(true);
    panel.pruneGatedTabs();
    expect(panel.state.tabs.filter((tab) => tab.type === 'browse')).toHaveLength(1);
    expect(panel.state.activeTabId).toBe('recommendations');
  });
});

describe('reader return position', () => {
  it.each(['backend-guide:three', 'backend-guide:unknown', 'backend-guide:locked', 'backend-guide:path'])(
    'restores only a valid unlocked milestone from the selected track (%s)',
    async (milestoneUrl) => {
      const panel = new CombinedLearningJourneyPanel();
      const doc = 'backend-guide:path';
      const milestones = [
        { id: 'three', url: 'backend-guide:three', title: 'Third' },
        { id: 'locked', url: 'backend-guide:locked', title: 'Locked', isLocked: true },
      ];
      jest.spyOn(panel, 'restoreTabsAsync').mockResolvedValue();
      panel.setState({ tabs: [{ ...RESTORED_TABS[1]!, id: 'path-tab', baseUrl: doc, type: 'learning-journey' }] });
      const load = jest.spyOn(panel, 'loadTab').mockImplementation(async () => {
        panel.setState({
          tabs: panel.state.tabs.map((tab) => ({
            ...tab,
            content: {
              url: doc,
              type: 'learning-journey',
              content: '',
              title: 'Path',
              metadata: {
                packageManifest: { id: 'path', type: 'path' },
                learningJourney: {
                  baseUrl: doc,
                  currentMilestone: 0,
                  milestones: [],
                  tracks: [{ trackId: 'builder', milestones }],
                },
              },
            } as any,
          })),
        });
      });
      await panel.restoreReaderPosition({ doc, milestoneUrl, trackId: 'builder' });
      expect(panel.state.tabs).toHaveLength(1);
      expect(panel.state.activeTabId).toBe('path-tab');
      expect(panel.state.tabs[0]?.activeTrackId).toBe('builder');
      expect(load).toHaveBeenNthCalledWith(1, 'path-tab', doc);
      if (milestoneUrl === 'backend-guide:three') {
        expect(load).toHaveBeenNthCalledWith(2, 'path-tab', milestoneUrl, { explicitGuideId: 'three' });
      } else {
        expect(load).toHaveBeenCalledTimes(1);
      }
    }
  );
});

describe('restored track navigation', () => {
  const manifest = {
    id: 'workshop',
    type: 'path',
    milestones: ['setup'],
    tracks: [{ trackId: 'ops', label: 'Ops', guides: ['setup', 'ops-1', 'ops-2'] }],
  };
  const trackMember = {
    id: 'member-tab',
    title: 'Workshop',
    baseUrl: 'backend-guide:ops-1',
    currentUrl: 'backend-guide:ops-1',
    content: null,
    isLoading: false,
    error: null,
    type: 'docs' as const,
    packageInfo: { packageId: 'workshop', packageManifest: manifest },
    activeTrackId: 'ops',
    activeTrackPathId: 'workshop',
  };
  const resolved = ['setup', 'ops-1', 'ops-2'].map((id, index) => ({
    id,
    number: index + 1,
    title: id,
    url: `backend-guide:${id}`,
    isActive: false,
  }));
  const onTrackMember = {
    url: 'backend-guide:ops-1',
    type: 'interactive',
    content: '',
    metadata: { title: 'Ops 1', trackMemberBaseUrl: 'backend-guide:workshop' },
  } as any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRestoreActiveTabFromStorage.mockResolvedValue('member-tab');
    mockResolvePackageMilestones.mockResolvedValue(resolved);
  });

  it("re-resolves a track member's sequence after a reload, so Next and Previous stay on the track", async () => {
    mockRestoreTabsFromStorage.mockResolvedValue([trackMember]);
    const panel = new CombinedLearningJourneyPanel();
    jest.spyOn(panel, 'loadTab').mockResolvedValue();

    await panel.restoreTabsAsync();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockResolvePackageMilestones).toHaveBeenCalledWith(['setup', 'ops-1', 'ops-2']);
    const tab = panel.state.tabs.find((candidate) => candidate.id === 'member-tab')!;
    expect(tab.activeTrackMilestones).toEqual(resolved);
    expect(resolveActiveMilestoneSequence(onTrackMember, tab.activeTrackId, tab.activeTrackMilestones)).toEqual({
      currentMilestone: 2,
      milestones: resolved,
    });
  });

  it('keeps a sequence the cover set while the restore was resolving', async () => {
    let finish: (milestones: typeof resolved) => void = () => {};
    mockResolvePackageMilestones.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    mockRestoreTabsFromStorage.mockResolvedValue([trackMember]);
    const panel = new CombinedLearningJourneyPanel();
    jest.spyOn(panel, 'loadTab').mockResolvedValue();

    await panel.restoreTabsAsync();
    const fromCover = resolved.slice(0, 1);
    panel.setActiveTrackId('member-tab', 'ops', fromCover, 'workshop');
    finish(resolved);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(panel.state.tabs.find((candidate) => candidate.id === 'member-tab')!.activeTrackMilestones).toBe(fromCover);
  });

  it('leaves a track recorded for a different path alone', async () => {
    mockRestoreTabsFromStorage.mockResolvedValue([{ ...trackMember, activeTrackPathId: 'other-path' }]);
    const panel = new CombinedLearningJourneyPanel();
    jest.spyOn(panel, 'loadTab').mockResolvedValue();

    await panel.restoreTabsAsync();

    expect(mockResolvePackageMilestones).not.toHaveBeenCalled();
  });
});

describe('deep-link launch during in-flight tab restore (#2577)', () => {
  const storedTabB = {
    id: 'tab-b',
    title: 'Guide B',
    baseUrl: 'https://example.com/guide-b',
    currentUrl: 'https://example.com/guide-b',
    content: null,
    isLoading: false,
    error: null,
    type: 'docs' as const,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockRestoreActiveTabFromStorage.mockResolvedValue('tab-b');
  });

  it('keeps restored tab B and opens deep-linked Guide A when openDocsPage fires before restore finishes', async () => {
    let resolveRestore!: (tabs: Array<typeof storedTabB>) => void;
    mockRestoreTabsFromStorage.mockReturnValue(
      new Promise((resolve) => {
        resolveRestore = resolve;
      })
    );

    const panel = new CombinedLearningJourneyPanel();
    jest.spyOn(panel, 'loadTab').mockResolvedValue();

    const restoreTask = panel.restoreTabsAsync();
    const openTask = panel.openDocsPage('https://example.com/guide-a', 'Guide A', { source: 'url_param' });

    resolveRestore([storedTabB]);
    await Promise.all([restoreTask, openTask]);

    const urls = panel.state.tabs.map((t) => t.baseUrl);
    expect(urls).toContain('https://example.com/guide-b');
    expect(urls).toContain('https://example.com/guide-a');

    const persistedUrlsCalls = (tabStorage.setTabs as jest.Mock).mock.calls.map((call) =>
      (call[0] as Array<{ baseUrl: string }>).map((t) => t.baseUrl)
    );
    expect(persistedUrlsCalls.length).toBeGreaterThan(0);
    for (const savedUrls of persistedUrlsCalls) {
      expect(savedUrls).toContain('https://example.com/guide-b');
    }
    expect(persistedUrlsCalls[persistedUrlsCalls.length - 1]).toContain('https://example.com/guide-a');
  });

  it('keeps restored tab B and opens deep-linked Journey A when openLearningJourney fires before restore finishes', async () => {
    let resolveRestore!: (tabs: Array<typeof storedTabB>) => void;
    mockRestoreTabsFromStorage.mockReturnValue(
      new Promise((resolve) => {
        resolveRestore = resolve;
      })
    );

    const panel = new CombinedLearningJourneyPanel();
    jest.spyOn(panel, 'loadTab').mockResolvedValue();

    const restoreTask = panel.restoreTabsAsync();
    const openTask = panel.openLearningJourney('https://example.com/journey-a', 'Journey A', { source: 'url_param' });

    resolveRestore([storedTabB]);
    await Promise.all([restoreTask, openTask]);

    const urls = panel.state.tabs.map((t) => t.baseUrl);
    expect(urls).toContain('https://example.com/guide-b');
    expect(urls).toContain('https://example.com/journey-a');
  });
});
