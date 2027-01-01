/**
 * Prepared guide delivery across the three readers (#2818).
 *
 * One request is followed from the real `openPreparedGuide` producer to the
 * receiving panel model on each display, both when that reader is already
 * mounted and when it mounts after dispatch. The producer, panel-mode store,
 * sidebar state, launch store, link queue, auto-open listener and pending
 * guide router are all real; only Grafana host services, analytics, heavy
 * child components and the final model operations are stubbed. Floating and
 * fullscreen cases render the shipped FloatingPanelManager / FullScreenPanel
 * so their own listeners are what receive the launch, and readers that can
 * coexist stay mounted so "only the intended reader opens" can fail.
 */

import React from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { openPreparedGuide } from './utils/open-prepared-guide';
import type { PreparedGuideLaunch } from './utils/prepare-guide-launch';
import { useAutoOpenListener } from './hooks/useAutoOpenListener';
import type { PendingGuidePanel } from './pendingGuideRouter';
import { FloatingPanelManager } from '../floating-panel/FloatingPanelManager';
import { FullScreenPanel } from '../full-screen/FullScreenPanel';
import { panelModeManager, type PanelMode } from '../../global-state/panel-mode';
import { sidebarState } from '../../global-state/sidebar';
import { linkInterceptionState } from '../../global-state/link-interception';
import { StorageKeys } from '../../lib/storage-keys';
import {
  AUTO_OPEN_DOCS_EVENT,
  PANEL_MODE_CHANGE_EVENT,
  REQUEST_FLOATING_GUIDE_EVENT,
  REQUEST_FULLSCREEN_GUIDE_EVENT,
} from '../../lib/event-names';
import type { DocsPanelModelOperations } from './types';
import type { PackageOpenInfo } from '../../types/content-panel.types';
import type { PreparedRawContent } from '../../types/content.types';

const mockPush = jest.fn();
const mockPublish = jest.fn();
// Models the shipped components construct, in mount order (floating, fullscreen).
const mockModelQueue: unknown[] = [];

