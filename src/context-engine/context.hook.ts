import { contextLocationKey } from '../lib/context-location';
// eslint-disable-next-line no-restricted-imports -- [ratchet] Shared resolved settings dependency tracked in PR #1691.
import { usePathfinderPluginConfig } from '../hooks';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { locationService } from '@grafana/runtime';
import { ContextService } from './context.service';
import { getDetectedDatasourceType, getDetectedVisualizationType, onContextChange } from './context-event-bus';
import { ContextData, Recommendation, UseContextPanelOptions, UseContextPanelReturn } from '../types/context.types';
import type { PackageOpenInfo } from '../types/content-panel.types';
import { useTimeoutManager } from '../utils/timeout-manager';
import { StorageEvents } from '../lib/event-names';
import { logger } from '../lib/logging';
import { suggestionState, SUGGESTIONS_UPDATED_EVENT } from '../global-state/suggestion';
import { subscribeToAutoOpenGuideEnrollment } from '../utils/experiments/auto-open-guide/state';
import { recommendationsInputKey } from './recommendation-inputs';
import { AUTHORING_GUIDE_FLAG } from '../constants/authoring-guide';
import { isAuthoringGuideReference } from '../utils/authoring-guide-enablement';
import { useBooleanFlag } from '../utils/openfeature';
import { isPlayPublicCatalogHost } from '../lib/play-public-catalog';

