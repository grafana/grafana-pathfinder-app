/**
 * CDN repository client.
 *
 * Read-only fetcher for the public Pathfinder package CDN. Read by the
 * `pathfinder_read_repository` / `pathfinder_launch_package` / `pathfinder_find_guides`
 * MCP tools (P6 in `docs/design/AI-AUTHORING-IMPLEMENTATION.md`) and by `e2e --remote`, which is why it
 * sits here rather than under either of them: fetching a public index is not adaptation,
 * and a runner reaching into an adapter's folder for it was the only place that
 * dependency ran the wrong way.
 *
 * Design notes:
 *   - No auth — repository is public.
 *   - 60-second in-process TTL on `repository.json` only, keyed by base URL
 *     (cache and single-flight alike). Per-package
 *     `content.json` / `manifest.json` fetches are uncached because they
 *     are small, accessed by id, and the cache invalidation story for
 *     individual packages is not worth the complexity.
 *   - Validation is non-fatal: schema drift in CDN-hosted JSON is surfaced
 *     as `validation.issues` but never throws. Callers always see the raw
 *     JSON the CDN returned.
 *   - Network failures, 4xx/5xx, and parse errors all return a structured
 *     `{ ok: false, code, message }` discriminated union — never throw.
 *   - Slash-normalization mirrors `buildPackageFileUrl` in
 *     `src/lib/package-recommendations-client.ts`. We do NOT import that
 *     file because it pulls in `@grafana/runtime`, which is not available
 *     to a Node process.
 */

import { z } from 'zod';

import { ContentJsonSchema, RepositoryEntrySchema } from '../../types/package.schema';
import { RuntimeManifestJsonObjectSchema } from '../../lib/runtime-manifest';
import type { RepositoryEntry } from '../../types/package.types';

const DEFAULT_REPOSITORY_URL = 'https://interactive-learning.grafana.net/packages/';
const REPOSITORY_INDEX_TTL_MS = 60_000;
export const FETCH_TIMEOUT_MS = 10_000;

export const REPOSITORY_URL_ENV_VAR = 'PATHFINDER_REPOSITORY_URL';
export const PACKAGE_HEALTH_URL_ENV_VAR = 'PATHFINDER_PACKAGE_HEALTH_URL';
const DEFAULT_PACKAGE_HEALTH_URL =
  'https://storage.googleapis.com/pathfinder-e2e-package-health-prod/package-health/v1.json';

const PackageHealthSchema = z.object({
  schemaVersion: z
    .union([z.string(), z.number()])
    .refine((version) => String(version).split('.')[0] === '1', 'Unsupported package health schema major version'),
  revision: z.number().int(),
  generatedAt: z.string().optional(),
  packages: z.record(z.string(), z.object({ health: z.string(), blockedBy: z.array(z.unknown()) })),
});

export type PackageHealthResult =
  | {
      ok: true;
      revision: number;
      generatedAt?: string;
      packages: Record<string, { health: string; blockedBy: unknown[] }>;
    }
  | RepositoryClientError;

export interface RepositoryPackage extends RepositoryEntry {
  id: string;
}

export interface ValidationReport {
  isValid: boolean;
  issues: Array<{ path: Array<string | number>; message: string }>;
}

export type RepositoryClientError =
  | { ok: false; code: 'HTTP_ERROR'; message: string; status: number }
  | { ok: false; code: 'NETWORK_ERROR'; message: string }
  | { ok: false; code: 'PARSE_ERROR'; message: string }
  | { ok: false; code: 'NOT_FOUND'; message: string };

export type RepositoryIndexResult =
  | {
      ok: true;
      baseUrl: string;
      packages: RepositoryPackage[];
      rawIndex: Record<string, unknown>;
      validation: ValidationReport;
      /** `ETag`, else `Last-Modified`, of the fetched `repository.json`; absent when the CDN sent neither. */
      catalogVersion?: string;
    }
  | RepositoryClientError;

export type PackageJsonResult<T> =
  | {
      ok: true;
      url: string;
      raw: T;
      parsed: T | null;
      validation: ValidationReport;
    }
  | RepositoryClientError;

interface IndexCacheEntry {
  at: number;
  result: Extract<RepositoryIndexResult, { ok: true }>;
}

const indexCache = new Map<string, IndexCacheEntry>();
const indexInFlight = new Map<string, Promise<RepositoryIndexResult>>();

