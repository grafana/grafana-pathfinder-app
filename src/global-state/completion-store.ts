import {
  conditionalBranchesReady,
  conditionalWorkComplete,
  withConditionalCompletionTargets,
} from '../lib/guide-stats/conditional-progress';
import { bundledTutorialContentKey, isBundledTutorial } from '../lib/bundled-tutorial-identity';
/**
 * Step completion store.
 *
 * Authoritative in-memory store for per-step completion, backed by
 * `interactiveStepStorage`, which keys every record by content key and
 * section id in a shape that cannot confuse two guides whose names share
 * an opening. Hydration is lazy and scoped to the (contentKey, sectionId)
 * the caller asks about.
 *
 * Every step component subscribes via `useStepCompletion(stepId, sectionId)`
 * and writes via `markStepCompleted` / `resetStep`. Section-managed steps
 * additionally fire `onStepComplete(stepId)` so the section reducer can
 * advance its cursor; the store's `markStepCompleted` write itself is
 * authoritative — no mirror-back hook is required.
 *
 * Lives in `global-state/` (Tier 1) so the requirements engine
 * (`requirements-manager`, Tier 2) can write authoritatively when the
 * FSM transitions to a terminal state (manual / skipped / objectives).
 * This collapses the previous dual-write pattern where the FSM updated
 * its own state and the step component separately wrote to the store —
 * a divergence on the skip and standalone-objectives paths.
 *
 * Reason values use `ProgressReason` (the Tier-1-resident union in
 * `./progress-events`), which is structurally identical to
 * `requirements-manager`'s `CompletionReason`. Kept structurally
 * duplicated rather than relocating the canonical type to Tier 0 —
 * the union is small + stable.
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react';

import {
  guideCompletionMarkStorage,
  interactiveCompletionStorage,
  interactiveStepStorage,
  sectionAcknowledgementStorage,
} from '../lib/user-storage';
import { StorageEvents } from '../lib/event-names';
import { StorageKeys, buildVersionedSectionStorageKey, parseVersionedStorageKey } from '../lib/storage-keys';
import { logger } from '../lib/logging';
import { furthestEvidencedPosition, guideProgress, type CompletionEvidence } from '../lib/guide-stats';

import {
  activeUnmarkedChoicePositions,
  choiceGuideProgress,
  choicePathCompletionKeys,
  choicePathHasUnansweredRequiredInput,
  CHOICE_COMPLETION_VARIABLE,
} from '../lib/guide-stats/choice-progress';
import {
  getGuideConditionalBranches,
  evictAllGuideIndexes,
  evictGuideIndex,
  getGuideIndex,
  getHiddenGuideSections,
  isGuideChoiceProgressReady,
} from './active-guide-index';
import { getContentKey } from './content-key';
import { useGuideContentKey } from './guide-content-key-context';
import {
  announceGuideProgressChanged,
  dispatchProgress,
  type ProgressOrigin,
  type ProgressReason,
} from './progress-events';

/** Synthetic section ID for steps that are not inside an `<InteractiveSection>`. */
export const STANDALONE_SECTION_ID = '__standalone__';

export interface StepCompletionEntry {
  completed: boolean;
  reason: ProgressReason | null;
  /** ms since epoch; 0 for restored entries. Only skipped reasons survive reloads. */
  completedAt: number;
}

const IDLE_ENTRY: StepCompletionEntry = Object.freeze({
  completed: false,
  reason: null,
  completedAt: 0,
});

const entries = new Map<string, Map<string, Map<string, StepCompletionEntry>>>();
const hydratedSections = new Set<string>();
const loadCompletionCrossings = new Set<string>();
const pendingLoadBaselines = new Map<string, number>();
/** Steps this tab completed as a reader's change. Outlives a cross-tab eviction of `entries`, not a reload. */
const changeCompletions = new Map<string, Map<string, Set<string>>>();
const listenersByContent = new Map<string, Set<() => void>>();

/**
 * Hydration race tracking.
 *
 * `ensureHydrated` marks a section as hydrated (in `hydratedSections`)
 * BEFORE the async `getCompleted` read resolves so that concurrent
 * `useStepCompletion` calls for the same section don't kick off
 * duplicate reads. The downside is a TOCTOU window: a reset path can
 * delete a cache entry while the storage snapshot is still in flight,
 * and the hydration callback would otherwise re-add that entry from
 * the stale snapshot, resurrecting cleared progress.
 *
 * The fix tracks per-section "cleared since hydration began":
 *   - `Set<string>` of IDs the user explicitly cleared (resetStep /
 *     resetSteps) — hydration filters those out of the snapshot.
 *   - `'all'` sentinel for `resetSection`, where every snapshot ID is
 *     stale by definition.
 *   - `undefined` for a section that finished hydrating already (or
 *     never started) — reset paths don't need to track anything.
 *
 * `markStepCompleted` / `markStepsCompleted` are additive and never
 * conflict with hydration's additive merge, so they don't touch this.
 */
const hydrationClears = new Map<string, Set<string> | 'all'>();

/**
 * Per-section monotonic hydration version. Snapshotted by `ensureHydrated`
 * at schedule time and re-checked in the `.then` handler so any storage
 * read whose cycle has been invalidated (by `evictSectionCache`,
 * `evictContentCache`, or the cross-tab `storage` listener) drops its
 * merge instead of resurrecting stale data.
 *
 * Strictly stronger than the `!hydratedSections.has(key)` race guard:
 * if a cache eviction is followed by a fresh `ensureHydrated` cycle
 * (cross-tab path), the section is re-added to `hydratedSections`
 * before the old `.then` runs, but the version check still catches the
 * stale read.
 */
const hydrationVersion = new Map<string, number>();

function bumpHydrationVersion(key: string): void {
  hydrationVersion.set(key, (hydrationVersion.get(key) ?? 0) + 1);
}

function noteHydrationClear(contentKey: string, sectionId: string, cleared: readonly string[] | 'all'): void {
  const key = `${contentKey}::${sectionId}`;
  const existing = hydrationClears.get(key);
  if (existing === undefined) {
    return;
  }
  if (existing === 'all') {
    return;
  }
  if (cleared === 'all') {
    hydrationClears.set(key, 'all');
    return;
  }
  cleared.forEach((id) => existing.add(id));
}

function sectionsFor(contentKey: string): Map<string, Map<string, StepCompletionEntry>> {
  let bySection = entries.get(contentKey);
  if (!bySection) {
    bySection = new Map();
    entries.set(contentKey, bySection);
  }
  return bySection;
}

function stepsFor(contentKey: string, sectionId: string): Map<string, StepCompletionEntry> {
  const bySection = sectionsFor(contentKey);
  let bySteps = bySection.get(sectionId);
  if (!bySteps) {
    bySteps = new Map();
    bySection.set(sectionId, bySteps);
  }
  return bySteps;
}

function notify(contentKey: string): void {
  const set = listenersByContent.get(contentKey);
  if (!set) {
    return;
  }
  set.forEach((listener) => listener());
}

