/**
 * Builds the verified procedure index from the catalog, the e2e health report
 * and each passing guide's content.
 *
 * Only the fetched guide JSON is persisted, one file per guide under a directory named for the repository
 * and the health revision; the index is rebuilt in memory in every process, which is cheap next to fetching.
 * Eligibility is always computed from the live health report and catalog, so nothing on disk can keep a guide
 * eligible, and the cache is safe to delete.
 */

import { createHash } from 'crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { homedir, platform } from 'os';
import { dirname, join } from 'path';

import type { JsonBlock } from '../../../types/json-guide.types';
import {
  FETCH_TIMEOUT_MS,
  fetchPackageContent,
  fetchPackageHealth,
  fetchRepositoryIndex,
  type RepositoryClientError,
  type RepositoryPackage,
} from '../repository-client';
import { buildStepIndex, type StepSearchIndex } from './index';
import { normalizeSelector } from './normalize-selector';
import { segmentGuide } from './segment';

const RECHECK_INTERVAL_MS = 10 * 60_000;
const FAILURE_BACKOFF_BASE_MS = 30_000;
const FAILURE_BACKOFF_MAX_MS = 10 * 60_000;
const FETCH_RETRY_DELAYS_MS = [1_000, 2_000];
const FETCH_RETRY_BUDGET_MS = 22_000;
const CONTENT_CONCURRENCY = 8;
const LEGACY_CACHE_FILE = /^step-index-.+\.json$/;

export interface BuildStats {
  healthRevision: number;
  healthGeneratedAt?: string;
  eligibleGuides: number;
  indexedGuides: number;
  /** Eligible guides whose content is permanently missing or unreadable (404, malformed). */
  unavailableGuides?: number;
  /** Eligible guides whose content fetch failed transiently, twice. */
  fetchFailedGuides?: number;
  procedures: number;
  builtAt: string;
}

export interface CatalogPath {
  id: string;
  title: string;
  milestones: string[];
}

export interface StepIndexSnapshot extends StepSearchIndex {
  baseUrl: string;
  guidePaths: Record<string, string>;
  paths: CatalogPath[];
  stats: BuildStats;
}

export type StepIndexResult =
  | { ok: true; snapshot: StepIndexSnapshot }
  | RepositoryClientError
  | { ok: false; code: 'EMPTY_INDEX'; message: string };

type Health = Extract<Awaited<ReturnType<typeof fetchPackageHealth>>, { ok: true }>;
type Catalog = Extract<Awaited<ReturnType<typeof fetchRepositoryIndex>>, { ok: true }>;
type Guide = Record<string, unknown>;
type Loaded = { guide: Guide } | 'unavailable' | 'failed';

interface Held {
  revision: number;
  catalogHash: string;
  checkedAt: number;
  snapshot: StepIndexSnapshot;
}

let held: Held | undefined;
let inFlight: Promise<StepIndexResult> | undefined;
type FailedStage = 'health report' | 'catalog' | 'content';
let failed:
  { at: number; backoffMs: number; stage: FailedStage; result: Exclude<StepIndexResult, { ok: true }> } | undefined;
let consecutiveFailures = 0;

const backoffFor = (failures: number) =>
  Math.min(FAILURE_BACKOFF_BASE_MS * 2 ** (failures - 1), FAILURE_BACKOFF_MAX_MS);

const isTransient = (result: { code?: string; status?: number }) =>
  result.code === 'NETWORK_ERROR' || (result.code === 'HTTP_ERROR' && result.status !== 404);

/** Retries only transient failures, and only when a whole further attempt (delay plus fetch timeout) fits the budget. */
async function fetchWithRetry<T extends { ok: boolean; code?: string; status?: number }>(
  run: () => Promise<T>
): Promise<T> {
  const started = Date.now();
  let result = await run();
  for (const delay of FETCH_RETRY_DELAYS_MS) {
    if (result.ok || !isTransient(result) || Date.now() - started + delay + FETCH_TIMEOUT_MS > FETCH_RETRY_BUDGET_MS) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    result = await run();
  }
  return result;
}

export function cacheDirectory(): string {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), platform() === 'darwin' ? 'Library/Caches' : '.cache');
  return join(base, 'pathfinder-cli');
}