/**
 * Resolve the repository base URL, always trailing-slash terminated so callers
 * can append `repository.json` directly. Precedence: explicit `override`, then
 * the `PATHFINDER_REPOSITORY_URL` env var, then the default CDN.
 */
export function getRepositoryBaseUrl(override?: string): string {
  const raw = override?.trim() || process.env[REPOSITORY_URL_ENV_VAR]?.trim() || DEFAULT_REPOSITORY_URL;
  return raw.endsWith('/') ? raw : `${raw}/`;
}

/**
 * Build a CDN URL from a repository `baseUrl`, an entry's `path`, and a
 * `fileName`. Mirrors `buildPackageFileUrl` in
 * `src/lib/package-recommendations-client.ts` — keep the two in sync.
 *
 * Returns `''` when any required component is empty after trimming, so
 * callers can fail closed on pathological input (e.g. all-slashes baseUrl,
 * empty entryPath).
 */
export function buildPackageFileUrl(baseUrl: string, entryPath: string, fileName: string): string {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = entryPath.replace(/^\/+|\/+$/g, '');
  if (!trimmedBase || !cleanPath || !fileName) {
    return '';
  }
  return `${trimmedBase}/${cleanPath}/${fileName}`;
}

/**
 * Fetch and validate `repository.json`. Cached for 60 s by base URL.
 *
 * Pass `baseUrlOverride` to target a specific repository (e.g. a CLI
 * `--repo-url`); it falls back to the env var / default CDN when omitted.
 *
 * Errors are returned, never thrown. Schema drift on the index does not
 * hard-fail — `validation.issues` is populated and `packages` is built
 * best-effort from whatever entries did parse.
 */
export async function fetchRepositoryIndex(baseUrlOverride?: string): Promise<RepositoryIndexResult> {
  const baseUrl = getRepositoryBaseUrl(baseUrlOverride);
  const now = Date.now();
  const cached = indexCache.get(baseUrl);
  if (cached && now - cached.at < REPOSITORY_INDEX_TTL_MS) {
    return cached.result;
  }
  const pending = indexInFlight.get(baseUrl);
  if (pending) {
    return pending;
  }

  const request = doFetchRepositoryIndex(baseUrl, now).finally(() => {
    indexInFlight.delete(baseUrl);
  });
  indexInFlight.set(baseUrl, request);
  return request;
}

async function doFetchRepositoryIndex(baseUrl: string, now: number): Promise<RepositoryIndexResult> {
  const url = `${baseUrl}repository.json`;
  const fetched = await fetchJson(url);
  if (!fetched.ok) {
    return fetched;
  }

  const raw = fetched.value;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      code: 'PARSE_ERROR',
      message: `repository.json is not a JSON object`,
    };
  }

  const rawIndex = raw as Record<string, unknown>;
  const packages: RepositoryPackage[] = [];
  const issues: ValidationReport['issues'] = [];

  for (const [id, entry] of Object.entries(rawIndex)) {
    const parsed = RepositoryEntrySchema.safeParse(entry);
    if (parsed.success) {
      packages.push({ ...parsed.data, id });
    } else {
      for (const issue of parsed.error.issues) {
        issues.push({ path: [id, ...normalizeIssuePath(issue.path)], message: issue.message });
      }
      // Best-effort include: surface metadata fields if entry is at least an object,
      // so callers can still see the id/path even when validation failed.
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const e = entry as Record<string, unknown>;
        const path = typeof e.path === 'string' ? e.path : '';
        if (path) {
          packages.push({ ...(e as unknown as RepositoryEntry), path, id });
        }
      }
    }
  }

  const result: Extract<RepositoryIndexResult, { ok: true }> = {
    ok: true,
    baseUrl,
    packages,
    rawIndex,
    validation: { isValid: issues.length === 0, issues },
    ...(fetched.version ? { catalogVersion: fetched.version } : {}),
  };

  indexCache.set(baseUrl, { at: now, result });
  return result;
}

/**
 * Find a single repository entry by id. Loads the index on demand.
 */
export async function findRepositoryEntry(
  id: string
): Promise<{ ok: true; baseUrl: string; entry: RepositoryPackage } | RepositoryClientError> {
  const index = await fetchRepositoryIndex();
  if (!index.ok) {
    return index;
  }
  const entry = index.packages.find((p) => p.id === id);
  if (!entry) {
    return { ok: false, code: 'NOT_FOUND', message: `Package "${id}" not found in repository.json` };
  }
  return { ok: true, baseUrl: index.baseUrl, entry };
}

