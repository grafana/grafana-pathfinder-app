import { config, locationService } from '@grafana/runtime';

import { getConfigWithDefaults, isRecommenderEnabled, type PathfinderPluginConfig } from '../constants';
import { sidebarState } from '../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../lib/analytics';
import { logger } from '../lib/logging';
import { buildTelemetryIdentity } from '../lib/telemetry/identity';
import { requestSpotlightHubFocus } from '../global-state/spotlight-pop-out';
import { markSpotlightPopOutSeen, readSpotlightPopOutSeen } from '../lib/storage/spotlight-pop-out';
import { canPopOutSidebar } from './can-pop-out';
import { attemptAutoOpen, getCurrentPath } from './sidebar-auto-open';
import { isAllowedRecommenderUrl } from './recommender-url';

export interface SpotlightPopOut {
  id: string;
  paths: string[];
  version: number;
  // A cohort spotlight: the recommender decides per user whether it opens.
  restricted?: true;
}

const REFRESH_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_POP_OUTS = 500;
const MOUNT_TIMEOUT_MS = 10_000;
const CHECK_RETRY_MS = 30_000;

const isPath = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/') && value.length <= 2048;

function parseEntries(entries: unknown, restricted: boolean): SpotlightPopOut[] {
  if (!Array.isArray(entries)) {
    return [];
  }
  return entries.slice(0, MAX_POP_OUTS).flatMap((entry) => {
    const { id, paths, version } = (entry ?? {}) as Record<string, unknown>;
    if (!isPath(id) || !Array.isArray(paths) || !Number.isInteger(version) || (version as number) < 1) {
      return [];
    }
    const popOut = { id, paths: paths.filter(isPath).slice(0, 12), version: version as number };
    return [restricted ? { ...popOut, restricted: true as const } : popOut];
  });
}

export function parseSpotlightPopOuts(value: unknown): SpotlightPopOut[] {
  const index = (value ?? {}) as { popOuts?: unknown; cohortPopOuts?: unknown };
  return [...parseEntries(index.popOuts, false), ...parseEntries(index.cohortPopOuts, true)];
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

// Undefined means the recommender gave no decision (lookup off, error, malformed), never "yes".
async function checkSpotlightPopOut(
  baseUrl: string,
  popOut: SpotlightPopOut,
  signal: AbortSignal
): Promise<boolean | undefined> {
  // The same hashed identity /api/v1/recommend sends, so the pop-out and the guides agree.
  const { emailHash } = await buildTelemetryIdentity();
  const response = await fetch(`${baseUrl}/api/v1/spotlights/pop-outs/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email_hash: emailHash, id: popOut.id }),
    credentials: 'omit',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) {
    return undefined;
  }
  const open = ((await response.json()) as { open?: unknown } | null)?.open;
  return typeof open === 'boolean' ? open : undefined;
}

// The recommender only sees a page once the sidebar is open, so the closed sidebar reads this anonymous index instead.
export function startSpotlightPopOut(pluginConfig: PathfinderPluginConfig): () => void {
  const baseUrl = getConfigWithDefaults(pluginConfig).recommenderServiceUrl;
  if (!config.bootData.user.isSignedIn || !isRecommenderEnabled(pluginConfig) || !isAllowedRecommenderUrl(baseUrl)) {
    return () => {};
  }
  const hostname = window.location.hostname;
  const decisions = new Map<string, boolean>();
  let pendingCheck: AbortController | undefined;
  // Backoff after a failed check only, per spotlight version, so one page never silences another.
  const checkRetryAfter = new Map<string, number>();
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
          cohort_restricted: popOut.restricted === true,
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

  const decisionKey = (popOut: SpotlightPopOut) => `${popOut.id}\n${popOut.version}`;

  // Identity is sent only here: on a cohort pop-out page this browser has not seen yet.
  const askRecommender = (popOut: SpotlightPopOut) => {
    const key = decisionKey(popOut);
    if (pendingCheck || Date.now() < (checkRetryAfter.get(key) ?? 0)) {
      return;
    }
    const controller = new AbortController();
    pendingCheck = controller;
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    checkSpotlightPopOut(baseUrl, popOut, controller.signal)
      .catch(() => undefined)
      .then((open) => {
        clearTimeout(timer);
        pendingCheck = undefined;
        if (stopped) {
          return;
        }
        if (open === undefined) {
          checkRetryAfter.set(key, Date.now() + CHECK_RETRY_MS);
          logger.warn('[Pathfinder] Could not check the audience of a spotlight pop-out');
        } else {
          decisions.set(key, open);
        }
        // The user may have moved to another spotlight while this one was being checked.
        check();
      });
  };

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
    if (popOut.restricted) {
      const open = decisions.get(decisionKey(popOut));
      if (open === undefined) {
        askRecommender(popOut);
      }
      if (open !== true) {
        return;
      }
    }
    cancelOpen();
    cancelOpen = attemptAutoOpen(200, () => {
      if (!onPopOutPage(popOut)) {
        return false;
      }
      markSeenOnMount(popOut);
      requestSpotlightHubFocus();
      sidebarState.setPendingOpenSource('spotlight_pop_out', 'auto_open', popOut.id);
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
    pendingCheck?.abort();
    unlisten();
    document.removeEventListener('visibilitychange', check);
  };
}