function subscribeToContent(contentKey: string, listener: () => void): () => void {
  let set = listenersByContent.get(contentKey);
  if (!set) {
    set = new Set();
    listenersByContent.set(contentKey, set);
  }
  set.add(listener);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) {
      listenersByContent.delete(contentKey);
    }
  };
}

/** The reset token this tab's caches were built under, by content key. */
const cachedResetTokens = new Map<string, string>();

function noteResetToken(contentKey: string): void {
  if (!cachedResetTokens.has(contentKey)) {
    cachedResetTokens.set(contentKey, interactiveCompletionStorage.resetToken(contentKey));
  }
}

/**
 * Drops this tab's cached steps and acknowledgements if the guide was reset since they were read.
 * The `storage` events of a reset in another tab can still be queued, so every path that changes
 * the caches, saves them or computes a percentage from them asks the shared token first.
 * Returns whether anything was dropped.
 */
function dropProgressFromBeforeReset(contentKey: string): boolean {
  const token = interactiveCompletionStorage.resetToken(contentKey);
  const cached = cachedResetTokens.get(contentKey);
  cachedResetTokens.set(contentKey, token);
  if (cached === undefined || cached === token) {
    return false;
  }
  const prefix = `${contentKey}::`;
  const sectionIds = [
    ...(entries.get(contentKey)?.keys() ?? []),
    ...[...hydratedSections].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)),
  ];
  new Set(sectionIds).forEach((sectionId) => evictSectionCacheForKey(contentKey, sectionId));
  interactiveStepStorage.invalidateCountCache(contentKey);
  notify(contentKey);
  return true;
}

/**
 * For a path that clears steps: replaces a cache from before a reset with a fresh load, so the clear
 * applies to what is stored now and saves nothing from the old cache.
 */
function reloadSectionFromBeforeReset(contentKey: string, sectionId: string): void {
  if (dropProgressFromBeforeReset(contentKey)) {
    ensureHydrated(contentKey, sectionId);
  }
}

const hydrationPromises = new Map<string, Promise<void>>();

function ensureHydrated(contentKey: string, sectionId: string): Promise<void> {
  const key = `${contentKey}::${sectionId}`;
  if (hydratedSections.has(key)) {
    return hydrationPromises.get(key) ?? Promise.resolve();
  }
  noteResetToken(contentKey);
  hydratedSections.add(key);
  hydrationClears.set(key, new Set());
  const expectedVersion = hydrationVersion.get(key) ?? 0;
  const isCurrent = interactiveCompletionStorage.trackResets([contentKey]);
  const pending: Promise<void> = interactiveStepStorage
    .getCompleted(contentKey, sectionId)
    .then((stored): void | Promise<void> => {
      const currentVersion = hydrationVersion.get(key) ?? 0;
      if (!hydratedSections.has(key) || currentVersion !== expectedVersion) {
        hydrationClears.delete(key);
        return;
      }
      if (!isCurrent()) {
        // Another tab reset the guide during this read, so the steps may be the ones it cleared.
        dropProgressFromBeforeReset(contentKey);
        return ensureHydrated(contentKey, sectionId);
      }
      const cleared = hydrationClears.get(key);
      hydrationClears.delete(key);
      if (cleared === 'all') {
        return;
      }
      const bySteps = stepsFor(contentKey, sectionId);
      const hadClears = cleared !== undefined && cleared.size > 0;
      let skipped: ReadonlySet<string>;
      try {
        skipped = interactiveStepStorage.getSkipped(contentKey, sectionId);
      } catch (error) {
        logger.warn('[completion-store] skipped-step read failed', { contentKey, sectionId, error });
        skipped = new Set();
      }
      let changed = false;
      stored.forEach((stepId) => {
        if (cleared?.has(stepId)) {
          return;
        }
        if (!bySteps.has(stepId)) {
          bySteps.set(stepId, { completed: true, reason: skipped.has(stepId) ? 'skipped' : null, completedAt: 0 });
          changed = true;
        }
      });
      if (changed) {
        bumpSectionVersion(contentKey, sectionId);
        notify(contentKey);
        persistSection(contentKey, sectionId, 'load');
      }
      if (hadClears) {
        persistSection(contentKey, sectionId, 'load');
      }
    })
    .catch((error) => {
      hydrationClears.delete(key);
      logger.warn('[completion-store] hydration failed', { contentKey, sectionId, error });
    })
    .finally(() => {
      if (hydrationPromises.get(key) === pending) {
        hydrationPromises.delete(key);
      }
    });
  hydrationPromises.set(key, pending);
  return pending;
}

export async function readStepCompletion(
  stepId: string,
  sectionId: string | undefined,
  contentKey: string
): Promise<boolean> {
  contentKey = bundledTutorialContentKey(contentKey);
  const section = sectionId ?? STANDALONE_SECTION_ID;
  await ensureHydrated(contentKey, section);
  return entries.get(contentKey)?.get(section)?.get(stepId)?.completed ?? false;
}

/**
 * A throwaway content key from the block-editor preview or devtools. Callers
 * that persist guide-level state consult this so a preview never writes
 * progress the reader would find on a real guide.
 */
export function isPreviewContentKey(contentKey: string): boolean {
  contentKey = bundledTutorialContentKey(contentKey);
  return contentKey.indexOf('devtools') > -1 || isBlockEditorPreviewUrl(contentKey);
}

/**
 * A block-editor preview's own content URL. Narrower than
 * {@link isPreviewContentKey} on purpose: that predicate's `devtools` arm is a
 * substring test written for a resolved content key, and applied to a URL it
 * would capture any docs page whose path happens to contain the word.
 */
export function isBlockEditorPreviewUrl(value: string): boolean {
  return value.startsWith('block-editor://preview/');
}

/**
 * In-memory ack tracking for preview content keys only. Real content keys
 * read acknowledgement from `sectionAcknowledgementStorage`, which persists;
 * a preview never persists (see `persistSection` below), so an author
 * stepping through a preview's ack-gated section would otherwise have no
 * record at all for the evidence bridge to read — this is that record.
 */
const previewAcknowledgedSections = new Map<string, Set<string>>();

/** Called by `useSectionPersistence`'s preview branch in place of the storage write it skips. */
export function notePreviewSectionAcknowledged(contentKey: string, sectionId: string, acknowledged: boolean): void {
  contentKey = bundledTutorialContentKey(contentKey);
  if (!acknowledged) {
    previewAcknowledgedSections.get(contentKey)?.delete(sectionId);
  } else {
    let sectionIds = previewAcknowledgedSections.get(contentKey);
    if (!sectionIds) {
      sectionIds = new Set();
      previewAcknowledgedSections.set(contentKey, sectionIds);
    }
    sectionIds.add(sectionId);
  }
  refreshAndNotifyGuideProgress(contentKey);
}

