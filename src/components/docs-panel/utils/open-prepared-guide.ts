import { locationService } from '@grafana/runtime';
import { sidebarState } from '../../../global-state/sidebar';
import { guideLaunchStore } from '../../../global-state/guide-launch';
import { linkInterceptionState } from '../../../global-state/link-interception';
import { isLiveSessionActive } from '../../../global-state/live-session';
import { panelModeManager, type PendingGuide } from '../../../global-state/panel-mode';
import { isExtensionSidebarOwnedByOther } from '../../../lib/storage/extension-sidebar';
import {
  AUTO_OPEN_DOCS_EVENT,
  REQUEST_FLOATING_GUIDE_EVENT,
  REQUEST_FULLSCREEN_GUIDE_EVENT,
} from '../../../lib/event-names';
import {
  ALLOWED_GRAFANA_DOCS_HOSTNAMES,
  ALLOWED_INTERACTIVE_LEARNING_HOSTNAMES,
  PLUGIN_BASE_URL,
  ROUTES,
} from '../../../constants';
import { reportAppInteraction, UserInteraction } from '../../../lib/analytics';
import { buildFullScreenRouteUrl } from '../../../utils/pathfinder-search-params';
import pluginJson from '../../../plugin.json';
import { guideSource } from '../../../lib/guide-diagnostics';
import bundledRepository from '../../../bundled-interactives/repository.json';
import { parseUrlSafely } from '../../../security/url-validator';
import { cancelCatalogActivation } from '../../../global-state/package-browser';
import type { PreparedGuideLaunch } from './prepare-guide-launch';

function publicLaunchUrl(url: string): string | undefined {
  if (url.startsWith('bundled:')) {
    const id = url.slice('bundled:'.length).split('/')[0] ?? '';
    return Object.hasOwn(bundledRepository, id) ? url : undefined;
  }
  const parsed = parseUrlSafely(url);
  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    ![...ALLOWED_GRAFANA_DOCS_HOSTNAMES, ...ALLOWED_INTERACTIVE_LEARNING_HOSTNAMES].includes(parsed.hostname)
  ) {
    return undefined;
  }
  parsed.username = '';
  parsed.password = '';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

function reportSurfaceChoice(
  surface: 'sidebar' | 'floating' | 'fullscreen',
  launch: Pick<PreparedGuideLaunch, 'url' | 'source' | 'packageInfo' | 'requiresGrafanaUi'>
): void {
  const contentUrl =
    guideSource(launch.url) === 'app-platform' || launch.packageInfo?.repository === 'app-platform'
      ? undefined
      : publicLaunchUrl(launch.url);
  reportAppInteraction(UserInteraction.GuideLaunchSurfaceChosen, {
    surface,
    source: launch.source,
    requires_grafana_ui: launch.requiresGrafanaUi,
    ...(contentUrl ? { content_url: contentUrl } : {}),
  });
}

function pendingGuideFrom(launch: PreparedGuideLaunch): PendingGuide {
  return {
    url: launch.url,
    title: launch.title,
    type: launch.type,
    packageInfo: launch.packageInfo,
    preparedContent: launch.preparedContent,
    source: launch.source,
  };
}

function isOnFullScreenPage(): boolean {
  return locationService.getLocation().pathname === `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}`;
}

/** The full-screen page has no Grafana UI beside it, so go back to the page the reader came from. */
function leaveFullScreenPage(): void {
  if (isOnFullScreenPage()) {
    locationService.push(panelModeManager.consumePriorPath() ?? PLUGIN_BASE_URL);
  }
}

function openBesideGrafana(launch: PreparedGuideLaunch): void {
  if (isExtensionSidebarOwnedByOther(pluginJson.id) || panelModeManager.getMode() === 'floating') {
    reportSurfaceChoice('floating', launch);
    panelModeManager.setPendingGuide(pendingGuideFrom(launch));
    panelModeManager.setModeTransient('floating');
    document.dispatchEvent(new CustomEvent(REQUEST_FLOATING_GUIDE_EVENT));
    leaveFullScreenPage();
    return;
  }

  reportSurfaceChoice('sidebar', launch);
  panelModeManager.setModeTransient('sidebar');

  // Only the opaque key crosses the public event channel.
  const launchKey = guideLaunchStore.stage({
    url: launch.url,
    preparedContent: launch.preparedContent,
    packageInfo: launch.packageInfo,
  });
  // A mounted sidebar cancels the event; the mounted flag alone is also set by the full-screen reader.
  const delivered = !document.dispatchEvent(
    new CustomEvent(AUTO_OPEN_DOCS_EVENT, {
      cancelable: true,
      detail: { url: launch.url, title: launch.title, source: launch.source, launchKey },
    })
  );
  if (!delivered) {
    sidebarState.setPendingOpenSource(launch.source);
    sidebarState.openSidebar('Interactive learning', {
      url: launch.url,
      title: launch.title,
      timestamp: Date.now(),
    });
    linkInterceptionState.addToQueue({
      url: launch.url,
      title: launch.title,
      timestamp: Date.now(),
      launchKey,
    });
  }
  leaveFullScreenPage();
}

/** Remembers the page and reader surface to return to. A launch from full screen keeps the first one. */
function captureFullScreenOrigin(): void {
  if (isOnFullScreenPage()) {
    return;
  }
  const { pathname, search, hash } = locationService.getLocation();
  const mode = panelModeManager.getMode();
  const isReaderOpen = mode === 'floating' || (mode === 'sidebar' && sidebarState.getIsSidebarMounted());
  panelModeManager.capturePriorPath(pathname + search + hash, isReaderOpen ? mode : undefined);
}

function openFullScreen(launch: PreparedGuideLaunch): void {
  reportSurfaceChoice('fullscreen', launch);
  panelModeManager.setPendingGuide(pendingGuideFrom(launch));
  captureFullScreenOrigin();
  panelModeManager.setModeTransient('fullscreen');
  document.dispatchEvent(new CustomEvent(REQUEST_FULLSCREEN_GUIDE_EVENT));
  locationService.push(
    buildFullScreenRouteUrl({
      pluginBaseUrl: PLUGIN_BASE_URL,
      fullScreenRoute: ROUTES.FullScreen,
      doc: launch.url,
      guideType: launch.type,
    })
  );
}

export function openPreparedGuide(launch: PreparedGuideLaunch): void {
  cancelCatalogActivation();
  // Full screen closes the sidebar, and a live session ends with it.
  if (launch.requiresGrafanaUi || isLiveSessionActive()) {
    openBesideGrafana(launch);
  } else {
    openFullScreen(launch);
  }
}
