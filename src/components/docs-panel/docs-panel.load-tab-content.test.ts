// Empty or corrupted tab URLs must fail the tab and report an error.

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

const mockFetchContent = jest.fn();
jest.mock('../../docs-retrieval', () => ({
  fetchContent: (...args: unknown[]) => mockFetchContent(...args),
  resolveActiveMilestoneSequence: jest.requireActual('../../docs-retrieval/active-milestone-sequence')
    .resolveActiveMilestoneSequence,
  ContentRenderer: jest.fn(),
  getNextMilestoneUrlFromContent: jest.fn(),
  getPreviousMilestoneUrlFromContent: jest.fn(),
  getNextMilestoneIdFromContent: jest.fn(),
  getPreviousMilestoneIdFromContent: jest.fn(),
  getJourneyProgress: jest.fn(),
  journeyProgressFromMilestones: jest.fn(() => 0),
  setJourneyCompletionPercentage: jest.fn(),
  backfillLearnJourneyRecord: jest.fn(async () => undefined),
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

jest.mock('../completion-panel/CompletionPanel', () => ({
  CompletionPanel: ({ nextModule, onContinue }: import('../completion-panel/CompletionPanel').CompletionPanelProps) =>
    nextModule
      ? require('react').createElement('button', { onClick: onContinue }, `Continue to ${nextModule.title}`)
      : null,
}));

jest.mock('../../lib/user-storage', () => ({
  interactiveCompletionStorage: { getAll: jest.fn(async () => ({})) },
  tabStorage: {
    getTabs: jest.fn(),
    setTabs: jest.fn(),
    getActiveTab: jest.fn(),
    setActiveTab: jest.fn(),
    clear: jest.fn(),
  },
  useUserStorage: jest.fn(() => ({ value: null, setValue: jest.fn() })),
  interactiveStepStorage: { get: jest.fn(), set: jest.fn() },
}));

jest.mock('../../lib/analytics', () => ({
  setupScrollTracking: jest.fn(),
  reportAppInteraction: jest.fn(),
  createInteractionName: jest.fn((type: string) => `pathfinder_${type}`),
  UserInteraction: { DocsPanelInteraction: 'docs_panel_interaction', OpenResourceClick: 'open_resource_click' },
  AnalyticsContentType: { LearningJourney: 'learning-journey' },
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
  isAllowedContentUrl: jest.requireActual('../../security/url-validator').isAllowedContentUrl,
  isInteractiveLearningUrl: jest.requireActual('../../security/url-validator').isInteractiveLearningUrl,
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
  shouldUseDocsLoader: jest.fn(() => false),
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
  isDevModeEnabled: jest.fn(() => false),
}));

jest.mock('../SkeletonLoader', () => ({
  SkeletonLoader: 'SkeletonLoader',
}));

jest.mock('../../constants/testIds', () => ({
  testIds: { docsPanel: {} },
}));

jest.mock('../../types/package.types', () => ({
  ...jest.requireActual('../../types/package.types'),
  getPackageRenderType: jest.fn(),
}));

jest.mock('../../hooks', () => ({}));

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ReaderCompletionPanel from '../completion-panel/ReaderCompletionPanel';
import { CombinedLearningJourneyPanel } from './docs-panel';
import { loadDocsTabContentResult, shouldUseDocsLoader } from './utils';
import {
  getJourneyProgress,
  setJourneyCompletionPercentage,
  backfillLearnJourneyRecord,
  getNextMilestoneUrlFromContent,
  getPreviousMilestoneUrlFromContent,
  getNextMilestoneIdFromContent,
  getPreviousMilestoneIdFromContent,
} from '../../docs-retrieval';
import { tabStorage } from '../../lib/user-storage';
import type { PreparedRawContent } from '../../types/content.types';
import { __resetStepHeadingFocusForTests, focusRequestedStepHeading } from '../../lib/step-focus';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const makeTab = (id: string) => ({
  id,
  type: 'docs' as const,
  title: id,
  baseUrl: '',
  currentUrl: '',
  content: null,
  isLoading: false,
  error: null,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const preparedContent: PreparedRawContent = {
  content: '{"id":"g","title":"g","blocks":[]}',
  countingSource: { kind: 'pre-inlining', guideJson: '{"id":"g","title":"g","blocks":[]}' },
  metadata: { title: 'g' },
  type: 'interactive',
  url: 'bundled:prepared',
  lastFetched: '2026-07-28T00:00:00.000Z',
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe.each([false, true])('milestone navigation failure with docs loader %s', (useDocsLoader) => {
  beforeEach(() => {
    jest.clearAllMocks();
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(useDocsLoader);
    (getNextMilestoneUrlFromContent as jest.Mock).mockReturnValue('bundled:next');
  });

  const makePanel = () => {
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [{ ...makeTab('journey-tab'), content: preparedContent }],
      activeTabId: 'journey-tab',
    });
    return panel;
  };

  it('rejects a failed next-module load while keeping the panel mounted, then allows retry', async () => {
    const panel = makePanel();
    const fetch = useDocsLoader ? (loadDocsTabContentResult as jest.Mock) : mockFetchContent;
    let finish!: (result: unknown) => void;
    fetch.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    const navigation = panel.navigateToNextMilestone({ rejectOnError: true });
    const rejected = expect(navigation).rejects.toThrow('Failed to load');
    expect(panel.getActiveTab()).toMatchObject({ content: preparedContent, isLoading: false, error: null });

    finish({ content: null, error: 'Network unavailable', errorType: 'other' });
    await rejected;
    expect(panel.getActiveTab()).toMatchObject({ content: preparedContent, isLoading: false, error: null });

    const nextContent = { ...preparedContent, url: 'bundled:next' };
    fetch.mockResolvedValueOnce({ content: nextContent });
    await expect(panel.navigateToNextMilestone({ rejectOnError: true })).resolves.toBeUndefined();
    expect(panel.getActiveTab()).toMatchObject({
      content: nextContent,
      currentUrl: 'bundled:next',
      isLoading: false,
      error: null,
    });
  });

  it('rejects thrown fetch failures without replacing the current content with a tab error', async () => {
    const panel = makePanel();
    const fetch = useDocsLoader ? (loadDocsTabContentResult as jest.Mock) : mockFetchContent;
    fetch.mockRejectedValueOnce(new Error('Offline'));

    await expect(panel.navigateToNextMilestone({ rejectOnError: true })).rejects.toThrow('Failed to load');
    expect(panel.getActiveTab()).toMatchObject({ content: preparedContent, isLoading: false, error: null });
  });

  it.each(['success', 'error', 'rejection'] as const)(
    'resolves a superseded rejectOnError load after a stale %s without changing newer content',
    async (settlement) => {
      const panel = makePanel();
      const fetch = useDocsLoader ? (loadDocsTabContentResult as jest.Mock) : mockFetchContent;
      let resolve!: (result: unknown) => void;
      let reject!: (error: Error) => void;
      fetch.mockReturnValueOnce(
        new Promise((resolveLoad, rejectLoad) => {
          resolve = resolveLoad;
          reject = rejectLoad;
        })
      );

      const staleNavigation = panel.navigateToNextMilestone({ rejectOnError: true });
      const resolved = expect(staleNavigation).resolves.toBeUndefined();
      const newerContent = { ...preparedContent, url: 'bundled:newer' };
      fetch.mockResolvedValueOnce({ content: newerContent });
      await panel.loadTab('journey-tab', newerContent.url);
      const newerTab = panel.getActiveTab();
      expect(newerTab).toMatchObject({ content: newerContent, currentUrl: newerContent.url, error: null });

      if (settlement === 'rejection') {
        reject(new Error('Stale fetch failed'));
      } else {
        resolve(
          settlement === 'success'
            ? { content: { ...preparedContent, url: 'bundled:next' } }
            : { content: null, error: 'Stale fetch failed', errorType: 'other' }
        );
      }

      await resolved;
      expect(panel.getActiveTab()).toBe(newerTab);
    }
  );

  describe('keyboard focus after Next and Previous', () => {
    const LEARN_JOURNEY = 'https://grafana.com/docs/learning-hub/basic-alerting/';
    const LEARN_NEXT = `${LEARN_JOURNEY}01-intro/02-how-alerting-works/`;
    const LEARN_AFTER_NEXT = `${LEARN_JOURNEY}01-intro/03-prerequisites/`;
    const LEARN_PREVIOUS = `${LEARN_JOURNEY}01-intro/01-journey-overview/`;

    const stepOnScreen = () => {
      const root = document.createElement('div');
      root.innerHTML = '<h1>Next step</h1>';
      document.body.appendChild(root);
      return root;
    };

    const makeLearnPanel = () => {
      const panel = new CombinedLearningJourneyPanel();
      panel.setState({
        tabs: [
          {
            ...makeTab('journey-tab'),
            baseUrl: LEARN_JOURNEY,
            currentUrl: LEARN_JOURNEY,
            content: { ...preparedContent, url: LEARN_JOURNEY },
          },
          makeTab('other-tab'),
        ],
        activeTabId: 'journey-tab',
      });
      (getNextMilestoneUrlFromContent as jest.Mock).mockReturnValue(LEARN_NEXT);
      (getPreviousMilestoneUrlFromContent as jest.Mock).mockReturnValue(LEARN_PREVIOUS);
      return panel;
    };

    const fetcher = () => (useDocsLoader ? (loadDocsTabContentResult as jest.Mock) : mockFetchContent);

    afterEach(() => {
      __resetStepHeadingFocusForTests();
      document.body.innerHTML = '';
    });

    it('asks for the new step’s heading to take focus once a Learn Next has loaded it', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: LEARN_NEXT } });

      await panel.navigateToNextMilestone();
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, LEARN_NEXT, 'journey-tab');

      expect(document.activeElement).toBe(root.querySelector('h1'));
    });

    it('asks the same for a Learn Previous', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: LEARN_PREVIOUS } });

      await panel.navigateToPreviousMilestone();
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, LEARN_PREVIOUS, 'journey-tab');

      expect(document.activeElement).toBe(root.querySelector('h1'));
    });

    it('leaves another reader’s content alone while the navigation waits for its own step', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: LEARN_NEXT } });

      await panel.navigateToNextMilestone();
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, 'https://example.com/docs/an-unrelated-guide/', 'journey-tab');

      expect(document.activeElement).toBe(document.body);
    });

    it('does not move focus when the next step failed to load', async () => {
      const panel = makeLearnPanel();
      fetcher().mockRejectedValueOnce(new Error('Offline'));

      await expect(panel.navigateToNextMilestone({ rejectOnError: true })).rejects.toThrow('Failed to load');
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, LEARN_NEXT, 'journey-tab');

      expect(document.activeElement).toBe(document.body);
    });

    it('does not move focus when Previous failed to load and the panel absorbed the error', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValue({ content: null, error: 'Network unavailable', errorType: 'other' });

      await panel.navigateToPreviousMilestone();
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, LEARN_PREVIOUS, 'journey-tab');

      expect(document.activeElement).toBe(document.body);
    });

    it('does not move focus when Next failed to load and the panel absorbed the error', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValue({ content: null, error: 'Network unavailable', errorType: 'other' });

      await panel.navigateToNextMilestone();
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, LEARN_NEXT, 'journey-tab');

      expect(document.activeElement).toBe(document.body);
    });

    it('lets a newer navigation take over from an older one', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: LEARN_NEXT } });
      await panel.navigateToNextMilestone();
      (getNextMilestoneUrlFromContent as jest.Mock).mockReturnValue(LEARN_AFTER_NEXT);
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: LEARN_AFTER_NEXT } });
      await panel.navigateToNextMilestone();

      const older = stepOnScreen();
      focusRequestedStepHeading({ current: older }, LEARN_NEXT, 'journey-tab');
      expect(document.activeElement).toBe(document.body);

      const newer = stepOnScreen();
      focusRequestedStepHeading({ current: newer }, LEARN_AFTER_NEXT, 'journey-tab');
      expect(document.activeElement).toBe(newer.querySelector('h1'));
    });

    it('drops the request when the reader switches to another tab', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: LEARN_NEXT } });

      await panel.navigateToNextMilestone();
      panel.setActiveTab('other-tab');
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, LEARN_NEXT, 'journey-tab');

      expect(document.activeElement).toBe(document.body);
    });

    it('keeps the focus behavior of every other reader as it was: no request for a journey that is not a Learn journey', async () => {
      const panel = makePanel();
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: 'bundled:next' } });

      await panel.navigateToNextMilestone();
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, 'bundled:next', 'journey-tab');

      expect(document.activeElement).toBe(document.body);
    });

    it('does not move focus for a load nobody asked for', async () => {
      const panel = makeLearnPanel();
      fetcher().mockResolvedValueOnce({ content: { ...preparedContent, url: 'bundled:other' } });

      await panel.loadTab('journey-tab', 'bundled:other');
      const root = stepOnScreen();
      focusRequestedStepHeading({ current: root }, 'bundled:other', 'journey-tab');

      expect(document.activeElement).toBe(document.body);
    });
  });

  it('preserves non-rejecting tab-error behavior for existing navigation and load callers', async () => {
    const panel = makePanel();
    const fetch = useDocsLoader ? (loadDocsTabContentResult as jest.Mock) : mockFetchContent;
    fetch.mockResolvedValue({ content: null, error: 'Network unavailable', errorType: 'other' });

    await expect(panel.navigateToNextMilestone()).resolves.toBeUndefined();
    expect(panel.getActiveTab()).toMatchObject({ error: 'Network unavailable', isLoading: false });
    await expect(panel.loadTab('journey-tab', 'bundled:next')).resolves.toBeUndefined();
    expect(panel.getActiveTab()).toMatchObject({ error: 'Network unavailable', isLoading: false });
  });
});