export function getStepIndex(): Promise<StepIndexResult> {
  if (held && Date.now() - held.checkedAt < RECHECK_INTERVAL_MS) {
    return Promise.resolve({ ok: true, snapshot: held.snapshot });
  }
  if (!held && failed && Date.now() - failed.at < failed.backoffMs) {
    return Promise.resolve(failed.result);
  }
  inFlight ??= resolveIndex().finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

export type StepIndexWarmLog = (entry: Record<string, unknown>) => void;

const stderrLog: StepIndexWarmLog = (entry) => {
  process.stderr.write(`${JSON.stringify(entry)}\n`);
};

/** Builds the index at startup and logs one line with the outcome; never rejects. */
export async function warmStepIndex(log: StepIndexWarmLog = stderrLog): Promise<void> {
  const started = Date.now();
  try {
    const result = await getStepIndex();
    const durationMs = Date.now() - started;
    if (result.ok) {
      const { procedures, eligibleGuides, indexedGuides } = result.snapshot.stats;
      log({ event: 'step_index_warm', outcome: 'ok', procedures, eligibleGuides, indexedGuides, durationMs });
    } else {
      log({
        event: 'step_index_warm',
        outcome: 'failed',
        stage: failed?.stage,
        code: result.code,
        message: result.message.replace(/\s*Not retried before .*$/, '').replace(/https?:\/\/\S+/g, '<url>'),
        retryAt: failed ? new Date(failed.at + failed.backoffMs).toISOString() : undefined,
        durationMs,
      });
    }
  } catch (error) {
    try {
      log({
        event: 'step_index_warm',
        outcome: 'failed',
        message: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - started,
      });
    } catch {
      // Logging must never take the server down.
    }
  }
}

const selectorSets = new WeakMap<StepIndexSnapshot, ReadonlySet<string>>();

/**
 * Every selector a verified step targets in the held index, normalised; `undefined` until one is held.
 * Hints that read the set only advise, so authoring must never wait on a build: with nothing held this starts
 * one in the background (joining any in flight) and answers `undefined`.
 */
export function getVerifiedSelectors(): ReadonlySet<string> | undefined {
  if (!held) {
    void getStepIndex().catch(() => undefined);
    return undefined;
  }
  const { snapshot } = held;
  let selectors = selectorSets.get(snapshot);
  if (!selectors) {
    selectors = new Set(
      [...snapshot.procedures.values()].flatMap((procedure) =>
        procedure.steps.flatMap((step) => (step.selector ? [step.selector, normalizeSelector(step.selector)] : []))
      )
    );
    selectorSets.set(snapshot, selectors);
  }
  return selectors;
}

export function __resetStepIndexForTests(): void {
  held = undefined;
  inFlight = undefined;
  failed = undefined;
  consecutiveFailures = 0;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

async function resolveIndex(): Promise<StepIndexResult> {
  const previous = held;
  const fetched = <T extends { ok: boolean; code?: string; status?: number }>(run: () => Promise<T>) =>
    previous ? run() : fetchWithRetry(run);
  const [health, catalog] = await Promise.all([
    fetched(() => fetchPackageHealth()),
    fetched(() => fetchRepositoryIndex()),
  ]);
  // A failed recheck (fetch failure or an empty rebuild) keeps serving the last good index until the next interval.
  const keepHeld = (): StepIndexResult => {
    held = { ...previous!, checkedAt: Date.now() };
    return { ok: true, snapshot: previous!.snapshot };
  };
  // With nothing held, remember the failure with exponential backoff (30 s doubling to 10 min per consecutive failure) so calls do not hammer a failing origin.
  const fail = (result: Exclude<StepIndexResult, { ok: true }>, stage: FailedStage): StepIndexResult => {
    if (previous) {
      return keepHeld();
    }
    const at = Date.now();
    consecutiveFailures += 1;
    const backoffMs = backoffFor(consecutiveFailures);
    const retryAt = new Date(at + backoffMs).toISOString();
    const message = `${stage === 'content' ? '' : `${stage}: `}${result.message} Not retried before ${retryAt}.`;
    failed = { at, backoffMs, stage, result: { ...result, message } };
    return failed.result;
  };
  if (!health.ok) {
    return fail(health, 'health report');
  }
  if (!catalog.ok) {
    return fail(catalog, 'catalog');
  }
  const catalogHash = sha256(JSON.stringify(catalog.rawIndex) + catalog.baseUrl);
  const unchanged = previous?.revision === health.revision && previous.catalogHash === catalogHash;
  if (previous && unchanged && !previous.snapshot.stats.fetchFailedGuides) {
    return keepHeld();
  }

  const built = await build(health, catalog);
  if (!built.ok) {
    return fail(built, 'content');
  }
  // A changed revision or catalog changes which guides are eligible, so even a partial build (some content fetches
  // failed) replaces the held index. For the same guides, keep whichever indexed more procedures.
  const partial = (built.snapshot.stats.fetchFailedGuides ?? 0) > 0;
  const useBuilt =
    !previous || !unchanged || !partial || built.snapshot.stats.procedures >= previous.snapshot.stats.procedures;
  const snapshot = useBuilt ? built.snapshot : previous.snapshot;
  held = { revision: health.revision, catalogHash, checkedAt: Date.now(), snapshot };
  failed = undefined;
  consecutiveFailures = 0;
  return { ok: true, snapshot };
}

function readGuide(file: string): Guide | undefined {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const data: unknown = JSON.parse(text);
    if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
      return data as Guide;
    }
  } catch {
    // Falls through to removal.
  }
  try {
    rmSync(file, { force: true });
  } catch {
    // An unwritable cache directory keeps the bad file; the guide is refetched either way.
  }
  return undefined;
}

