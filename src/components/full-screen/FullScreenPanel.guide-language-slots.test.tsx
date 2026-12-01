import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { PLUGIN_BASE_URL, ROUTES } from '../../constants';
import { EXTENSION_SIDEBAR_DOCKED_KEY } from '../../lib/storage/extension-sidebar';
import pluginJson from '../../plugin.json';

const mockPublish = jest.fn();
const mockSetPageState = jest.fn();

jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: {} } },
  usePluginUserStorage: jest.fn(),
  getAppEvents: () => ({ publish: mockPublish }),
  locationService: {
    push: jest.fn(),
    getLocation: () => window.location,
    getHistory: () => ({ listen: () => () => undefined }),
  },
}));

jest.mock('@grafana/scenes', () => ({
  SceneObjectBase: class {},
  SceneAppPage: class {
    constructor(readonly state: { url: string }) {}
  },
  sceneGraph: { getAncestor: () => ({ setState: mockSetPageState }) },
}));

jest.mock('@grafana/ui', () => ({
  useStyles2: () => ({}),
  useTheme2: () => ({}),
  IconButton: () => null,
}));

const mockTab = {
  id: 'tab-1',
  title: 'My guide',
  type: 'docs',
  baseUrl: 'https://example.com/remote-guide',
  currentUrl: 'https://example.com/remote-guide/content.json',
  content: {
    url: 'https://example.com/remote-guide/content.json',
    type: 'docs',
    content: '',
    metadata: { title: 'Remote guide', trackMemberBaseUrl: undefined as string | undefined },
    lastFetched: '',
  },
};

jest.mock('../docs-panel/docs-panel', () => ({
  CombinedLearningJourneyPanel: class {
    state = { tabs: [mockTab], activeTabId: mockTab.id };
    useState() {
      return this.state;
    }
    getActiveTab() {
      return mockTab;
    }
    canNavigateNext() {
      return false;
    }
  },
}));

jest.mock('../../constants', () => ({
  ...jest.requireActual('../../constants'),
  getConfigWithDefaults: () => ({}),
}));

jest.mock('../docs-panel/hooks', () => ({
  useContentReset: () => jest.fn(),
  useAutoOpenListener: jest.fn(),
  useAssistantPathfinderListener: jest.fn(),
}));
jest.mock('../docs-panel/keyboard-shortcuts.hook', () => ({ useKeyboardShortcuts: jest.fn() }));
jest.mock('../docs-panel/pendingGuideRouter', () => ({
  consumePendingGuideOnMount: jest.fn(),
  initializePanelTabsOnMount: () => Promise.resolve(true),
}));
jest.mock('../docs-panel/components', () => ({
  AlignmentPrompt: () => null,
  GuideVersionNotice: () => null,
  LearningJourneyMilestoneToolbar: () => null,
}));
jest.mock('../docs-panel/link-handler.hook', () => ({ useLinkClickHandler: jest.fn() }));
jest.mock('../../hooks', () => ({
  useGuideProgressState: () => ({ hasInteractiveProgress: false, progressKey: null }),
  useAutoLaunchTutorial: jest.fn(),
  useStepProgressFromEvents: () => undefined,
  usePublishSurfaceContentKey: jest.fn(),
}));
jest.mock('../../utils/experiments/interactive-learning-banner', () => ({
  enrollInteractiveLearningBannerExperiment: jest.fn(),
}));
jest.mock('../../global-state/panel-mode', () => ({
  panelModeManager: { getMode: () => 'fullscreen', getPriorPath: () => null, setModeTransient: jest.fn() },
}));
jest.mock('../../global-state/sidebar', () => ({ sidebarState: { setIsSidebarMounted: jest.fn() } }));
jest.mock('../../lib/analytics', () => ({ reportAppInteraction: jest.fn(), UserInteraction: {} }));
jest.mock('../../lib/telemetry/surface', () => ({ reportPathfinderSurface: jest.fn() }));

jest.mock('../../docs-retrieval', () => ({
  resolveActiveMilestoneSequence: () => undefined,
  isJourneyCoverPage: () => false,
}));
jest.mock('../content-renderer/content-renderer', () => ({ ContentRenderer: () => null }));
jest.mock('../InteractiveLearningBanner', () => ({ InteractiveLearningBanner: () => null }));
jest.mock('../guide-progress', () => ({ GuideProgressBar: () => null }));

jest.mock('../guide-language', () => ({
  GuideLanguageSlot: ({ guideUrl }: { guideUrl?: string }) => (
    <div data-testid="guide-language-slot" data-guide-url={guideUrl} />
  ),
  TranslationNoticeSlot: ({ guideUrl }: { guideUrl?: string }) => (
    <div data-testid="translation-notice-slot" data-guide-url={guideUrl} />
  ),
}));

import { FullScreenPanel } from './FullScreenPanel';

const Renderer = FullScreenPanel.Component as unknown as React.ComponentType<{ model: unknown }>;

describe('FullScreenPanel guide language slots', () => {
  it('mounts both slots for the active guide', async () => {
    render(<Renderer model={{}} />);
    await act(async () => {});

    expect(screen.getByTestId('guide-language-slot')).toHaveAttribute('data-guide-url', mockTab.baseUrl);
    expect(screen.getByTestId('translation-notice-slot')).toHaveAttribute('data-guide-url', mockTab.baseUrl);
  });
});

describe('FullScreenPanel course breadcrumb', () => {
  it('links to the course overview without copying lesson URL state', async () => {
    const originalUrl = window.location.href;
    const courseUrl = 'https://example.com/course';
    const overviewUrl = `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}?doc=${encodeURIComponent(courseUrl)}&type=learning-journey`;
    mockTab.content.metadata.trackMemberBaseUrl = courseUrl;
    window.history.replaceState(null, '', `${overviewUrl}&source=lesson#lesson-section`);

    try {
      render(<Renderer model={{}} />);
      await act(async () => {});

      const [pageState] = mockSetPageState.mock.lastCall!;
      expect(pageState.getParentPage().state.url).toBe(overviewUrl);
    } finally {
      mockTab.content.metadata.trackMemberBaseUrl = undefined;
      window.history.replaceState(null, '', originalUrl);
    }
  });
});

describe('FullScreenPanel docked sidebar on mount', () => {
  beforeEach(() => mockPublish.mockClear());
  afterEach(() => localStorage.removeItem(EXTENSION_SIDEBAR_DOCKED_KEY));

  it.each([
    { id: 'grafana-assistant-app', close: false },
    { id: pluginJson.id, close: true },
  ])('closes the dock owned by $id: $close', async ({ id, close }) => {
    localStorage.setItem(EXTENSION_SIDEBAR_DOCKED_KEY, JSON.stringify({ pluginId: id }));
    render(<Renderer model={{}} />);
    await act(async () => {});

    expect(mockPublish.mock.calls.some(([event]) => event.type === 'close-extension-sidebar')).toBe(close);
  });
});