describe('completion card destination agrees with real milestone navigation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(false);
    const helpers = jest.requireActual('../../docs-retrieval/learning-journey-helpers');
    (getNextMilestoneUrlFromContent as jest.Mock).mockImplementation(helpers.getNextMilestoneUrl);
    (getNextMilestoneIdFromContent as jest.Mock).mockImplementation(helpers.getNextMilestoneId);
  });

  afterEach(() => {
    (getNextMilestoneUrlFromContent as jest.Mock).mockReset();
    (getNextMilestoneIdFromContent as jest.Mock).mockReset();
  });

  it.each([false, true])(
    'loads the advertised unlocked destination after consecutive placeholders (track-only %s)',
    async (trackOnly) => {
      const milestones = [
        { id: 'one', title: 'One', url: 'bundled:one', number: 1, isActive: true },
        { title: 'Two', url: '', number: 2, isActive: false, isLocked: true },
        { title: 'Three', url: '', number: 3, isActive: false, isLocked: true },
        { id: 'four', title: 'Four', url: 'bundled:four', number: 4, isActive: false },
      ];
      const content: PreparedRawContent = {
        ...preparedContent,
        type: trackOnly ? 'interactive' : 'learning-journey',
        url: 'bundled:one',
        metadata: trackOnly
          ? { title: 'One', trackMemberBaseUrl: 'bundled:path' }
          : {
              title: 'One',
              learningJourney: {
                baseUrl: 'bundled:path',
                currentMilestone: 1,
                totalMilestones: milestones.length,
                milestones,
              },
            },
      };
      const panel = new CombinedLearningJourneyPanel();
      panel.setState({
        tabs: [
          {
            ...makeTab('journey-tab'),
            content,
            ...(trackOnly && { activeTrackId: 'selected', activeTrackMilestones: milestones }),
          },
        ],
        activeTabId: 'journey-tab',
      });
      const nextContent = { ...preparedContent, url: 'bundled:four' };
      mockFetchContent.mockResolvedValueOnce({ content: nextContent });
      const load = jest.spyOn(panel, 'loadTab');
      render(
        React.createElement(ReaderCompletionPanel, {
          content,
          sequence: { currentMilestone: 1, milestones },
          onContinue: () => panel.navigateToNextMilestone({ rejectOnError: true }),
        })
      );

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Continue to Four' }));
      });

      expect(load).toHaveBeenCalledWith('journey-tab', 'bundled:four', {
        rejectOnError: true,
        explicitGuideId: 'four',
      });
      expect(mockFetchContent).toHaveBeenCalledWith('bundled:four', expect.anything());
      expect(panel.getActiveTab()).toMatchObject({ content: nextContent, currentUrl: 'bundled:four' });
    }
  );
});

