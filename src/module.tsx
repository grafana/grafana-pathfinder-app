import { AppPlugin, type AppRootProps, PluginExtensionPoints, useRestrictedGrafanaApis } from '@grafana/data';
import { config } from '@grafana/runtime';
import React, { useEffect } from 'react';
import { closeEchoSubscriptions, installEchoSubscriptions } from './lib/achievement-echo';
import { reportAppInteraction, UserInteraction } from './lib/analytics';
import { toAnalyticsValue } from './lib/analytics-values';
import { logger } from './lib/logging';
import { retryChunkImport } from './lib/retry-chunk-import';
import { isPlayPublicCatalogHost } from './lib/play-public-catalog';
import { createTranslatedComponent } from './components/App/TranslatedComponent';
import { FloatingPathfinderLoading } from './components/floating-pathfinder/FloatingPathfinderLoading';
import { PathfinderSkeleton } from './components/PathfinderSkeleton';
import { ensurePluginTranslations } from './lib/plugin-translations';
import pluginJson from './plugin.json';
import { initializeConfiguredSurfaces } from './utils/configured-bootstrap';
// Direct file import, not the ./docs-retrieval barrel: the barrel statically
// imports the whole content-fetcher orchestrator (zod, dompurify, the bundled
// guide index), which would land in module.js. createCompositeResolver is
// deferred behind a dynamic import below for the same reason.
import { setPackageResolverFactory } from './docs-retrieval/content-fetcher/package-resolver-registry';
import { PANEL_MODE_CHANGE_EVENT } from './lib/event-names';
import { linkInterceptionState } from './global-state/link-interception';
import { sidebarState } from 'global-state/sidebar';
import { panelModeManager } from './global-state/panel-mode';
import { setExtensionSidebarApi } from './lib/extension-sidebar-placement';
import { suggestionState } from './global-state/suggestion';
import { handlePathfinderDeepLink, installDeepLinkNavListener } from './utils/pathfinder-deep-link-loader';
import { parseControllerPairingHash, parsePathfinderDeepLink } from './utils/pathfinder-search-params';
import {
  clearExtensionSidebarDocked,
  parseExtensionSidebarDocked,
  isExtensionSidebarOwnedByPathfinder,
} from './lib/storage/extension-sidebar';
// Surgical import (not the ./lib/telemetry barrel): module.tsx is the entry
// point, and the barrel would pull the whole telemetry package into module.js.
import {
  reportPathfinderSurface,
  reportPathfinderSurfaceClosed,
  isPathfinderOpen,
  hasReportedPathfinderSurface,
  onPathfinderSurfaceChange,
} from './lib/telemetry/surface';

// Echo events are never replayed, so the subscription must exist before any await (RFC §5.6).
installEchoSubscriptions();

// Buffer pathfinder-suggest events that arrive before async init completes.
// Registered synchronously (before any await) so events from faster-loading
// apps are never lost. Replayed or discarded after experiment state is known.
const pendingSuggestEvents: Array<{ event: CustomEvent; pathname: string }> = [];
const earlySuggestListener = ((event: CustomEvent) => {
  pendingSuggestEvents.push({ event, pathname: window.location.pathname });
}) as EventListener;
document.addEventListener('pathfinder-suggest', earlySuggestListener);

const startupLink = parsePathfinderDeepLink(window.location.search);
if (startupLink.pathfinderKiosk && !startupLink.doc && !startupLink.controller) {
  void ensurePluginTranslations()
    .then(() => retryChunkImport(() => import('./components/kiosk/KioskOverlay')))
    .catch((error: unknown) => logger.exception(error, { source: 'Kiosk preload' }));
}

// The settings stack behind the enablement decision stays out of module.js;
// started before the OpenFeature wait so both chunks download in parallel.
const enablementModules = Promise.all([
  import('./hooks/usePathfinderPluginConfig'),
  import('./utils/pathfinder-enablement'),
]);

// Initialize OpenFeature provider for dynamic feature flag evaluation
// This connects to the Multi-Tenant Feature Flag Service (MTFF) in Grafana Cloud
// Uses dynamic import so the SDK stays out of the entry-point bundle
try {
  const { initializeOpenFeature } = await import('./utils/openfeature');
  await initializeOpenFeature();

  // Late-bind the active-experiments provider to analytics (breaks the static import chain)
  const { getActiveExperiments } = await import('./utils/experiments/active-experiments');
  const { bindExperimentsProvider } = await import('./lib/analytics');
  bindExperimentsProvider(getActiveExperiments);
} catch (e) {
  logger.exception(e, { source: 'OpenFeature init' });
}

