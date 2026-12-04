/**
 * Centralized `?doc=` / `?panelMode=` / `?kiosk_session=` deep-link handler.
 *
 * `plugin.init` fires only once — from `appPluginPostImport` in Grafana's
 * plugin importer.
 *
 * `handlePathfinderDeepLink` is idempotent and deduplicated so it can be
 * called on every navigation; `pathfinder-deep-link-loader.ts` wires it up to
 * `locationService.getHistory().listen()` for SPA navigations
 */

import { locationService } from '@grafana/runtime';

import { PLUGIN_BASE_URL, ROUTES } from '../constants';
import { logger } from '../lib/logging';
import { panelModeManager } from '../global-state/panel-mode';
import { sidebarState } from '../global-state/sidebar';
import { autoLaunchChannel } from '../global-state/auto-launch';
import { setGuideLanguageOverride } from '../global-state/guide-language';
import { validateRedirectPath } from '../security/url-validator';
import { isGuideTranslationsEnabled } from './guide-translations-enablement';
import { hasAnyPathfinderParam, parsePathfinderDeepLink, stripPathfinderParams } from './pathfinder-search-params';

export interface DeepLinkHandlerDeps {
  attemptAutoOpen: (delay?: number) => void;
}

// Dedup gate — prevents re-processing the same URL from multiple listener transports.
let lastProcessedSearch: string | null = null;
let rewritingUrl = false;

/** Test-only escape hatch — resets dedup state between assertions. */
export function __resetDeepLinkHandlerStateForTests(): void {
  lastProcessedSearch = null;
}

function rewriteCurrentUrl(mutate: (url: URL) => void, deduplicateCleanup = true): void {
  const url = new URL(window.location.href);
  mutate(url);
  // Router replacement notifies listeners synchronously, including during partial panelMode cleanup.
  rewritingUrl = true;
  try {
    const location = locationService.getLocation();
    locationService.replace({
      pathname: location.pathname,
      search: url.search,
      hash: url.hash,
      state: location.state,
    });
  } finally {
    rewritingUrl = false;
    // The async loader can deliver this cleanup notification after the synchronous guard clears.
    lastProcessedSearch = deduplicateCleanup ? url.search : null;
  }
}

function isFullScreenRoute(pathname: string): boolean {
  return pathname === `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}`;
}

