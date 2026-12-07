import { config, locationService } from '@grafana/runtime';

import { getConfigWithDefaults, isRecommenderEnabled, type PathfinderPluginConfig } from '../constants';
import { sidebarState } from '../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../lib/analytics';
import { logger } from '../lib/logging';
import { requestSpotlightHubFocus } from '../global-state/spotlight-pop-out';
import { markSpotlightPopOutSeen, readSpotlightPopOutSeen } from '../lib/storage/spotlight-pop-out';
import { canPopOutSidebar } from './can-pop-out';
import { attemptAutoOpen, getCurrentPath } from './sidebar-auto-open';
import { isAllowedRecommenderUrl } from './recommender-url';

export interface SpotlightPopOut {
  id: string;
  paths: string[];
  version: number;
}

const REFRESH_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_POP_OUTS = 500;
const MOUNT_TIMEOUT_MS = 10_000;

const isPath = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/') && value.length <= 2048;

export function parseSpotlightPopOuts(value: unknown): SpotlightPopOut[] {
  const popOuts = (value as { popOuts?: unknown } | null)?.popOuts;
  if (!Array.isArray(popOuts)) {
    return [];
  }
  return popOuts.slice(0, MAX_POP_OUTS).flatMap((entry) => {
    const { id, paths, version } = (entry ?? {}) as Record<string, unknown>;
    if (!isPath(id) || !Array.isArray(paths) || !Number.isInteger(version) || (version as number) < 1) {
      return [];
    }
    return [{ id, paths: paths.filter(isPath).slice(0, 12), version: version as number }];
  });
}

export function findSpotlightPopOut(popOuts: SpotlightPopOut[], path: string): SpotlightPopOut | undefined {
  const key = path.replace(/\/+$/, '') || '/';
  return popOuts.find((popOut) => popOut.paths.includes(key));
}

async function fetchSpotlightPopOuts(baseUrl: string): Promise<SpotlightPopOut[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/api/v1/spotlights/pop-outs`, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return parseSpotlightPopOuts(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

// The recommender only sees a page once the sidebar is open, so the closed sidebar reads this anonymous index instead.
export function startSpotlightPopOut(pluginConfig: PathfinderPluginConfig): () => void {
  const baseUrl = getConfigWithDefaults(pluginConfig).recommenderServiceUrl;
  if (!config.bootData.user.isSignedIn || !isRecommenderEnabled(pluginConfig) || !isAllowedRecommenderUrl(baseUrl)) {
    return () => {};
  }
  const hostname = window.location.hostname;
  let stopped = false;
  let popOuts: SpotlightPopOut[] = [];
  let fetchedAt: number | undefined;
  let loading = false;
  let cancelOpen = () => {};
  let cancelMountWait = () => {};

  // Seen means the sidebar mounted: an open that never appears must stay eligible.
  const markSeenOnMount = (popOut: SpotlightPopOut) => {
    cancelMountWait();
    const onMounted = () => {
      cancelMountWait();
      if (!stopped && findSpotlightPopOut(popOuts, getCurrentPath())?.id === popOut.id) {
        markSpotlightPopOutSeen(hostname, popOut.id, popOut.version);
        reportAppInteraction(UserInteraction.SpotlightPopOutOpened, {
          spotlight_path: popOut.id,
          pop_out_version: popOut.version,
        });
      }
    };
    const timer = setTimeout(() => {
      cancelMountWait();
      logger.warn('[Pathfinder] Spotlight pop-out did not open the sidebar', { spotlight_path: popOut.id });
    }, MOUNT_TIMEOUT_MS);
    cancelMountWait = () => {
      clearTimeout(timer);
      window.removeEventListener('pathfinder-sidebar-mounted', onMounted);
      cancelMountWait = () => {};
    };
    window.addEventListener('pathfinder-sidebar-mounted', onMounted);
  };

  const onPopOutPage = (popOut: SpotlightPopOut) =>
    !stopped && findSpotlightPopOut(popOuts, getCurrentPath())?.id === popOut.id && canPopOutSidebar();

  const check = () => {
    if (stopped || loading) {
      return;
    }
    if (fetchedAt === undefined || Date.now() - fetchedAt > REFRESH_MS) {
      loading = true;
      fetchSpotlightPopOuts(baseUrl)
        .then((next) => {
          popOuts = next;
        })
        // A failed refresh keeps the last index; the next refresh window retries.
        .catch((error: unknown) => {
          logger.warn('[Pathfinder] Could not load spotlight pop-outs', {
            error: error instanceof Error ? error.message : 'unknown',
          });
        })
        .finally(() => {
          fetchedAt = Date.now();
          loading = false;
          check();
        });
      return;
    }
    const popOut = findSpotlightPopOut(popOuts, getCurrentPath());
    if (!popOut || readSpotlightPopOutSeen(hostname, popOut.id) >= popOut.version || !canPopOutSidebar()) {
      return;
    }
    cancelOpen();
    cancelOpen = attemptAutoOpen(200, () => {
      if (!onPopOutPage(popOut)) {
        return false;
      }
      markSeenOnMount(popOut);
      requestSpotlightHubFocus();
      sidebarState.setPendingOpenSource('spotlight_pop_out', 'auto_open');
      return true;
    });
  };

  check();

  let unlisten = () => {};
  try {
    unlisten = locationService.getHistory().listen(check);
  } catch {
    window.addEventListener('popstate', check);
    unlisten = () => window.removeEventListener('popstate', check);
  }
  document.addEventListener('visibilitychange', check);

  return () => {
    stopped = true;
    cancelOpen();
    cancelMountWait();
    unlisten();
    document.removeEventListener('visibilitychange', check);
  };
}