function writeGuide(file: string, data: Guide): void {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, JSON.stringify(data));
    renameSync(temporary, file);
  } catch {
    // The disk copy only saves a fetch; serving without it is correct.
  }
}

function pruneCache(revisionDirectory: string): void {
  const attempt = (remove: () => void) => {
    try {
      remove();
    } catch {
      // Pruning is housekeeping; a leftover file is harmless.
    }
  };
  const parent = dirname(revisionDirectory);
  attempt(() => {
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const path = join(parent, entry.name);
      if (entry.isDirectory() && path !== revisionDirectory) {
        attempt(() => rmSync(path, { recursive: true, force: true }));
      }
    }
  });
  attempt(() => {
    for (const name of readdirSync(cacheDirectory())) {
      if (LEGACY_CACHE_FILE.test(name)) {
        attempt(() => rmSync(join(cacheDirectory(), name), { force: true }));
      }
    }
  });
}

async function build(health: Health, catalog: Catalog): Promise<StepIndexResult> {
  const eligible = catalog.packages.filter((entry) => {
    const report = health.packages[entry.id];
    return entry.type === 'guide' && report?.health === 'healthy' && report.blockedBy.length === 0;
  });
  const pathTitles = new Map<string, string[]>();
  const paths: CatalogPath[] = [];
  for (const entry of catalog.packages) {
    if (entry.milestones?.length) {
      paths.push({ id: entry.id, title: entry.title ?? entry.id, milestones: entry.milestones });
    }
    for (const milestone of entry.milestones ?? []) {
      pathTitles.set(milestone, [...(pathTitles.get(milestone) ?? []), entry.title ?? entry.id]);
    }
  }

  const revisionDirectory = join(
    cacheDirectory(),
    'step-index',
    sha256(catalog.baseUrl).slice(0, 12),
    String(health.revision)
  );
  const load = async (entry: RepositoryPackage): Promise<Loaded> => {
    const file = join(revisionDirectory, `${encodeURIComponent(entry.id)}.json`);
    const cached = readGuide(file);
    if (cached) {
      return { guide: cached };
    }
    const content = await fetchPackageContent(entry.id);
    if (content.ok) {
      if (!content.parsed) {
        return 'unavailable';
      }
      writeGuide(file, content.parsed);
      return { guide: content.parsed };
    }
    return isTransient(content) ? 'failed' : 'unavailable';
  };

  const loaded = await mapConcurrently(eligible, load);
  const retry = loaded.flatMap((result, i) => (result === 'failed' ? [i] : []));
  const retried = await mapConcurrently(retry, (i) => load(eligible[i]!));
  retry.forEach((i, j) => {
    loaded[i] = retried[j]!;
  });

  const procedures = eligible.flatMap((entry, i) => {
    const result = loaded[i]!;
    const blocks = typeof result === 'object' ? result.guide.blocks : undefined;
    return Array.isArray(blocks)
      ? segmentGuide({
          id: entry.id,
          title: entry.title ?? entry.id,
          pathTitles: pathTitles.get(entry.id) ?? [],
          blocks: blocks as JsonBlock[],
        })
      : [];
  });
  const count = (state: Loaded) => loaded.filter((result) => result === state).length;
  const unavailableGuides = count('unavailable');
  const fetchFailedGuides = count('failed');
  const indexedGuides = eligible.length - unavailableGuides - fetchFailedGuides;

  if (procedures.length === 0 && catalog.packages.some((entry) => entry.type === 'guide')) {
    return {
      ok: false,
      code: 'EMPTY_INDEX',
      message: `No procedures could be built (eligibleGuides: ${eligible.length}, indexedGuides: ${indexedGuides}, unavailableGuides: ${unavailableGuides}, fetchFailedGuides: ${fetchFailedGuides}).`,
    };
  }
  pruneCache(revisionDirectory);

  return {
    ok: true,
    snapshot: {
      ...buildStepIndex(procedures),
      baseUrl: catalog.baseUrl,
      guidePaths: Object.fromEntries(eligible.map((entry) => [entry.id, entry.path])),
      paths,
      stats: {
        healthRevision: health.revision,
        ...(health.generatedAt ? { healthGeneratedAt: health.generatedAt } : {}),
        eligibleGuides: eligible.length,
        indexedGuides,
        ...(unavailableGuides > 0 ? { unavailableGuides } : {}),
        ...(fetchFailedGuides > 0 ? { fetchFailedGuides } : {}),
        procedures: procedures.length,
        builtAt: new Date().toISOString(),
      },
    },
  };
}

async function mapConcurrently<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONTENT_CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await run(items[i]!);
      }
    })
  );
  return results;
}