/** Process Pathfinder deep-link params from the current URL. Idempotent. */
export function handlePathfinderDeepLink(deps: DeepLinkHandlerDeps): boolean {
  const search = window.location.search;
  if (rewritingUrl || !hasAnyPathfinderParam(search)) {
    return false;
  }

  const deepLink = parsePathfinderDeepLink(search);
  const { doc: docsParam, page: pageParam, source: sourceParam, type: typeParam } = deepLink;
  if (deepLink.pathfinderKiosk && !docsParam && !deepLink.controller) {
    return false;
  }
  const kioskSessionParam = deepLink.kioskSession;
  const panelModeParam = deepLink.panelMode;

  // FullScreenPanel owns doc consumption; leave the dedup gate untouched when it owns the whole request.
  const onFullScreenRoute = isFullScreenRoute(locationService.getLocation().pathname);
  if (onFullScreenRoute && panelModeParam === undefined && kioskSessionParam === undefined) {
    return false;
  }
  // Fullscreen owns doc-only cleanup, so its re-fire is inert and must not gate the next route.
  const deduplicatePanelModeCleanup = !onFullScreenRoute || kioskSessionParam !== undefined;

  if (search === lastProcessedSearch) {
    return false;
  }
  lastProcessedSearch = search;

  if (kioskSessionParam) {
    window.__pathfinderKioskSessionId = kioskSessionParam;
    window.__pathfinderKioskName = deepLink.kioskName ?? 'unknown';
  }

  if (panelModeParam === 'sidebar') {
    panelModeManager.setModePersisted('sidebar');
    rewriteCurrentUrl((url) => url.searchParams.delete('panelMode'), deduplicatePanelModeCleanup);
  } else if (panelModeParam === 'floating') {
    panelModeManager.setModePersisted('floating');
    rewriteCurrentUrl((url) => url.searchParams.delete('panelMode'), deduplicatePanelModeCleanup);
  } else if (panelModeParam === 'fullscreen') {
    panelModeManager.setModePersisted('fullscreen');
    rewriteCurrentUrl((url) => url.searchParams.delete('panelMode'));
    let target = `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}`;
    if (docsParam) {
      const fullScreenParams = new URLSearchParams();
      fullScreenParams.set('doc', docsParam);
      if (typeParam) {
        fullScreenParams.set('type', typeParam);
      }
      if (deepLink.readerLesson) {
        fullScreenParams.set('readerLesson', deepLink.readerLesson);
        if (deepLink.readerTrack) {
          fullScreenParams.set('readerTrack', deepLink.readerTrack);
        }
      }
      target += `?${fullScreenParams.toString()}`;
    }
    locationService.replace(target);
    if (docsParam && deepLink.readerLesson) {
      return true;
    }
  }

  const docOpenSource = kioskSessionParam ? 'kiosk_session' : sourceParam || 'url_param';

  if (!docsParam || onFullScreenRoute) {
    return panelModeParam !== undefined || kioskSessionParam !== undefined;
  }

  // Capture before the async import so listener re-fires don't mutate these.
  const ctx = {
    docsParam,
    pageParam,
    typeParam,
    docOpenSource,
    // FullScreenPanel opens the doc itself and skips this launch, so its override would wait for the next guide.
    guideLang: panelModeParam === 'fullscreen' ? undefined : deepLink.guideLang,
  };

  import('./find-doc-page')
    .then(({ findDocPage }) => {
      const docsPage = findDocPage(ctx.docsParam);

      // SECURITY: page only processed when doc is also present (not a general redirector).
      const rawRedirectTarget = ctx.pageParam || (kioskSessionParam ? undefined : docsPage?.targetPage);
      const redirectTarget = rawRedirectTarget ? validateRedirectPath(rawRedirectTarget) : null;

      if (!docsPage) {
        logger.warn('Could not parse doc param', {
          docsParam: ctx.docsParam,
          supportedFormats:
            '- Supported formats: api:<resourceName>, bundled:<id>, interactive-learning.grafana.net/..., /docs/..., https://grafana.com/docs/...',
        });
        rewriteCurrentUrl(stripPathfinderParams);
        sidebarState.setPendingOpenSource(ctx.docOpenSource, 'auto_open');
        deps.attemptAutoOpen(200);
        return;
      }

      const needsRedirect = redirectTarget && redirectTarget !== locationService.getLocation().pathname;
      const currentMode = panelModeManager.getMode();
      const isFloatingMode = currentMode === 'floating';
      const isFullScreenMode = currentMode === 'fullscreen';

      sidebarState.setPendingOpenSource(ctx.docOpenSource, 'auto_open');

      if (needsRedirect) {
        locationService.replace(redirectTarget);
        lastProcessedSearch = null;
      } else {
        rewriteCurrentUrl(stripPathfinderParams);
      }

      // Floating/fullscreen panels mount on their own; don't open a second sidebar.
      if (!isFloatingMode && !isFullScreenMode) {
        deps.attemptAutoOpen(needsRedirect ? 500 : 200);
      }

      installAutoLaunchOnMount(
        {
          url: docsPage.url,
          title: docsPage.title,
          // ?type= wins over URL-based classification (package URLs misclassify as 'interactive').
          type: ctx.typeParam === 'learning-journey' ? 'learning-journey' : docsPage.type,
          source: ctx.docOpenSource,
        },
        ctx.guideLang
      );
    })
    .catch((err) => {
      lastProcessedSearch = null;
      logger.error('[Pathfinder] Failed to load find-doc-page chunk', { error: err });
      sidebarState.setPendingOpenSource(ctx.docOpenSource, 'auto_open');
      deps.attemptAutoOpen(200);
      setTimeout(() => {
        locationService.replace('/');
      }, 300);
    });

  return true;
}

/** Register a location listener that re-runs the handler on every SPA navigation. */
/** Emit the auto-launch onto `autoLaunchChannel` once whichever panel surface mounts first. */
function installAutoLaunchOnMount(
  detail: { url: string; title: string; type: string; source: string },
  guideLang: string | undefined
): void {
  let autoLaunched = false;
  const dispatch = () => {
    if (autoLaunched) {
      return;
    }
    autoLaunched = true;
    window.removeEventListener('pathfinder-sidebar-mounted', dispatch);
    document.removeEventListener('pathfinder-panel-mounted', dispatch);

    document.dispatchEvent(new CustomEvent('pathfinder-auto-launch-pending'));

    setTimeout(() => {
      // If the surface unmounted during the delay, skip the emit — the channel
      // latches, so a stale value would replay on a later manual open.
      if (!sidebarState.getIsSidebarMounted()) {
        return;
      }
      // Set only when the guide is about to open: an override bound to the next guide must not outlive a skipped launch.
      if (guideLang !== undefined && isGuideTranslationsEnabled()) {
        setGuideLanguageOverride(guideLang, null, { fromLink: true });
      }
      autoLaunchChannel.emit(detail);
    }, 500);
  };

  window.addEventListener('pathfinder-sidebar-mounted', dispatch, { once: true });
  document.addEventListener('pathfinder-panel-mounted', dispatch, { once: true });

  if (sidebarState.getIsSidebarMounted()) {
    dispatch();
  }
}