describe('CombinedLearningJourneyPanel.loadTab — empty tab URL', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('fails the tab and never calls fetchContent when the URL is empty', async () => {
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [makeTab('broken-tab')], activeTabId: 'broken-tab' });

    await panel.loadTab('broken-tab', '');

    expect(mockFetchContent).not.toHaveBeenCalled();
    const tab = (panel as any).state.tabs.find((t: any) => t.id === 'broken-tab');
    expect(tab.error).toBeTruthy();
    expect(tab.isLoading).toBe(false);
  });

  it('fails the tab for a whitespace-only URL the same way', async () => {
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [makeTab('broken-tab')], activeTabId: 'broken-tab' });

    await panel.loadTab('broken-tab', '   ');

    const tab = (panel as any).state.tabs.find((t: any) => t.id === 'broken-tab');
    expect(tab.error).toBeTruthy();
  });
});

// The toolbar's Next/Previous arrows and Alt+arrow shortcuts are a click
// just like GuideList's row or the cover CTA — the target milestone's id is
// already known at the call site, so it must reach loadTab's
// explicitGuideId.
describe('CombinedLearningJourneyPanel — milestone toolbar navigation threads explicitGuideId', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('keeps next-module navigation pending until the loader settles', async () => {
    const panel = new CombinedLearningJourneyPanel();
    const content = { url: 'bundled:one', metadata: {} };
    jest
      .spyOn(panel, 'getActiveTab')
      .mockReturnValue({ id: 'guide', content } as ReturnType<typeof panel.getActiveTab>);
    jest.requireMock('../../docs-retrieval').getNextMilestoneUrlFromContent.mockReturnValue('bundled:two');
    let finish!: () => void;
    jest.spyOn(panel, 'loadTab').mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    let settled = false;
    const navigation = panel.navigateToNextMilestone().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    await navigation;
    expect(settled).toBe(true);
  });

  it('navigateToNextMilestone passes the next milestone id as explicitGuideId', async () => {
    const panel = new CombinedLearningJourneyPanel();
    const tab = { ...makeTab('journey-tab'), content: { url: 'x', metadata: {} } };
    panel.setState({ tabs: [tab as any], activeTabId: 'journey-tab' });

    (getNextMilestoneUrlFromContent as jest.Mock).mockReturnValue('https://example.com/next/');
    (getNextMilestoneIdFromContent as jest.Mock).mockReturnValue('milestone-two');
    const loadTabSpy = jest.spyOn(panel, 'loadTab').mockResolvedValue(undefined);

    await panel.navigateToNextMilestone();

    expect(loadTabSpy).toHaveBeenCalledWith('journey-tab', 'https://example.com/next/', {
      explicitGuideId: 'milestone-two',
    });
  });

  it('navigateToPreviousMilestone passes the previous milestone id as explicitGuideId', async () => {
    const panel = new CombinedLearningJourneyPanel();
    const tab = { ...makeTab('journey-tab'), content: { url: 'x', metadata: {} } };
    panel.setState({ tabs: [tab as any], activeTabId: 'journey-tab' });

    (getPreviousMilestoneUrlFromContent as jest.Mock).mockReturnValue('https://example.com/prev/');
    (getPreviousMilestoneIdFromContent as jest.Mock).mockReturnValue('milestone-one');
    const loadTabSpy = jest.spyOn(panel, 'loadTab').mockResolvedValue(undefined);

    await panel.navigateToPreviousMilestone();

    expect(loadTabSpy).toHaveBeenCalledWith('journey-tab', 'https://example.com/prev/', {
      explicitGuideId: 'milestone-one',
    });
  });

  describe('Previous outside a Learn journey keeps the unawaited load', () => {
    const makePanel = () => {
      const panel = new CombinedLearningJourneyPanel();
      const tab = { ...makeTab('journey-tab'), content: { url: 'x', metadata: {} } };
      panel.setState({ tabs: [tab as any], activeTabId: 'journey-tab' });
      (getPreviousMilestoneUrlFromContent as jest.Mock).mockReturnValue('https://example.com/prev/');
      (getPreviousMilestoneIdFromContent as jest.Mock).mockReturnValue('milestone-one');
      return panel;
    };

    it('resolves without waiting for the load to finish', async () => {
      const panel = makePanel();
      let finishLoad: () => void = () => {};
      jest.spyOn(panel, 'loadTab').mockReturnValue(new Promise<void>((resolve) => (finishLoad = resolve)));

      await expect(panel.navigateToPreviousMilestone()).resolves.toBeUndefined();

      finishLoad();
    });

    it('does not surface a load rejection to the caller', async () => {
      const panel = makePanel();
      const rejection = Promise.reject(new Error('Offline'));
      rejection.catch(() => {});
      jest.spyOn(panel, 'loadTab').mockReturnValue(rejection);

      await expect(panel.navigateToPreviousMilestone()).resolves.toBeUndefined();
    });
  });

  // Previous falling back to the cover page has no guide id of its own
  // (getPreviousMilestoneIdFromContent returns undefined) — explicitGuideId
  // must be forwarded as undefined, not omitted, so the load still lands on
  // the correct no-explicit-id cover-page default.
  it('navigateToPreviousMilestone forwards an undefined explicitGuideId when falling back to the cover page', async () => {
    const panel = new CombinedLearningJourneyPanel();
    const tab = { ...makeTab('journey-tab'), content: { url: 'x', metadata: {} } };
    panel.setState({ tabs: [tab as any], activeTabId: 'journey-tab' });

    (getPreviousMilestoneUrlFromContent as jest.Mock).mockReturnValue('https://example.com/cover/');
    (getPreviousMilestoneIdFromContent as jest.Mock).mockReturnValue(undefined);
    const loadTabSpy = jest.spyOn(panel, 'loadTab').mockResolvedValue(undefined);

    await panel.navigateToPreviousMilestone();

    expect(loadTabSpy).toHaveBeenCalledWith('journey-tab', 'https://example.com/cover/', {
      explicitGuideId: undefined,
    });
  });
});