export function useContextPanel(options: UseContextPanelOptions = {}): UseContextPanelReturn {
  const { onOpenLearningJourney, onOpenDocsPage } = options;

  const { config: pluginConfig, isResolved } = usePathfinderPluginConfig();
  const authoringGuideEnabled = useBooleanFlag(AUTHORING_GUIDE_FLAG, false);
  const waitingForPlaySettings = isPlayPublicCatalogHost() && !isResolved;

  // State
  const [contextData, setContextData] = useState<ContextData>({
    currentPath: '',
    currentUrl: '',
    pathSegments: [],
    dataSources: [],
    dashboardInfo: null,
    recommendations: [],
    featuredRecommendations: [],
    tags: [],
    isLoading: true,
    recommendationsError: null,
    recommendationsErrorType: null,
    usingFallbackRecommendations: false,
    visualizationType: null,
    grafanaVersion: 'Unknown',
    theme: 'dark',
    timestamp: '',
    searchParams: {},
    platform: 'oss', // Default to oss, will be updated by getContextData
  });

  const [isLoadingRecommendations, setIsLoadingRecommendations] = useState(true);
  const [hasFetchedRecommendations, setHasFetchedRecommendations] = useState(false);
  const [contextVersion, setContextVersion] = useState(0);

  // Track location changes with more detail
  const lastLocationRef = useRef<{
    path: string;
    url: string;
    vizType: string | null;
    selectedDatasource: string | null;
    searchParams: string;
  }>({
    path: '',
    url: '',
    vizType: null,
    selectedDatasource: null,
    searchParams: '',
  });

  // Use centralized timeout manager instead of local refs
  const timeoutManager = useTimeoutManager();

  const contextRequestRef = useRef(0);
  const recommendationsRequestRef = useRef(0);
  const lastRecommendationsInputRef = useRef<{ key: string; pluginConfig: unknown } | null>(null);
  const forceRecommendationsRef = useRef(false);

  const fetchContextData = useCallback(async () => {
    const requestId = ++contextRequestRef.current;
    const isStale = () => requestId !== contextRequestRef.current;
    try {
      setContextData((prev) => ({ ...prev, isLoading: true }));
      const newContextData = await ContextService.getContextData();
      if (isStale()) {
        return;
      }
      setContextData((prev) => ({
        ...newContextData,
        recommendations: prev.recommendations,
        featuredRecommendations: prev.featuredRecommendations,
        recommendationsError: prev.recommendationsError,
        recommendationsErrorType: prev.recommendationsErrorType,
        usingFallbackRecommendations: prev.usingFallbackRecommendations,
      }));
      setContextVersion((version) => version + 1);
    } catch (error) {
      if (isStale()) {
        return;
      }
      logger.error('Failed to fetch context data', { error });
      setContextData((prev) => ({ ...prev, isLoading: false }));
      if (recommendationsRequestRef.current === 0) {
        setIsLoadingRecommendations(false);
        setHasFetchedRecommendations(true);
      }
    }
  }, []);

  // All context changes that trigger a refresh should share this debounce to prevent repeated API calls and changes to the UI.
  const debouncedRefresh = useCallback(
    (delay?: number) => {
      timeoutManager.setDebounced('context-refresh', fetchContextData, delay, 'contextRefresh');
    },
    [fetchContextData, timeoutManager]
  );

  const fetchRecommendations = useCallback(
    async (contextData: ContextData) => {
      if (waitingForPlaySettings || !contextData.currentPath || contextData.isLoading) {
        return;
      }

      const requestId = ++recommendationsRequestRef.current;
      const isStale = () => requestId !== recommendationsRequestRef.current;
      setIsLoadingRecommendations(true);
      setHasFetchedRecommendations(false);
      try {
        const { recommendations, featuredRecommendations, error, errorType, usingFallbackRecommendations } =
          await ContextService.fetchRecommendations(contextData, pluginConfig);
        if (isStale()) {
          return;
        }
        if (error) {
          lastRecommendationsInputRef.current = null;
        }

        // Prepend external suggestions (if any) so they appear first in the featured zone
        const suggestions = suggestionState.getSuggestions();
        const suggestionUrls = new Set(suggestions.map((s) => s.url));
        const tagged = suggestions.map((s) => ({
          ...s,
          _fromSuggestion: true as const,
          placement: 'suggestion' as const,
        }));
        const mergedFeatured =
          tagged.length > 0
            ? [...tagged, ...featuredRecommendations.filter((r) => !suggestionUrls.has(r.url))]
            : featuredRecommendations;

        setContextData((prev) => ({
          ...prev,
          recommendations,
          featuredRecommendations: mergedFeatured,
          recommendationsError: error,
          recommendationsErrorType: errorType,
          usingFallbackRecommendations,
        }));
      } catch (error) {
        if (isStale()) {
          return;
        }
        lastRecommendationsInputRef.current = null;
        logger.error('Failed to fetch recommendations', { error });
        setContextData((prev) => ({
          ...prev,
          recommendationsError: 'Failed to fetch recommendations',
          recommendationsErrorType: 'other',
          usingFallbackRecommendations: true,
        }));
      } finally {
        if (!isStale()) {
          setIsLoadingRecommendations(false);
          setHasFetchedRecommendations(true);
        }
      }
    },
    [pluginConfig, waitingForPlaySettings]
  );

  const forcedRefresh = useCallback(() => {
    forceRecommendationsRef.current = true;
    debouncedRefresh();
  }, [debouncedRefresh]);

  // Simplified location-based change detection (EchoSrv handles datasource/viz changes)
  useEffect(() => {
    const checkForChanges = () => {
      const location = locationService.getLocation();
      const currentPath = contextLocationKey(location.pathname || window.location.pathname || '', location.search);
      const currentUrl = window.location.href;
      const currentSearchParams = window.location.search;

      const hasLocationChanged = lastLocationRef.current.path !== currentPath;

      if (hasLocationChanged) {
        // Reading the detectors also expires observations from the previous location.
        const currentVizType = getDetectedVisualizationType();
        const currentSelectedDatasource = getDetectedDatasourceType();

        lastLocationRef.current = {
          path: currentPath,
          url: currentUrl,
          vizType: currentVizType,
          selectedDatasource: currentSelectedDatasource,
          searchParams: currentSearchParams,
        };

        // Debounced refresh to avoid rapid-fire updates
        debouncedRefresh();
      }
    };

    // Initial check
    checkForChanges();

    // Listen for browser navigation events
    const handlePopState = () => {
      setTimeout(checkForChanges, 100); // Small delay for URL to update
    };

    // Listen for Grafana location service changes
    const handleLocationChange = () => {
      setTimeout(checkForChanges, 100);
    };

    // Listen for browser navigation
    window.addEventListener('popstate', handlePopState);

    // Listen for Grafana location changes (if available)
    if (locationService.getHistory) {
      const history = locationService.getHistory();
      const unlisten = history.listen(handleLocationChange);

      return () => {
        window.removeEventListener('popstate', handlePopState);
        unlisten();
        timeoutManager.clear('context-refresh');
      };
    }

    return () => {
      window.removeEventListener('popstate', handlePopState);
      timeoutManager.clear('context-refresh');
    };
  }, [debouncedRefresh, timeoutManager]); // debouncedRefresh is stable due to useCallback

  // Listen for EchoSrv-triggered context changes (datasource/viz changes)
  useEffect(() => {
    const unsubscribe = onContextChange(() => {
      const vizType = getDetectedVisualizationType();
      const selectedDatasource = getDetectedDatasourceType();
      const last = lastLocationRef.current;
      if (last.vizType === vizType && last.selectedDatasource === selectedDatasource) {
        return;
      }
      lastLocationRef.current = { ...last, vizType, selectedDatasource };
      debouncedRefresh();
    });

    return unsubscribe;
  }, [debouncedRefresh]);

  // The auto-open guide's Featured card depends on an activation that can land after the first fetch.
  useEffect(() => subscribeToAutoOpenGuideEnrollment(forcedRefresh), [forcedRefresh]);

  // Listen for progress cleared events to refresh recommendations
  useEffect(() => {
    window.addEventListener(StorageEvents.InteractiveProgressCleared, forcedRefresh);
    return () => {
      window.removeEventListener(StorageEvents.InteractiveProgressCleared, forcedRefresh);
    };
  }, [forcedRefresh]);

  // Merge external suggestions into featuredRecommendations
  const applySuggestions = useCallback(() => {
    const suggestions = suggestionState.getSuggestions();
    setContextData((prev) => {
      const withoutOld = prev.featuredRecommendations.filter((r) => !r._fromSuggestion);
      if (suggestions.length === 0) {
        return withoutOld.length === prev.featuredRecommendations.length
          ? prev
          : { ...prev, featuredRecommendations: withoutOld };
      }
      const suggestionUrls = new Set(suggestions.map((s) => s.url));
      const dedupedExisting = withoutOld.filter((r) => !suggestionUrls.has(r.url));
      const tagged = suggestions.map((s) => ({
        ...s,
        _fromSuggestion: true as const,
        placement: 'suggestion' as const,
      }));
      return { ...prev, featuredRecommendations: [...tagged, ...dedupedExisting] };
    });
  }, []);

  // Apply suggestions on mount and when they change
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- apply persisted suggestions on mount; re-applied on the SUGGESTIONS_UPDATED event subscribed below
    applySuggestions();

    const handler = () => applySuggestions();
    document.addEventListener(SUGGESTIONS_UPDATED_EVENT, handler);
    return () => document.removeEventListener(SUGGESTIONS_UPDATED_EVENT, handler);
  }, [applySuggestions]);

  // Fetch recommendations when context data changes (but not when loading)
  useEffect(() => {
    if (waitingForPlaySettings || contextData.isLoading || !contextData.currentPath) {
      return;
    }
    const key = JSON.stringify([recommendationsInputKey(contextData), authoringGuideEnabled]);
    const last = lastRecommendationsInputRef.current;
    if (!forceRecommendationsRef.current && last?.key === key && last.pluginConfig === pluginConfig) {
      return;
    }
    forceRecommendationsRef.current = false;
    lastRecommendationsInputRef.current = { key, pluginConfig };
    fetchRecommendations(contextData);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- contextVersion marks each landed context; depending on contextData would refetch on every list update
  }, [contextVersion, contextData.isLoading, fetchRecommendations, authoringGuideEnabled, waitingForPlaySettings]);

  // Actions
  const refreshContext = useCallback(() => {
    lastLocationRef.current = { path: '', url: '', vizType: null, selectedDatasource: null, searchParams: '' };
    forceRecommendationsRef.current = true;
    fetchContextData();
  }, [fetchContextData]);

  const refreshRecommendations = useCallback(() => {
    // Use current state at time of call, not dependency
    const currentContextData = {
      ...contextData,
      recommendations: [],
      recommendationsError: null,
    };
    fetchRecommendations(currentContextData);
  }, [fetchRecommendations, contextData]);

  const openLearningJourney = useCallback(
    (url: string, title: string) => {
      return onOpenLearningJourney?.(url, title);
    },
    [onOpenLearningJourney]
  );

  const openDocsPage = useCallback(
    (url: string, title: string, packageInfo?: PackageOpenInfo) => {
      return onOpenDocsPage?.(url, title, packageInfo);
    },
    [onOpenDocsPage]
  );

  const toggleSummaryExpansion = useCallback((recommendationUrl: string) => {
    if (!recommendationUrl) {
      return;
    }

    const matches = (rec: Recommendation) =>
      (rec.url !== '' && rec.url === recommendationUrl) ||
      (rec.contentUrl !== '' && rec.contentUrl === recommendationUrl);

    const hasDeferredData = (rec: Recommendation) =>
      (rec.pendingRecommendIds && rec.pendingRecommendIds.length > 0) ||
      (rec.pendingSuggestIds && rec.pendingSuggestIds.length > 0) ||
      (rec.pendingMilestoneIds && rec.pendingMilestoneIds.length > 0);

    let resolveTarget: Recommendation | undefined;

    setContextData((prev) => {
      const updateRec = (rec: Recommendation): Recommendation => {
        if (!matches(rec)) {
          return rec;
        }
        const expanding = !rec.summaryExpanded;
        if (expanding && hasDeferredData(rec) && !rec.isResolvingDeferred) {
          resolveTarget = rec;
        }
        return {
          ...rec,
          summaryExpanded: expanding,
          isResolvingDeferred: expanding && hasDeferredData(rec),
        };
      };

      return {
        ...prev,
        recommendations: prev.recommendations.map(updateRec),
        featuredRecommendations: prev.featuredRecommendations.map(updateRec),
      };
    });

    if (resolveTarget) {
      const clearResolving = () => {
        setContextData((current) => ({
          ...current,
          recommendations: current.recommendations.map((rec) =>
            matches(rec) ? { ...rec, isResolvingDeferred: false } : rec
          ),
          featuredRecommendations: current.featuredRecommendations.map((rec) =>
            matches(rec) ? { ...rec, isResolvingDeferred: false } : rec
          ),
        }));
      };

      ContextService.resolveDeferredData(resolveTarget)
        .then((resolved) => {
          setContextData((current) => {
            const applyResolved = (rec: Recommendation): Recommendation => {
              if (!matches(rec)) {
                return rec;
              }
              return { ...rec, ...resolved, summaryExpanded: rec.summaryExpanded, isResolvingDeferred: false };
            };
            return {
              ...current,
              recommendations: current.recommendations.map(applyResolved),
              featuredRecommendations: current.featuredRecommendations.map(applyResolved),
            };
          });
        })
        .catch(clearResolving);
    }
  }, []);

  const navigateToPath = useCallback((path: string) => {
    locationService.push(path);
  }, []);

  const visibleContextData = useMemo(() => {
    if (authoringGuideEnabled) {
      return contextData;
    }
    const withoutLesson = (recommendations: Recommendation[]) =>
      recommendations.some((rec) => isAuthoringGuideReference(rec.url))
        ? recommendations.filter((rec) => !isAuthoringGuideReference(rec.url))
        : recommendations;
    return {
      ...contextData,
      recommendations: withoutLesson(contextData.recommendations),
      featuredRecommendations: withoutLesson(contextData.featuredRecommendations),
    };
  }, [contextData, authoringGuideEnabled]);

  return {
    contextData: visibleContextData,
    isLoadingRecommendations,
    hasFetchedRecommendations,

    // Actions
    refreshContext,
    refreshRecommendations,
    openLearningJourney,
    openDocsPage,
    toggleSummaryExpansion,
    navigateToPath,
  };
}

// Export individual access functions for backward compatibility
export const useContextData = () => {
  const { contextData } = useContextPanel();
  return contextData;
};

export const useRecommendations = () => {
  const { contextData, isLoadingRecommendations } = useContextPanel();
  return {
    recommendations: contextData.recommendations,
    isLoading: isLoadingRecommendations,
    error: contextData.recommendationsError,
  };
};
