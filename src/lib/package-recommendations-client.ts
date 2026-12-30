import { readProxyDiagnostics, type ProxyDiagnostics } from './proxy-diagnostics';
import { diagnoseGuideError, httpStatus } from './guide-diagnostics';
import { recordPackageIndex } from './telemetry/facade';
import { config, getBackendSrv } from '@grafana/runtime';

import { backendRoute } from './backend-routes';

/**
 * Subset of the recommender's MatchExpr that ContextService.matchesUrlPrefix
 * and ContextService.matchesPlatform already understand. Anything else is
 * deliberately omitted — this is the "low weight" matcher the bundled flow
 * uses, applied to the online package index.
 */
export interface PackageMatchExpr {
  urlPrefix?: string;
  urlPrefixIn?: string[];
  targetPlatform?: 'oss' | 'cloud' | string;
  and?: PackageMatchExpr[];
  or?: PackageMatchExpr[];
}

export interface PackageTargeting {
  match: PackageMatchExpr;
}

export interface OnlinePackageEntry {
  id: string;
  path: string;
  title?: string;
  description?: string;
  type?: string;
  targeting?: PackageTargeting;
  /** Locales the guide is available in, as canonical BCP 47 tags. Absent when there are none. */
  translations?: string[];
  /**
   * Inlined contents of the package's manifest.json, when the backend
   * successfully fetched it. Carries fields like `milestones`, `recommends`,
   * `suggests`, `description`, `startingLocation` — used by the rendering
   * pipeline to surface milestone counts, deferred nav links, and the
   * correct "Start" CTA wiring. Absent when the per-package manifest fetch
   * failed; the entry is still discoverable but renders without these.
   */
  manifest?: Record<string, unknown>;
}

export interface PackageRecommendationsResponse {
  available?: boolean;
  diagnostics?: ProxyDiagnostics;
  baseUrl: string;
  packages: OnlinePackageEntry[];
}

/**
 * Build a CDN URL from a package index `baseUrl`, an entry's `path`, and a
 * `fileName` (e.g. `content.json`, `manifest.json`), normalizing slashes so
 * we never produce double slashes such as `.../packages/some-id//content.json`.
 *
 * Fails closed (returns `''`) when any required component is effectively
 * empty *after* trimming — including pathological inputs like an all-slashes
 * `baseUrl` (`'///'`) or an empty `entryPath`. Callers should treat `''` as
 * "no usable URL" and skip the entry rather than fetching a relative path.
 *
 * Mirrors `buildPackageFileURL` in `pkg/publiccontent/recommendations.go`;
 * keep the two in sync.
 */
export function buildPackageFileUrl(baseUrl: string, entryPath: string, fileName: string): string {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = entryPath.replace(/^\/+|\/+$/g, '');
  if (!trimmedBase || !cleanPath || !fileName) {
    return '';
  }
  return `${trimmedBase}/${cleanPath}/${fileName}`;
}

// Session-lifetime state. Reset only via `online` event or
// `__resetPackageRecommendationsClientForTests`.
let unavailable = false;
let failureDiagnostics: ProxyDiagnostics | undefined;
let suppressionReported = false;
let cache: PackageRecommendationsResponse | null = null;
let inFlight: Promise<PackageRecommendationsResponse | null> | null = null;
let onlineListenerAttached = false;