// A track-only guide is only ever reached by clicking it FROM its own
// path's cover, in the same tab — so the tab's OUTGOING content, right up
// until this load overwrites it, is that cover's own learningJourney (or,
// for a track guide clicked from another track guide, that guide's own
// trackMemberBaseUrl). Carrying it forward as knownBaseUrl lets
// fetchPackageContent recover a track-only guide's completion identity
// even if THIS load's own independent re-resolve of the path's id
// transiently fails.
describe('CombinedLearningJourneyPanel.loadDocsTabContent — knownBaseUrl fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(true);
    (loadDocsTabContentResult as jest.Mock).mockResolvedValue({ content: null, error: 'x', errorType: 'other' });
  });

  it("carries the outgoing cover content's learningJourney.baseUrl forward as knownBaseUrl", async () => {
    const panel = new CombinedLearningJourneyPanel();
    const coverTab = {
      ...makeTab('journey-tab'),
      content: {
        url: 'bundled:the-path/content.json',
        metadata: {
          packageManifest: { id: 'the-path', type: 'path' },
          learningJourney: {
            baseUrl: 'bundled:the-path/content.json',
            currentMilestone: 0,
            totalMilestones: 1,
            milestones: [],
          },
        },
      },
    };
    panel.setState({ tabs: [coverTab as any], activeTabId: 'journey-tab' });

    await panel.loadTab('journey-tab', 'bundled:t-only/content.json', {
      packageInfo: { packageManifest: { id: 'the-path', type: 'path' } },
      explicitGuideId: 't-only',
    });

    expect(loadDocsTabContentResult as jest.Mock).toHaveBeenCalledWith(
      'bundled:t-only/content.json',
      expect.objectContaining({ knownBaseUrl: 'bundled:the-path/content.json' })
    );
  });

  it("carries the outgoing track-only content's trackMemberBaseUrl forward as knownBaseUrl", async () => {
    const panel = new CombinedLearningJourneyPanel();
    const trackOnlyTab = {
      ...makeTab('journey-tab'),
      content: {
        url: 'bundled:t-only-a/content.json',
        metadata: {
          journeyManifest: { id: 'the-path', type: 'path' },
          trackMemberBaseUrl: 'bundled:the-path/content.json',
        },
      },
    };
    panel.setState({ tabs: [trackOnlyTab as any], activeTabId: 'journey-tab' });

    await panel.loadTab('journey-tab', 'bundled:t-only-b/content.json', {
      packageInfo: { packageManifest: { id: 'the-path', type: 'path' } },
      explicitGuideId: 't-only-b',
    });

    expect(loadDocsTabContentResult as jest.Mock).toHaveBeenCalledWith(
      'bundled:t-only-b/content.json',
      expect.objectContaining({ knownBaseUrl: 'bundled:the-path/content.json' })
    );
  });
  it.each([
    { id: 'different-path', repository: 'interactive-tutorials' },
    { id: 'the-path', repository: 'app-platform' },
  ])('does not reuse outgoing context for another owner: %j', async (incoming) => {
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [
        {
          ...makeTab('journey-tab'),
          content: {
            ...preparedContent,
            metadata: {
              title: 'Previous path',
              journeyManifest: { id: 'the-path', type: 'path' },
              repository: 'interactive-tutorials',
              trackMemberBaseUrl: 'bundled:the-path/content.json',
            },
          },
        },
      ],
    });
    await panel.loadTab('journey-tab', 'bundled:member/content.json', {
      packageInfo: {
        packageManifest: { id: incoming.id, type: 'path' },
        repository: incoming.repository,
      },
    });
    expect(loadDocsTabContentResult).toHaveBeenCalledWith(
      'bundled:member/content.json',
      expect.objectContaining({ knownBaseUrl: undefined })
    );
  });

  it.each([
    ['online-cdn', 'interactive-tutorials'],
    ['interactive-tutorials', 'online-cdn'],
    [undefined, 'interactive-tutorials'],
  ])('carries outgoing public base across source aliases %s / %s', async (repository, ownerRepository) => {
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [
        {
          ...makeTab('journey-tab'),
          content: {
            ...preparedContent,
            metadata: {
              title: 'Owner',
              journeyManifest: { id: 'the-path', type: 'path', repository: ownerRepository },
              trackMemberBaseUrl: 'bundled:the-path/content.json',
            },
          },
        },
      ],
    });
    await panel.loadTab('journey-tab', 'bundled:member/content.json', {
      packageInfo: {
        packageManifest: { id: 'the-path', type: 'path' },
        repository,
      },
    });
    expect(loadDocsTabContentResult).toHaveBeenCalledWith(
      'bundled:member/content.json',
      expect.objectContaining({ knownBaseUrl: 'bundled:the-path/content.json' })
    );
  });

  it('reuses matching existing package context without a new package argument', async () => {
    const panel = new CombinedLearningJourneyPanel();
    const manifest = { id: 'the-path', type: 'path', repository: 'interactive-tutorials' };
    panel.setState({
      tabs: [
        {
          ...makeTab('journey-tab'),
          packageInfo: { packageManifest: manifest },
          content: {
            ...preparedContent,
            metadata: {
              title: 'Previous member',
              journeyManifest: manifest,
              trackMemberBaseUrl: 'bundled:the-path/content.json',
            },
          },
        },
      ],
    });
    await panel.loadTab('journey-tab', 'bundled:member/content.json');
    expect(loadDocsTabContentResult).toHaveBeenCalledWith(
      'bundled:member/content.json',
      expect.objectContaining({ knownBaseUrl: 'bundled:the-path/content.json' })
    );
  });
});