/**
 * Every completion signal observed for a guide, bridged into the shared
 * evidence shape `src/lib/guide-stats/progress.ts` consumes. The completion
 * store is the sole producer of a guide's percentage: this is the one place
 * that assembles evidence, and `guideProgress` (against the frozen index) is
 * the one place that turns it into a position.
 *
 * Preview content keys read step/ack evidence from the in-memory caches
 * above rather than from storage, because `persistSection` and
 * `useSectionPersistence` both skip the storage write for a preview key —
 * there is nothing there to read.
 */
export function collectGuideCompletionEvidence(contentKey: string): CompletionEvidence[] {
  const evidence: CompletionEvidence[] = [];

  if (isPreviewContentKey(contentKey)) {
    entries.get(contentKey)?.forEach((bySteps) => {
      bySteps.forEach((entry, stepId) => {
        if (entry.completed) {
          evidence.push({ kind: 'do-it', blockId: stepId });
        }
      });
    });
    previewAcknowledgedSections.get(contentKey)?.forEach((sectionId) => {
      evidence.push({ kind: 'mark-section-complete', blockId: sectionId });
    });
  } else {
    noteResetToken(contentKey);
    for (const stepId of interactiveStepStorage.listAllCompleted(contentKey)) {
      evidence.push({ kind: 'do-it', blockId: stepId });
    }
    for (const sectionId of sectionAcknowledgementStorage.listAllAcknowledged(contentKey)) {
      evidence.push({ kind: 'mark-section-complete', blockId: sectionId });
    }
  }

  return evidence;
}

interface GuidePercentage {
  percent: number;
  complete: boolean;
  /** Whether any evidence was found at all — what the announcement reports as `hasProgress`. */
  evidenced: boolean;
}

/**
 * The guide's current percentage. The mark is checked first and short-circuits
 * everything else, as `refreshGuidePercentage` always did: it outranks every
 * derived signal, and this runs as a `useSyncExternalStore` snapshot on every
 * render of the Mark complete footer, where scanning storage for the other
 * evidence kinds would be an uncached, unnecessary read. Short-circuiting
 * here also means a mark is authoritative even before this content key's
 * frozen index has published — the two are otherwise unrelated facts.
 *
 * Past the mark, `undefined` when the index hasn't published yet for this
 * content key (the content-load seam in `content-renderer.tsx` hasn't run)
 * or the content has no countable blocks at all (not guide-shaped).
 */
function computeGuideProgress(contentKey: string): GuidePercentage | undefined {
  const active = getGuideIndex(contentKey);
  if (active?.choiceModel) {
    if (!isGuideChoiceProgressReady(contentKey)) {
      return undefined;
    }
    const progress = choiceGuideProgress(
      active.choiceModel,
      withConditionalCompletionTargets(active.index),
      collectGuideCompletionEvidence(contentKey),
      {
        ...active.responses,
        [CHOICE_COMPLETION_VARIABLE]: JSON.stringify(
          isPreviewContentKey(contentKey) ? [] : guideCompletionMarkStorage.getChoiceCompletionKeys(contentKey)
        ),
      },
      getHiddenGuideSections(contentKey)
    );
    const activePositions = activeUnmarkedChoicePositions(
      active.choiceModel,
      active.responses ?? {},
      getHiddenGuideSections(contentKey),
      isPreviewContentKey(contentKey) ? [] : guideCompletionMarkStorage.getChoiceCompletionKeys(contentKey)
    );
    const activeConditionals = Array.from(active.index.conditionalPositions ?? []).filter(([, position]) =>
      activePositions.has(position)
    );
    if (
      !conditionalBranchesReady(
        activeConditionals.map(([id]) => id),
        getGuideConditionalBranches(contentKey)
      )
    ) {
      return undefined;
    }
    const unfinished = activeConditionals.some(
      ([id]) =>
        !conditionalWorkComplete(
          [id],
          getGuideConditionalBranches(contentKey),
          collectGuideCompletionEvidence(contentKey)
        )
    );
    return {
      percent: unfinished ? Math.min(99, progress.percent) : progress.percent,
      complete: progress.complete && !unfinished,
      evidenced: progress.position > 0,
    };
  }
  if (guideCompletionMarkStorage.isMarked(contentKey)) {
    return { percent: 100, complete: true, evidenced: true };
  }
  if (!active) {
    return undefined;
  }
  if (
    !conditionalBranchesReady(active.index.conditionalPositions?.keys() ?? [], getGuideConditionalBranches(contentKey))
  ) {
    return undefined;
  }
  const evidence = collectGuideCompletionEvidence(contentKey);
  const progress = guideProgress(withConditionalCompletionTargets(active.index), evidence);
  const unfinished = Array.from(active.index.conditionalPositions ?? []).filter(
    ([id]) => !conditionalWorkComplete([id], getGuideConditionalBranches(contentKey), evidence)
  );
  if (unfinished.length) {
    const boundary = Math.min(...unfinished.map(([, position]) => position - 1));
    return {
      percent: Math.min(progress.percent, Math.floor((boundary / active.index.totalBlockCount) * 100), 99),
      complete: false,
      evidenced: progress.position > 0,
    };
  }
  // `position`, not `percent`: the first step of a 250-block guide rounds to
  // 0%, and a reader who has done something has progress either way.
  return { percent: progress.percent, complete: progress.complete, evidenced: progress.position > 0 };
}

function persistSection(contentKey: string, sectionId: string, origin?: ProgressOrigin): void {
  const bySteps = stepsFor(contentKey, sectionId);
  const completedIds = new Set<string>();
  const skippedIds = new Set<string>();
  bySteps.forEach((entry, stepId) => {
    if (entry.completed) {
      completedIds.add(stepId);
      if (entry.reason === 'skipped') {
        skippedIds.add(stepId);
      }
    }
  });
  // Preview-mode sandbox (#842 Bug 3): block-editor previews must not
  // pollute localStorage with progress tied to throwaway content keys.
  // The in-memory cache + the events still update so ephemeral UI
  // (preview "Reset guide" button) keeps reacting, and so does the Mark
  // complete footer's own live percentage — see `collectEvidence`.
  const isPreview = isPreviewContentKey(contentKey);
  if (!isPreview) {
    // Empty completedIds → fully clear the storage entry rather than
    // leaving an empty Set marker. Keeps the "no progress" predicate
    // (`hasProgress`) and reset-detection clean.
    const loading = hydrationClears.get(`${contentKey}::${sectionId}`);
    const clearedDuringLoad = loading instanceof Set ? loading : undefined;
    if (completedIds.size === 0 && !clearedDuringLoad) {
      interactiveStepStorage.clear(contentKey, sectionId);
    } else {
      interactiveStepStorage.setCompleted(contentKey, sectionId, completedIds, skippedIds, clearedDuringLoad);
    }
  }
  refreshGuidePercentage(contentKey, origin);
  // Tail-reset / partial-reset coverage for the legacy
  // `interactive-progress-cleared` event. The manual reset paths
  // (handleResetSection, useContentReset, block-editor preview reset)
  // dispatch this event directly; the store also drops to zero progress
  // when the user redoes the first step or runs a reset path that
  // doesn't go through one of those manual sites. Fire here whenever
  // the *guide* total falls to zero so the alignment-prompt and
  // preview-reset-button consumers see every clear path. Guarded on
  // !isPreview to mirror persistence; the preview path manages its own
  // dispatch elsewhere.
  if (!isPreview && completedIds.size === 0 && typeof window !== 'undefined') {
    const guideTotal = interactiveStepStorage.countAllCompleted(contentKey);
    // Both counts must be zero — passive acks are real progress even
    // when no interactive step is recorded, so clearing the last step
    // in a mixed guide must not fire "cleared" while acks remain.
    const ackTotal = sectionAcknowledgementStorage.countAllAcknowledged(contentKey);
    if (guideTotal === 0 && ackTotal === 0) {
      window.dispatchEvent(
        new CustomEvent(StorageEvents.InteractiveProgressCleared, { detail: { contentKey, sectionId } })
      );
    }
  }
}

