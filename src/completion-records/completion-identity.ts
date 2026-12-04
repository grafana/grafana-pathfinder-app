import { bundledTutorialCompletionSource } from '../lib/bundled-tutorial-identity';
import { classifyDocsUrl } from '../lib/docs-url-family';
import { CANONICAL_CONTENT_FILE, stripContentFile } from '../lib/guide-content-file';
/**
 * Resolve a `(guideSource, guideId)` completion key from the resolved package
 * manifest — never from a loader URL.
 *
 * The joint contract with the Custom Guide Packages RFC keys completion on
 * `(repository, manifest.id)`. `V1PackageManifest` carries `id` but not
 * `repository` (repository is a sibling field on the recommendation / a
 * resolver output), so this accepts an explicit `repository` alongside the
 * manifest. The explicit/resolved repository takes precedence over any value
 * embedded in the manifest: the manifest schema defaults an absent repository
 * to `interactive-tutorials`, and that synthetic default must never override
 * the true resolved source (records would be mis-keyed). `backend-guide:`
 * transport URLs never reach here: identity is read off the manifest, so the
 * scheme leaves the completion path entirely.
 */

import { LOCAL_BUNDLED_GUIDE_IDS } from '../constants/local-bundled-guides';
import type { CompletionFact, CompletionKey, PathAnalyticsIdentity } from './types';
import { toAnalyticsValue } from '../lib/analytics-values';

/**
 * Normalize a guide id to its bare, canonical form by stripping a trailing
 * content file — `content.json` or a localized `content.<locale>.json`. Both
 * `bundled:<id>` and `bundled:<id>/content.json` are valid launch shapes for
 * the same bundled guide and must record ONE identity. Every path that turns a
 * bundled content key into a guide id goes through here.
 * Edge cases: returns the input unchanged if empty or exactly `/content.json`.
 */
export function normalizeGuideId(guideId: string): string {
  return stripContentFile(guideId);
}

/**
 * Every guide-id spelling that must be READ for one guide, honouring the bundled
 * dual-shape migration: the canonical (normalized) id, plus the legacy
 * `/content.json`-suffixed id that plugin 2.17.0 wrote. WRITE only the canonical
 * id (`normalizeGuideId`); READ every variant this returns, so a completion
 * already stored under the suffixed id is still found — never re-fired as a
 * duplicate durable record, never orphaned. The canonical id is always first.
 */
export function bundledGuideIdReadVariants(guideId: string): [canonical: string, legacySuffixed: string] {
  const normalized = normalizeGuideId(guideId);
  return [normalized, `${normalized}/${CANONICAL_CONTENT_FILE}`];
}

/** Default repository when neither an explicit source nor a manifest resolves one. */
const DEFAULT_GUIDE_SOURCE = 'interactive-tutorials';