describe('CombinedLearningJourneyPanel.openDocsPage — prepared (one-fetch) launch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('commits prepared content with no second fetch on the journey loader path', async () => {
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(false);
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [], activeTabId: 'recommendations' });

    const tabId = await panel.openDocsPage('bundled:prepared', 'Prepared', {
      source: 'home_page',
      preparedContent,
    });
    await flush();

    expect(mockFetchContent).not.toHaveBeenCalled();
    expect(loadDocsTabContentResult as jest.Mock).not.toHaveBeenCalled();

    const tab = (panel as any).state.tabs.find((t: any) => t.id === tabId);
    expect(tab.content).toEqual({
      ...preparedContent,
      loadContext: expect.objectContaining({ loadId: expect.any(String), source: 'bundled' }),
    });
    expect(tab.isLoading).toBe(false);
    expect(tab.error).toBeNull();
  });

  it('commits prepared content with no second fetch on the docs/package loader path', async () => {
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(true);
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [], activeTabId: 'recommendations' });

    const tabId = await panel.openDocsPage('bundled:prepared', 'Prepared', {
      source: 'home_page',
      preparedContent,
    });
    await flush();

    expect(mockFetchContent).not.toHaveBeenCalled();
    expect(loadDocsTabContentResult as jest.Mock).not.toHaveBeenCalled();

    const tab = (panel as any).state.tabs.find((t: any) => t.id === tabId);
    expect(tab.content).toEqual({
      ...preparedContent,
      loadContext: expect.objectContaining({ loadId: expect.any(String), source: 'bundled' }),
    });
    expect(tab.isLoading).toBe(false);
    expect(tab.error).toBeNull();
  });

  it('opens a path cover on the assigned track when packageInfo carries a trackId', async () => {
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(true);
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [], activeTabId: 'recommendations' });

    const tabId = await panel.openDocsPage('bundled:prepared', 'Prepared', {
      source: 'home_page',
      preparedContent,
      packageInfo: { packageId: 'path-1', packageManifest: { type: 'path', id: 'path-1' }, trackId: 'ops' },
    });
    await flush();

    const tab = (panel as any).state.tabs.find((t: any) => t.id === tabId);
    expect(tab).toMatchObject({ activeTrackId: 'ops', activeTrackPathId: 'path-1' });
  });

  it("keeps a track member opened without its cover on that track's sequence", async () => {
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(true);
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [], activeTabId: 'recommendations' });
    const trackMilestones = [
      { id: 'setup', number: 1, title: 'Setup', url: 'backend-guide:setup', isActive: false },
      { id: 'ops-1', number: 2, title: 'Ops 1', url: 'backend-guide:ops-1', isActive: false },
    ];

    const tabId = await panel.openDocsPage('backend-guide:ops-1', 'Path', {
      preparedContent,
      packageInfo: { packageId: 'path-1', packageManifest: { type: 'path' }, trackId: 'ops', trackMilestones },
    });
    await flush();

    const tab = (panel as any).state.tabs.find((t: any) => t.id === tabId);
    expect(tab).toMatchObject({
      activeTrackId: 'ops',
      activeTrackPathId: 'path-1',
      activeTrackMilestones: trackMilestones,
    });
  });
});