/**
 * The completion store's sole write path for a guide's percentage: the
 * frozen block index (`active-guide-index.ts`) owns the denominator and
 * positions, `collectEvidence` bridges every storage-backed signal into the
 * shared evidence shape, and `guideProgress` (`src/lib/guide-stats`) turns
 * that into a position — the same arithmetic every other reader of the
 * percentage agrees with, so no clamp is needed here: `guideProgressAtPosition`
 * already clamps a non-finite or over-range position.
 */
function refreshGuidePercentage(contentKey: string, origin?: ProgressOrigin): void {
  const isCurrent = interactiveCompletionStorage.trackResets([contentKey]);
  dropProgressFromBeforeReset(contentKey);
  const progress = computeGuideProgress(contentKey);
  if (progress === undefined) {
    return;
  }
  settleLoadBaseline(contentKey, progress.percent, origin);
  // Preview content keys never persist (see `persistSection`) — writing here
  // would also crowd `interactiveCompletionStorage`'s capped namespace with
  // throwaway entries that displace real readers' progress. Nothing durable
  // to wait for, so the announcement goes out now.
  if (isPreviewContentKey(contentKey)) {
    announceGuidePercentage(contentKey, progress, origin);
    return;
  }
  void persistAndAnnounceGuidePercentage(contentKey, progress, isCurrent, origin);
}

function settleLoadBaseline(contentKey: string, percent: number, origin?: ProgressOrigin): void {
  const baseline = pendingLoadBaselines.get(contentKey);
  if (baseline === undefined) {
    return;
  }
  pendingLoadBaselines.delete(contentKey);
  if (origin !== 'change' && baseline < 100 && percent === 100) {
    loadCompletionCrossings.add(contentKey);
  }
}

function announceGuidePercentage(contentKey: string, progress: GuidePercentage, origin?: ProgressOrigin): void {
  dispatchProgress({
    kind: 'guide',
    contentKey,
    percentage: progress.percent,
    hasProgress: progress.evidenced,
    ...(origin && { origin }),
  });
}

/**
 * The announcement every reader of the percentage that does NOT recompute it
 * — a path rollup, a journey mean — depends on to re-read. It fires after the
 * write it describes, and from here rather than from a caller, so a reset-only
 * write (redoing the last completed step in a section persists a lower
 * percentage) announces exactly like a completion does. Announcing before the
 * write landed would let a subscriber that reads storage on notification see
 * the number this call replaced.
 */
async function persistAndAnnounceGuidePercentage(
  contentKey: string,
  progress: GuidePercentage,
  isCurrent: () => boolean,
  origin?: ProgressOrigin
): Promise<void> {
  try {
    const sharedTutorial = contentKey.startsWith('bundled:') && isBundledTutorial(contentKey.slice('bundled:'.length));
    const previous =
      sharedTutorial && origin === 'load' ? (interactiveCompletionStorage.peekAll()[contentKey] ?? 0) : 0;
    progress = { ...progress, percent: Math.max(previous, progress.percent) };
    await interactiveCompletionStorage.set(contentKey, progress.percent, isCurrent);
  } catch (error) {
    // Announce regardless: the derived number moved whether or not the record
    // took, and a reader recomputing from evidence would otherwise stay stale.
    logger.warn('Failed to persist guide percentage', { error });
  }
  if (!isCurrent()) {
    // Computed before a reset, so there is nothing to announce but that storage changed.
    dropProgressFromBeforeReset(contentKey);
    announceGuideProgressChanged();
    return;
  }
  announceGuidePercentage(contentKey, progress, origin);
}

/**
 * Public entry point for callers that update progress outside the
 * step-write path (e.g. a section acknowledgement), where `persistSection`
 * is never called and would otherwise leave the percentage stale. Pass
 * `'change'` only for a write the reader just made; omit it for a reset.
 */
export function refreshAndNotifyGuideProgress(contentKey: string, origin?: ProgressOrigin): void {
  contentKey = bundledTutorialContentKey(contentKey);
  refreshGuidePercentage(contentKey, origin);
  notify(contentKey);
}

/**
 * Content-load-seam counterpart to {@link refreshAndNotifyGuideProgress},
 * for a percentage that may have been PERSISTED under a counting rule this
 * guide's evidence has never been recomputed against — the transitional gap
 * `old-rule-percentages-reinterpreted` names: a base-model completedSteps /
 * totalDocumentSteps figure read back verbatim by the new position / total
 * BlockCount rule, systematically higher, with no version on the record and
 * no migration. Reopening a guide with any real evidence recomputes and
 * re-persists it under the current rule, right at the seam that first makes
 * recomputation possible (the frozen index just published).
 *
 * Guarded on evidence existing at all — an untouched guide would otherwise
 * write a 0 into the capped `interactiveCompletionStorage` namespace on
 * every load, competing with real readers' progress for the same bound.
 */
export function refreshGuidePercentageOnLoad(contentKey: string): void {
  contentKey = bundledTutorialContentKey(contentKey);
  if (collectGuideCompletionEvidence(contentKey).length === 0) {
    return;
  }
  if (!pendingLoadBaselines.has(contentKey)) {
    pendingLoadBaselines.set(contentKey, interactiveCompletionStorage.peekAll()[contentKey] ?? 0);
  }
  refreshAndNotifyGuideProgress(contentKey, 'load');
}

/**
 * Whether a load-time recompute is what first took this guide to 100%, judged
 * against the percentage persisted before it. That percentage lives in the
 * same per-browser record as the evidence that produces it. True at most once
 * per crossing.
 */
export function takeLoadCompletionCrossing(contentKey: string): boolean {
  contentKey = bundledTutorialContentKey(contentKey);
  return loadCompletionCrossings.delete(contentKey);
}

export interface UseStepCompletionResult {
  completed: boolean;
  reason: ProgressReason | null;
}