export interface ResolveCompletionIdentityInput {
  /** Resolved manifest off `content.metadata.packageManifest` / `packageInfo.packageManifest`. */
  packageManifest?: Record<string, unknown>;
  /** Explicit/resolved repository (V1PackageManifest lacks its own; wins over the manifest value). */
  repository?: string;
  /** Fallback id when the manifest carries none (bundled slug / milestone slug). */
  fallbackId: string;
  /** Fallback source when neither `repository` nor manifest resolves one (e.g. 'bundled'). */
  fallbackSource?: string;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The manifest-resolved guide id, when present. Callers that have no other
 * stable identity use this to fail closed (skip recording) rather than key a
 * completion on a loader URL.
 */
export function manifestGuideId(packageManifest?: Record<string, unknown>): string | undefined {
  return asNonEmptyString(packageManifest?.id);
}

export function manifestGuideSource(packageManifest?: Record<string, unknown>): string | undefined {
  return asNonEmptyString(packageManifest?.repository);
}

export function resolveCompletionIdentity(input: ResolveCompletionIdentityInput): CompletionKey {
  const { packageManifest, repository, fallbackId, fallbackSource } = input;

  const guideId = asNonEmptyString(packageManifest?.id) ?? fallbackId;
  const guideSource =
    asNonEmptyString(repository) ??
    asNonEmptyString(packageManifest?.repository) ??
    asNonEmptyString(fallbackSource) ??
    DEFAULT_GUIDE_SOURCE;

  return { guideSource: bundledTutorialCompletionSource(guideSource, guideId), guideId };
}

/** Grafana Learn completion records. Design: `docs/design/GRAFANA_LEARN.md`, section 7. */
export const GRAFANA_LEARN_GUIDE_SOURCE = 'grafana-learn';

export interface LearnStepCompletionIdentity extends CompletionKey {
  /** The journey slug, written as the record's `pathId`. */
  pathId: string;
}

/** `true` for any URL the classifier puts in the Grafana Learn family, whatever its depth. */
export function isGrafanaLearnUrl(url: string): boolean {
  return classifyDocsUrl(url).family === 'learn';
}

/** A Learn step's durable identity, keyed on its path below the Learn root; `undefined` for any other URL. */
export function resolveLearnStepCompletionIdentity(stepUrl: string): LearnStepCompletionIdentity | undefined {
  const { learn } = classifyDocsUrl(stepUrl);
  if (learn?.kind !== 'step' || !learn.relativePath || !learn.journeySlug) {
    return undefined;
  }
  return { guideSource: GRAFANA_LEARN_GUIDE_SOURCE, guideId: learn.relativePath, pathId: learn.journeySlug };
}

/** A Learn journey's durable identity, keyed on its slug; `undefined` unless the URL is a Learn journey page. */
export function resolveLearnJourneyCompletionIdentity(journeyUrl: string): CompletionKey | undefined {
  const { learn } = classifyDocsUrl(journeyUrl);
  if (learn?.kind !== 'journey' || !learn.journeySlug) {
    return undefined;
  }
  return { guideSource: GRAFANA_LEARN_GUIDE_SOURCE, guideId: learn.journeySlug };
}

export interface ResolveMilestoneCompletionIdentityInput {
  /** The milestone's own manifest, consulted for `guideSource` ONLY — never for `guideId`. */
  packageManifest?: Record<string, unknown>;
  /** Explicit/resolved repository; wins over the manifest value, same precedence as {@link resolveCompletionIdentity}. */
  repository?: string;
  /** The milestone's URL slug — the identity every non-Learn milestone-as-guide record is keyed on. */
  milestoneSlug: string;
  /** The milestone's URL. A Grafana Learn step keys on its path instead, since step slugs repeat across journeys. */
  milestoneUrl?: string;
}

// Milestones use their own slug, even when the manifest belongs to the enclosing path.
export function resolveMilestoneCompletionIdentity(input: ResolveMilestoneCompletionIdentityInput): CompletionKey {
  const learnStep = input.milestoneUrl ? resolveLearnStepCompletionIdentity(input.milestoneUrl) : undefined;
  if (learnStep) {
    return { guideSource: learnStep.guideSource, guideId: learnStep.guideId };
  }
  const guideSource =
    asNonEmptyString(input.repository) ?? asNonEmptyString(input.packageManifest?.repository) ?? 'bundled';

  return {
    guideSource: bundledTutorialCompletionSource(guideSource, input.milestoneSlug),
    guideId: input.milestoneSlug,
  };
}

export interface ResolveGuideCompletionIdentityInput {
  packageManifest?: Record<string, unknown>;
  repository?: string;
  guideId: string;
}

/**
 * The ONE identity derivation for a bundled guide's completion record.
 * `recordGuideCompletionForSurface`'s `bundled:` branch and the reset
 * path's matching branch both call this rather than
 * `resolveCompletionIdentity` directly, so the fallback source ('bundled')
 * cannot drift between them the way it did before this function existed
 * (identity-divergence, guideSource axis).
 */
export function resolveBundledGuideCompletionIdentity(input: ResolveGuideCompletionIdentityInput): CompletionKey {
  return resolveCompletionIdentity({
    packageManifest: input.packageManifest,
    repository: input.repository,
    fallbackId: input.guideId,
    fallbackSource: 'bundled',
  });
}

/**
 * The ONE identity derivation for a standalone (non-bundled,
 * manifest-carrying) guide's completion record. Deliberately takes no
 * `fallbackSource` at all: `recordStandaloneGuideCompletion` (the writer)
 * and the reset path's matching branch both call this, so whichever value
 * `resolveCompletionIdentity`'s own default falls through to is what BOTH
 * sides get — never a caller-supplied guess that the other caller could
 * supply differently. That divergence (the writer omitting a fallback,
 * the reset path guessing `'bundled'`) is exactly what let reset-then-
 * re-mark drop the durable record for a standalone guide whose manifest
 * carries an id but no repository.
 */
export function resolveStandaloneGuideCompletionIdentity(input: ResolveGuideCompletionIdentityInput): CompletionKey {
  return resolveCompletionIdentity({
    packageManifest: input.packageManifest,
    repository: input.repository,
    fallbackId: input.guideId,
  });
}

/**
 * The ONE identity derivation for a journey's own completion record.
 * The journey-completion branch of `markMilestoneDone` (the writer) and any
 * future reset path both call this rather than `resolveCompletionIdentity`
 * directly. Deliberately takes no `fallbackSource` at all: journey manifests
 * follow the same contract as standalone guides — if a manifest carries an
 * `id` but no `repository`, the schema default `'interactive-tutorials'` is
 * semantically correct, NOT `'bundled'`. That divergence (the writer
 * supplying `'bundled'`, a reset path omitting it or guessing differently)
 * is exactly the class of identity-divergence bug the shared derivations
 * were introduced to close.
 */
export function resolveJourneyCompletionIdentity(input: ResolveGuideCompletionIdentityInput): CompletionKey {
  return resolveCompletionIdentity({
    packageManifest: input.packageManifest,
    repository: input.repository,
    fallbackId: input.guideId,
  });
}

const PUBLIC_GUIDE_SOURCES = new Set(['bundled', 'interactive-tutorials', 'online-cdn']);

export function isPublicGuideSource(guideSource: string, guideId: string): boolean {
  return (
    PUBLIC_GUIDE_SOURCES.has(guideSource) &&
    !(guideSource === 'bundled' && LOCAL_BUNDLED_GUIDE_IDS.has(normalizeGuideId(guideId)))
  );
}

export function guideSourceAnalyticsValue(guideSource: string): string {
  return PUBLIC_GUIDE_SOURCES.has(guideSource) || guideSource === 'app-platform' || guideSource === 'private-cdn'
    ? toAnalyticsValue(guideSource)
    : 'other';
}

export function guideIdentityAnalyticsProperties({
  kind,
  guideSource,
  guideId,
  guideTitle,
  sourceConfirmed,
}: Pick<CompletionFact, 'kind' | 'guideSource' | 'guideId' | 'sourceConfirmed'> & {
  guideTitle?: string;
}): Record<string, string> {
  if (guideSource === 'private-cdn') {
    return { guide_source: 'private_cdn', guide_visibility: 'private' };
  }
  const [idProperty, titleProperty] =
    kind === 'journey' ? ['journey_id', 'journey_title'] : ['guide_id', 'guide_title'];
  if (guideSource === 'bundled' && LOCAL_BUNDLED_GUIDE_IDS.has(guideId)) {
    return { guide_source: toAnalyticsValue(guideSource), guide_visibility: 'private', [idProperty]: guideId };
  }
  const isPublic = Boolean(sourceConfirmed) && PUBLIC_GUIDE_SOURCES.has(guideSource);
  return {
    guide_source: sourceConfirmed ? guideSourceAnalyticsValue(guideSource) : 'unresolved',
    guide_visibility: isPublic ? 'public' : 'private',
    [idProperty]: guideId,
    ...(guideTitle !== undefined && { [titleProperty]: guideTitle }),
  };
}

export function pathAnalytics(path: PathAnalyticsIdentity | undefined): {
  properties: Record<string, string>;
  options: { privatePath: boolean };
} {
  if (!path) {
    return { properties: {}, options: { privatePath: false } };
  }
  return {
    properties: { path_id: path.guideId },
    options: { privatePath: !path.sourceConfirmed || !isPublicGuideSource(path.guideSource, path.guideId) },
  };
}