describe('CombinedLearningJourneyPanel.loadTab — learning-journey completion seam', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('records journey completion as never attempt-eligible', async () => {
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(false);
    (getJourneyProgress as jest.Mock).mockReturnValue(100);
    mockFetchContent.mockResolvedValue({
      content: {
        content: '<p>cover</p>',
        metadata: { title: 'Journey', learningJourney: { baseUrl: 'bundled:journey' } },
        type: 'learning-journey',
        url: 'bundled:journey',
        lastFetched: '2026-07-28T00:00:00.000Z',
      },
    });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [{ ...makeTab('journey-tab'), type: 'learning-journey' as const, title: 'Journey' }],
      activeTabId: 'journey-tab',
    });

    await panel.loadTab('journey-tab', 'bundled:journey');

    expect(setJourneyCompletionPercentage).toHaveBeenCalledWith(
      'bundled:journey',
      100,
      expect.objectContaining({ guideTitle: 'Journey' }),
      { attemptEligible: false }
    );
  });

  it.each([
    ['whole', false, 1],
    ['partial', true, 0],
  ])('back-fills the journey record from a %s Learn tree only when it is whole', async (_name, partial, calls) => {
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(false);
    (getJourneyProgress as jest.Mock).mockReturnValue(100);
    const baseUrl = 'https://grafana.com/docs/learning-hub/intro-to-data-sources';
    const milestones = [
      { title: 'One', url: `${baseUrl}/00-overview/01-what-is/`, number: 1, isActive: false },
      { title: 'Two', url: `${baseUrl}/00-overview/02-why/`, number: 2, isActive: false },
    ];
    mockFetchContent.mockResolvedValue({
      content: {
        content: '<p>cover</p>',
        metadata: {
          title: 'Intro to data sources',
          learningJourney: {
            baseUrl,
            currentMilestone: 0,
            totalMilestones: 2,
            milestones,
            ...(partial && { hasUnavailableMilestones: true }),
          },
        },
        type: 'learning-journey',
        url: baseUrl,
        lastFetched: '2026-07-28T00:00:00.000Z',
      },
    });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [{ ...makeTab('journey-tab'), type: 'learning-journey' as const, title: 'Journey', baseUrl }],
      activeTabId: 'journey-tab',
    });

    await panel.loadTab('journey-tab', baseUrl);

    expect(backfillLearnJourneyRecord).toHaveBeenCalledTimes(calls);
    if (calls) {
      expect(backfillLearnJourneyRecord).toHaveBeenCalledWith({
        journeyBaseUrl: baseUrl,
        stepUrls: milestones.map(({ url }) => url),
        source: 'objectives',
      });
    }
  });

  it('leaves the stored journey percentage untouched when a Learn section failed to resolve', async () => {
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(false);
    (getJourneyProgress as jest.Mock).mockReturnValue(100);
    const baseUrl = 'https://grafana.com/docs/learning-hub/intro-to-data-sources/';
    mockFetchContent.mockResolvedValue({
      content: {
        content: '<p>cover</p>',
        metadata: {
          title: 'Intro to data sources',
          learningJourney: {
            baseUrl,
            currentMilestone: 0,
            totalMilestones: 1,
            milestones: [{ title: 'Overview', url: `${baseUrl}00-overview/what-is/`, number: 1, isActive: false }],
            hasUnavailableMilestones: true,
          },
        },
        type: 'learning-journey',
        url: baseUrl,
        lastFetched: '2026-07-28T00:00:00.000Z',
      },
    });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [{ ...makeTab('journey-tab'), type: 'learning-journey' as const, title: 'Journey', baseUrl }],
      activeTabId: 'journey-tab',
    });

    await panel.loadTab('journey-tab', baseUrl);

    expect(panel.getActiveTab()).toMatchObject({ isLoading: false, error: null });
    expect(setJourneyCompletionPercentage).not.toHaveBeenCalled();
  });
});