// Experiments + config-driven auto-open (dynamic imports keep zod/user-storage
// out of module.js).
const { createExperimentDebugger, enrollInteractiveLearningBannerExperiment, subscribeToEnrollment } =
  await import('./utils/experiments');
const { attemptAutoOpen, getAutoOpenFeatureFlag, getCurrentPath, setupConfigAutoOpen } =
  await import('./utils/sidebar-auto-open');
const { getFeatureFlagValue, getNumberFlagValue } = await import('./utils/openfeature');

const [
  { readPathfinderStartupPreference, waitForPathfinderPluginConfig },
  { resolvePathfinderAvailability, getPathfinderStartupDecision, isImageRendererSession },
] = await enablementModules;

const remotelyEnabled =
  getFeatureFlagValue('pathfinder.enabled', true) && !isImageRendererSession(config.bootData.user?.authenticatedBy);
if (remotelyEnabled) {
  const { discoverSdkBackend } = await import('./lib/backend-routes');
  await discoverSdkBackend();
}
const pathfinderAvailability = await resolvePathfinderAvailability(remotelyEnabled, readPathfinderStartupPreference);
const pathfinderEnabled = pathfinderAvailability === 'enabled';
const SIDEBAR_COMPONENT_TITLE = 'Interactive learning';

// Telemetry chunk retries must never delay plugin registration.
void (async () => {
  if (!getFeatureFlagValue('pathfinder.frontend-telemetry', true)) {
    return;
  }
  const { initFaro, resolveSessionReplayOptions } = await retryChunkImport(() => import('./lib/faro'));
  const { stampSessionExperiments } = await retryChunkImport(() => import('./lib/telemetry/session'));
  subscribeToEnrollment(stampSessionExperiments);
  await initFaro(
    resolveSessionReplayOptions(
      getFeatureFlagValue('pathfinder.session-replay', true),
      getNumberFlagValue('pathfinder.session-replay-sampling-rate', 1)
    )
  );
  if (pathfinderEnabled) {
    void retryChunkImport(() => import('./utils/experiments/help-button-attention'))
      .then(async ({ startHelpButtonExperiment }) => {
        const stopHelpButtonExperiment = await startHelpButtonExperiment();
        window.addEventListener('pagehide', stopHelpButtonExperiment, { once: true });
      })
      .catch((error: unknown) => logger.exception(error, { source: 'Help button experiment init' }));
    void retryChunkImport(() => import('./utils/experiments/auto-open-guide'))
      .then(async ({ startAutoOpenGuideExperiment }) => {
        const stopAutoOpenGuideExperiment = await startAutoOpenGuideExperiment();
        window.addEventListener('pagehide', stopAutoOpenGuideExperiment, { once: true });
      })
      .catch((error: unknown) => logger.exception(error, { source: 'Auto-open guide experiment init' }));
  }
  const { recordStartupSettings } = await retryChunkImport(() => import('./lib/telemetry/facade'));
  const record = () => {
    const { durationMs, outcome } = getPathfinderStartupDecision();
    recordStartupSettings(durationMs, outcome);
  };
  if (hasReportedPathfinderSurface() && isPathfinderOpen()) {
    record();
  } else {
    const unsubscribe = onPathfinderSurfaceChange((surface) => {
      if (surface !== 'closed') {
        unsubscribe();
        record();
      }
    });
  }
})().catch((error: unknown) => logger.exception(error, { source: 'Faro init' }));

createExperimentDebugger();

if (isExtensionSidebarOwnedByPathfinder(pluginJson.id, SIDEBAR_COMPONENT_TITLE)) {
  const persistedMode = panelModeManager.getMode();
  if (!pathfinderEnabled || persistedMode === 'floating' || persistedMode === 'fullscreen') {
    clearExtensionSidebarDocked();
  } else {
    sidebarState.setPendingOpenSource('browser_restore', 'restore');
  }
}

