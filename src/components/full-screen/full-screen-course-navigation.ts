import { locationService } from '@grafana/runtime';
import { PLUGIN_BASE_URL, ROUTES } from '../../constants';
import { isJourneyCoverPage, resolveActiveMilestoneSequence } from '../../docs-retrieval';
import { panelModeManager } from '../../global-state/panel-mode';
import { sidebarState } from '../../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { isExtensionSidebarOwnedByOther } from '../../lib/storage/extension-sidebar';
import pluginJson from '../../plugin.json';
import type { LearningJourneyTab } from '../../types/content-panel.types';
import type { ReaderPosition } from '../../types/cross-tab.types';
import { findDocPage } from '../../utils/find-doc-page';
import { buildPathfinderShareUrl, parsePathfinderDeepLink } from '../../utils/pathfinder-search-params';
import type { CombinedLearningJourneyPanel } from '../docs-panel/docs-panel';
import type { FullScreenExitReason, HistoryAction } from './full-screen-autodock';
import { resolveCourseReturnPath } from './resolve-safe-target-path';

type CourseNavigationPanel = Pick<CombinedLearningJourneyPanel, 'getActiveTab' | 'loadTab' | 'saveTabsToStorage'>;
type CourseLocation = { pathname: string; search: string; hash: string };

export function listenForCourseOverviewNavigation(
  panel: CourseNavigationPanel,
  tab: Pick<LearningJourneyTab, 'id' | 'content'>,
  overviewUrl: string,
  lessonPosition?: ReaderPosition,
  restoreLesson?: (position: ReaderPosition) => void
): () => void {
  let previous: CourseLocation = locationService.getLocation();
  return locationService.getHistory().listen((location: CourseLocation, action: HistoryAction) => {
    const sameRoute = location.pathname === previous.pathname && location.search === previous.search;
    previous = location;
    // The course breadcrumb can push the same URL while a lesson is open.
    if (sameRoute && (action !== 'PUSH' || location.hash)) {
      return;
    }
    if (location.pathname !== `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}`) {
      return;
    }
    const activeTab = panel.getActiveTab();
    const { doc, readerLesson, readerTrack } = parsePathfinderDeepLink(location.search);
    if (activeTab?.id !== tab.id || activeTab.content !== tab.content || doc !== overviewUrl) {
      return;
    }

    if (readerLesson) {
      if (
        action === 'POP' &&
        (readerLesson !== lessonPosition?.milestoneUrl || readerTrack !== lessonPosition?.trackId)
      ) {
        restoreLesson?.({ doc, milestoneUrl: readerLesson, trackId: readerTrack });
      }
    } else if (getCourseOverviewUrl(activeTab)) {
      void navigateToCourseOverview(panel, tab.id, overviewUrl);
    }
  });
}

async function exitCourseOverview(panel: CourseNavigationPanel, tabId: string): Promise<void> {
  const origin = panelModeManager.getFullScreenOrigin();
  const returnPath = resolveCourseReturnPath(origin?.path ?? null, Boolean(origin?.surface));
  const pathname = new URL(returnPath, window.location.origin).pathname.replace(/\/+$/, '');
  const returnPage =
    pathname === `${PLUGIN_BASE_URL}/${ROUTES.Browse}` ? 'explore' : pathname === PLUGIN_BASE_URL ? 'learn' : 'grafana';
  const returnSurface = returnPage === 'grafana' ? origin?.surface : undefined;

  if (returnSurface) {
    const startingLocation = locationService.getLocation();
    // The receiving surface restores the active tab and workspace from storage.
    await panel.saveTabsToStorage();
    if (
      locationService.getLocation() !== startingLocation ||
      panel.getActiveTab()?.id !== tabId ||
      panelModeManager.getFullScreenOrigin() !== origin
    ) {
      return;
    }
  }

  const destination =
    returnSurface === 'sidebar' && isExtensionSidebarOwnedByOther(pluginJson.id) ? 'floating' : returnSurface;
  panelModeManager.consumePriorPath();
  reportAppInteraction(UserInteraction.FullScreenExit, {
    destination: destination ?? 'none',
    reason: (destination ? 'manual_exit' : 'return_to_learning') satisfies FullScreenExitReason,
    return_page: returnPage,
  });
  panelModeManager.setMode(destination ?? 'sidebar');
  if (destination === 'sidebar') {
    sidebarState.setPendingOpenSource('fullscreen_handoff', 'open');
    sidebarState.openSidebar('Interactive learning');
  } else {
    sidebarState.setIsSidebarMounted(false);
  }
  locationService.push(returnPath);
}