describe('trailing-slash journey deep link', () => {
  it('replaces the URL placeholder with the fetched title', async () => {
    jest.clearAllMocks();
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(false);
    const url = 'https://interactive-learning.grafana.net/packages/alerting-intro-lj/';
    mockFetchContent.mockResolvedValueOnce({
      content: { ...preparedContent, url, metadata: { title: 'Getting started with alerting' } },
    });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [{ ...makeTab('journey-tab'), type: 'learning-journey', title: 'Alerting Intro Lj', baseUrl: url }],
      activeTabId: 'journey-tab',
    });

    await panel.loadTab('journey-tab', url);

    expect(panel.getActiveTab()).toMatchObject({ title: 'Getting started with alerting', currentUrl: url });
    expect(mockFetchContent).toHaveBeenCalledWith(url, expect.anything());
  });

  it.each([
    { title: '   ', requestedUrl: 'https://interactive-learning.grafana.net/packages/alerting-intro-lj/' },
    {
      title: 'Create your first alert rule',
      requestedUrl: 'https://interactive-learning.grafana.net/packages/first-rule/content.json',
    },
  ])('keeps the journey title for a blank title or milestone load ($title)', async ({ title, requestedUrl }) => {
    jest.clearAllMocks();
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(false);
    const baseUrl = 'https://interactive-learning.grafana.net/packages/alerting-intro-lj/';
    mockFetchContent.mockResolvedValueOnce({
      content: { ...preparedContent, url: requestedUrl, metadata: { title } },
    });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({
      tabs: [{ ...makeTab('journey-tab'), type: 'learning-journey', title: 'Alerting Intro Lj', baseUrl }],
      activeTabId: 'journey-tab',
    });

    await panel.loadTab('journey-tab', requestedUrl);

    expect(panel.getActiveTab()).toMatchObject({ title: 'Alerting Intro Lj', currentUrl: requestedUrl });
  });
});

