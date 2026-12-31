/** Every launch from the sidebar picks its surface from the guide's content (#2332). */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { config, locationService } from '@grafana/runtime';

import { testIds } from '../../constants/testIds';
import { guideLaunchStore } from '../../global-state/guide-launch';
import { linkInterceptionState } from '../../global-state/link-interception';
import { trackLiveSession } from '../../global-state/live-session';
import { panelModeManager } from '../../global-state/panel-mode';
import { sidebarState } from '../../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { ContextPanel } from './context-panel';
import { DocsPanelContentArea, type DocsPanelContentAreaProps } from './components/DocsPanelContentArea';
import { CombinedLearningJourneyPanel } from './docs-panel';
import { prepareGuideLaunch, type PreparedGuideLaunch } from './utils/prepare-guide-launch';

const PACKAGE_URL = 'https://interactive-learning.grafana.net/packages/top/content.json';
const DOCS_URL = 'https://grafana.com/docs/grafana/latest/explore/';

let mockRecommendation: Record<string, unknown>;

jest.mock('@grafana/scenes', () => ({
  SceneObjectBase: class {
    state: Record<string, unknown>;
    constructor(state: Record<string, unknown>) {
      this.state = { ...state };
    }
    setState(partial: Record<string, unknown>) {
      this.state = { ...this.state, ...partial };
    }
  },
  ControlsLabel: ({ label, htmlFor }: { label: string; htmlFor?: string }) => <label htmlFor={htmlFor}>{label}</label>,
}));
jest.mock('../../utils/openfeature', () => ({
  getFeatureFlagValue: (_flag: string, fallback: unknown) => fallback,
  useBooleanFlag: (_flag: string, fallback: boolean) => fallback,
}));
jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));
jest.mock('../../context-engine', () => ({
  ...jest.requireActual('../../context-engine'),
  useContextPanel: (openers: { onOpenLearningJourney: unknown; onOpenDocsPage: unknown }) => ({
    contextData: {
      recommendations: [],
      featuredRecommendations: [mockRecommendation],
      recommendationsError: null,
      isLoading: false,
    },
    isLoadingRecommendations: false,
    hasFetchedRecommendations: true,
    openLearningJourney: openers.onOpenLearningJourney,
    openDocsPage: openers.onOpenDocsPage,
    toggleSummaryExpansion: jest.fn(),
  }),
}));
jest.mock('../../learning-paths', () => ({
  ...jest.requireActual('../../learning-paths'),
  useCatalogProgress: () => new Map(),
  useLearningPaths: () => ({
    paths: [],
    getPathProgress: () => 0,
    getPathProgressRollup: () => ({ percent: 0, complete: false }),
    getPathGuides: () => [],
    isPathCompleted: () => false,
    progress: { completedGuides: [] },
    isLoading: false,
  }),
  useMyAssignments: () => ({
    notDone: [],
    assignmentByTargetId: new Map(),
    onlinePaths: [],
    getPathGuides: () => [],
    hasLoaded: true,
  }),
  usePackageCatalog: () => ({
    scope: 'test',
    items: [
      {
        key: 'bundled:dashboard',
        id: 'dashboard',
        title: 'Build a dashboard',
        format: 'guide',
        source: 'grafana',
        url: 'bundled:dashboard',
      },
    ],
    loading: false,
    publicUnavailable: false,
    privateUnavailable: false,
    retry: jest.fn(),
  }),
}));
jest.mock('../../hooks', () => ({
  ...jest.requireActual('../../hooks'),
  usePathfinderPluginConfig: () => ({ isResolved: true, config: { acceptedTermsAndConditions: true } }),
}));
jest.mock('../../utils/usePublishedGuides', () => ({
  usePublishedGuides: () => ({ guides: [], paths: [], orphanGuides: [], isLoading: false, hasLoaded: true }),
}));
jest.mock('../InteractiveLearningBanner', () => ({ InteractiveLearningBanner: () => null }));
jest.mock('../EnableRecommenderBanner', () => ({ EnableRecommenderBanner: () => null }));
jest.mock('../HelpFooter', () => ({ HelpFooter: () => null }));
jest.mock('./utils/prepare-guide-launch', () => ({ prepareGuideLaunch: jest.fn() }));

const styles = new Proxy({}, { get: (_target, prop) => String(prop) }) as DocsPanelContentAreaProps['styles'];

function renderBrowseTab(panel: CombinedLearningJourneyPanel) {
  render(
    <DocsPanelContentArea
      styles={styles}
      journeyStyles=""
      docsStyles=""
      interactiveStyles=""
      prismStyles=""
      model={panel}
      contextPanel={panel.state.contextPanel}
      isFullScreenActive={false}
      isRecommendationsTab={false}
      isEditorUser={false}
      isDevMode={false}
      isWysiwygPreview={false}
      activeTab={{ id: 'browse', type: 'browse', title: 'Browse', baseUrl: '', currentUrl: '' } as any}
      stableContent={undefined}
      hasInteractiveProgress={false}
      progressKey={null}
      alignmentPendingValue={{ isPending: false, startingLocation: null }}
      contentRef={React.createRef<HTMLDivElement>()}
      handleResetGuide={jest.fn()}
      reloadActiveTab={jest.fn()}
      restoreScrollPosition={jest.fn()}
    />
  );
}

