import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { PLUGIN_BASE_URL, ROUTES } from '../../constants';
import { EXTENSION_SIDEBAR_DOCKED_KEY } from '../../lib/storage/extension-sidebar';
import pluginJson from '../../plugin.json';
import { testIds } from '../../constants/testIds';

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
  useTheme2: () => ({ typography: { body: {}, bodySmall: {} } }),
  IconButton: ({ 'data-testid': testId }: { 'data-testid'?: string }) => <span data-testid={testId} />,
  Text: ({
    element: Element = 'p',
    variant,
    children,
  }: {
    element?: 'p' | 'h1';
    variant?: string;
    children: React.ReactNode;
  }) => <Element data-variant={variant}>{children}</Element>,
}));

const mockOpenDocsPage = jest.fn();
const mockOpenLearningJourney = jest.fn();
const mockSetActiveTab = jest.fn();
let mockActiveTabId: string | undefined;
jest.mock('../../lib/authoring-guide-analytics', () => ({ reportAuthoringGuideOpened: jest.fn() }));
jest.mock('../../utils/find-doc-page', () => ({ findDocPage: jest.fn() }));

let mockTab = {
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
    state = { tabs: [mockTab], activeTabId: mockActiveTabId ?? mockTab.id };
    setActiveTab = mockSetActiveTab;
    openDocsPage = mockOpenDocsPage;
    openLearningJourney = mockOpenLearningJourney;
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
  resolveActiveMilestoneSequence: jest.requireActual('../../docs-retrieval/active-milestone-sequence')
    .resolveActiveMilestoneSequence,
  resolveActiveMilestoneToolbarContext: jest.requireActual('../../docs-retrieval/active-milestone-sequence')
    .resolveActiveMilestoneToolbarContext,
  isJourneyCoverPage: () => false,
}));
jest.mock('../content-renderer/content-renderer', () => {
  const { usePanelSurface } = jest.requireActual('../../global-state/panel-surface-context');
  return {
    ContentRenderer: ({ showGeneratedTitle }: { showGeneratedTitle?: boolean }) => (
      <div
        data-testid="guide-content"
        data-show-generated-title={showGeneratedTitle}
        data-panel-surface={usePanelSurface()}
      />
    ),
  };
});
jest.mock('../reader-assistant/ReaderAssistant', () => ({ ReaderAssistant: () => <button>Ask Assistant</button> }));
jest.mock('../InteractiveLearningBanner', () => ({ InteractiveLearningBanner: () => null }));
jest.mock('../guide-progress', () => ({
  GuideProgressBar: ({ inToolbar }: { inToolbar?: boolean }) => <div role="progressbar" data-in-toolbar={inToolbar} />,
}));

jest.mock('../guide-language', () => ({
  GuideLanguageSlot: ({ guideUrl }: { guideUrl?: string }) => (
    <div data-testid="guide-language-slot" data-guide-url={guideUrl} />
  ),
  TranslationNoticeSlot: ({
    guideUrl,
    translation,
  }: {
    guideUrl?: string;
    translation?: { language: string; staleBlockIds: string[] };
  }) => (
    <div
      data-testid="translation-notice-slot"
      data-guide-url={guideUrl}
      data-translation-language={translation?.language}
      data-stale-count={translation?.staleBlockIds.length}
    />
  ),
}));

import { FullScreenPanel } from './FullScreenPanel';
import { findDocPage } from '../../utils/find-doc-page';
import { reportAuthoringGuideOpened } from '../../lib/authoring-guide-analytics';

it('reports a full-screen direct lesson launch once even in StrictMode', async () => {
  jest.clearAllMocks();
  const previousUrl = window.location.href;
  const url = 'bundled:create-your-first-guide/content.json';
  jest.mocked(findDocPage).mockReturnValue({ url, title: 'Lesson', type: 'interactive' });
  window.history.replaceState(null, '', `/?doc=${encodeURIComponent(url)}`);
  try {
    const Renderer = FullScreenPanel.Component as unknown as React.ComponentType<{ model: unknown }>;
    render(
      <React.StrictMode>
        <Renderer model={{}} />
      </React.StrictMode>
    );
    await act(async () => {});
    expect(mockOpenDocsPage).toHaveBeenCalledTimes(1);
    expect(reportAuthoringGuideOpened).toHaveBeenCalledTimes(1);
    expect(reportAuthoringGuideOpened).toHaveBeenCalledWith(url, 'direct_link');
  } finally {
    window.history.replaceState(null, '', previousUrl);
  }
});

const Renderer = FullScreenPanel.Component as unknown as React.ComponentType<{ model: unknown }>;

describe('FullScreenPanel refresh', () => {
  const previousUrl = window.location.href;

  beforeEach(() => {
    jest.clearAllMocks();
    const url = mockTab.baseUrl;
    jest.mocked(findDocPage).mockReturnValue({ url, title: 'My guide', type: 'docs-page' });
    window.history.replaceState(null, '', `/?doc=${encodeURIComponent(url)}`);
  });
  afterEach(() => {
    mockActiveTabId = undefined;
    window.history.replaceState(null, '', previousUrl);
  });

  it('keeps the restored tab of the guide in the URL instead of opening a second one', async () => {
    render(<Renderer model={{}} />);
    await act(async () => {});

    expect(mockOpenDocsPage).not.toHaveBeenCalled();
    expect(mockSetActiveTab).not.toHaveBeenCalled();
  });

  it('switches to the restored tab when another tab was active', async () => {
    mockActiveTabId = 'recommendations';
    render(<Renderer model={{}} />);
    await act(async () => {});

    expect(mockOpenDocsPage).not.toHaveBeenCalled();
    expect(mockSetActiveTab).toHaveBeenCalledWith(mockTab.id);
  });
});