const LazyApp = createTranslatedComponent(() => import('./components/App/App'));
const LazyPathfinderDisabled = createTranslatedComponent(async () => ({
  default: (await import('./components/App/PathfinderDisabled')).PathfinderDisabled,
}));
// The sidebar loads in a skeleton of itself, docked or floating, as the Assistant does; floating, a failed load
// shows its retry in the floating window too.
const LazyContextPanel = createTranslatedComponent(() => import('./components/App/ContextPanel'), {
  fallback: ({ presentation }) =>
    presentation === 'floating' ? <FloatingPathfinderLoading /> : <PathfinderSkeleton reason="suspense" />,
  errorFrame: ({ presentation }, alert) =>
    presentation === 'floating' ? <FloatingPathfinderLoading error={alert} /> : alert,
});
const LazyAppConfig = createTranslatedComponent(() => import('./components/AppConfig/AppConfig'));
const LazyTermsAndConditions = createTranslatedComponent(() => import('./components/AppConfig/TermsAndConditions'));
const LazyInteractiveFeatures = createTranslatedComponent(() => import('./components/AppConfig/InteractiveFeatures'));
const LazyGuideReaderOverlay = createTranslatedComponent(async () => ({
  default: (await import('./components/guide-reader/GuideReaderOverlay')).GuideReaderOverlay,
}));
const LazyFloatingPanelManager = createTranslatedComponent(async () => ({
  default: (await import('./components/floating-panel/FloatingPanelManager')).FloatingPanelManager,
}));

// Older cores ship no hook; the module-level answer above covers them.
const useRestrictedApis: () => { extensionSidebar?: unknown } | undefined =
  typeof useRestrictedGrafanaApis === 'function' ? useRestrictedGrafanaApis : () => undefined;

const App = (props: AppRootProps) => (pathfinderEnabled ? <LazyApp {...props} /> : <LazyPathfinderDisabled />);

const plugin = new AppPlugin<{}>()
  .setRootPage(App)
  .addConfigPage({
    title: 'Configuration',
    body: LazyAppConfig,
    id: 'configuration',
  })
  .addConfigPage({
    title: 'Recommendations',
    body: LazyTermsAndConditions,
    id: 'recommendations-config',
  })
  .addConfigPage({
    title: 'Interactive features',
    body: LazyInteractiveFeatures,
    id: 'interactive-features',
  });

// Core's placement API docks Pathfinder on any edge, beside another plugin's sidebar. Core answers once, after the
// module loads; older cores have no `onRestrictedApis`, and Pathfinder then docks on the right as before.
if (typeof plugin.onRestrictedApis === 'function') {
  plugin.onRestrictedApis((apis) => setExtensionSidebarApi(apis.extensionSidebar));
}