jest.mock('@grafana/runtime', () => ({
  config: { theme2: {}, bootData: { user: {} } },
  locationService: {
    push: (...args: unknown[]) => mockPush(...args),
    getLocation: () => ({ pathname: '/a/grafana-pathfinder-app', search: '', hash: '' }),
    getHistory: () => ({ listen: () => () => undefined }),
  },
  getAppEvents: () => ({
    publish: (...args: unknown[]) => mockPublish(...args),
    subscribe: () => ({ unsubscribe: jest.fn() }),
  }),
}));
jest.mock('@grafana/scenes', () => ({
  SceneObjectBase: class {},
  SceneAppPage: class {
    constructor(readonly state: unknown) {}
  },
  sceneGraph: { getAncestor: () => ({ setState: jest.fn() }) },
}));
jest.mock('@grafana/ui', () => ({
  useStyles2: () => ({}),
  useTheme2: () => ({ typography: { body: {}, bodySmall: {} } }),
  IconButton: () => null,
  Text: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
jest.mock('../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: new Proxy({}, { get: (_t, prop) => String(prop) }),
  AnalyticsContentType: new Proxy({}, { get: (_t, prop) => String(prop) }),
}));
jest.mock('../../lib/storage/extension-sidebar', () => ({
  isExtensionSidebarOwnedByOther: jest.fn(() => false),
  clearExtensionSidebarDocked: jest.fn(),
  EXTENSION_SIDEBAR_DOCKED_KEY: 'ext-sidebar-docked',
}));
jest.mock('./docs-panel', () => ({
  CombinedLearningJourneyPanel: class {
    constructor() {
      return mockModelQueue.shift() as object;
    }
  },
}));
jest.mock('../OpenFeatureProvider', () => ({
  PathfinderFeatureProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../floating-panel/FloatingPanel', () => ({
  FloatingPanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../floating-panel/FloatingPanelContent', () => ({ FloatingPanelContent: () => null }));
jest.mock('../floating-panel/CompanionGuidePanel', () => ({ CompanionGuidePanel: () => null }));
jest.mock('../floating-panel/useDrawerDodgeReturn', () => ({ useDrawerDodgeReturn: jest.fn() }));
jest.mock('../full-screen/FullScreenLayout', () => ({
  FullScreenLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../docs-panel/components', () => ({
  LearningJourneyMilestoneToolbar: () => null,
  AlignmentPrompt: () => null,
  GuideVersionNotice: () => null,
}));
jest.mock('../docs-panel/components/RestartLearnJourney', () => ({
  FullScreenRestartJourneyButton: () => null,
}));
jest.mock('../guide-progress', () => ({ GuideProgressBar: () => null }));
jest.mock('../LearningPaths/PathLessonHeader', () => ({ LessonReaderHeader: () => null }));
jest.mock('../reader-assistant/ReaderAssistant', () => ({ ReaderAssistant: () => null }));
jest.mock('../SkeletonLoader', () => ({ SkeletonLoader: () => null }));
jest.mock('../../hooks', () => ({
  useGuideProgressState: () => ({ hasInteractiveProgress: false, progressKey: null }),
  useAutoLaunchTutorial: jest.fn(),
  useStepProgressFromEvents: () => null,
  usePublishSurfaceContentKey: jest.fn(),
}));
jest.mock('./keyboard-shortcuts.hook', () => ({ useKeyboardShortcuts: jest.fn() }));
jest.mock('../../utils/experiments/interactive-learning-banner', () => ({
  enrollInteractiveLearningBannerExperiment: jest.fn(),
}));
jest.mock('../../lib/telemetry/surface', () => ({
  reportPathfinderSurface: jest.fn(),
  reportPathfinderSurfaceClosed: jest.fn(),
  getPathfinderSurface: () => 'sidebar',
}));
jest.mock('../../lib/authoring-guide-analytics', () => ({ reportAuthoringGuideOpened: jest.fn() }));
jest.mock('../../utils/find-doc-page', () => ({ findDocPage: jest.fn() }));
jest.mock('../../docs-retrieval', () => ({
  isJourneyCoverPage: () => false,
  resolveActiveMilestoneToolbarContext: () => null,
}));

type ReaderModel = PendingGuidePanel & DocsPanelModelOperations;

function makeModel(): ReaderModel {
  return {
    state: { tabs: [], activeTabId: '' },
    setActiveTab: jest.fn(),
    openEditorTab: jest.fn(),
    openDocsPage: jest.fn().mockResolvedValue('tab-1'),
    openLearningJourney: jest.fn().mockResolvedValue('tab-1'),
    restoreTabsAsync: jest.fn().mockResolvedValue(undefined),
    useState: () => ({
      tabs: [{ id: 'existing-tab', type: 'docs', title: 'Existing guide', content: null }],
      activeTabId: 'existing-tab',
    }),
    getActiveTab: () => undefined,
    canNavigateNext: () => false,
    saveTabsToStorage: jest.fn().mockResolvedValue(undefined),
    restoreReaderPosition: jest.fn().mockResolvedValue(undefined),
  } as unknown as ReaderModel;
}

function makeLaunch(suffix: string, requiresGrafanaUi: boolean): PreparedGuideLaunch {
  const url = `https://interactive-learning.grafana.net/packages/prepared-delivery-${suffix}/content.json`;
  const guideJson = JSON.stringify({
    id: `prepared-delivery-${suffix}`,
    title: `Prepared ${suffix}`,
    leakMarker: `prepared-content-marker-${suffix}`,
    blocks: [],
  });
  const preparedContent: PreparedRawContent = {
    content: guideJson,
    countingSource: { kind: 'pre-inlining', guideJson },
    metadata: { title: `Prepared ${suffix}` },
    type: 'interactive',
    url,
    lastFetched: '2026-12-29T00:00:00.000Z',
  };
  const packageInfo: PackageOpenInfo = {
    packageId: `prepared-delivery-package-${suffix}`,
    packageManifest: {
      id: `prepared-delivery-package-${suffix}`,
      type: 'path',
      milestones: [`prepared-delivery-${suffix}`],
    },
    resolvedMilestones: [{ number: 1, title: `Prepared ${suffix}`, url, isActive: true }],
    trackId: `prepared-delivery-track-${suffix}`,
    trackMilestones: [{ number: 1, title: `Prepared ${suffix}`, url, isActive: true }],
  };
  return {
    url,
    title: `Prepared delivery guide ${suffix}`,
    type: 'learning-journey',
    source: 'home_page',
    preparedContent,
    requiresGrafanaUi,
    packageInfo,
  };
}

const SURFACES = ['sidebar', 'floating', 'fullscreen'] as const;
type Surface = (typeof SURFACES)[number];

interface Harness {
  models: Record<Surface, ReaderModel>;
  cleanups: Array<() => void>;
  publicEventDetails: string[];
}

function totalOpens(models: Record<Surface, ReaderModel>): number {
  return SURFACES.reduce(
    (sum, surface) =>
      sum +
      (models[surface].openDocsPage as jest.Mock).mock.calls.length +
      (models[surface].openLearningJourney as jest.Mock).mock.calls.length,
    0
  );
}

/** Shared receiving-model assertions for every case and every launch. */
function expectOpenAtModel(
  harness: Harness,
  surface: Surface,
  launch: PreparedGuideLaunch,
  expectedSource: string,
  callIndex: number
) {
  const model = harness.models[surface];
  expect(totalOpens(harness.models)).toBe(callIndex + 1);
  for (const other of SURFACES.filter((candidate) => candidate !== surface)) {
    expect(harness.models[other].openDocsPage).not.toHaveBeenCalled();
    expect(harness.models[other].openLearningJourney).not.toHaveBeenCalled();
  }
  expect(model.openLearningJourney).not.toHaveBeenCalled();
  const [url, title, options] = (model.openDocsPage as jest.Mock).mock.calls[callIndex];
  expect(url).toBe(launch.url);
  expect(title).toBe(launch.title);
  expect(options.source).toBe(expectedSource);
  expect(options.preparedContent).toBe(launch.preparedContent);
  expect(options.packageInfo).toBe(launch.packageInfo);
  expect(options.packageInfo.packageId).toBe(launch.packageInfo?.packageId);
  expect(options.packageInfo.trackId).toBe(launch.packageInfo?.trackId);
  expect(options.packageInfo.trackMilestones).toEqual(launch.packageInfo?.trackMilestones);
}

function expectNoTrustedPayloadOnPublicEvents(harness: Harness, launch: PreparedGuideLaunch) {
  const serialized = harness.publicEventDetails.join('\n');
  // Content is JSON, so a leak into a serialized event detail is
  // quote-escaped; check the escaped form and the unique marker inside it,
  // not just the raw string, which could never match.
  const escapedContent = JSON.stringify(launch.preparedContent.content).slice(1, -1);
  expect(serialized).not.toContain(escapedContent);
  expect(serialized).not.toContain('prepared-content-marker-');
  expect(serialized).not.toContain(launch.packageInfo?.packageId);
  expect(serialized).not.toContain(launch.packageInfo?.trackId);
  const hostPayloads = JSON.stringify([...mockPublish.mock.calls, ...mockPush.mock.calls]);
  expect(hostPayloads).not.toContain(escapedContent);
  expect(hostPayloads).not.toContain('prepared-content-marker-');
  expect(hostPayloads).not.toContain(launch.packageInfo?.packageId);
  expect(hostPayloads).not.toContain(launch.packageInfo?.trackId);
}

async function flushPendingWork() {
  await act(async () => {
    jest.advanceTimersByTime(1000);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('prepared guide delivery (#2818)', () => {
  let harness: Harness;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    panelModeManager.consumePendingGuide();
    while (linkInterceptionState.hasQueuedLinks()) {
      linkInterceptionState.shiftFromQueue();
    }
    sidebarState.setIsSidebarMounted(false);
    mockPush.mockClear();
    mockPublish.mockClear();
    mockModelQueue.length = 0;

    const publicEventDetails: string[] = [];
    const cleanups: Array<() => void> = [];
    for (const eventName of [
      AUTO_OPEN_DOCS_EVENT,
      PANEL_MODE_CHANGE_EVENT,
      REQUEST_FLOATING_GUIDE_EVENT,
      REQUEST_FULLSCREEN_GUIDE_EVENT,
    ]) {
      const listener = (event: Event) => {
        publicEventDetails.push(JSON.stringify((event as CustomEvent).detail ?? null));
      };
      document.addEventListener(eventName, listener);
      cleanups.push(() => document.removeEventListener(eventName, listener));
    }
    harness = {
      models: { sidebar: makeModel(), floating: makeModel(), fullscreen: makeModel() },
      cleanups,
      publicEventDetails,
    };
  });

  afterEach(() => {
    for (const cleanup of harness.cleanups) {
      cleanup();
    }
    panelModeManager.consumePendingGuide();
    while (linkInterceptionState.hasQueuedLinks()) {
      linkInterceptionState.shiftFromQueue();
    }
    sidebarState.setIsSidebarMounted(false);
    panelModeManager.setModePersisted('sidebar');
    localStorage.clear();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function setStoredMode(mode: PanelMode) {
    localStorage.setItem(StorageKeys.PANEL_MODE, mode);
  }

  const FullScreenRenderer = FullScreenPanel.Component as unknown as React.ComponentType<{ model: unknown }>;

  /** Mount one reader through its shipped component/hook. */
  function mountReader(surface: Surface) {
    if (surface === 'sidebar') {
      sidebarState.setIsSidebarMounted(true);
      const hook = renderHook(() => useAutoOpenListener(harness.models.sidebar, 'sidebar'));
      harness.cleanups.push(() => hook.unmount());
      return;
    }
    mockModelQueue.push(harness.models[surface]);
    const view = surface === 'floating' ? render(<FloatingPanelManager />) : render(<FullScreenRenderer model={{}} />);
    harness.cleanups.push(() => view.unmount());
  }

  /**
   * Readers that can coexist with the target stay mounted and listening, so
   * a launch delivered to the wrong reader would fail the assertions. The
   * floating manager only renders its inner listener in floating mode, and
   * the sidebar listener is mode-gated, matching shipped behaviour.
   */
  function mountCoexistingReaders(target: Surface) {
    // The fullscreen page sets the mode on mount, so it cannot coexist with
    // a sidebar/floating target; the sidebar listener can stay mounted
    // alongside floating and fullscreen (mode-gated), and the floating
    // manager renders no listener outside floating mode.
    if (target !== 'sidebar') {
      mountReader('sidebar');
    }
    if (target === 'sidebar') {
      mountReader('floating');
    }
  }

  /** Cold mount of the shipped component behind a restore the test controls. */
  function mountReaderAfterRestore(surface: Exclude<Surface, 'sidebar'>) {
    const model = harness.models[surface];
    let resolveRestore!: () => void;
    (model.restoreTabsAsync as jest.Mock).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRestore = resolve;
        })
    );
    mountReader(surface);
    return async () => {
      await act(async () => {
        resolveRestore();
        await Promise.resolve();
        await Promise.resolve();
      });
    };
  }

  const cases: Array<{
    surface: Surface;
    timing: 'already mounted' | 'mounts after dispatch';
    requiresGrafanaUi: boolean;
    expectedFirstSource: string;
  }> = [
    { surface: 'sidebar', timing: 'already mounted', requiresGrafanaUi: true, expectedFirstSource: 'home_page' },
    // The cold-sidebar queue relabels the launch 'queued_link'; the original
    // home_page source is lost. Pinned separately below as a known failure.
    {
      surface: 'sidebar',
      timing: 'mounts after dispatch',
      requiresGrafanaUi: true,
      expectedFirstSource: 'queued_link',
    },
    { surface: 'floating', timing: 'already mounted', requiresGrafanaUi: true, expectedFirstSource: 'home_page' },
    { surface: 'floating', timing: 'mounts after dispatch', requiresGrafanaUi: true, expectedFirstSource: 'home_page' },
    { surface: 'fullscreen', timing: 'already mounted', requiresGrafanaUi: false, expectedFirstSource: 'home_page' },
    {
      surface: 'fullscreen',
      timing: 'mounts after dispatch',
      requiresGrafanaUi: false,
      expectedFirstSource: 'home_page',
    },
  ];

  it.each(cases)(
    '$surface reader, $timing, receives exactly one prepared open, then one more for a second launch',
    async ({ surface, timing, requiresGrafanaUi, expectedFirstSource }) => {
      // Start in the target mode for the Grafana-UI surfaces; fullscreen is
      // reached by route change from the sidebar.
      setStoredMode(surface === 'fullscreen' && timing === 'mounts after dispatch' ? 'sidebar' : surface);

      let finishRestore: (() => Promise<void>) | undefined;
      if (timing === 'already mounted') {
        mountReader(surface);
        mountCoexistingReaders(surface);
        // Let the sidebar queue-drain timer fire before dispatch.
        await flushPendingWork();
      }

      const launch = makeLaunch('one', requiresGrafanaUi);
      act(() => {
        openPreparedGuide(launch);
      });

      if (timing === 'mounts after dispatch') {
        // No open before the delayed mount / required restoration completes.
        expect(totalOpens(harness.models)).toBe(0);
        await flushPendingWork();
        expect(totalOpens(harness.models)).toBe(0);

        if (surface === 'sidebar') {
          mountReader(surface);
          await flushPendingWork();
        } else {
          finishRestore = mountReaderAfterRestore(surface);
          await flushPendingWork();
          expect(totalOpens(harness.models)).toBe(0);
          await finishRestore();
        }
      }

      expectOpenAtModel(harness, surface, launch, expectedFirstSource, 0);
      expectNoTrustedPayloadOnPublicEvents(harness, launch);
      if (surface === 'fullscreen') {
        expect(mockPush).toHaveBeenCalledWith(expect.stringContaining(encodeURIComponent(launch.url)));
      }
      if (surface === 'sidebar' && timing === 'mounts after dispatch') {
        const openSidebarCall = mockPublish.mock.calls.find(
          ([event]) => (event as { type?: string })?.type === 'open-extension-sidebar'
        );
        expect(openSidebarCall).toBeDefined();
      }

      // Flushing again must not duplicate the open.
      await flushPendingWork();
      expect(totalOpens(harness.models)).toBe(1);

      // A distinct second launch to the now-mounted reader opens exactly once
      // more, with its own payload.
      const secondLaunch = makeLaunch('two', requiresGrafanaUi);
      act(() => {
        openPreparedGuide(secondLaunch);
      });
      await flushPendingWork();
      expectOpenAtModel(harness, surface, secondLaunch, 'home_page', 1);
      expectNoTrustedPayloadOnPublicEvents(harness, secondLaunch);
    }
  );

  // Known gap on main, deserves its own issue: openBesideGrafana stages the
  // cold-sidebar payload without its source, so the queue drain relabels a
  // home_page launch 'queued_link' at the model (openGuideInSidebar stages
  // the source and preserves it). This pins the current exact behaviour.
  it('cold sidebar currently relabels the home_page source as queued_link', async () => {
    setStoredMode('sidebar');
    const launch = makeLaunch('source', true);
    act(() => {
      openPreparedGuide(launch);
    });
    mountReader('sidebar');
    await flushPendingWork();
    expectOpenAtModel(harness, 'sidebar', launch, 'queued_link', 0);
  });
});