export function useStepCompletion(stepId: string, sectionId: string = STANDALONE_SECTION_ID): UseStepCompletionResult {
  const contentKey = useGuideContentKey();
  ensureHydrated(contentKey, sectionId);

  const subscribe = useCallback((listener: () => void) => subscribeToContent(contentKey, listener), [contentKey]);

  const getSnapshot = useCallback((): StepCompletionEntry => {
    const entry = entries.get(contentKey)?.get(sectionId)?.get(stepId);
    return entry ?? IDLE_ENTRY;
  }, [contentKey, sectionId, stepId]);

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { completed: snapshot.completed, reason: snapshot.reason };
}

export function markStepCompleted(
  stepId: string,
  sectionId: string | undefined,
  reason: ProgressReason,
  contentKey = getContentKey(),
  origin: ProgressOrigin = 'change'
): void {
  const resolvedSection = sectionId ?? STANDALONE_SECTION_ID;
  dropProgressFromBeforeReset(contentKey);
  ensureHydrated(contentKey, resolvedSection);

  const bySteps = stepsFor(contentKey, resolvedSection);
  const existing = bySteps.get(stepId);
  if (
    existing?.completed &&
    (existing.reason === reason ||
      existing.reason === 'skipped' ||
      existing.reason === 'observed' ||
      existing.reason === 'objectives')
  ) {
    return;
  }
  if (origin === 'change') {
    noteChangeCompletion(contentKey, resolvedSection, stepId);
  }
  bySteps.set(stepId, { completed: true, reason, completedAt: Date.now() });
  bumpSectionVersion(contentKey, resolvedSection);
  persistSection(contentKey, resolvedSection, origin);
  notify(contentKey);
  dispatchProgress({
    kind: 'step',
    stepId,
    sectionId: resolvedSection === STANDALONE_SECTION_ID ? undefined : resolvedSection,
    completed: true,
    reason,
  });
}

function noteChangeCompletion(contentKey: string, sectionId: string, stepId: string): void {
  const bySection = changeCompletions.get(contentKey) ?? new Map<string, Set<string>>();
  changeCompletions.set(contentKey, bySection);
  bySection.set(sectionId, (bySection.get(sectionId) ?? new Set()).add(stepId));
}

function forgetChangeCompletions(contentKey: string, sectionId: string, stepIds: readonly string[]): void {
  const changed = changeCompletions.get(contentKey)?.get(sectionId);
  stepIds.forEach((stepId) => changed?.delete(stepId));
}

/** Whether a step still completed in this section was completed as a reader's change in this tab. */
export function sectionHasChangeCompletion(contentKey: string, sectionId: string): boolean {
  const steps = entries.get(contentKey)?.get(sectionId);
  const changed = changeCompletions.get(contentKey)?.get(sectionId);
  return !!steps && !!changed && [...changed].some((stepId) => steps.get(stepId)?.completed);
}

export function resetStep(
  stepId: string,
  sectionId: string | undefined = STANDALONE_SECTION_ID,
  contentKey = getContentKey()
): void {
  const resolvedSection = sectionId ?? STANDALONE_SECTION_ID;
  reloadSectionFromBeforeReset(contentKey, resolvedSection);
  // Race guard: must run BEFORE the early-return below, because the
  // pending hydration snapshot may still contain this ID even when the
  // in-memory cache doesn't have it yet.
  noteHydrationClear(contentKey, resolvedSection, [stepId]);
  forgetChangeCompletions(contentKey, resolvedSection, [stepId]);
  const bySteps = stepsFor(contentKey, resolvedSection);
  if (!bySteps.has(stepId)) {
    return;
  }
  bySteps.delete(stepId);
  bumpSectionVersion(contentKey, resolvedSection);
  persistSection(contentKey, resolvedSection);
  notify(contentKey);
  dispatchProgress({
    kind: 'step',
    stepId,
    sectionId: resolvedSection === STANDALONE_SECTION_ID ? undefined : resolvedSection,
    completed: false,
    reason: 'none',
  });
}

/**
 * Synchronous read of a guide's current percentage — for the Mark complete
 * footer's live display, as a `useSyncExternalStore` snapshot on every
 * render. Delegates to the same `computeGuideProgress` bridge
 * `refreshGuidePercentage` writes from, so every reader of the percentage
 * agrees: the completion store is the sole producer. 0 before the guide's
 * frozen index has published for this content key, or for content with no
 * countable blocks at all. Ordinary conditional guides retain their stored
 * percentage until the active branches register.
 */
export function peekGuidePercentage(contentKey: string): number {
  contentKey = bundledTutorialContentKey(contentKey);
  const progress = computeGuideProgress(contentKey);
  if (progress) {
    return progress.percent;
  }
  const active = getGuideIndex(contentKey);
  return active?.index.conditionalPositions?.size && !active.choiceModel
    ? (interactiveCompletionStorage.peekAll()[contentKey] ?? 0)
    : 0;
}

/**
 * Bottom-visible evidence: the end of a guide with no completable block was
 * seen on screen. Content with no block index (a docs page) counts as such a
 * guide unless `expectsBlockIndex` says its index has simply not published.
 * Returns whether the mark was written; it is readable synchronously on return.
 */
export function markGuideEndViewed(contentKey: string, expectsBlockIndex: boolean): boolean {
  contentKey = bundledTutorialContentKey(contentKey);
  if (isPreviewContentKey(contentKey) || guideCompletionMarkStorage.isMarked(contentKey)) {
    return false;
  }
  const active = getGuideIndex(contentKey);
  if (
    active ? active.index.completableBlockCount > 0 || !!active.index.conditionalPositions?.size : expectsBlockIndex
  ) {
    return false;
  }
  let choiceCompletionKeys: string[] | undefined;
  if (active?.choiceModel) {
    const hidden = getHiddenGuideSections(contentKey);
    if (
      !isGuideChoiceProgressReady(contentKey) ||
      active.responses === undefined ||
      choicePathHasUnansweredRequiredInput(active.choiceModel, active.responses, hidden)
    ) {
      return false;
    }
    choiceCompletionKeys = choicePathCompletionKeys(active.choiceModel, active.responses, hidden);
  }
  void guideCompletionMarkStorage
    .setViewed(contentKey, choiceCompletionKeys)
    .then(() => refreshAndNotifyGuideProgress(contentKey));
  return true;
}

export function getGuideCompletionSource(contentKey: string): 'manual' | 'skipped' | 'objectives' {
  contentKey = bundledTutorialContentKey(contentKey);
  // Seeing the end is the completion criterion of a guide with no completable block.
  if (guideCompletionMarkStorage.isViewed(contentKey)) {
    return 'objectives';
  }
  if (guideCompletionMarkStorage.isMarked(contentKey)) {
    return 'manual';
  }
  const skippedIds = new Set(interactiveStepStorage.listAllSkipped(contentKey));
  entries.get(contentKey)?.forEach((bySteps) => {
    bySteps.forEach((entry, stepId) => {
      if (entry.completed && entry.reason === 'skipped') {
        skippedIds.add(stepId);
      }
    });
  });
  const index = getGuideIndex(contentKey)?.index;
  return [...skippedIds].some((blockId) => !index || furthestEvidencedPosition(index, [{ kind: 'do-it', blockId }]) > 0)
    ? 'skipped'
    : 'objectives';
}