function attachOnlineListenerOnce(): void {
  if (onlineListenerAttached || typeof window === 'undefined') {
    return;
  }
  // A failed fetch sets `unavailable` for the rest of the session; coming
  // back online lets the next recommendations cycle try again — but we
  // never proactively retry.
  window.addEventListener('online', () => {
    unavailable = false;
    suppressionReported = false;
  });
  onlineListenerAttached = true;
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

const PUBLIC_FEED_PATH = '/api/plugins/grafana-pathfinder-app/resources/package-recommendations';

async function readPackageIndex(): Promise<PackageRecommendationsResponse> {
  const read = (url: string) =>
    getBackendSrv().get<PackageRecommendationsResponse>(url, undefined, undefined, {
      showErrorAlert: false,
      showSuccessAlert: false,
    });
  if (config.namespace && config.namespace !== '*') {
    try {
      return await read(backendRoute('package-recommendations'));
    } catch (error) {
      const status = httpStatus(error);
      if (status !== 404 && status !== 401 && status !== 403) {
        throw error;
      }
    }
  }
  return read(PUBLIC_FEED_PATH);
}

async function performFetch(): Promise<PackageRecommendationsResponse | null> {
  try {
    const response = await readPackageIndex();
    if (
      !response ||
      typeof response.baseUrl !== 'string' ||
      !Array.isArray(response.packages) ||
      response.packages.some((entry) => !entry || typeof entry.id !== 'string' || typeof entry.path !== 'string')
    ) {
      unavailable = true;
      failureDiagnostics = { outcome: 'error', reason: 'malformed-response' };
      recordPackageIndex({ outcome: 'error', reason: 'malformed-response' });
      return null;
    }
    const diagnostics = readProxyDiagnostics(response.diagnostics);
    const failures = diagnostics?.manifestFailures ?? {};
    recordPackageIndex({
      outcome: diagnostics?.outcome ?? 'ok',
      reason: diagnostics?.reason,
      http_status: diagnostics?.upstreamStatus,
      cache: diagnostics?.cache,
      cache_age_ms: diagnostics?.cacheAgeMs,
      manifest_failures: Object.values(diagnostics?.manifestFailures ?? {}).reduce((sum, count) => sum + count, 0),
      manifest_http_error_count: failures['http-error'] ?? 0,
      manifest_timeout_count: failures.timeout ?? 0,
      manifest_invalid_json_count: failures['invalid-json'] ?? 0,
      manifest_other_error_count: Object.entries(failures).reduce(
        (sum, [reason, count]) => sum + (['http-error', 'timeout', 'invalid-json'].includes(reason) ? 0 : count),
        0
      ),
      budget_exhausted: diagnostics?.budgetExhausted,
    });
    cache = { ...response, diagnostics };
    return cache;
  } catch (error) {
    // Any failure (network, 4xx, 5xx, abort) marks the feature unavailable
    // for the session. The frontend won't retry until a window 'online'
    // event resets the flag.
    unavailable = true;
    failureDiagnostics = readProxyDiagnostics((error as { data?: { diagnostics?: unknown } })?.data?.diagnostics) ?? {
      outcome: 'error',
      reason: diagnoseGuideError(error, 'cdn').reason,
      upstreamStatus: httpStatus(error),
    };
    recordPackageIndex({
      outcome: 'error',
      reason: failureDiagnostics.reason,
      http_status: failureDiagnostics.upstreamStatus,
      cache: failureDiagnostics.cache,
      cache_age_ms: failureDiagnostics.cacheAgeMs,
    });
    return null;
  }
}

/** Read settled index metadata without starting or waiting for a request. */
export function getCachedPackageRecommendations(): PackageRecommendationsResponse | null {
  return cache;
}

// Concurrent callers share the request; explicit refresh clears session suppression.
export async function fetchOnlinePackageRecommendations(
  options: { refresh?: boolean } = {}
): Promise<PackageRecommendationsResponse> {
  attachOnlineListenerOnce();

  if (options.refresh) {
    cache = null;
    unavailable = false;
    suppressionReported = false;
    failureDiagnostics = undefined;
  }

  if (cache) {
    return cache;
  }
  if (unavailable || isOffline()) {
    if (!suppressionReported) {
      recordPackageIndex({ outcome: 'suppressed', reason: isOffline() ? 'offline' : failureDiagnostics?.reason });
      suppressionReported = true;
    }
    return {
      baseUrl: '',
      packages: [],
      available: false,
      diagnostics: failureDiagnostics ?? { outcome: 'error', reason: 'offline' },
    };
  }

  if (!inFlight) {
    inFlight = performFetch().finally(() => {
      inFlight = null;
    });
  }
  const result = await inFlight;
  return result ?? { baseUrl: '', packages: [], available: false, diagnostics: failureDiagnostics };
}

/**
 * Test-only reset. Not exported via index.ts.
 */
export function __resetPackageRecommendationsClientForTests(): void {
  unavailable = false;
  cache = null;
  inFlight = null;
  onlineListenerAttached = false;
  failureDiagnostics = undefined;
  suppressionReported = false;
}