plugin.init = function () {
  if (!pathfinderEnabled) {
    closeEchoSubscriptions();
    return;
  }

  const achievementsEnabled = getFeatureFlagValue('pathfinder.achievements', false);
  if (!achievementsEnabled) {
    closeEchoSubscriptions();
  }
  // Grafana does not await init; navigation listeners must register synchronously.
  // The achievements observer arms first so the recorder's startup replay reaches it as well.
  void Promise.all([
    achievementsEnabled
      ? retryChunkImport(() => import('./completion-records/achievements/achievement-events-hook')).catch((err) => {
          logger.error('[Pathfinder] Failed to arm achievement events', { error: err });
          return null;
        })
      : null,
    retryChunkImport(() => import('./completion-records/completion-write-hook')),
  ])
    .then(([achievements, { armCompletionWriteHook }]) => {
      achievements?.armAchievementEvents();
      armCompletionWriteHook();
    })
    .catch((err) => logger.error('[Pathfinder] Failed to arm completion-write hook', { error: err }));

  if (achievementsEnabled) {
    void ensurePluginTranslations()
      .then(() => retryChunkImport(() => import('./components/Achievements/mount-announcement-host')))
      .then(({ mountAchievementAnnouncementHost }) => mountAchievementAnnouncementHost())
      .catch((err) => logger.error('[Pathfinder] Failed to mount achievement announcements', { error: err }));
  }

  setPackageResolverFactory(async () => {
    if (isPlayPublicCatalogHost() && !window.__pathfinderPluginConfig) {
      return (await import('./package-engine/composite-resolver')).createPublicCatalogResolver();
    }
    const config = await waitForPathfinderPluginConfig();
    return (await import('./package-engine/composite-resolver')).createCompositeResolver(config);
  });

  // Capture deep-link parameters before the handler strips them from the URL.
  const {
    doc: docsParam,
    controller: controllerParam,
    controllerMilestone,
    controllerTrack,
  } = parsePathfinderDeepLink(window.location.search);
  const controllerPairing = parseControllerPairingHash(window.location.hash);
  if (controllerPairing && window.location.hash) {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.hash = '';
    window.history.replaceState(window.history.state, document.title, cleanUrl.toString());
  }

  const controllerRequested = Boolean(docsParam && controllerParam && controllerPairing);
  void initializeConfiguredSurfaces(
    waitForPathfinderPluginConfig(),
    { pathfinderEnabled, controllerRequested, hasDoc: Boolean(docsParam) },
    {
      applySettings: (resolved) => {
        linkInterceptionState.setInterceptionEnabled(
          getFeatureFlagValue('pathfinder.intercept-docs-links', false) || resolved.interceptGlobalDocsLinks
        );
        setPackageResolverFactory(() =>
          import('./package-engine/composite-resolver').then((m) => m.createCompositeResolver(resolved))
        );
      },
      mountController: () => {
        if (!docsParam || !controllerPairing) {
          return;
        }
        if (!document.getElementById('pathfinder-controller-root')) {
          // Claim the mount before importing so repeated init cannot race it.
          const container = document.createElement('div');
          container.id = 'pathfinder-controller-root';
          document.body.appendChild(container);
          reportPathfinderSurface('controller');
          retryChunkImport(() => import('./lib/create-root-compat'))
            .then(async ({ createCompatRoot }) => {
              const root = await createCompatRoot(container);
              root.render(
                React.createElement(LazyGuideReaderOverlay, {
                  doc: docsParam,
                  mode: 'controller',
                  controllerPairing,
                  initialMilestoneUrl: controllerMilestone,
                  initialTrackId: controllerTrack,
                })
              );
            })
            .catch((err) => {
              logger.error('[Pathfinder] Failed to load interactive controller', { error: err });
              container.remove();
              reportPathfinderSurfaceClosed('controller');
            });
        }
      },
      mountExecutor: () => {
        if (!document.getElementById('pathfinder-pairing-banner-root')) {
          const bannerContainer = document.createElement('div');
          bannerContainer.id = 'pathfinder-pairing-banner-root';
          document.body.appendChild(bannerContainer);
          Promise.all([import('./integrations/cross-tab/PairingRequestBanner'), import('./lib/create-root-compat')])
            .then(async ([{ PairingRequestBanner }, { createCompatRoot }]) => {
              const root = await createCompatRoot(bannerContainer);
              root.render(React.createElement(PairingRequestBanner));
            })
            .catch((err) => {
              logger.error('[Pathfinder] Failed to load pairing banner', { error: err });
              bannerContainer.remove();
            });
        }
        retryChunkImport(() => import('./integrations/cross-tab/live-tab-executor'))
          .then(({ installLiveTabExecutor }) => installLiveTabExecutor())
          .catch((err) => logger.error('[Pathfinder] Failed to load cross-tab executor', { error: err }));
      },
      mountKiosk: (config) => {
        if (config.enableKioskMode) {
          window.__pathfinderKioskConfig = { rulesUrl: config.kioskRulesUrl };
          document.dispatchEvent(new CustomEvent('pathfinder-kiosk-ready'));
        }
        if (document.getElementById('pathfinder-kiosk-root')) {
          return;
        }
        const container = document.createElement('div');
        container.id = 'pathfinder-kiosk-root';
        document.body.appendChild(container);
        import('./components/kiosk/KioskModeManager')
          .then(async ({ KioskModeManager }) => {
            const { createCompatRoot } = await import('./lib/create-root-compat');
            const root = await createCompatRoot(container);
            root.render(React.createElement(KioskModeManager, { rulesUrl: config.kioskRulesUrl }));
          })
          .catch((err) => {
            container.remove();
            logger.error('[Pathfinder] Failed to load kiosk mode', { error: err });
          });
      },
      setupAutoOpen: (config) => {
        setupConfigAutoOpen({
          currentPath: getCurrentPath(),
          featureFlagEnabled: getAutoOpenFeatureFlag(),
          pluginConfig: config,
        });
      },
    }
  ).catch((error) => logger.error('[Pathfinder] Failed to initialize configured surfaces', { error }));

  // A controller request must never become a live executor or ordinary docs tab.
  if (controllerRequested) {
    return;
  }

  const deepLinkDeps = {
    attemptAutoOpen,
  };

  handlePathfinderDeepLink(deepLinkDeps);
  installDeepLinkNavListener(deepLinkDeps);

  // Lazy mounting avoids loading floating-panel chunks until the mode needs them.
  const mountFloatingPanel = () => {
    if (document.getElementById('pathfinder-floating-root')) {
      return;
    }
    const container = document.createElement('div');
    container.id = 'pathfinder-floating-root';
    document.body.appendChild(container);
    retryChunkImport(() => import('./lib/create-root-compat'))
      .then(async ({ createCompatRoot }) => {
        const root = await createCompatRoot(container);
        root.render(React.createElement(LazyFloatingPanelManager));
      })
      .catch((err) => {
        container.remove();
        logger.error('[Pathfinder] Failed to load floating panel', { error: err });
      });
  };

  if (panelModeManager.getMode() === 'floating') {
    mountFloatingPanel();
  }

  document.addEventListener(PANEL_MODE_CHANGE_EVENT, ((e: CustomEvent<{ mode: string }>) => {
    if (e.detail.mode === 'floating') {
      mountFloatingPanel();
    }
  }) as EventListener);
};