export function getSectionSkippedSteps(
  sectionId: string,
  completed: ReadonlySet<string>,
  contentKey = getContentKey()
): ReadonlySet<string> {
  const bySteps = entries.get(contentKey)?.get(sectionId);
  return new Set([...completed].filter((stepId) => bySteps?.get(stepId)?.reason === 'skipped'));
}

/** Subscribe to per-content progress changes. Returns an unsubscribe function. */
export function subscribeProgress(contentKey: string, listener: () => void): () => void {
  contentKey = bundledTutorialContentKey(contentKey);
  return subscribeToContent(contentKey, listener);
}

/**
 * Read the live set of completed step IDs for a single section. The returned
 * set is a stable reference when the membership hasn't changed, so consumers
 * can use it as a `useMemo` / dependency-array input without churn.
 *
 * Replaces `SectionState.completed: Set<string>` — the store is now the
 * single source of truth for completion data, and the section reducer
 * keeps only its acknowledgement state.
 */
export function useSectionCompletion(sectionId: string): ReadonlySet<string> {
  const contentKey = useGuideContentKey();
  ensureHydrated(contentKey, sectionId);

  const subscribe = useCallback((listener: () => void) => subscribeToContent(contentKey, listener), [contentKey]);

  const getSnapshot = useCallback((): number => {
    // Return a primitive "version" — bumps whenever the section's cache
    // changes. useSyncExternalStore re-renders only when this changes,
    // not on every other section's writes. The `useMemo` below builds
    // the actual Set from the version + sectionId.
    return sectionVersionFor(contentKey, sectionId);
  }, [contentKey, sectionId]);

  const version = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // `version` is the bump signal that drives this memo — the deps array
  // intentionally reads from it even though the body computes the result
  // from the mutable `entries` map. Without `version` in the deps, the
  // memo would never invalidate when a sibling step write updates the
  // map in place.
  return useMemo(() => {
    const bySteps = entries.get(contentKey)?.get(sectionId);
    if (!bySteps) {
      return EMPTY_STEP_SET;
    }
    const result = new Set<string>();
    bySteps.forEach((entry, stepId) => {
      if (entry.completed) {
        result.add(stepId);
      }
    });
    return result;
  }, [contentKey, sectionId, version]); // eslint-disable-line react-hooks/exhaustive-deps
}

const EMPTY_STEP_SET: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * Per-section change counter. Bumped every time the section's bucket
 * changes; the snapshot returned by `useSectionCompletion`'s
 * `getSnapshot` is just this number, so React's render-skip works even
 * when the underlying Set's identity would otherwise churn.
 */
const sectionVersions = new Map<string, number>();
function sectionVersionFor(contentKey: string, sectionId: string): number {
  return sectionVersions.get(`${contentKey}::${sectionId}`) ?? 0;
}
function bumpSectionVersion(contentKey: string, sectionId: string): void {
  const key = `${contentKey}::${sectionId}`;
  sectionVersions.set(key, (sectionVersions.get(key) ?? 0) + 1);
}

/**
 * Atomic bulk reset of every step within a section. Used by the section
 * reducer's RESET_SECTION path so a single dispatch produces a single
 * notify pass rather than one per step.
 */
export function resetSection(sectionId: string, contentKey = getContentKey()): void {
  reloadSectionFromBeforeReset(contentKey, sectionId);
  // Note the clear before inspecting the cache — pending hydration's
  // snapshot may still contain IDs even when the in-memory cache is empty.
  noteHydrationClear(contentKey, sectionId, 'all');
  changeCompletions.get(contentKey)?.delete(sectionId);
  const bySteps = entries.get(contentKey)?.get(sectionId);
  const hadEntries = bySteps !== undefined && bySteps.size > 0;
  // Pending hydration: the in-memory cache may be empty even though the
  // storage snapshot contains entries that the user just asked to drop.
  // Clear storage now so the reset survives even if the user navigates
  // away before hydration resolves.
  const hydrationPending = hydrationClears.has(`${contentKey}::${sectionId}`);
  if (!hadEntries && !hydrationPending) {
    return;
  }
  const clearedIds: string[] = [];
  if (bySteps) {
    bySteps.forEach((entry, stepId) => {
      if (entry.completed) {
        clearedIds.push(stepId);
      }
    });
    bySteps.clear();
  }
  if (hadEntries) {
    bumpSectionVersion(contentKey, sectionId);
  }
  persistSection(contentKey, sectionId);
  if (hadEntries) {
    notify(contentKey);
    // Symmetric with resetSteps — fire per-step events so reactive
    // listeners (interactive-conditional, requirement re-checks) see
    // the clear, not just the section-level `interactive-progress-cleared`
    // dispatched by the section's own reset handler.
    clearedIds.forEach((id) => {
      dispatchProgress({
        kind: 'step',
        stepId: id,
        sectionId,
        completed: false,
        reason: 'none',
      });
    });
  }
}

/**
 * Drop any stored completion IDs that are not in the section's current
 * roster, then persist the filtered set. Self-heals on first mount post
 * guide-edit so storage doesn't accumulate orphan IDs after authors
 * rename / delete steps under stable IDs (`MF-1`).
 *
 * Called from `InteractiveSection` once `stepComponents` is known. The
 * call is idempotent — when storage is already aligned with the roster
 * (the common case after the first reconcile) it is a Set-membership
 * check + early return with no writes and no notify.
 *
 * Pre-conditions:
 *   - `roster` must contain every stepId the section currently renders
 *     (including non-completed ones). The function uses the roster as
 *     the authoritative allow-list; anything in storage that is not in
 *     the roster is dropped.
 *   - Safe to call before hydration completes. The hydration `.then`
 *     handler runs `persistSection` itself when it filters cleared IDs,
 *     and this function's writes are additive merges on the same cache.
 */
export function reconcileSection(sectionId: string, roster: readonly string[], contentKey = getContentKey()): void {
  if (dropProgressFromBeforeReset(contentKey)) {
    // The steps saved since the reset are only loading now, and the section won't ask again.
    void ensureHydrated(contentKey, sectionId).then(() => reconcileSection(sectionId, roster, contentKey));
    return;
  }
  // Make sure the section has been hydrated so we have a complete view
  // of what's in storage. Idempotent — short-circuits if already done.
  ensureHydrated(contentKey, sectionId);
  const bySteps = entries.get(contentKey)?.get(sectionId);
  if (!bySteps || bySteps.size === 0) {
    return;
  }
  const allowed = new Set(roster);
  const orphaned: string[] = [];
  bySteps.forEach((_entry, stepId) => {
    if (!allowed.has(stepId)) {
      orphaned.push(stepId);
    }
  });
  if (orphaned.length === 0) {
    return;
  }
  orphaned.forEach((stepId) => bySteps.delete(stepId));
  forgetChangeCompletions(contentKey, sectionId, orphaned);
  bumpSectionVersion(contentKey, sectionId);
  persistSection(contentKey, sectionId, 'load');
  notify(contentKey);
}