describe('reader return loader routing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (shouldUseDocsLoader as jest.Mock).mockImplementation(
      jest.requireActual('./utils/tab-validation').shouldUseDocsLoader
    );
    jest.requireMock('../../types/package.types').getPackageRenderType.mockReturnValue('learning-journey');
  });

  it.each(['backend-guide:path', 'https://interactive-learning.grafana.net/packages/path/content.json'])(
    'enriches an existing path tab before restoring its track milestone (%s)',
    async (doc) => {
      const retrieval = jest.requireMock('../../docs-retrieval');
      retrieval.isPackageContentUrl.mockReturnValue(true);
      const manifest = { id: 'path', type: 'path' };
      const packageInfo = { packageManifest: manifest, repository: 'app-platform' };
      retrieval.fetchPackageInfoFromUrl.mockResolvedValue(packageInfo);
      const milestone = { id: 'three', url: 'backend-guide:three', number: 1, title: 'Third', isActive: false };
      const cover = {
        ...preparedContent,
        url: doc,
        type: 'learning-journey',
        metadata: {
          title: 'Path',
          packageManifest: manifest,
          learningJourney: {
            baseUrl: doc,
            currentMilestone: 0,
            milestones: [],
            totalMilestones: 0,
            tracks: [{ trackId: 'builder', label: 'Builder', milestones: [milestone] }],
          },
        },
      };
      (loadDocsTabContentResult as jest.Mock).mockResolvedValueOnce({ content: cover }).mockResolvedValueOnce({
        content: {
          ...cover,
          url: milestone.url,
          metadata: {
            ...cover.metadata,
            learningJourney: {
              ...cover.metadata.learningJourney,
              currentMilestone: 1,
              milestones: [milestone],
            },
          },
        },
      });
      const panel = new CombinedLearningJourneyPanel();
      jest.spyOn(panel, 'restoreTabsAsync').mockResolvedValue();
      panel.setState({ tabs: [{ ...makeTab('path-tab'), baseUrl: doc, type: 'learning-journey' }] });
      await panel.restoreReaderPosition({ doc, milestoneUrl: milestone.url, trackId: 'builder' });
      expect(retrieval.fetchPackageInfoFromUrl).toHaveBeenCalledWith(doc, expect.any(Object));
      expect(loadDocsTabContentResult).toHaveBeenLastCalledWith(
        milestone.url,
        expect.objectContaining({
          packageInfo: expect.objectContaining({
            repository: packageInfo.repository,
            packageManifest: expect.objectContaining(manifest),
          }),
          explicitGuideId: 'three',
        })
      );
      expect(panel.getActiveTab()).toEqual(
        expect.objectContaining({
          id: 'path-tab',
          currentUrl: milestone.url,
          type: 'learning-journey',
          activeTrackId: 'builder',
        })
      );
      expect(mockFetchContent).not.toHaveBeenCalled();
    }
  );

  it('uses the fetched course title when opening a shared lesson in a new tab', async () => {
    const doc = 'backend-guide:path';
    const milestone = { id: 'one', url: 'backend-guide:one', number: 1, title: 'First', isActive: false };
    const retrieval = jest.requireMock('../../docs-retrieval');
    retrieval.isPackageContentUrl.mockReturnValue(true);
    const manifest = { id: 'path', type: 'path' };
    retrieval.fetchPackageInfoFromUrl.mockResolvedValue({ packageManifest: manifest, repository: 'app-platform' });
    const cover = {
      ...preparedContent,
      url: doc,
      type: 'learning-journey',
      metadata: {
        title: 'Grafana foundations',
        packageManifest: manifest,
        learningJourney: { baseUrl: doc, currentMilestone: 0, milestones: [milestone], totalMilestones: 1 },
      },
    };
    (loadDocsTabContentResult as jest.Mock).mockResolvedValueOnce({ content: cover }).mockResolvedValueOnce({
      content: {
        ...cover,
        url: milestone.url,
        metadata: {
          ...cover.metadata,
          title: milestone.title,
          learningJourney: { ...cover.metadata.learningJourney, currentMilestone: 1 },
        },
      },
    });
    const panel = new CombinedLearningJourneyPanel();
    jest.spyOn(panel, 'restoreTabsAsync').mockResolvedValue();
    panel.setState({ tabs: [] });

    await panel.restoreReaderPosition({ doc, milestoneUrl: milestone.url }, { title: 'path' });

    expect(panel.getActiveTab()).toMatchObject({ title: 'Grafana foundations', currentUrl: milestone.url });
  });

  it('creates missing docs journey tabs with journey chrome and restores their milestone', async () => {
    const doc = 'https://grafana.com/docs/learning-paths/example/';
    jest.requireMock('../../docs-retrieval').isPackageContentUrl.mockReturnValue(false);
    const milestone = { id: 'one', url: `${doc}one/`, number: 1, title: 'First', isActive: false };
    const content = {
      ...preparedContent,
      type: 'learning-journey',
      url: doc,
      metadata: {
        title: 'Path',
        learningJourney: { baseUrl: doc, currentMilestone: 0, milestones: [milestone], totalMilestones: 1 },
      },
    };
    mockFetchContent
      .mockResolvedValueOnce({ content })
      .mockResolvedValueOnce({ content: { ...content, url: milestone.url } });
    const panel = new CombinedLearningJourneyPanel();
    jest.spyOn(panel, 'restoreTabsAsync').mockResolvedValue();
    panel.setState({ tabs: [] });
    await panel.restoreReaderPosition({ doc, milestoneUrl: milestone.url });
    expect(panel.getActiveTab()).toEqual(
      expect.objectContaining({ type: 'learning-journey', currentUrl: milestone.url })
    );
    expect(loadDocsTabContentResult).not.toHaveBeenCalled();
  });
});

describe('CombinedLearningJourneyPanel.loadTab — internal reload retitles a backend guide', () => {
  const url = 'backend-guide:my-guide';
  const guideTab = { ...makeTab('guide-tab'), title: 'Old title', baseUrl: url, currentUrl: url };
  const fetched = { ...preparedContent, url, metadata: { title: 'New title' } };

  beforeEach(() => {
    jest.clearAllMocks();
    (shouldUseDocsLoader as jest.Mock).mockReturnValue(true);
  });

  it('updates the title and the persisted tab projection', async () => {
    (loadDocsTabContentResult as jest.Mock).mockResolvedValue({ content: fetched });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [guideTab as any], activeTabId: 'guide-tab' });

    await panel.loadTab('guide-tab', url, { source: 'internal_reload', rejectOnError: true });

    expect((panel as any).state.tabs[0].title).toBe('New title');
    const saved = (tabStorage.setTabs as jest.Mock).mock.calls.at(-1)?.[0];
    expect(saved[0].title).toBe('New title');
  });

  it('keeps the old title when the reload fails', async () => {
    (loadDocsTabContentResult as jest.Mock).mockResolvedValue({ content: null, error: 'x', errorType: 'other' });
    const panel = new CombinedLearningJourneyPanel();
    panel.setState({ tabs: [guideTab as any], activeTabId: 'guide-tab' });

    await panel.loadTab('guide-tab', url, { source: 'internal_reload', rejectOnError: true }).catch(() => {});

    expect((panel as any).state.tabs[0].title).toBe('Old title');
  });
});
