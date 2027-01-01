import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SceneAppPage,
  sceneGraph,
  SceneObjectBase,
  type SceneComponentProps,
  type SceneObjectState,
} from '@grafana/scenes';
import { getAppEvents, locationService } from '@grafana/runtime';
import { useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { CombinedLearningJourneyPanel } from '../docs-panel/docs-panel';
import { useContentReset, useAutoOpenListener, useAssistantPathfinderListener } from '../docs-panel/hooks';
import { useKeyboardShortcuts } from '../docs-panel/keyboard-shortcuts.hook';
import { consumePendingGuideOnMount, initializePanelTabsOnMount } from '../docs-panel/pendingGuideRouter';
import { LearningJourneyMilestoneToolbar } from '../docs-panel/components';
import { FullScreenRestartJourneyButton } from '../docs-panel/components/RestartLearnJourney';
import { getGuideStripTabs, isNonContentTab } from '../docs-panel/utils';
import { FloatingPanelContent } from '../floating-panel/FloatingPanelContent';
import { GuideProgressBar } from '../guide-progress';
import { LessonReaderHeader } from '../LearningPaths/PathLessonHeader';
import { getMilestoneStyles } from '../../styles/docs-panel.styles';
import { enrollInteractiveLearningBannerExperiment } from '../../utils/experiments/interactive-learning-banner';
import { SkeletonLoader } from '../SkeletonLoader';
import { useGuideProgressState, useAutoLaunchTutorial } from '../../hooks';
import { panelModeManager } from '../../global-state/panel-mode';
import { usePopOutOffered } from '../../global-state/use-pop-out-offered';
import { sidebarState } from '../../global-state/sidebar';
import { getConfigWithDefaults, PLUGIN_BASE_URL, ROUTES } from '../../constants';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { reportAuthoringGuideOpened } from '../../lib/authoring-guide-analytics';
import { PanelSurfaceContext } from '../../global-state/panel-surface-context';
import { reportPathfinderSurface } from '../../lib/telemetry/surface';
import { REQUEST_FULLSCREEN_GUIDE_EVENT, REQUEST_SIDEBAR_HANDOFF_EVENT } from '../../lib/event-names';
import { logger } from '../../lib/logging';
import type { ReaderPosition } from '../../types/cross-tab.types';
import { findDocPage } from '../../utils/find-doc-page';
import {
  buildFullScreenRouteUrl,
  parsePathfinderDeepLink,
  shouldOpenAsLearningJourney,
} from '../../utils/pathfinder-search-params';
import pluginJson from '../../plugin.json';
import { isExtensionSidebarOwnedByOther } from '../../lib/storage/extension-sidebar';
import { getCourseTitle } from '../../integrations/assistant-integration/course-context';
import { FullScreenLayout } from './FullScreenLayout';
import { findRestoredTab } from './find-restored-tab';
import { ReaderAssistant } from '../reader-assistant/ReaderAssistant';
import { isJourneyCoverPage, resolveActiveMilestoneToolbarContext } from '../../docs-retrieval';
import {
  getCourseLessonPosition,
  getCourseOverviewUrl,
  listenForCourseOverviewNavigation,
  navigateToCourseOverview,
  syncFullScreenCourseLocation,
} from './full-screen-course-navigation';
import { dockOnLeavingFullScreen, type HistoryAction, type FullScreenExitReason } from './full-screen-autodock';
import {
  resolveSafeTargetPath,
  resolveCourseReturnPath,
  extractTargetPathFromEventDetail,
} from './resolve-safe-target-path';

// Lazy-loaded so the editor only ships when the user actually opens it full screen.
const BlockEditor = lazy(() =>
  import('../block-editor').then((module) => ({
    default: module.BlockEditor,
  }))
);

const EDITOR_FULL_SCREEN_TITLE = 'Guide editor';

interface FullScreenPanelState extends SceneObjectState {}

/**
 * Scene-rooted full screen presentation of the active guide / editor.
 *
 * Sibling of the sidebar and floating panel: it owns its own
 * CombinedLearningJourneyPanel instance, restores tabs from storage on mount,
 * and consumes any handoff `pendingGuide` set by the surface that navigated
 * here. Closing the docked Pathfinder sidebar prevents both models from
 * writing to the same tab storage and active-tab global.
 */
export class FullScreenPanel extends SceneObjectBase<FullScreenPanelState> {
  public static Component = FullScreenPanelRoot;
}

function FullScreenPanelRoot(props: SceneComponentProps<FullScreenPanel>) {
  return (
    <PanelSurfaceContext.Provider value="fullscreen">
      <FullScreenPanelRenderer {...props} />
    </PanelSurfaceContext.Provider>
  );
}

function FullScreenPanelRenderer(_props: SceneComponentProps<FullScreenPanel>) {
  const panel = useMemo(() => {
    const globalConfig = window.__pathfinderPluginConfig;
    const config = getConfigWithDefaults(globalConfig || {});
    return new CombinedLearningJourneyPanel(config);
  }, []);

  // Sync the mode to the page and close any docked Pathfinder sidebar.
  // A refresh can leave a Pathfinder dock even when the mode is already fullscreen.
  //
  // Transient, not plain setMode: this effect only fires when the route and
  // the mode disagree, i.e. a cold load / reload of a /fullscreen URL after
  // the in-memory transient state was lost. Aligning mode to a route we
  // already landed on is not a preference expression — a persisting write
  // here would overwrite the user's stored preference with whatever surface
  // an auto-launch chose before the reload.
  useEffect(() => {
    reportPathfinderSurface('fullscreen');
    if (panelModeManager.getMode() !== 'fullscreen') {
      panelModeManager.setModeTransient('fullscreen');
    } else if (!isExtensionSidebarOwnedByOther(pluginJson.id)) {
      getAppEvents().publish({ type: 'close-extension-sidebar', payload: {} });
    }
  }, []);

  // Track whether a guide open is in-flight so the empty-state fallback
  // doesn't fire before the handoff or auto-launch has resolved.
  const guideOpenInFlightRef = useRef(false);
  const initializationRef = useRef<Promise<boolean> | null>(null);

  // Announce surface ownership. The pending handoff is consumed by the
  // ordered tab initialization below, not here.
  useEffect(() => {
    const handlePending = () => {
      guideOpenInFlightRef.current = true;
    };
    document.addEventListener('pathfinder-auto-launch-pending', handlePending, { once: true });

    document.dispatchEvent(new CustomEvent('pathfinder-panel-mounted', { detail: { timestamp: Date.now() } }));
    // Enrollment seam for this surface, mirroring ContextSidebar in module.tsx.
    // Reading the flag emits the exposure, so it belongs where the surface comes up:
    // this one renders the banner above guide content and may never see the sidebar.
    enrollInteractiveLearningBannerExperiment();

    // Mirror the floating panel: tell `sidebarState` that a Pathfinder
    // surface is mounted. Without this, the link-interception auto-open
    // path and `HomePanel`'s open-guide flow gate on
    // `getIsSidebarMounted()` and silently fall through (or try to call
    // `openSidebar`, which now no-ops in fullscreen mode).
    sidebarState.setIsSidebarMounted(true);

    return () => {
      document.removeEventListener('pathfinder-auto-launch-pending', handlePending);
      // Only clear the mounted flag if we're truly going away. When the user
      // transitions to sidebar or floating, those surfaces' mount effects
      // already set the flag to true (sometimes before our cleanup runs in
      // React StrictMode); clobbering it here would leave downstream gates
      // (link-interception, HomePanel open-guide) thinking no Pathfinder
      // surface is up. Mirrors `FloatingPanelManager`.
      const mode = panelModeManager.getMode();
      if (mode !== 'sidebar' && mode !== 'floating') {
        sidebarState.setIsSidebarMounted(false);
      }
    };
  }, [panel]);

  // Restore the complete strip before applying a pending handoff. Opening the
  // handoff first leaves this model holding one tab, and the save that follows
  // persists that one tab over everything else the user had open.
  const { tabs, activeTabId } = panel.useState();
  const [restorationDone, setRestorationDone] = useState(false);
  const restoringLessonRef = useRef<ReaderPosition | undefined>(undefined);

  const restoreLesson = useCallback(
    (position: ReaderPosition, title?: string) => {
      const startingLocation = locationService.getLocation();
      const startingLink = parsePathfinderDeepLink(startingLocation.search);
      const isCurrent = () => {
        const location = locationService.getLocation();
        const link = parsePathfinderDeepLink(location.search);
        return (
          location.pathname === startingLocation.pathname &&
          link.doc === startingLink.doc &&
          link.readerLesson === startingLink.readerLesson &&
          link.readerTrack === startingLink.readerTrack
        );
      };
      restoringLessonRef.current = position;
      void panel
        .restoreReaderPosition(position, { title, isCurrent })
        .catch((error) => logger.error('Failed to restore the course lesson', { error }))
        .finally(() => {
          if (restoringLessonRef.current === position) {
            restoringLessonRef.current = undefined;
            if (isCurrent()) {
              syncFullScreenCourseLocation(panel.getActiveTab());
            }
          }
        });
    },
    [panel]
  );

  useEffect(() => {
    initializationRef.current ??= initializePanelTabsOnMount(panel, 'fullscreen_handoff', () => {
      guideOpenInFlightRef.current = true;
    });
    initializationRef.current.then(() => setRestorationDone(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ?doc=<url> URL fallback for direct navigation / refresh / shareable
  // links. Skipped if the handoff already opened a guide.
  //
  // The optional ?type= param overrides findDocPage's URL-based classification.
  // Some package URLs (e.g. interactive-learning.grafana.net/packages/<id>/content.json)
  // classify as 'interactive' even though they back a learning journey. The
  // sidebar / floating handoff always appends ?type= so reload + share preserves
  // the journey kind (and thus the milestone toolbar).
  useEffect(() => {
    if (!restorationDone || guideOpenInFlightRef.current) {
      return;
    }
    const {
      doc: docParam,
      type: typeParam,
      readerLesson,
      readerTrack,
    } = parsePathfinderDeepLink(window.location.search);
    if (!docParam) {
      return;
    }
    const docsPage = findDocPage(docParam);
    if (!docsPage) {
      return;
    }
    // The shared rule: explicit ?type=learning-journey wins over findDocPage's
    // URL classification (which can mis-tag package URLs as 'interactive').
    const isJourney = shouldOpenAsLearningJourney(typeParam, undefined) || docsPage.type === 'learning-journey';
    guideOpenInFlightRef.current = true;
    const restoredTab = findRestoredTab(panel.state, docsPage.url, isJourney);
    if (isJourney && readerLesson) {
      restoreLesson({ doc: docsPage.url, milestoneUrl: readerLesson, trackId: readerTrack }, docsPage.title);
    } else if (restoredTab) {
      if (panel.state.activeTabId !== restoredTab.id) {
        panel.setActiveTab(restoredTab.id);
      }
    } else if (isJourney) {
      panel.openLearningJourney(docsPage.url, docsPage.title, { source: 'url_param' });
    } else {
      panel.openDocsPage(docsPage.url, docsPage.title, { source: 'url_param' });
    }
    reportAuthoringGuideOpened(docsPage.url, 'direct_link');
  }, [restorationDone, panel, restoreLesson]);

  // Flip the in-flight flag synchronously so the empty-state fallback doesn't
  // fire on top of an incoming guide.
  const markGuideOpenInFlight = useCallback(() => {
    guideOpenInFlightRef.current = true;
  }, []);
  // The floating→fullscreen handoff pushes a `?doc=` URL, which makes
  // `handlePathfinderDeepLink` schedule a delayed auto-launch ~500ms later.
  // By then the pending-guide mount effect has already opened the guide
  // (with packageInfo). Without this skip, the duplicate open goes through
  // `openLearningJourney` without packageInfo and replaces the journey
  // content with a flat single-doc — the milestone arrows disappear.
  const skipLaunchWhenGuideInFlight = useCallback(() => guideOpenInFlightRef.current, []);
  useAutoLaunchTutorial(panel, {
    onIncoming: markGuideOpenInFlight,
    skipLaunch: skipLaunchWhenGuideInFlight,
  });
  // Receive intercepted docs links while the full-screen page owns the surface
  // (#1450). Mode-gated to 'fullscreen' so a dock-back can't double-open.
  useAutoOpenListener(panel, 'fullscreen');
  useAssistantPathfinderListener(panel, 'fullscreen');

  // Active tab projection.
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const isEditorTab = activeTab?.type === 'editor';
  const content = activeTab?.content ?? null;
  const isCoverPage = content ? isJourneyCoverPage(content) : false;
  const title = isEditorTab ? EDITOR_FULL_SCREEN_TITLE : activeTab?.title || 'Interactive learning';
  const hasActiveGuide = activeTab != null && !isNonContentTab(activeTab);
  // Prefer `currentUrl` (the milestone the user is reading) so when the user
  // goes fullscreen → floating via `handleSwitchToFloating`, auto-docks via
  // navigation away, or copies a shareable link, the milestone position
  // carries through. `baseUrl` is the cover URL; for non-journey tabs the
  // two fields are equal.
  const guideUrl = isEditorTab ? undefined : activeTab?.currentUrl || activeTab?.baseUrl;

  // Auto-dock when something navigates the user off the fullscreen route.
  // Without this the user lands on (e.g.) /dashboards with mode still stuck
  // on 'fullscreen', no panel rendered, and no way to complete the step
  // that took them there. Decision logic (sidebar vs floating fallback) is
  // factored out into `dockOnLeavingFullScreen` for unit testability.
  //
  // Latest title/url are read through a ref so the listener subscribes
  // exactly once on mount. Without the ref the effect re-subscribes on
  // every milestone navigation, which churns the history subscription and
  // risks dropping the very location event that triggered the navigation.
  const dockInputsRef = useRef({ guideUrl, title });
  // eslint-disable-next-line react-hooks/refs -- intentional latest-value ref so the history listener subscribes once on mount (see comment above)
  dockInputsRef.current = { guideUrl, title };
  useEffect(() => {
    const fullScreenPathname = `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}`;
    const history = locationService.getHistory();
    const unlisten = history.listen((location: { pathname: string }, action: HistoryAction) => {
      const { guideUrl: latestGuideUrl, title: latestTitle } = dockInputsRef.current;
      dockOnLeavingFullScreen({
        pathname: location.pathname,
        fullScreenPathname,
        myPluginId: pluginJson.id,
        guideUrl: latestGuideUrl,
        title: latestTitle,
        action,
      });
      if (location.pathname !== fullScreenPathname) {
        panelModeManager.consumePriorPath();
      }
    });
    return unlisten;
  }, []);

  const hasPathToolbar =
    !isCoverPage &&
    activeTab?.type === 'learning-journey' &&
    !!content &&
    !!resolveActiveMilestoneToolbarContext(content, activeTab.activeTrackId, activeTab.activeTrackMilestones);
  const toolbarStyles = useStyles2(getMilestoneStyles, 'fullscreen');

  const { hasInteractiveProgress, progressKey } = useGuideProgressState(activeTab);

  const handleResetGuide = useContentReset({ model: panel });
  const popOutOffered = usePopOutOffered();

  useKeyboardShortcuts({
    tabs,
    activeTabId,
    activeTab: activeTab ?? null,
    isRecommendationsTab: activeTab?.type === 'recommendations',
    model: panel,
  });

  const handleExitToSidebar = useCallback(
    async (reason: FullScreenExitReason, targetPath?: string) => {
      // Read fresh from the model, not the render-time guideUrl/title closure:
      // an automatic handoff (REQUEST_SIDEBAR_HANDOFF_EVENT) can dispatch in the
      // same synchronous tick as the state update that just loaded the new
      // active tab, before React re-renders this component — the closure would
      // still report the milestone the user is leaving, not the one that
      // triggered the handoff. panel.state is a plain object mutated
      // synchronously by setState, so this is always current.
      const currentTab = panel.getActiveTab();
      const isCurrentEditorTab = currentTab?.type === 'editor';
      // Computed before reporting (not just before the mode branch below) so
      // the analytics destination matches where this actually lands — the
      // extension-sidebar ownership check can redirect to floating.
      const destination = isExtensionSidebarOwnedByOther(pluginJson.id) ? 'floating' : 'sidebar';
      reportAppInteraction(UserInteraction.FullScreenExit, {
        destination,
        guide_url: (isCurrentEditorTab ? undefined : currentTab?.currentUrl || currentTab?.baseUrl) || '',
        guide_title: isCurrentEditorTab ? EDITOR_FULL_SCREEN_TITLE : currentTab?.title || 'Interactive learning',
        // FullScreenExitReason (full-screen-autodock.ts) is shared with that
        // module's own automatic exit reasons, so a deliberate exit and an
        // involuntary one (e.g. content that turned out to need the live
        // Grafana UI) stay distinguishable in analytics instead of
        // conflating under one count.
        reason,
      });
      // Flush before the mode flip: the sidebar force-restores from tabStorage
      // when it takes the workspace back, so anything unsaved here is lost.
      // Skip when this model holds no strip tabs — a failed restore looks
      // identical to a deliberate empty strip, and flushing would overwrite the
      // real workspace. Deliberate empties are already persisted by `closeTab`.
      if (getGuideStripTabs(panel.state.tabs).length > 0) {
        await panel.saveTabsToStorage();
      }
      // Same ownership check `full-screen-autodock.ts` already applies for
      // its own (navigation-away) trigger: don't steal the extension
      // sidebar slot from another plugin (e.g. Grafana Assistant) — co-exist
      // as a floating overlay instead. Tabs are already saved above, so the
      // floating surface restores the same guide from tabStorage the sidebar
      // branch would have, mirroring dockOnLeavingFullScreen's floating path.
      if (destination === 'floating') {
        panelModeManager.setMode('floating');
      } else {
        panelModeManager.setMode('sidebar');
        sidebarState.setPendingOpenSource('fullscreen_handoff', 'open');
        sidebarState.openSidebar('Interactive learning');
      }
      // Prefer a resolved step/milestone/course location (the click-triggered
      // handoff — see interactive.hook.ts) so the user lands somewhere the
      // clicked step can act on. Otherwise land back on the page they were on
      // before they entered full screen, falling back to the plugin home for
      // cold-loaded `/fullscreen` URLs (no captured prior path).
      const priorPath = panelModeManager.consumePriorPath();
      const safeTargetPath = targetPath != null ? resolveSafeTargetPath(targetPath) : undefined;
      locationService.push(safeTargetPath ?? priorPath ?? PLUGIN_BASE_URL);
    },
    [panel]
  );

  /**
   * Hand off to the floating panel — works for both guides and the editor.
   *
   * Editor branch sets a pending editor handoff so the floating panel
   * picks the editor as its active tab on mount, instead of relying on
   * whatever tabStorage happens to hold (mirrors the inbound direction
   * `FloatingPanelManager.handleSwitchToFullScreen`).
   */
  const handleSwitchToFloating = useCallback(async () => {
    if (isEditorTab) {
      reportAppInteraction(UserInteraction.FullScreenExit, {
        destination: 'floating',
        guide_url: '',
        guide_title: title,
      });
      const saveTabs = panel.saveTabsToStorage();
      panelModeManager.setPendingGuide({ title, type: 'editor' });
      await saveTabs;
      panelModeManager.setModePersisted('floating');
      locationService.push(PLUGIN_BASE_URL);
      return;
    }
    if (!guideUrl) {
      return;
    }
    reportAppInteraction(UserInteraction.FullScreenExit, {
      destination: 'floating',
      guide_url: guideUrl,
      guide_title: title,
    });
    // Preserve the journey tab type through the handoff so the floating
    // panel reopens it as a learning journey (with milestone navigation)
    // rather than a flat docs tab.
    const tabType = activeTab?.type === 'learning-journey' ? 'learning-journey' : 'docs';
    const saveTabs = panel.saveTabsToStorage();
    panelModeManager.setPendingGuide({
      url: guideUrl,
      title,
      // The floating panel restores this tab from storage; identify it so the
      // handoff focuses the restored tab instead of duplicating it.
      tabId: activeTab?.id,
      type: tabType,
      // Preserve synthetic packageInfo (PR-tester journeys) across the
      // fullscreen → floating handoff for the same reason as the inbound
      // direction: raw GitHub URLs aren't recognised package URLs.
      packageInfo: activeTab?.packageInfo,
    });
    await saveTabs;
    panelModeManager.setModePersisted('floating');
    locationService.push(PLUGIN_BASE_URL);
  }, [isEditorTab, guideUrl, title, activeTab?.id, activeTab?.type, activeTab?.packageInfo, panel]);

  const handleManualExit = useCallback(() => {
    void handleExitToSidebar('manual_exit');
  }, [handleExitToSidebar]);

  const courseOverviewUrl = getCourseOverviewUrl(activeTab);
  const activeCourseUrl = isCoverPage ? content?.metadata.learningJourney?.baseUrl : courseOverviewUrl;
  const lessonPosition = useMemo(
    () => (activeTab && courseOverviewUrl ? getCourseLessonPosition(activeTab, courseOverviewUrl) : undefined),
    [activeTab, courseOverviewUrl]
  );

  useEffect(() => {
    if (restorationDone && !restoringLessonRef.current && activeTab && panel.getActiveTab() === activeTab) {
      syncFullScreenCourseLocation(activeTab);
    }
  }, [restorationDone, activeTab, panel]);

  const isCourseModule =
    !isCoverPage &&
    Boolean(
      content?.metadata.learningJourney || content?.metadata.journeyManifest || content?.metadata.trackMemberBaseUrl
    );
  const returnsToLearning = isCoverPage || isCourseModule;
  const backLabel = courseOverviewUrl
    ? t('fullScreen.backToCourse', 'Back to course')
    : returnsToLearning
      ? t('fullScreen.backToLearning', 'Back to learning')
      : t('fullScreen.backToSidebar', 'Back to sidebar');
  const handleBack = useCallback(() => {
    if (returnsToLearning && activeTab) {
      void navigateToCourseOverview(panel, activeTab.id, courseOverviewUrl);
    } else {
      handleManualExit();
    }
  }, [courseOverviewUrl, activeTab, returnsToLearning, panel, handleManualExit]);

  const courseReturnPath = resolveCourseReturnPath(panelModeManager.getPriorPath());
  const tabBaseUrl = activeTab?.baseUrl;
  useEffect(() => {
    const page = sceneGraph.getAncestor(_props.model, SceneAppPage);
    const learnPage = new SceneAppPage({
      title: t('fullScreen.learn', 'Learn'),
      url: PLUGIN_BASE_URL,
      routePath: '/',
      preserveUrlKeys: [],
    });
    const catalogPage = new URL(courseReturnPath, window.location.origin).pathname
      .replace(/\/+$/, '')
      .endsWith('/browse')
      ? new SceneAppPage({
          title: t('fullScreen.exploreLearning', 'Explore learning'),
          url: courseReturnPath,
          routePath: 'browse',
          preserveUrlKeys: [],
          getParentPage: () => learnPage,
        })
      : learnPage;
    const coursePage =
      content && courseOverviewUrl
        ? new SceneAppPage({
            title: getCourseTitle(content, { title, baseUrl: tabBaseUrl }),
            url: buildFullScreenRouteUrl({
              pluginBaseUrl: PLUGIN_BASE_URL,
              fullScreenRoute: ROUTES.FullScreen,
              doc: courseOverviewUrl,
              guideType: 'learning-journey',
            }),
            routePath: ROUTES.FullScreen,
            preserveUrlKeys: [],
            getParentPage: () => catalogPage,
          })
        : catalogPage;
    page.setState({
      title: isEditorTab ? title : content?.metadata.title || title,
      hideFromBreadcrumbs: false,
      getParentPage: () => coursePage,
    });
  }, [_props.model, courseReturnPath, courseOverviewUrl, content, title, tabBaseUrl, isEditorTab]);

  useEffect(() => {
    if (!activeCourseUrl || !activeTab) {
      return;
    }
    return listenForCourseOverviewNavigation(panel, activeTab, activeCourseUrl, lessonPosition, restoreLesson);
  }, [activeCourseUrl, activeTab, lessonPosition, panel, restoreLesson]);

  // Stable ref to the latest exit-to-sidebar callback. `handleExitToSidebar`
  // only depends on `panel` (a stable useMemo'd reference) so its identity
  // rarely changes, but the ref still guards the empty-state fallback effect
  // below from re-subscribing on the odd render where it does — if that
  // landed in the same render where `hasActiveGuide` is transiently false
  // (e.g. activeTabId pointing at a tab still being swapped in), the effect
  // would spuriously fire and kick the user out of full screen.
  const handleExitToSidebarRef = useRef(handleExitToSidebar);
  // eslint-disable-next-line react-hooks/refs -- intentional latest-callback ref so the empty-state effect's deps stay limited to trigger booleans (see comment above)
  handleExitToSidebarRef.current = handleExitToSidebar;

  // Empty-state fallback: if restoration completes with nothing to show
  // and no guide is being loaded, route the user back to the sidebar so
  // they don't land on a dead full screen page. Deps are intentionally
  // limited to the actual trigger booleans — the callback is read from
  // the ref above so identity changes don't re-fire this effect.
  useEffect(() => {
    if (restorationDone && !hasActiveGuide && !isEditorTab && !guideOpenInFlightRef.current) {
      void handleExitToSidebarRef.current('empty_state_fallback');
    }
  }, [restorationDone, hasActiveGuide, isEditorTab]);

  // Symmetric counterparts to the sidebar/floating event handlers — these
  // let surface-aware components (notably the BlockEditor toolbar) ask
  // fullscreen to hand off without knowing about FullScreenPanel internals.
  useEffect(() => {
    const handleDockRequest = () => {
      void handleExitToSidebar('dock_request');
    };
    document.addEventListener('pathfinder-request-dock', handleDockRequest);
    return () => {
      document.removeEventListener('pathfinder-request-dock', handleDockRequest);
    };
  }, [handleExitToSidebar]);

  // Fired by interactive.hook.ts's executeInteractiveAction, via the
  // standalone requestSidebarHandoffAndWait() in global-state/panel-mode.ts,
  // when the user clicks "Do it" on a step whose action needs the live
  // Grafana UI — full screen has none for it to act on. Reuses the same
  // exit-to-sidebar mechanics as the manual back-arrow, just triggered by the
  // click instead of the user leaving deliberately. Reads the latest callback
  // through the ref above (not a `[handleExitToSidebar]` dep) for the same
  // reason as the empty-state effect: a same-tick dispatch (from the click's
  // own render pass) can't be handled by a stale closure. No confirmation
  // toast: the handoff is a direct result of the user's own click, not a
  // surprise the app needs to explain.
  useEffect(() => {
    const handleSidebarHandoffRequest = (event: Event) => {
      const targetPath = extractTargetPathFromEventDetail((event as CustomEvent<unknown>).detail);
      void handleExitToSidebarRef.current('content_requires_grafana_ui', targetPath);
    };
    document.addEventListener(REQUEST_SIDEBAR_HANDOFF_EVENT, handleSidebarHandoffRequest);
    return () => {
      document.removeEventListener(REQUEST_SIDEBAR_HANDOFF_EVENT, handleSidebarHandoffRequest);
    };
  }, []);

  useEffect(() => {
    // `handleSwitchToFloating` already covers both editor and guide cases
    // (with proper pending-guide handoff for both), so the event handler
    // just delegates. Without this single source of truth the event path
    // and the FullScreenLayout button could drift — the editor branch
    // previously skipped `setPendingGuide` and the layout button was
    // hidden for editor users (gated on `hasActiveGuide`, which excludes
    // the editor tab).
    document.addEventListener('pathfinder-request-pop-out', handleSwitchToFloating);
    return () => {
      document.removeEventListener('pathfinder-request-pop-out', handleSwitchToFloating);
    };
  }, [handleSwitchToFloating]);

  // In-fullscreen swap: when something dispatches `pathfinder-request-full-screen`
  // while we're already on the fullscreen route (e.g. the BlockEditor toolbar
  // in a sidebar that's still mounted alongside fullscreen, see Issue 3), the
  // host-side handler's `setModePersisted('fullscreen')` is a no-op and the route push
  // doesn't remount us. Consume any pending guide here too so the swap still
  // happens — typically used to replace a journey with the editor or vice versa.
  //
  // Also listens for REQUEST_FULLSCREEN_GUIDE_EVENT, dispatched by every
  // My Learning full-screen launch (HomePanel.openFullScreen): @grafana/scenes
  // caches this page's SceneAppPage by pathname only (ignores ?doc=), so this
  // component is reused — not remounted — across every launch after the
  // session's first one. Without this listener, the mount effect above never
  // refires and a second launch's pending guide is silently dropped.
  useEffect(() => {
    const handleFullScreenRequest = () => {
      consumePendingGuideOnMount(panel, 'fullscreen_handoff', () => {
        guideOpenInFlightRef.current = true;
      });
    };
    document.addEventListener('pathfinder-request-full-screen', handleFullScreenRequest);
    document.addEventListener(REQUEST_FULLSCREEN_GUIDE_EVENT, handleFullScreenRequest);
    return () => {
      document.removeEventListener('pathfinder-request-full-screen', handleFullScreenRequest);
      document.removeEventListener(REQUEST_FULLSCREEN_GUIDE_EVENT, handleFullScreenRequest);
    };
  }, [panel]);

  const journeyToolbar =
    activeTab && hasPathToolbar ? (
      <LearningJourneyMilestoneToolbar
        panel={panel}
        activeTab={activeTab}
        surface="fullscreen"
        hasInteractiveProgress={hasInteractiveProgress}
        progressKey={progressKey}
        onResetGuide={handleResetGuide}
      />
    ) : null;

  const guideToolbar =
    content && hasActiveGuide && !isCoverPage && !hasPathToolbar ? (
      <LessonReaderHeader
        className={toolbarStyles.milestoneProgress}
        title={content.metadata.title || title}
        titleElement={content.metadata.hasHtmlHeading ? 'p' : 'h1'}
      >
        <GuideProgressBar contentUrl={content.url} inToolbar />
      </LessonReaderHeader>
    ) : null;
  const readerToolbar = journeyToolbar ?? guideToolbar;

  const guideType: 'learning-journey' | 'docs' | undefined = hasActiveGuide
    ? activeTab?.type === 'learning-journey'
      ? 'learning-journey'
      : 'docs'
    : undefined;

  return (
    <FullScreenLayout
      title={title}
      showTitle={!isCoverPage && !readerToolbar}
      isCourseOverview={isCoverPage}
      guideUrl={guideUrl}
      lessonPosition={lessonPosition}
      guideType={guideType}
      hasActiveGuide={hasActiveGuide}
      onExit={handleBack}
      backLabel={backLabel}
      // Show the pop-out button for both guides AND the editor — the editor
      // is poppable to floating via the same event/handler, and hiding the
      // button would create an inconsistency with the BlockEditor toolbar's
      // own "Pop out" button which dispatches the equivalent event.
      onGoFloating={popOutOffered && (hasActiveGuide || isEditorTab) ? handleSwitchToFloating : undefined}
      subHeader={readerToolbar}
      headerActions={
        isCoverPage && activeTab?.type === 'learning-journey' ? (
          <FullScreenRestartJourneyButton activeTab={activeTab} />
        ) : undefined
      }
      assistant={
        content && hasActiveGuide ? <ReaderAssistant content={content} activeTab={activeTab ?? null} /> : undefined
      }
    >
      {isEditorTab ? (
        <Suspense fallback={<SkeletonLoader type="documentation" />}>
          <BlockEditor onGuideTitleChange={(newTitle) => panel.updateEditorTabTitle(newTitle)} />
        </Suspense>
      ) : (
        <FloatingPanelContent
          fullPageOverview
          showGeneratedTitle={!readerToolbar}
          showGuideProgress={!readerToolbar}
          content={content}
          pendingAlignment={activeTab?.pendingAlignment}
          onAlignmentConfirm={activeTab ? () => void panel.confirmAlignment(activeTab.id) : undefined}
          onAlignmentCancel={activeTab ? () => panel.dismissAlignment(activeTab.id) : undefined}
          activeTab={activeTab ?? null}
          model={panel}
        />
      )}
    </FullScreenLayout>
  );
}