/**
 * Fetch the e2e suite's public package-health report. Unlike the catalog, an invalid report is an
 * error: callers filter on it, so a half-read file must not look like "no guide is blocked".
 */
export async function fetchPackageHealth(): Promise<PackageHealthResult> {
  const url = process.env[PACKAGE_HEALTH_URL_ENV_VAR]?.trim() || DEFAULT_PACKAGE_HEALTH_URL;
  const fetched = await fetchJson(url);
  if (!fetched.ok) {
    return fetched;
  }
  const parsed = PackageHealthSchema.safeParse(fetched.value);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'PARSE_ERROR',
      message: `Package health report is invalid: ${parsed.error.issues[0]?.message}`,
    };
  }
  const { revision, generatedAt, packages } = parsed.data;
  return { ok: true, revision, ...(generatedAt ? { generatedAt } : {}), packages };
}

/**
 * Fetch a package's `content.json`. Validation is non-fatal.
 */
export async function fetchPackageContent(id: string): Promise<PackageJsonResult<Record<string, unknown>>> {
  const found = await findRepositoryEntry(id);
  if (!found.ok) {
    return found;
  }
  const url = buildPackageFileUrl(found.baseUrl, found.entry.path, 'content.json');
  if (!url) {
    return {
      ok: false,
      code: 'PARSE_ERROR',
      message: `Cannot construct content.json URL for "${id}" — baseUrl or path is empty after trimming`,
    };
  }
  return parseFetched(url, ContentJsonSchema);
}

/**
 * Fetch a package's `manifest.json`. Validation is non-fatal — uses
 * `RuntimeManifestJsonObjectSchema` so unknown fields surface as raw
 * properties without failing.
 */
export async function fetchPackageManifest(id: string): Promise<PackageJsonResult<Record<string, unknown>>> {
  const found = await findRepositoryEntry(id);
  if (!found.ok) {
    return found;
  }
  const url = buildPackageFileUrl(found.baseUrl, found.entry.path, 'manifest.json');
  if (!url) {
    return {
      ok: false,
      code: 'PARSE_ERROR',
      message: `Cannot construct manifest.json URL for "${id}" — baseUrl or path is empty after trimming`,
    };
  }
  return parseFetched(url, RuntimeManifestJsonObjectSchema);
}

/**
 * Test-only: clear the index cache so a fresh fetch is performed on the
 * next call. Mirrors `__resetPackageRecommendationsClientForTests` in
 * `src/lib/package-recommendations-client.ts`.
 */
export function __resetRepositoryClientForTests(): void {
  indexCache.clear();
  indexInFlight.clear();
}

// ----------------- internals -----------------

function normalizeIssuePath(path: readonly PropertyKey[]): Array<string | number> {
  return path.map((segment) => (typeof segment === 'symbol' ? segment.toString() : segment));
}

async function fetchJson(url: string): Promise<{ ok: true; value: unknown; version?: string } | RepositoryClientError> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      code: 'HTTP_ERROR',
      status: response.status,
      message: `${response.status} ${response.statusText} fetching ${url}`,
    };
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch (err) {
    // A body read that times out or drops mid-stream is transient; only a JSON syntax error is a bad document.
    return {
      ok: false,
      code: err instanceof Error && err.name === 'SyntaxError' ? 'PARSE_ERROR' : 'NETWORK_ERROR',
      message: err instanceof Error ? err.message : String(err),
    };
  }
  const version = response.headers?.get('etag') ?? response.headers?.get('last-modified') ?? undefined;
  return { ok: true, value, ...(version ? { version } : {}) };
}

async function parseFetched<T>(url: string, schema: z.ZodType<T>): Promise<PackageJsonResult<Record<string, unknown>>> {
  const fetched = await fetchJson(url);
  if (!fetched.ok) {
    return fetched;
  }
  const raw = fetched.value;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      code: 'PARSE_ERROR',
      message: `Response from ${url} is not a JSON object`,
    };
  }
  const parsed = schema.safeParse(raw);
  const issues: ValidationReport['issues'] = parsed.success
    ? []
    : parsed.error.issues.map((i) => ({ path: normalizeIssuePath(i.path), message: i.message }));
  return {
    ok: true,
    url,
    raw: raw as Record<string, unknown>,
    parsed: parsed.success ? (parsed.data as Record<string, unknown>) : null,
    validation: { isValid: issues.length === 0, issues },
  };
}