export { plugin };

if (pathfinderEnabled) {
  plugin.addComponent({
    targets: `grafana/extension-sidebar/v0-alpha`,
    title: SIDEBAR_COMPONENT_TITLE,
    description: 'Opens Interactive learning',
    component: function ContextSidebar(props: { extensionSidebarPresentation?: unknown }) {
      // The sidebar renders inside core's provider, so it hands over the API too, in case the load-time answer came
      // before core had it.
      const extensionSidebarApi = useRestrictedApis()?.extensionSidebar;
      useEffect(() => {
        if (extensionSidebarApi) {
          setExtensionSidebarApi(extensionSidebarApi);
        }
      }, [extensionSidebarApi]);

      // Process queued docs links when sidebar mounts
      useEffect(() => {
        sidebarState.setIsSidebarMounted(true);
        // The docked sidebar opens via Grafana's extension bus, not setMode —
        // this mount is the only reliable "sidebar is active" signal.
        reportPathfinderSurface('sidebar');

        // Enrollment is deliberately here and not at boot: reading the flag emits the
        // exposure event, so this seam is what makes it mean "first sidebar open".
        enrollInteractiveLearningBannerExperiment();

        // Track sidebar open via component mount
        // consumePendingOpenSource() returns { source, action } set before opening
        const { source, action } = sidebarState.consumePendingOpenSource();

        reportAppInteraction(UserInteraction.DocsPanelInteraction, {
          action,
          source: source === 'learning-hub' ? toAnalyticsValue(source) : source,
        });

        // Fire custom event when sidebar component mounts
        const mountEvent = new CustomEvent('pathfinder-sidebar-mounted', {
          detail: {
            timestamp: Date.now(),
          },
        });
        window.dispatchEvent(mountEvent);

        return () => sidebarState.closeSidebar();
      }, []);

      // Core says whether it floats the sidebar; older cores pass nothing, which is docked.
      return (
        <LazyContextPanel presentation={props.extensionSidebarPresentation === 'floating' ? 'floating' : 'docked'} />
      );
    },
  });

  plugin.addLink({
    title: 'Open Interactive learning',
    description: 'Open Interactive learning',
    targets: [PluginExtensionPoints.CommandPalette],
    onClick: () => {
      sidebarState.setPendingOpenSource('command_palette');
      sidebarState.openSidebar(SIDEBAR_COMPONENT_TITLE, {
        origin: 'command_palette',
        timestamp: Date.now(),
      });
    },
  });

  plugin.addLink({
    title: 'Need help?',
    description: 'Get help with Grafana',
    targets: [PluginExtensionPoints.CommandPalette],
    onClick: () => {
      sidebarState.setPendingOpenSource('command_palette_help');
      sidebarState.openSidebar(SIDEBAR_COMPONENT_TITLE, {
        origin: 'command_palette_help',
        timestamp: Date.now(),
      });
    },
  });

  plugin.addLink({
    title: 'Learn Grafana',
    description: 'Learn how to use Grafana',
    targets: [PluginExtensionPoints.CommandPalette],
    onClick: () => {
      sidebarState.setPendingOpenSource('command_palette_learn');
      sidebarState.openSidebar(SIDEBAR_COMPONENT_TITLE, {
        origin: 'command_palette_learn',
        timestamp: Date.now(),
      });
    },
  });

  plugin.addLink({
    targets: `grafana/extension-sidebar/v0-alpha`,
    title: 'Documentation-Link',
    description: 'Opens Interactive learning',
    configure: () => {
      return {
        icon: 'question-circle',
        description: 'Opens Interactive learning',
        title: SIDEBAR_COMPONENT_TITLE,
      };
    },
    onClick: () => {},
  });

  // Swap in the real suggest handler and replay any buffered events
  const realSuggestHandler = ((event: CustomEvent) => {
    handlePathfinderSuggest(event);
  }) as EventListener;
  document.removeEventListener('pathfinder-suggest', earlySuggestListener);
  document.addEventListener('pathfinder-suggest', realSuggestHandler);

  for (const { event: buffered, pathname } of pendingSuggestEvents) {
    if (buffered.detail) {
      buffered.detail._buffered = true;
    }
    handlePathfinderSuggest(buffered, pathname);
  }
  pendingSuggestEvents.length = 0;
} else {
  const rejectSuggestion = ((event: CustomEvent) => {
    if (event.detail) {
      event.detail.status = 'rejected';
      event.detail.reason = 'pathfinder_disabled';
    }
  }) as EventListener;
  document.removeEventListener('pathfinder-suggest', earlySuggestListener);
  document.addEventListener('pathfinder-suggest', rejectSuggestion);
  pendingSuggestEvents.forEach(({ event }) => rejectSuggestion(event));
  pendingSuggestEvents.length = 0;
}

