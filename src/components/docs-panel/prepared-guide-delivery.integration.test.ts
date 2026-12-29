/**
 * Prepared guide delivery across the three readers (#2818).
 *
 * One request is followed from the real `openPreparedGuide` producer to the
 * receiving panel model on each display, both when that reader is already
 * mounted and when it mounts after dispatch. The producer, panel-mode store,
 * sidebar state, launch store, link queue, auto-open listener and pending
 * guide router are all real; only Grafana host services, analytics and the
 * final model operations are stubbed. The floating/fullscreen mounted
 * listeners replicate the three-line effects in FloatingPanelManager and
 * FullScreenPanel (those components need Scenes to render) around the shipped
 * `consumePendingGuideOnMount`; cold delivery runs the shipped ordered
 * initialization, `initializePanelTabsOnMount`, behind a controlled restore.
 */

import { act, renderHook } from '@testing-library/react';
import { openPreparedGuide } from './utils/open-prepared-guide';
import type { PreparedGuideLaunch } from './utils/prepare-guide-launch';
import { useAutoOpenListener } from './hooks/useAutoOpenListener';
import { consumePendingGuideOnMount, initializePanelTabsOnMount, type PendingGuidePanel } from './pendingGuideRouter';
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

jest.mock('@grafana/runtime', () => ({
  locationService: {
    push: jest.fn(),
    getLocation: () => ({ pathname: '/a/grafana-pathfinder-app', search: '', hash: '' }),
  },
  getAppEvents: () => ({ publish: jest.fn() }),
}));
jest.mock('../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: { GuideLaunchSurfaceChosen: 'surface-chosen' },
}));
jest.mock('../../lib/storage/extension-sidebar', () => ({
  isExtensionSidebarOwnedByOther: jest.fn(() => false),
  clearExtensionSidebarDocked: jest.fn(),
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

  /** Mount the reader the way its shipped surface does, minus Scenes rendering. */
  function mountReader(surface: Surface) {
    const model = harness.models[surface];
    if (surface === 'sidebar') {
      sidebarState.setIsSidebarMounted(true);
      const hook = renderHook(() => useAutoOpenListener(model, 'sidebar'));
      harness.cleanups.push(() => hook.unmount());
      return;
    }
    const eventName = surface === 'floating' ? REQUEST_FLOATING_GUIDE_EVENT : REQUEST_FULLSCREEN_GUIDE_EVENT;
    const fallbackSource = surface === 'floating' ? 'floating_panel_dock' : 'fullscreen_handoff';
    const handleRequestGuide = () => {
      consumePendingGuideOnMount(model, fallbackSource, jest.fn());
    };
    document.addEventListener(eventName, handleRequestGuide);
    harness.cleanups.push(() => document.removeEventListener(eventName, handleRequestGuide));
    sidebarState.setIsSidebarMounted(true);
  }

  /** Cold mount: ordered initialization behind a restore the test controls. */
  function mountReaderAfterRestore(surface: Exclude<Surface, 'sidebar'>) {
    const model = harness.models[surface];
    mountReader(surface);
    let resolveRestore!: () => void;
    (model.restoreTabsAsync as jest.Mock).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRestore = resolve;
        })
    );
    const fallbackSource = surface === 'floating' ? 'floating_panel_dock' : 'fullscreen_handoff';
    const initialization = initializePanelTabsOnMount(model, fallbackSource, jest.fn());
    return async () => {
      await act(async () => {
        resolveRestore();
        await initialization;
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

  // Known gap on main: openBesideGrafana stages the cold-sidebar payload
  // without its source, so the queue drain relabels a home_page launch
  // 'queued_link' at the model (openGuideInSidebar stages the source and
  // preserves it). Flagged for separate follow-up per #2818; when fixed,
  // this test starts passing and Jest fails it, prompting the update above.
  it.failing('cold sidebar preserves the original home_page source at the model', async () => {
    setStoredMode('sidebar');
    const launch = makeLaunch('source', true);
    act(() => {
      openPreparedGuide(launch);
    });
    mountReader('sidebar');
    await flushPendingWork();
    expectOpenAtModel(harness, 'sidebar', launch, 'home_page', 0);
  });
});