describe('FullScreenPanel pop out on a small viewport', () => {
  const { innerWidth } = window;
  afterEach(() => {
    window.innerWidth = innerWidth;
    localStorage.removeItem(EXTENSION_SIDEBAR_DOCKED_KEY);
  });

  it.each([
    ['hides it', null, 0],
    ['keeps it when another plugin owns the sidebar', 'grafana-assistant-app', 1],
  ])('%s', async (_name, owner, count) => {
    window.innerWidth = 479;
    if (owner) {
      localStorage.setItem(EXTENSION_SIDEBAR_DOCKED_KEY, JSON.stringify({ pluginId: owner }));
    }
    render(<Renderer model={{}} />);
    await act(async () => {});

    expect(screen.queryAllByTestId(testIds.fullScreenMode.goFloatingButton)).toHaveLength(count);
  });
});

describe('FullScreenPanel guide language slots', () => {
  it('mounts both slots for the active guide', async () => {
    render(<Renderer model={{}} />);
    await act(async () => {});

    expect(screen.getByTestId('guide-language-slot')).toHaveAttribute('data-guide-url', mockTab.baseUrl);
    expect(screen.getByTestId('translation-notice-slot')).toHaveAttribute('data-guide-url', mockTab.baseUrl);
    expect(screen.getByRole('heading', { level: 1, name: 'Remote guide' })).toHaveAttribute('data-variant', 'body');
    expect(screen.queryByText(mockTab.title)).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('data-in-toolbar', 'true');
    expect(screen.getByTestId('guide-content')).toHaveAttribute('data-show-generated-title', 'false');
    expect(screen.getByRole('button', { name: 'Ask Assistant' })).toBeInTheDocument();
  });
});

it('passes the translation annotation of the active guide to the notice slot', async () => {
  const originalTab = mockTab;
  mockTab = {
    ...mockTab,
    content: {
      ...mockTab.content,
      content: JSON.stringify({
        id: 'guide',
        title: 'Guide',
        blocks: [],
        translation: {
          language: 'ja',
          canonicalLanguage: 'en',
          canonicalTitle: 'Guide',
          staleBlockIds: ['a', 'b'],
          fallbackBlockIds: [],
        },
      }),
    },
  };
  try {
    render(<Renderer model={{}} />);
    await act(async () => {});

    const slot = screen.getByTestId('translation-notice-slot');
    expect(slot).toHaveAttribute('data-translation-language', 'ja');
    expect(slot).toHaveAttribute('data-stale-count', '2');
  } finally {
    mockTab = originalTab;
  }
});

it('uses the full-screen path toolbar for the native lesson title', async () => {
  const originalTab = mockTab;
  const content = {
    ...mockTab.content,
    type: 'learning-journey',
    isNativeJson: true,
    metadata: {
      ...mockTab.content.metadata,
      learningJourney: {
        baseUrl: 'https://example.com/course',
        currentMilestone: 1,
        milestones: [{ number: 1, title: 'Remote guide', url: mockTab.content.url, isActive: true }],
      },
    },
  };
  mockTab = { ...mockTab, type: 'learning-journey', content };

  try {
    render(<Renderer model={{}} />);
    await act(async () => {});
    expect(screen.getByTestId('guide-content')).toHaveAttribute('data-show-generated-title', 'false');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  } finally {
    mockTab = originalTab;
  }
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

describe('FullScreenPanel Learn journey breadcrumb', () => {
  const journeyUrl = 'https://grafana.com/docs/learning-hub/basic-alerting';
  const stepUrl = `${journeyUrl}/01-intro/01-journey-overview/`;

  it('names the journey in the middle crumb and links it to the journey cover', async () => {
    const originalTab = mockTab;
    const content = {
      ...mockTab.content,
      url: stepUrl,
      type: 'learning-journey',
      metadata: {
        title: 'Journey overview',
        trackMemberBaseUrl: undefined,
        learningJourney: {
          baseUrl: journeyUrl,
          currentMilestone: 1,
          totalMilestones: 1,
          title: 'Introduction to Grafana Alerting',
          milestones: [{ number: 1, title: 'Journey overview', url: stepUrl, isActive: true }],
        },
      },
    };
    mockTab = {
      ...mockTab,
      title: 'Journey overview',
      baseUrl: stepUrl,
      currentUrl: stepUrl,
      type: 'learning-journey',
      content,
    };

    try {
      render(<Renderer model={{}} />);
      await act(async () => {});

      const [pageState] = mockSetPageState.mock.lastCall!;
      expect(pageState.title).toBe('Journey overview');
      const course = pageState.getParentPage().state;
      expect(course.title).toBe('Introduction to Grafana Alerting');
      expect(course.url).toBe(
        `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}?doc=${encodeURIComponent(journeyUrl)}&type=learning-journey`
      );
      expect(course.getParentPage().state.title).toBe('Learn');
    } finally {
      mockTab = originalTab;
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

it('tells its content that it is in full screen', async () => {
  render(<Renderer model={{}} />);
  await act(async () => {});

  expect(screen.getByTestId('guide-content')).toHaveAttribute('data-panel-surface', 'fullscreen');
});