// ============================================================================
// PATHFINDER-SUGGEST EVENT HANDLER
// ============================================================================

/**
 * Handles external app suggestion events to open the sidebar with featured content.
 * Sets detail.status ('accepted' | 'rejected') and detail.reason so the caller
 * can read the result synchronously after dispatchEvent returns.
 *
 * The "already opened" flag is deferred until the sidebar actually mounts
 * (via the pathfinder-sidebar-mounted event) so the flag is never burned
 * if the sidebar fails to open for any reason.
 */
function handlePathfinderSuggest(event: CustomEvent, pathname = window.location.pathname): void {
  const detail = event.detail;
  if (!detail) {
    logger.warn('[Pathfinder] pathfinder-suggest event missing detail');
    return;
  }
  if (!Array.isArray(detail.suggestions)) {
    logger.warn('[Pathfinder] pathfinder-suggest event missing suggestions array');
    detail.status = 'rejected';
    detail.reason = 'invalid_payload';
    return;
  }

  const valid = detail.suggestions.filter(
    (s: unknown) =>
      s &&
      typeof s === 'object' &&
      typeof (s as Record<string, unknown>).title === 'string' &&
      typeof (s as Record<string, unknown>).url === 'string'
  );

  if (valid.length === 0) {
    logger.warn('[Pathfinder] pathfinder-suggest event had no valid suggestions (need title + url)');
    detail.status = 'rejected';
    detail.reason = 'no_valid_suggestions';
    return;
  }

  // Check if another plugin is occupying the sidebar
  const docked = parseExtensionSidebarDocked();
  if (docked?.pluginId && docked.pluginId !== pluginJson.id) {
    logger.warn('[Pathfinder] pathfinder-suggest rejected: sidebar occupied by', { pluginId: docked.pluginId });
    detail.status = 'rejected';
    detail.reason = 'sidebar_in_use';
    return;
  }

  const buffered = detail._buffered === true;

  const groupTitle = typeof detail.groupTitle === 'string' ? detail.groupTitle.trim() : '';
  suggestionState.setSuggestions(valid, groupTitle ? { groupTitle, pathname } : undefined);

  const suggestedTitles = valid.map((s: Record<string, unknown>) => s.title).join(', ');
  const suggestedUrls = valid.map((s: Record<string, unknown>) => s.url).join(', ');

  // If Pathfinder is already docked, just update the featured zone without re-opening
  if (sidebarState.getIsSidebarMounted()) {
    reportAppInteraction(UserInteraction.DocsPanelInteraction, {
      action: 'suggest',
      source: 'external_app',
      suggestion_count: valid.length,
      suggested_titles: suggestedTitles,
      suggested_urls: suggestedUrls,
      sidebar_already_open: true,
      buffered,
    });
    detail.status = 'accepted';
    return;
  }

  reportAppInteraction(UserInteraction.DocsPanelInteraction, {
    action: 'suggest',
    source: 'external_app',
    suggestion_count: valid.length,
    suggested_titles: suggestedTitles,
    suggested_urls: suggestedUrls,
    sidebar_already_open: false,
    buffered,
  });
  sidebarState.setPendingOpenSource('external_suggestion', 'auto_open');
  sidebarState.openSidebar(SIDEBAR_COMPONENT_TITLE);
  detail.status = 'accepted';
}