/**
 * Evict the in-memory completion cache + hydration marker for a section
 * without touching storage or firing notify. Used by `InteractiveSection`
 * on unmount in preview mode so a remount under the same preview key
 * starts from an empty cache rather than inheriting the prior session's
 * in-memory state.
 *
 * Thin wrapper over `evictSectionCacheForKey` keyed by the currently
 * active content key. Cross-tab paths that receive a `storage` event for
 * a non-active content key must call `evictSectionCacheForKey` directly.
 */
export function evictSectionCache(sectionId: string, contentKey = getContentKey()): void {
  evictSectionCacheForKey(contentKey, sectionId);
}

/**
 * Explicit-content-key variant of `evictSectionCache`. The cross-tab
 * `storage` listener uses this because the event may carry a key that
 * isn't the tab's currently-active content key.
 *
 * Bumps `hydrationVersion[key]` so any hydration scheduled before this
 * call drops its merge on resolve — replaces the brittle
 * `!hydratedSections.has(key)` check (the next `ensureHydrated` cycle
 * re-adds the key before the old `.then` runs).
 */
export function evictSectionCacheForKey(contentKey: string, sectionId: string): void {
  contentKey = bundledTutorialContentKey(contentKey);
  const bySection = entries.get(contentKey);
  if (bySection) {
    bySection.delete(sectionId);
    if (bySection.size === 0) {
      entries.delete(contentKey);
    }
  }
  const key = `${contentKey}::${sectionId}`;
  hydratedSections.delete(key);
  hydrationClears.delete(key);
  sectionVersions.delete(key);
  bumpHydrationVersion(key);
}

/**
 * Evict every in-memory completion entry, hydration marker, and version
 * counter for an entire content key. Notifies subscribers so the next
 * render reads an empty set.
 *
 * Counterpart to `interactiveStepStorage.clearAllForContent` for the
 * in-memory cache. Reset paths that nuke storage for a whole guide
 * (`useContentReset`, `useGuidePreviewProgress.reset`,
 * `learning-paths.hook` per-guide reset) MUST call this — otherwise
 * the cache still holds the prior completions, and the next render
 * resurrects them even though storage is empty.
 *
 * Safe to call with any contentKey, including ones the store hasn't
 * seen — entries / hydration markers / version counters are all
 * Map-keyed by exact string and unknown keys are no-ops.
 *
 * Subscribers via `useStepCompletion` / `useSectionCompletion` capture
 * `getContentKey()` at hook-render time. Eviction by a content key
 * that differs from the active hook's captured key will NOT trigger
 * a re-render for those subscribers — they continue to read from the
 * old cache slot. In practice this is fine: a user only interacts with
 * one active content key at a time, and evictions are scoped to that
 * key. If you need to evict a different content key while subscribers
 * remain mounted under it, use `evictAllContentCaches()` instead.
 */
export function evictContentCache(contentKey: string): void {
  contentKey = bundledTutorialContentKey(contentKey);
  // Otherwise the next load for this key would find the old frozen block
  // index still published and skip recomputing it (publishGuideIndex is
  // idempotent per content key), serving stale positions after a reset.
  evictGuideIndex(contentKey);
  previewAcknowledgedSections.delete(contentKey);
  loadCompletionCrossings.delete(contentKey);
  pendingLoadBaselines.delete(contentKey);
  entries.delete(contentKey);
  changeCompletions.delete(contentKey);
  const prefix = `${contentKey}::`;
  for (const key of Array.from(hydratedSections)) {
    if (key.startsWith(prefix)) {
      hydratedSections.delete(key);
      // Invalidate any in-flight hydration cycle for this section so
      // its `.then` handler bails rather than resurrecting the stale
      // snapshot once the storage read resolves.
      bumpHydrationVersion(key);
    }
  }
  for (const key of Array.from(hydrationClears.keys())) {
    if (key.startsWith(prefix)) {
      hydrationClears.delete(key);
    }
  }
  for (const key of Array.from(sectionVersions.keys())) {
    if (key.startsWith(prefix)) {
      sectionVersions.delete(key);
    }
  }
  // Subscribers (every `useStepCompletion` / `useSectionCompletion` for
  // this content key) re-read snapshots and see the now-empty cache,
  // so the UI flips from "completed" back to "not completed" without
  // waiting for a remount.
  notify(contentKey);
}

/**
 * Atomic bulk reset of the tail of a section (used by RESET_STEP — the
 * user redoes step N, which also clears steps N+1..end).
 */
export function resetSteps(stepIds: readonly string[], sectionId: string, contentKey = getContentKey()): void {
  if (stepIds.length === 0) {
    return;
  }
  reloadSectionFromBeforeReset(contentKey, sectionId);
  // Note the clear before the deletes — even IDs absent from the
  // in-memory cache may still be in the pending storage snapshot.
  noteHydrationClear(contentKey, sectionId, stepIds);
  forgetChangeCompletions(contentKey, sectionId, stepIds);
  const bySteps = entries.get(contentKey)?.get(sectionId);
  if (!bySteps) {
    return;
  }
  let changed = false;
  const clearedIds: string[] = [];
  stepIds.forEach((id) => {
    if (bySteps.delete(id)) {
      changed = true;
      clearedIds.push(id);
    }
  });
  if (changed) {
    bumpSectionVersion(contentKey, sectionId);
    persistSection(contentKey, sectionId);
    notify(contentKey);
    // Per-step progress events keep listeners (interactive-conditional,
    // step-checker recheck, etc.) symmetric with the single-step
    // `resetStep` path. Without this, a tail-reset would silently skip
    // their reactive paths.
    clearedIds.forEach((id) => {
      dispatchProgress({
        kind: 'step',
        stepId: id,
        sectionId,
        completed: false,
        reason: 'none',
      });
    });
  }
}

/**
 * Atomic bulk mark of every step in a section (used by COMPLETE_ALL — the
 * objectives-based auto-completion path).
 */
export function markStepsCompleted(
  stepIds: readonly string[],
  sectionId: string,
  reason: ProgressReason = 'manual',
  origin: ProgressOrigin = 'change',
  contentKey = getContentKey()
): void {
  if (stepIds.length === 0) {
    return;
  }
  dropProgressFromBeforeReset(contentKey);
  ensureHydrated(contentKey, sectionId);
  const bySteps = stepsFor(contentKey, sectionId);
  let changed = false;
  const now = Date.now();
  const newlyCompleted: string[] = [];
  stepIds.forEach((id) => {
    const existing = bySteps.get(id);
    if (!existing || !existing.completed) {
      if (origin === 'change') {
        noteChangeCompletion(contentKey, sectionId, id);
      }
      bySteps.set(id, { completed: true, reason, completedAt: now });
      changed = true;
      newlyCompleted.push(id);
    }
  });
  if (changed) {
    bumpSectionVersion(contentKey, sectionId);
    persistSection(contentKey, sectionId, origin);
    notify(contentKey);
    // Per-step events keep `interactive-conditional` and other
    // `kind: 'step'` listeners reactive after objectives-based and
    // run-section bulk completions; without these dispatches an
    // `exists-reftarget` branch could stay stale until the next DOM /
    // location event.
    newlyCompleted.forEach((id) => {
      dispatchProgress({
        kind: 'step',
        stepId: id,
        sectionId,
        completed: true,
        reason,
      });
    });
  }
}