export function getCourseLessonPosition(tab: LearningJourneyTab, courseUrl: string): ReaderPosition | undefined {
  if (!tab.content) {
    return undefined;
  }
  const trackId = tab.activeTrackId ?? undefined;
  const sequence = resolveActiveMilestoneSequence(tab.content, trackId, tab.activeTrackMilestones);
  const lesson = sequence?.milestones.find((item) => item.number === sequence.currentMilestone && !item.isLocked);
  return lesson?.url ? { doc: courseUrl, milestoneUrl: lesson.url, trackId } : undefined;
}

export function getCourseOverviewUrl(tab?: LearningJourneyTab | null): string | undefined {
  const content = tab?.content;
  if (!content || isJourneyCoverPage(content)) {
    return undefined;
  }
  const overview = content.metadata.learningJourney?.baseUrl || content.metadata.trackMemberBaseUrl;
  return overview !== content.url && overview !== (tab.currentUrl || tab.baseUrl) ? overview : undefined;
}

export function syncFullScreenCourseLocation(tab: LearningJourneyTab | null): void {
  if (!tab?.content || tab.isLoading || tab.error) {
    return;
  }
  const isCoverPage = isJourneyCoverPage(tab.content);
  const courseUrl = isCoverPage ? tab.content.metadata.learningJourney?.baseUrl : getCourseOverviewUrl(tab);
  if (!courseUrl) {
    return;
  }

  const { doc, readerLesson } = parsePathfinderDeepLink(locationService.getLocation().search);
  if (!doc || (doc !== courseUrl && doc !== tab.currentUrl && findDocPage(doc)?.url !== courseUrl)) {
    return;
  }
  const position = isCoverPage ? undefined : getCourseLessonPosition(tab, courseUrl);
  if (position || (isCoverPage && readerLesson)) {
    replaceFullScreenCourseLocation(courseUrl, position);
  }
}

function replaceFullScreenCourseLocation(doc: string, position?: ReaderPosition): void {
  const location = locationService.getLocation();
  if (location.pathname !== `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}`) {
    return;
  }

  const current = parsePathfinderDeepLink(location.search);
  const lessonUrl = position?.milestoneUrl;
  const trackId = position?.trackId;
  if (
    current.doc === doc &&
    current.type === 'learning-journey' &&
    current.readerLesson === lessonUrl &&
    current.readerTrack === trackId
  ) {
    return;
  }

  const base = new URL(window.location.origin);
  base.search = location.search;
  const url = new URL(buildPathfinderShareUrl({ base, doc, guideType: 'learning-journey', lessonUrl, trackId }));
  locationService.replace({ ...location, search: url.search });
}

export async function navigateToCourseOverview(
  panel: CourseNavigationPanel,
  tabId: string,
  overviewUrl?: string
): Promise<void> {
  if (!overviewUrl) {
    return exitCourseOverview(panel, tabId);
  }

  const startingLocation = locationService.getLocation();
  const previousContent = panel.getActiveTab()?.content;
  let loadFailed = false;
  try {
    await panel.loadTab(tabId, overviewUrl, { rejectOnError: true });
  } catch {
    loadFailed = true;
  }

  const activeTab = panel.getActiveTab();
  if (locationService.getLocation() !== startingLocation || activeTab?.id !== tabId) {
    return;
  }
  if (!loadFailed && activeTab.content === previousContent) {
    return;
  }
  if (loadFailed || !activeTab.content || !isJourneyCoverPage(activeTab.content)) {
    return exitCourseOverview(panel, tabId);
  }

  replaceFullScreenCourseLocation(overviewUrl);
}