async function clickRecommendation(panel: CombinedLearningJourneyPanel, recommendation: Record<string, unknown>) {
  mockRecommendation = { title: 'Top guide', summary: '', matchAccuracy: 1, ...recommendation };
  render(<ContextPanel.Component model={panel.state.contextPanel as never} />);
  await act(async () => {
    fireEvent.click(screen.getByTestId(testIds.sidebarHub.featuredAction));
  });
}

const entryPoints: Array<[string, string, (panel: CombinedLearningJourneyPanel) => Promise<void>]> = [
  [
    'the sidebar guide browser',
    'bundled:dashboard',
    async (panel) => {
      renderBrowseTab(panel);
      fireEvent.click(await screen.findByRole('button', { name: 'All content' }));
      fireEvent.click(await screen.findByRole('button', { name: /Start guide/ }));
    },
  ],
  [
    'a package recommendation',
    PACKAGE_URL,
    (panel) =>
      clickRecommendation(panel, { type: 'package', contentUrl: PACKAGE_URL, manifest: { id: 'top', type: 'guide' } }),
  ],
  ['a docs page recommendation', DOCS_URL, (panel) => clickRecommendation(panel, { type: 'docs-page', url: DOCS_URL })],
];

const originalObserver = global.IntersectionObserver;
beforeAll(() => {
  global.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ measureText: () => ({ width: 100 }) } as unknown as CanvasRenderingContext2D);
});
afterAll(() => {
  global.IntersectionObserver = originalObserver;
  jest.restoreAllMocks();
});

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  config.bootData = {
    user: { id: 1, orgRole: 'Viewer' },
    settings: { buildInfo: { versionString: 'Grafana v13.3.1' } },
  } as unknown as typeof config.bootData;
  jest.spyOn(panelModeManager, 'getMode').mockReturnValue('sidebar');
  jest.spyOn(panelModeManager, 'setModeTransient').mockImplementation(() => {});
  jest.spyOn(panelModeManager, 'setPendingGuide').mockImplementation(() => {});
  jest.spyOn(panelModeManager, 'capturePriorPath').mockImplementation(() => {});
  jest.spyOn(sidebarState, 'openSidebar').mockImplementation(() => {});
  jest.spyOn(guideLaunchStore, 'stage').mockReturnValue('launch-key');
  jest.spyOn(linkInterceptionState, 'addToQueue').mockImplementation(() => {});
  jest.spyOn(locationService, 'push').mockImplementation(() => {});
});

function mockPreparedLaunch(requiresGrafanaUi: boolean): void {
  jest.mocked(prepareGuideLaunch).mockImplementation(async (launchUrl, { title, source }) => ({
    ok: true,
    launch: {
      url: launchUrl,
      title,
      source,
      requiresGrafanaUi,
      type: 'docs',
      preparedContent: {} as PreparedGuideLaunch['preparedContent'],
    },
  }));
}

describe.each(entryPoints)('a launch from %s', (_name, url, launch) => {
  it.each([
    [true, 'sidebar'],
    [false, 'fullscreen'],
  ] as const)('follows the content (requires Grafana: %s)', async (requiresGrafanaUi, surface) => {
    mockPreparedLaunch(requiresGrafanaUi);

    await launch(new CombinedLearningJourneyPanel({}, { persistTabs: false }));

    await waitFor(() => expect(panelModeManager.setModeTransient).toHaveBeenCalledWith(surface));
    expect(prepareGuideLaunch).toHaveBeenCalledTimes(1);
    expect(prepareGuideLaunch).toHaveBeenCalledWith(url, expect.anything());
    expect(reportAppInteraction).toHaveBeenCalledWith(
      UserInteraction.GuideLaunchSurfaceChosen,
      expect.objectContaining({ surface, requires_grafana_ui: requiresGrafanaUi })
    );
    expect(locationService.push).toHaveBeenCalledTimes(requiresGrafanaUi ? 0 : 1);
  });

  it('keeps a reading-only guide in the sidebar during a live session', async () => {
    mockPreparedLaunch(false);
    const endTracking = trackLiveSession(() => true);
    try {
      await launch(new CombinedLearningJourneyPanel({}, { persistTabs: false }));

      await waitFor(() => expect(panelModeManager.setModeTransient).toHaveBeenCalledWith('sidebar'));
      expect(panelModeManager.setModeTransient).not.toHaveBeenCalledWith('fullscreen');
      expect(locationService.push).not.toHaveBeenCalled();
    } finally {
      endTracking();
    }
  });
});