/**
 * Drop every content key's in-memory completion cache, hydration
 * marker, and version counter. Counterpart to
 * `interactiveStepStorage.clearAll()` for the store. Used by the
 * "Reset progress" action in My Learning, which nukes every guide's
 * storage at once and needs the store to follow.
 *
 * All subscribers (across every content key) are notified so the UI
 * re-reads empty sets immediately.
 */
export function evictAllContentCaches(): void {
  evictAllGuideIndexes();
  previewAcknowledgedSections.clear();
  loadCompletionCrossings.clear();
  pendingLoadBaselines.clear();
  changeCompletions.clear();
  const contentKeys = Array.from(listenersByContent.keys());
  // Bump every existing hydration version BEFORE clearing the maps so
  // any in-flight hydration cycle drops its merge on resolve. Clearing
  // hydrationVersion outright would reset captured versions to 0, which
  // would then match a fresh ensureHydrated cycle's snapshot and let
  // stale data merge.
  for (const key of Array.from(hydratedSections)) {
    bumpHydrationVersion(key);
  }
  entries.clear();
  hydratedSections.clear();
  hydrationClears.clear();
  sectionVersions.clear();
  // Notify each content key that had active subscribers so their
  // `useStepCompletion` / `useSectionCompletion` hooks re-render. We
  // don't clear `listenersByContent` itself — subscribers are still
  // mounted; they just need to re-snapshot.
  contentKeys.forEach((contentKey) => notify(contentKey));
}

/** Test-only reset. Drops the in-memory cache and forgets hydration. */
export function resetCompletionStoreForTests(): void {
  entries.clear();
  cachedResetTokens.clear();
  hydratedSections.clear();
  hydrationClears.clear();
  hydrationVersion.clear();
  listenersByContent.clear();
  sectionVersions.clear();
  previewAcknowledgedSections.clear();
  loadCompletionCrossings.clear();
  pendingLoadBaselines.clear();
  changeCompletions.clear();
  evictAllGuideIndexes();
}

/**
 * Cross-tab synchronisation — `storage` event listener.
 *
 * localStorage is shared across every browser tab on the same origin,
 * but the completion store's caches (`entries`, `hydratedSections`, ...)
 * live in this module instance and are therefore per-tab. Without this
 * listener, tab B's stale cache silently writes back over tab A's
 * authoritative reset (or vice versa) and the user's progress is
 * silently corrupted — no error, log, or UI indicator.
 *
 * The browser fires a `storage` event in every OTHER tab on the same
 * origin whenever localStorage is mutated. We react by evicting the
 * affected section's in-memory cache + bumping its hydration version,
 * then notifying subscribers so the next render re-reads from the
 * authoritative storage snapshot.
 *
 * Best-effort semantics: a pathological interleaving (tab A writes
 * immediately before tab B writes the same key) follows last-write-
 * wins. No merge of conflicting changes.
 *
 * See `docs/developer/STEP_MODEL.md` "Cross-tab synchronisation".
 */
function handleStorageEvent(event: StorageEvent): void {
  // `event.key === null` means `localStorage.clear()` was called by
  // another tab. The interactive-step storage namespace can't survive
  // a full storage wipe, so drop every in-memory cache.
  if (event.key === null) {
    evictAllContentCaches();
    return;
  }

  // The mark is authoritative for the guide percentage, so a mark another tab
  // writes has to reach this tab's subscribers — otherwise the footer shows
  // 100% beside a still-clickable button, and the click mints a second durable
  // record. The mark is keyed by content key alone, so a well-formed key parses
  // with an empty section id; the parser rejects the hybrid backend's timestamp
  // companion and the superseded shape on its own.
  if (event.key.startsWith(StorageKeys.GUIDE_COMPLETION_MARK_PREFIX)) {
    const parsed = parseVersionedStorageKey(StorageKeys.GUIDE_COMPLETION_MARK_PREFIX, event.key);
    if (parsed && parsed.sectionId === '') {
      notify(parsed.contentKey);
    }
    return;
  }

  // An acknowledgement is evidence for the percentage the same way a step is,
  // and this tab's ack scan is cached — so a cross-tab ack has to invalidate
  // it and reach subscribers, or the footer keeps reporting the pre-ack
  // position.
  if (event.key.startsWith(StorageKeys.SECTION_ACKNOWLEDGED_PREFIX)) {
    const parsed = parseVersionedStorageKey(StorageKeys.SECTION_ACKNOWLEDGED_PREFIX, event.key);
    if (parsed) {
      sectionAcknowledgementStorage.invalidateAcknowledgementCache(parsed.contentKey);
      notify(parsed.contentKey);
    }
    return;
  }

  // A reset in another tab. The caches also check the token themselves; this refreshes what is on screen.
  if (event.key === StorageKeys.INTERACTIVE_COMPLETION_RESETS) {
    for (const contentKey of [...cachedResetTokens.keys()]) {
      dropProgressFromBeforeReset(contentKey);
    }
    return;
  }

  // Path rollups and the Completed list read these records whole, so they only need telling to read again.
  if (event.key === StorageKeys.INTERACTIVE_COMPLETION || event.key === StorageKeys.LEARN_JOURNEY_RECORDED) {
    announceGuideProgressChanged();
    return;
  }

  if (!event.key.startsWith(StorageKeys.INTERACTIVE_STEPS_PREFIX)) {
    return;
  }
  // Rebuild the key for each (contentKey, sectionId) pair this store knows
  // about and compare it whole, rather than parsing the event's key.
  for (const hydratedKey of hydratedSections) {
    const separator = hydratedKey.indexOf('::');
    if (separator <= 0) {
      continue;
    }

    const contentKey = hydratedKey.slice(0, separator);
    const sectionId = hydratedKey.slice(separator + 2);

    if (event.key !== buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, contentKey, sectionId)) {
      continue;
    }
    evictSectionCacheForKey(contentKey, sectionId);
    // The completed-step scan cache in `user-storage.ts` is also per-tab and
    // would otherwise return a stale list on the next `listAllCompleted` /
    // `countAllCompleted` call (the evidence bridge, and the tail-reset
    // zero-check in `persistSection`).
    interactiveStepStorage.invalidateCountCache(contentKey);
    notify(contentKey);
    return;
  }
}

function installCrossTabSync(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.addEventListener('storage', handleStorageEvent);
}

installCrossTabSync();
