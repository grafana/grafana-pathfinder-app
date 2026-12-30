import { bundledTutorialContentKey } from '../lib/bundled-tutorial-identity';
import { summarizeGuideBlockIndex } from '../lib/guide-stats/summary';
import { getGuideIndex } from '../global-state/active-guide-index';
import type { CompletionSource, CompletionFact } from '../completion-records/types';
// Learning Journey Helper Functions
// Extracted from docs-fetcher.ts but focused on metadata operations only
// No DOM processing - just data manipulation and navigation logic

import {
  RawContent,
  ContentMetadata,
  Milestone,
  LearningJourneyMetadata,
  SideJourneys,
  RelatedJourneys,
  ConclusionImage,
} from '../types/content.types';
import {
  journeyCompletionStorage,
  learnJourneyRecordStorage,
  milestoneCompletionStorage,
  interactiveCompletionStorage,
} from '../lib/user-storage';
import { sanitizeContentKey } from '../global-state/content-key';
import { resolvePathMemberPercentages, type PathMember } from '../global-state/path-member-join';
import { announceGuideProgressChanged, dispatchProgress } from '../global-state/progress-events';
import { meanOfMemberPercentages } from '../lib/guide-stats';
import { awardBadge, markGuideCompleted, findPathByUrl } from '../lib/guide-completion-bridge';
import {
  recordGuideCompletion,
  recordJourneyCompletion,
  resolveMilestoneCompletionIdentity,
  resolveBundledGuideCompletionIdentity,
  resolveStandaloneGuideCompletionIdentity,
  resolveJourneyCompletionIdentity,
  resolveLearnStepCompletionIdentity,
  resolveLearnJourneyCompletionIdentity,
  isGrafanaLearnUrl,
  manifestGuideId,
  normalizeGuideId,
  type CompletionKey,
  type LearnStepCompletionIdentity,
  type RegisteredGuideIdentity,
  type PathAnalyticsIdentity,
} from '../completion-records';
import { escapeHtml, sanitizeHtmlUrl } from '../security/html-sanitizer';

import { getMilestoneSlug } from '../lib/learning-journey-url';
import { isPrTestUrl } from '../lib/pr-test-marker';
export { getMilestoneSlug };

import { resolveActiveMilestoneSequence, resolveActiveMilestoneToolbarContext } from './active-milestone-sequence';
export { resolveActiveMilestoneSequence, resolveActiveMilestoneToolbarContext };
export type { ActiveMilestoneToolbarContext } from './active-milestone-sequence';

/**
 * Optional manifest/display context threaded from the completion call sites so
 * the recorder can key on `(guideSource, guideId) = (repository, manifest.id)`
 * — never on a loader URL. `repository` is the recommendation-level field: real
 * V1 shapes carry it as a sibling of `manifest`, not inside it (V1PackageManifest
 * has no repository field), so it must be threaded separately. Absent for plain
 * bundled guides, which fall back to `guideSource: 'bundled'` + the slug.
 */
export interface CompletionContext {
  source?: CompletionSource;
  /** From the content becoming ready to completion; guide facts only, never a journey's. */
  durationMs?: number;
  guideStats?: CompletionFact['guideStats'];
  packageManifest?: Record<string, unknown>;
  /** Recommendation-level repository (sibling of manifest in the V1 wire shape). */
  repository?: string;
  guideTitle?: string;
  pathId?: string;
}

const GRAFANA_BASE = new URL('https://grafana.com');

function toAbsoluteGrafanaUrl(url: string): string {
  if (!url) {
    return url;
  }
  try {
    return new URL(url, GRAFANA_BASE).href;
  } catch {
    return url;
  }
}

/**
 * Navigation helpers - these work with metadata, not DOM
 */

export function getNextMilestoneUrl(
  content: RawContent,
  activeTrackId?: string | null,
  activeTrackMilestones?: readonly Milestone[] | null
): string | null {
  const sequence = resolveActiveMilestoneSequence(content, activeTrackId, activeTrackMilestones);
  if (!sequence) {
    return null;
  }

  // Milestones are sequentially numbered from 1. Locked (unresolved) entries
  // aren't navigable, so skip forward past any run of them to the next
  // resolved milestone — a path whose next member hasn't published yet
  // shouldn't dead-end the toolbar (RFC CUSTOM-GUIDE-PACKAGES.md §6.5).
  const nextMilestone = sequence.milestones.find((m) => m.number > sequence.currentMilestone && !m.isLocked);
  return nextMilestone ? nextMilestone.url : null;
}

export function getPreviousMilestoneUrl(
  content: RawContent,
  activeTrackId?: string | null,
  activeTrackMilestones?: readonly Milestone[] | null
): string | null {
  const sequence = resolveActiveMilestoneSequence(content, activeTrackId, activeTrackMilestones);
  if (!sequence) {
    return null;
  }

  const { currentMilestone, milestones } = sequence;
  if (currentMilestone < 1) {
    return null;
  }

  // Skip backward past any locked entries to the nearest resolved milestone.
  const candidates = milestones.filter((m) => m.number < currentMilestone && !m.isLocked);
  if (candidates.length > 0) {
    const prevMilestone = candidates.reduce((latest, m) => (m.number > latest.number ? m : latest));
    return prevMilestone.url;
  }

  // A track-only guide carries no learningJourney and so has no cover to
  // fall back to — staying at "no previous" is a safe no-op, not a regression.
  return content.type === 'learning-journey' ? content.metadata.learningJourney?.baseUrl || null : null;
}

/**
 * The manifest guide id `getNextMilestoneUrl` would navigate to, when there
 * is one — undefined at the last milestone (no next) and for any resolver
 * failure (a locked placeholder Milestone has no real id populated). Threaded
 * through `loadTab`'s `explicitGuideId` so the toolbar's Next arrow and its
 * Alt+Right shortcut classify the resulting load by direct id lookup instead
 * of the fallback URL comparison — see `fetchPackageContent`'s own doc comment.
 */
export function getNextMilestoneId(
  content: RawContent,
  activeTrackId?: string | null,
  activeTrackMilestones?: readonly Milestone[] | null
): string | undefined {
  const sequence = resolveActiveMilestoneSequence(content, activeTrackId, activeTrackMilestones);
  if (!sequence) {
    return undefined;
  }
  return sequence.milestones.find((m) => m.number > sequence.currentMilestone && !m.isLocked)?.id;
}

/**
 * The manifest guide id `getPreviousMilestoneUrl` would navigate to —
 * undefined both when there is no earlier resolved milestone (Previous falls
 * back to the cover page, which has no guide id of its own) and at the first
 * milestone (no previous at all). See `getNextMilestoneId`'s own doc comment.
 */
export function getPreviousMilestoneId(
  content: RawContent,
  activeTrackId?: string | null,
  activeTrackMilestones?: readonly Milestone[] | null
): string | undefined {
  const sequence = resolveActiveMilestoneSequence(content, activeTrackId, activeTrackMilestones);
  if (!sequence) {
    return undefined;
  }

  const { currentMilestone, milestones } = sequence;
  if (currentMilestone < 1) {
    return undefined;
  }

  const candidates = milestones.filter((m) => m.number < currentMilestone && !m.isLocked);
  if (candidates.length === 0) {
    return undefined;
  }
  return candidates.reduce((latest, m) => (m.number > latest.number ? m : latest)).id;
}

export function getCurrentMilestone(content: RawContent): Milestone | null {
  if (content.type !== 'learning-journey' || !content.metadata.learningJourney) {
    return null;
  }

  const { currentMilestone, milestones } = content.metadata.learningJourney;
  return milestones.find((m) => m.number === currentMilestone) || null;
}

export function getTotalMilestones(content: RawContent): number {
  if (content.type !== 'learning-journey' || !content.metadata.learningJourney) {
    return 0;
  }

  return content.metadata.learningJourney.totalMilestones;
}

/**
 * Progress tracking helpers
 */
/** One milestone's own percentage, as the journey mean's per-member input. */
export interface MilestonePercentage {
  milestone: Milestone;
  /** `undefined` when the member resolved to no key at all — excluded from the mean. */
  percent: number | undefined;
}

/**
 * Confirmed-persisted guard: a key lands here only after its
 * `interactiveCompletionStorage.set` call has resolved, so a burst of
 * renders backfilling the same milestone stops re-queuing it once the write
 * actually landed. Never cleared, since a successful backfill never needs to
 * run twice for a given session.
 */
const backfilledMilestoneKeys = new Set<string>();

/**
 * In-flight guard: a key lands here as soon as its write is queued, before
 * the write resolves, so a second render in the same tick doesn't queue a
 * duplicate write for a key that's already waiting its turn.
 */
const backfillQueuedKeys = new Set<string>();

/** Test-only reset, mirroring `resetContentKeyForTests` — clears both guards
 *  so each test starts from the same baseline instead of inheriting another
 *  test's backfilled or in-flight keys. */
export function resetMilestoneBackfillGuardForTests(): void {
  backfilledMilestoneKeys.clear();
  backfillQueuedKeys.clear();
}

/**
 * Belt-and-suspenders queue for every milestone-completion write THIS MODULE
 * makes (the legacy backfill and {@link markMilestoneDone}'s own write).
 * `interactiveCompletionStorage` (see bounded-record-storage.ts) already
 * serializes every write it receives regardless of caller, so this is no
 * longer required for correctness — but it keeps a fast, synchronous-looking
 * write ordering local to this module's own two writers without depending on
 * the storage layer's queue being awaited first, and keeps this module's
 * behavior identical if that guarantee ever moved back out of the storage
 * layer.
 */
let milestoneCompletionWriteQueue: Promise<unknown> = Promise.resolve();

function queueMilestoneCompletionWrite(
  contentKey: string,
  percentage: number,
  isCurrent: () => boolean
): Promise<void> {
  const write = milestoneCompletionWriteQueue.then(() =>
    interactiveCompletionStorage.set(contentKey, percentage, isCurrent)
  );
  // Swallow so one failed write doesn't poison the queue for writes queued
  // after it; interactiveCompletionStorage.set already logs its own errors.
  milestoneCompletionWriteQueue = write.catch(() => undefined);
  return write;
}

/**
 * Migrates a legacy `milestoneCompletionStorage` completion into
 * `interactiveCompletionStorage`, once, so the two mechanisms this journey
 * predates converge onto the one the read side now relies on exclusively.
 *
 * Safe by construction: it only ever writes 100 (the maximum), only for a
 * milestone the legacy store already reports done, and only when the new
 * store doesn't already hold that value — so it can't lower or overwrite
 * real progress. The write is queued but not awaited by the caller (the
 * caller's own render already reflects the legacy completion this tick,
 * since it reads `milestoneCompletionStorage` directly too).
 * `backfilledMilestoneKeys` only gains the key once this write actually
 * resolves — so a render that fires before the first write lands re-queues
 * rather than silently no-ops on a write that never happened.
 */
function backfillLegacyMilestoneCompletion(contentKey: string, alreadyPersisted: number | undefined): void {
  if (alreadyPersisted === 100 || backfilledMilestoneKeys.has(contentKey) || backfillQueuedKeys.has(contentKey)) {
    return;
  }
  backfillQueuedKeys.add(contentKey);
  const isCurrent = interactiveCompletionStorage.trackResets([contentKey]);
  void queueMilestoneCompletionWrite(contentKey, 100, isCurrent).then(
    () => {
      backfillQueuedKeys.delete(contentKey);
      if (!isCurrent()) {
        return;
      }
      backfilledMilestoneKeys.add(contentKey);
      dispatchProgress({ kind: 'guide', contentKey, percentage: 100, hasProgress: true });
    },
    // interactiveCompletionStorage.set never rejects today (its own
    // setInternal swallows and logs), so this is a defensive backstop rather
    // than a reachable path: clear the in-flight guard instead of leaving the
    // key stuck queued forever if that ever changes.
    () => {
      backfillQueuedKeys.delete(contentKey);
    }
  );
}

/**
 * Each unlocked milestone's own percentage, in journey order — the per-member
 * half of {@link journeyProgressFromMilestones}, exposed so a surface that
 * paints one mark per milestone (the toolbar's segmented bar) reads the very
 * numbers the journey percentage is the mean of, rather than a second opinion
 * such as navigation position.
 *
 * Also the one place legacy `milestoneCompletionStorage` data (pre-dates the
 * guide-ID-keyed store) gets folded into `interactiveCompletionStorage`: both
 * the cover page and the toolbar call this, so a journey backfills the first
 * time either screen reads it.
 */
export function journeyMilestonePercentages(
  baseUrl: string,
  milestones: readonly Milestone[]
): readonly MilestonePercentage[] {
  const unlocked = milestones.filter((m) => !m.isLocked);
  if (unlocked.length === 0) {
    return [];
  }

  const members: PathMember[] = unlocked.map((m) => ({ id: getMilestoneSlug(m.url) || m.url, url: m.url }));
  // The milestone URLs resolve alias-keyed records the canonical base URL
  // alone would miss — the same argument the cover page's async read passes,
  // so both screens see one set of completed milestones.
  const legacyCompletedSlugs = milestoneCompletionStorage.getCompletedSync(
    baseUrl,
    milestones.map((m) => m.url)
  );
  const persistedPercentages = interactiveCompletionStorage.peekAll();
  const { members: resolved } = resolvePathMemberPercentages(members, {
    completedMemberIds: Array.from(legacyCompletedSlugs),
    // interactiveCompletionStorage, and only that — journeyCompletionStorage
    // holds no record under backend-guide: for a partially progressed
    // member, so joining against it would exclude every one of them.
    persistedPercentages,
  });

  for (const milestone of unlocked) {
    const slug = getMilestoneSlug(milestone.url);
    if (slug && legacyCompletedSlugs.has(slug)) {
      const contentKey = sanitizeContentKey(milestone.url);
      backfillLegacyMilestoneCompletion(contentKey, persistedPercentages[contentKey]);
    }
  }

  return unlocked.map((milestone, index) => ({ milestone, percent: resolved[index]?.percent }));
}

/**
 * The mean-of-members half of {@link journeyProgressFromMilestones}, taking
 * an already-resolved {@link journeyMilestonePercentages} result — so a
 * caller that needs both the per-milestone percentages and their mean (the
 * cover page) can call `journeyMilestonePercentages` once and derive both,
 * rather than computing it twice (once directly, once inside
 * `journeyProgressFromMilestones`).
 */
export function percentagesToProgress(percentages: readonly MilestonePercentage[]): number {
  const resolvedPercentages = percentages.flatMap(({ percent }) => (percent === undefined ? [] : [percent]));

  return meanOfMemberPercentages(resolvedPercentages).percent;
}

/**
 * The shared calculation behind {@link getJourneyProgress}, taking the
 * journey's own identity rather than a full `RawContent` — so the cover
 * page (`LearningPathTableOfContents`, which has `milestones` and `baseUrl`
 * but not a `RawContent`) computes the identical number rather than a
 * second, independent one. A reader must not see two different percentages
 * for the same journey on adjacent screens.
 */
export function journeyProgressFromMilestones(baseUrl: string, milestones: readonly Milestone[]): number {
  return percentagesToProgress(journeyMilestonePercentages(baseUrl, milestones));
}

/**
 * A journey's percentage: the mean of its unlocked milestones' own
 * percentages (docs/design/COMPLETION-MODEL.md, decision 4 applied to
 * milestones as path members). Not a navigation position — opening the
 * last milestone of a ten-milestone journey having completed nothing no
 * longer reports 100%.
 *
 * Each milestone is a member keyed by its own URL (decision 9's join), so
 * this reads the SAME per-milestone percentage the milestone reports for
 * itself as a guide. Locked milestones are excluded from both halves of the
 * mean — `totalMilestones` is the locked-inclusive display count, and using
 * it would make 100% unreachable on any partially published journey.
 */
export function getJourneyProgress(content: RawContent): number {
  if (content.type !== 'learning-journey' || !content.metadata.learningJourney) {
    return 0;
  }

  const lj = content.metadata.learningJourney;
  return journeyProgressFromMilestones(lj.baseUrl, lj.milestones);
}

export function isJourneyCoverPage(content: RawContent): boolean {
  if (content.type !== 'learning-journey' || !content.metadata.learningJourney) {
    return false;
  }

  return content.metadata.learningJourney.currentMilestone === 0;
}

export function isLastMilestone(content: RawContent): boolean {
  if (content.type !== 'learning-journey' || !content.metadata.learningJourney) {
    return false;
  }

  const { currentMilestone, milestones } = content.metadata.learningJourney;

  // "Last" = the highest-numbered UNLOCKED milestone. Locked (unpublished)
  // trailing members must not block a partially-published path from reaching its
  // final reachable step (which is what drives last-milestone auto-complete).
  const unlockedNumbers = milestones.filter((m) => !m.isLocked).map((m) => m.number);
  if (unlockedNumbers.length === 0) {
    return false;
  }
  return currentMilestone === Math.max(...unlockedNumbers);
}

/**
 * Number of navigable (unlocked) milestones. Locked members are placeholders for
 * unpublished content (RFC §6.5) and are unreachable; `totalMilestones` stays the
 * locked-inclusive display count.
 *
 * This is NOT the journey completion threshold. Completion is whole-set
 * membership of the current milestone URLs — see `markMilestoneDone` and
 * `journey-threshold-membership` — never a count, which stale URLs from a
 * renamed or reordered path can cross while current milestones are outstanding.
 */
export function countUnlockedMilestones(milestones: Milestone[]): number {
  return milestones.filter((m) => !m.isLocked).length;
}

export function isFirstMilestone(content: RawContent): boolean {
  if (content.type !== 'learning-journey' || !content.metadata.learningJourney) {
    return false;
  }

  const { currentMilestone } = content.metadata.learningJourney;

  // Since milestones are now sequentially numbered from 1, this is simple
  return currentMilestone === 1;
}

/**
 * Content enhancement helpers
 * These prepare content for rendering but don't manipulate DOM
 */
export function generateJourneyContentWithExtras(
  baseContent: string,
  metadata: LearningJourneyMetadata,
  skipReadyToBegin = false
): string {
  let enhancedContent = baseContent;

  // Add "Ready to Begin" button for cover pages (milestone 0), unless skipped
  if (!skipReadyToBegin && metadata.currentMilestone === 0 && metadata.totalMilestones > 0) {
    enhancedContent = addReadyToBeginButton(enhancedContent, metadata);
  }

  const currentMilestone = getCurrentMilestoneFromMetadata(metadata);

  // Add side journeys if present
  if (currentMilestone?.sideJourneys) {
    enhancedContent = appendSideJourneysToContent(enhancedContent, currentMilestone.sideJourneys);
  }

  // Add related journeys if present
  if (currentMilestone?.relatedJourneys) {
    enhancedContent = appendRelatedJourneysToContent(enhancedContent, currentMilestone.relatedJourneys);
  }

  // Add conclusion image if present
  if (currentMilestone?.conclusionImage) {
    enhancedContent = addConclusionImageToContent(enhancedContent, currentMilestone.conclusionImage);
  }

  // Duplicates the React cover-page hero's Resume/Start CTA and the
  // toolbar's Next arrow — skip it on the cover page and on Learn lessons.
  if (metadata.currentMilestone !== 0 && !isGrafanaLearnUrl(metadata.baseUrl)) {
    enhancedContent = appendBottomNavigationToContent(
      enhancedContent,
      metadata.currentMilestone,
      metadata.totalMilestones
    );
  }

  return enhancedContent;
}

function getCurrentMilestoneFromMetadata(metadata: LearningJourneyMetadata): Milestone | null {
  return metadata.milestones.find((m) => m.number === metadata.currentMilestone) || null;
}

/**
 * Content appending functions
 * These generate HTML strings to append to content
 */
function addReadyToBeginButton(content: string, metadata: LearningJourneyMetadata): string {
  // The entry point is the first UNLOCKED milestone — a locked (unpublished)
  // milestone 1 has url:'' and would render the primary CTA as a dead button.
  // If nothing is published yet, emit no button.
  const firstMilestone = metadata.milestones.find((m) => !m.isLocked);

  if (!firstMilestone) {
    return content;
  }

  const readyToBeginHtml = `
    <div class="journey-ready-to-begin">
      <div class="journey-ready-container">
        <h3>Ready to begin?</h3>
        <button class="journey-ready-button" 
                data-journey-start="true" 
                data-milestone-url="${sanitizeHtmlUrl(firstMilestone.url)}">
          <span class="journey-ready-icon">▶</span>
          Ready to Begin
        </button>
        <p class="journey-ready-description">
          ${metadata.totalMilestones} milestone${metadata.totalMilestones !== 1 ? 's' : ''} • Interactive journey
        </p>
      </div>
    </div>
  `;

  return content + readyToBeginHtml;
}

function appendSideJourneysToContent(content: string, sideJourneys: SideJourneys): string {
  if (!sideJourneys.items || sideJourneys.items.length === 0) {
    return content;
  }

  const sideJourneysHtml = `
    <div class="journey-side-journeys">
      <h3 class="journey-side-journeys-title">${escapeHtml(sideJourneys.heading)}</h3>
      <ul class="journey-side-journeys-list">
        ${sideJourneys.items
          .map(
            (item) => `
          <li class="journey-side-journey-item">
            <a href="${sanitizeHtmlUrl(toAbsoluteGrafanaUrl(item.link))}" 
               target="_blank" 
               rel="noopener noreferrer"
               data-side-journey-link="true"
               class="journey-side-journey-link">
              ${escapeHtml(item.title)}
            </a>
          </li>
        `
          )
          .join('')}
      </ul>
    </div>
  `;

  return content + sideJourneysHtml;
}

function appendRelatedJourneysToContent(content: string, relatedJourneys: RelatedJourneys): string {
  if (!relatedJourneys.items || relatedJourneys.items.length === 0) {
    return content;
  }

  const relatedJourneysHtml = `
    <div class="journey-related-journeys">
      <h3 class="journey-related-journeys-title">${escapeHtml(relatedJourneys.heading)}</h3>
      <ul class="journey-related-journeys-list">
        ${relatedJourneys.items
          .map(
            (item) => `
          <li class="journey-related-journey-item">
            <a href="${sanitizeHtmlUrl(toAbsoluteGrafanaUrl(item.link))}"
               data-related-journey-link="true"
               class="journey-related-journey-link">
              ${escapeHtml(item.title)}
            </a>
          </li>
        `
          )
          .join('')}
      </ul>
    </div>
  `;

  return content + relatedJourneysHtml;
}

function addConclusionImageToContent(content: string, conclusionImage: ConclusionImage): string {
  const conclusionImageHtml = `
    <div class="journey-conclusion-image">
      <img src="${sanitizeHtmlUrl(conclusionImage.src)}" 
           alt="Journey conclusion" 
           width="${escapeHtml(String(conclusionImage.width))}" 
           height="${escapeHtml(String(conclusionImage.height))}"
           class="journey-conclusion-img" />
    </div>
  `;

  return content + conclusionImageHtml;
}

// Next/Previous disabled state can't be decided here — this runs at
// content-fetch time, before a tab's active Path Track is known. Both
// always render; useLinkClickHandler's live, track-aware sync decides real
// disabled state after mount.
function appendBottomNavigationToContent(content: string, currentMilestone: number, totalMilestones: number): string {
  const navigationHtml = `
    <div class="journey-bottom-navigation">
      <div class="journey-bottom-nav-container">
        <button class="btn btn--primary journey-nav-prev"
                data-journey-nav="prev">
          ← Previous
        </button>
        <span class="journey-progress-text">Step ${currentMilestone} of ${totalMilestones}</span>
        <button class="btn btn--primary journey-nav-next"
                data-journey-nav="next">
          Next →
        </button>
      </div>
    </div>
  `;

  return content + navigationHtml;
}

/**
 * Journey completion percentage tracking
 *
 * These functions use the new user storage system which automatically:
 * - Uses Grafana's user storage API when available (11.5+)
 * - Falls back to localStorage for older versions
 * - Handles quota exhaustion with built-in cleanup
 * - Provides user-specific storage in Grafana database
 */

export async function getJourneyCompletionPercentageAsync(journeyBaseUrl: string): Promise<number> {
  return journeyCompletionStorage.get(journeyBaseUrl);
}

export interface JourneyCompletionOptions {
  /** Defaults to `true`; `false` when milestone-driven, since a milestone never creates an attempt. */
  attemptEligible?: boolean;
}

export function setJourneyCompletionPercentage(
  journeyBaseUrl: string,
  percentage: number,
  context?: CompletionContext,
  options: JourneyCompletionOptions = {}
): void {
  const guideId = persistJourneyCompletionPercentage(journeyBaseUrl, percentage);
  if (guideId) {
    recordBundledGuideCompletion(guideId, context, options.attemptEligible ?? true);
  }
}

export function setMilestoneCompletionPercentage(journeyBaseUrl: string, percentage: number): void {
  persistJourneyCompletionPercentage(journeyBaseUrl, percentage);
}

function isBackendGuideJourney(journeyBaseUrl: string): boolean {
  return journeyBaseUrl.startsWith('backend-guide:');
}

/**
 * Extract the guide id from a bundled journey base URL: strip the `bundled:`
 * prefix, then defer to the single shared `normalizeGuideId` for the
 * `/content.json` suffix so the writer records the SAME identity the reset path
 * derives. Do not inline the suffix strip here — that divergence is the bug.
 */
function guideIdFromBundledJourneyBase(journeyBaseUrl: string): string {
  return normalizeGuideId(journeyBaseUrl.replace('bundled:', ''));
}

function persistJourneyCompletionPercentage(journeyBaseUrl: string, percentage: number): string | undefined {
  if (isBackendGuideJourney(journeyBaseUrl)) {
    return undefined;
  }

  // Fire and forget - storage handles errors internally
  journeyCompletionStorage.set(journeyBaseUrl, percentage);

  // Update learning paths progress when a bundled guide reaches 100%
  if (percentage >= 100 && journeyBaseUrl.startsWith('bundled:')) {
    const guideId = guideIdFromBundledJourneyBase(journeyBaseUrl);
    markGuideCompleted(guideId);
    return guideId;
  }
  return undefined;
}

export async function setJourneyCompletionPercentageAsync(
  journeyBaseUrl: string,
  percentage: number,
  context?: CompletionContext
): Promise<void> {
  if (isBackendGuideJourney(journeyBaseUrl)) {
    return;
  }

  await journeyCompletionStorage.set(journeyBaseUrl, percentage);

  // Update learning paths progress when a bundled guide reaches 100%
  if (percentage >= 100 && journeyBaseUrl.startsWith('bundled:')) {
    const guideId = guideIdFromBundledJourneyBase(journeyBaseUrl);
    await markGuideCompleted(guideId);
    recordBundledGuideCompletion(guideId, context);
  }
}

export type AnalyticsCompletionIdentity = PathAnalyticsIdentity & { pathIdentity?: PathAnalyticsIdentity };

function isPathOrJourneyManifest(packageManifest?: Record<string, unknown>): boolean {
  return packageManifest?.type === 'path' || packageManifest?.type === 'journey';
}

function bundledGuideAnalyticsIdentity(guideId: string, context?: CompletionContext): AnalyticsCompletionIdentity {
  const identity = resolveBundledGuideCompletionIdentity({
    packageManifest: context?.packageManifest,
    repository: context?.repository,
    guideId,
  });
  return { ...identity, sourceConfirmed: Boolean(context?.repository) || identity.guideSource === 'bundled' };
}

function standaloneGuideAnalyticsIdentity(guideId: string, context?: CompletionContext): AnalyticsCompletionIdentity {
  return {
    ...resolveStandaloneGuideCompletionIdentity({
      packageManifest: context?.packageManifest,
      repository: context?.repository,
      guideId,
    }),
    sourceConfirmed: Boolean(context?.repository),
  };
}

function journeyAnalyticsIdentity(
  journeyBaseUrl: string,
  context?: CompletionContext
): PathAnalyticsIdentity | undefined {
  const curatedPath = findPathByUrl(journeyBaseUrl);
  const manifestId = manifestGuideId(context?.packageManifest);
  const journeyId = manifestId ?? curatedPath?.id;
  if (!journeyId) {
    return undefined;
  }
  return {
    ...resolveJourneyCompletionIdentity({
      packageManifest: context?.packageManifest,
      repository: context?.repository,
      guideId: journeyId,
    }),
    sourceConfirmed: Boolean(context?.repository) || (!manifestId && Boolean(curatedPath)),
  };
}

/** The step's own journey, or `undefined` when the journey base names a different one. */
function learnJourneyOfStep(step: LearnStepCompletionIdentity, journeyBaseUrl: string): CompletionKey | undefined {
  const journey = resolveLearnJourneyCompletionIdentity(journeyBaseUrl);
  return journey?.guideId === step.pathId ? journey : undefined;
}

function learnStepAnalyticsIdentity(
  step: LearnStepCompletionIdentity,
  journeyBaseUrl: string
): AnalyticsCompletionIdentity {
  const journey = learnJourneyOfStep(step, journeyBaseUrl);
  return {
    guideSource: step.guideSource,
    guideId: step.guideId,
    sourceConfirmed: true,
    ...(journey && { pathIdentity: { ...journey, sourceConfirmed: true } }),
  };
}

function milestoneAnalyticsIdentity(
  journeyBaseUrl: string,
  milestoneSlug: string,
  milestoneUrl: string,
  context?: CompletionContext
): AnalyticsCompletionIdentity {
  const learnStep = resolveLearnStepCompletionIdentity(milestoneUrl);
  if (learnStep) {
    return learnStepAnalyticsIdentity(learnStep, journeyBaseUrl);
  }
  return {
    ...resolveMilestoneCompletionIdentity({
      repository: context?.repository,
      packageManifest: context?.packageManifest,
      milestoneSlug,
    }),
    sourceConfirmed: Boolean(context?.repository) || Boolean(findPathByUrl(journeyBaseUrl)),
    pathIdentity: journeyAnalyticsIdentity(journeyBaseUrl, context),
  };
}

function recordBundledGuideCompletion(guideId: string, context?: CompletionContext, attemptEligible = true): void {
  if (isPathOrJourneyManifest(context?.packageManifest)) {
    return;
  }
  recordGuideCompletion(
    {
      kind: 'guide',
      ...bundledGuideAnalyticsIdentity(guideId, context),
      guideTitle: context?.guideTitle ?? guideId,
      guideCategory: 'interactive',
      pathId: context?.pathId,
      completionPercent: 100,
      source: context?.source ?? 'objectives',
      ...(context?.guideStats && { guideStats: context.guideStats }),
      ...(context?.durationMs !== undefined && { durationMs: context.durationMs }),
      completedAt: new Date().toISOString(),
    },
    { attemptEligible }
  );
}

export function recordStandaloneGuideCompletion(context: CompletionContext): void {
  // Journey-shaped packages complete via markMilestoneDone's journey trigger;
  // a guide-kind fact here would double-count them (same guard as the bundled path).
  if (isPathOrJourneyManifest(context.packageManifest)) {
    return;
  }
  const guideId = manifestGuideId(context.packageManifest);
  if (!guideId) {
    return;
  }
  recordGuideCompletion(
    {
      kind: 'guide',
      ...standaloneGuideAnalyticsIdentity(guideId, context),
      guideTitle: context.guideTitle ?? guideId,
      guideCategory: 'interactive',
      pathId: context.pathId,
      completionPercent: 100,
      source: context?.source ?? 'objectives',
      ...(context?.guideStats && { guideStats: context.guideStats }),
      ...(context?.durationMs !== undefined && { durationMs: context.durationMs }),
      completedAt: new Date().toISOString(),
    },
    { attemptEligible: true }
  );
}

/**
 * Identity a surface hands the shared completion controller when its rendered
 * guide reaches 100%. Every field is view-level state the surface already owns;
 * the completion DECISION (bundled vs remote, milestone-as-guide vs standalone,
 * whole-journey membership) lives here so it is identical across the sidebar,
 * floating, full-screen, and guide-reader surfaces — a surface is only a view
 * affordance, so completing a guide in any of them records the same fact.
 */
export interface SurfaceCompletionInput {
  source?: CompletionSource;
  durationMs?: number;
  contentKey?: string;
  /**
   * activeTab.baseUrl — the SURFACE base, which is the milestone URL when a tab
   * was opened directly at a milestone. Drives bundled progress only; the
   * milestone storage key is `metadata.learningJourney.baseUrl` (the resolved
   * cover URL every other milestone writer keys on).
   */
  baseUrl?: string;
  /** content.url — fallback surface base for bundled detection when the tab has none. */
  contentUrl?: string;
  /** activeTab.currentUrl — the milestone URL used to derive the milestone slug. */
  currentUrl?: string;
  /** content.type — 'learning-journey' selects the milestone-as-guide path. */
  contentType?: string;
  /** content.metadata — carries packageManifest, repository, and learningJourney. */
  metadata?: ContentMetadata;
  /** activeTab.title. */
  guideTitle?: string;
  /** From {@link trackSurfaceResets}, taken when the evidence for this completion was first collected. */
  isCurrent?: () => boolean;
}

/**
 * The milestone slug for the given content, iff it names a learning-journey
 * milestone under a resolvable journey base — otherwise `undefined`. This is
 * the ONE predicate for "is this a milestone, and under what slug", shared by
 * the writer ({@link recordGuideCompletionForSurface}, which calls
 * `markMilestoneDone` exactly when this resolves) and any reader that needs
 * to agree with it — the reset path in particular. A caller that re-derived
 * this check independently could disagree with the writer about which
 * content counts as a milestone, which is the same class of drift the
 * identity-derivation split above exists to prevent.
 *
 * Deliberately does NOT gate on `contentType === 'learning-journey'` — a
 * caller's own content-type classification is exactly the thing that can
 * disagree between the writer and a reset site (a path member opened
 * through a route that does not tag it that way still has a real
 * `learningJourney.baseUrl` once its content resolves). `journeyBaseUrl`
 * being resolvable is the one signal that is always true when this is
 * genuinely a milestone, regardless of how the caller classified the tab.
 */
export function resolveActiveMilestoneSlug(input: {
  currentUrl?: string;
  journeyBaseUrl?: string;
}): string | undefined {
  const slug = input.currentUrl ? getMilestoneSlug(input.currentUrl) : '';
  return slug && input.journeyBaseUrl ? slug : undefined;
}

function isPrTestSurface(input: SurfaceCompletionInput): boolean {
  return isPrTestUrl(input.currentUrl) || isPrTestUrl(input.contentUrl) || isPrTestUrl(input.baseUrl);
}

export function resolveSurfaceCompletionIdentity(
  input: SurfaceCompletionInput
): AnalyticsCompletionIdentity | undefined {
  if (isPrTestSurface(input)) {
    return undefined;
  }
  const { metadata } = input;
  const surfaceBase = input.baseUrl || input.contentUrl;
  const journeyBase = metadata?.learningJourney?.baseUrl ?? metadata?.trackMemberBaseUrl;
  if (metadata?.journeyManifest && !journeyBase) {
    return undefined;
  }
  const slug = resolveActiveMilestoneSlug({ currentUrl: input.currentUrl, journeyBaseUrl: journeyBase });
  const context: CompletionContext = {
    packageManifest:
      slug && journeyBase ? (metadata?.journeyManifest ?? metadata?.packageManifest) : metadata?.packageManifest,
    repository: metadata?.repository,
  };
  if (slug && journeyBase && input.currentUrl) {
    // A Learn page above step depth has no durable identity, never a bare-slug one.
    if (isGrafanaLearnUrl(input.currentUrl) && !resolveLearnStepCompletionIdentity(input.currentUrl)) {
      return undefined;
    }
    return milestoneAnalyticsIdentity(journeyBase, slug, input.currentUrl, context);
  }
  if (isPathOrJourneyManifest(context.packageManifest)) {
    return undefined;
  }
  if (surfaceBase?.startsWith('bundled:')) {
    return bundledGuideAnalyticsIdentity(guideIdFromBundledJourneyBase(surfaceBase), context);
  }
  const guideId = manifestGuideId(context.packageManifest);
  return guideId ? standaloneGuideAnalyticsIdentity(guideId, context) : undefined;
}

function planSurfaceCompletion(input: SurfaceCompletionInput) {
  const { baseUrl, contentUrl, currentUrl, metadata, guideTitle } = input;
  // Two distinct keys: the surface base a tab happens to be pinned at, and the
  // journey's resolved cover URL that milestone progress is stored under.
  const surfaceBase = baseUrl || contentUrl;
  // trackMemberBaseUrl fallback: a guide referenced only by a Path Tracks
  // `tracks` entry (never by `milestones`) carries no `learningJourney` — see
  // its doc comment in content.types.ts — but still needs markMilestoneDone
  // under its own identity so the cover page's per-track checkmarks see it.
  // resolveExpectedMilestoneIds(metadata?.learningJourney) below safely
  // returns [] with no `learningJourney`, so this can never satisfy
  // markMilestoneDone's whole-journey completion trigger (COMPLETION-MODEL.md
  // decision 10: a track is never a second completion authority).
  const journeyBase = metadata?.learningJourney?.baseUrl ?? metadata?.trackMemberBaseUrl;
  const slug = resolveActiveMilestoneSlug({ currentUrl, journeyBaseUrl: journeyBase }) ?? '';
  const willMarkMilestone = Boolean(slug && journeyBase);
  const activeIndex = input.contentKey ? getGuideIndex(input.contentKey) : undefined;
  const completionContext: CompletionContext = {
    source: input.source,
    ...(input.durationMs !== undefined && { durationMs: input.durationMs }),
    guideStats: activeIndex ? summarizeGuideBlockIndex(activeIndex.index) : undefined,
    packageManifest: willMarkMilestone
      ? (metadata?.journeyManifest ?? metadata?.packageManifest)
      : metadata?.packageManifest,
    repository: metadata?.repository,
    guideTitle,
  };
  return { surfaceBase, journeyBase, slug, willMarkMilestone, completionContext };
}

/**
 * The attempt-eligible guide identity {@link recordGuideCompletionForSurface}
 * would record for this content, or `null` when it would record none that is
 * eligible: a milestone, a path or journey manifest, or a guide with no
 * manifest identity. Pure; surfaces register it so live progress can be keyed
 * on the same identity the completion is.
 */
export function resolveSurfaceGuideIdentity(input: SurfaceCompletionInput): RegisteredGuideIdentity | null {
  const { willMarkMilestone, completionContext } = planSurfaceCompletion(input);
  if (willMarkMilestone) {
    return null;
  }
  const identity = resolveSurfaceCompletionIdentity(input);
  return identity
    ? {
        guideSource: identity.guideSource,
        guideId: identity.guideId,
        guideTitle: completionContext.guideTitle ?? identity.guideId,
        guideCategory: 'interactive',
        pathId: completionContext.pathId,
      }
    : null;
}

/** Whether the guide on this surface has stayed free of resets, in any tab, since this call. */
export function trackSurfaceResets(contentKey: string, input?: SurfaceCompletionInput): () => boolean {
  const milestoneUrls = input?.metadata?.learningJourney?.milestones?.map((milestone) => milestone.url);
  const milestoneKeys = input?.currentUrl ? [resolveMilestoneContentKey(input.currentUrl, milestoneUrls)] : [];
  return interactiveCompletionStorage.trackResets([contentKey, ...milestoneKeys]);
}

/**
 * The single surface-neutral completion emitter. ContentRenderer calls it for
 * every tracked mount, so every surface routes terminal completion through the
 * same decision, rather than each surface re-deciding (or forgetting to emit).
 */
export function recordGuideCompletionForSurface(input: SurfaceCompletionInput): void {
  const { metadata, isCurrent } = input;
  if (isCurrent && !isCurrent()) {
    return;
  }
  const { surfaceBase, journeyBase, slug, willMarkMilestone, completionContext } = planSurfaceCompletion(input);
  // An offline member without its parent's locator must not earn standalone or wrong-path credit.
  if (metadata?.journeyManifest && !journeyBase) {
    return;
  }
  if (isPrTestSurface(input)) {
    if (willMarkMilestone && journeyBase) {
      void markMilestoneDone(journeyBase, slug, input.currentUrl!, undefined, undefined, isCurrent);
    }
    return;
  }
  const progressBase = surfaceBase && bundledTutorialContentKey(surfaceBase);
  if (progressBase?.startsWith('bundled:')) {
    if (willMarkMilestone) {
      setMilestoneCompletionPercentage(progressBase, 100);
    } else {
      setJourneyCompletionPercentage(progressBase, 100, completionContext);
    }
  }
  if (willMarkMilestone && journeyBase) {
    void markMilestoneDone(
      journeyBase,
      slug,
      input.currentUrl!,
      metadata?.learningJourney?.hasUnavailableMilestones
        ? undefined
        : metadata?.learningJourney?.milestones?.filter((m) => !m.isLocked).map((m) => m.url),
      completionContext,
      isCurrent
    );
    // Recommendation cards read the persisted journey percentage, not the member evidence.
    if (metadata?.learningJourney?.milestones && !metadata.learningJourney.hasUnavailableMilestones) {
      const freshJourneyProgress = journeyProgressFromMilestones(journeyBase, metadata.learningJourney.milestones);
      setJourneyCompletionPercentage(journeyBase, freshJourneyProgress, completionContext, {
        attemptEligible: false,
      });
    }
  } else if (!progressBase?.startsWith('bundled:')) {
    recordStandaloneGuideCompletion(completionContext);
  }
}

export function clearJourneyCompletion(journeyBaseUrl: string): void {
  // Fire and forget - storage handles errors internally
  journeyCompletionStorage.clear(journeyBaseUrl);
}

export async function clearJourneyCompletionAsync(journeyBaseUrl: string): Promise<void> {
  return journeyCompletionStorage.clear(journeyBaseUrl);
}

export function getAllJourneyCompletions(): Record<string, number> {
  // Note: This is now async but wrapped to maintain backward compatibility
  let result: Record<string, number> = {};
  journeyCompletionStorage.getAll().then((completions) => {
    result = completions;
  });
  return result;
}

export async function getAllJourneyCompletionsAsync(): Promise<Record<string, number>> {
  return journeyCompletionStorage.getAll();
}

// ============================================================================
// MILESTONE COMPLETION HELPERS
// ============================================================================

/**
 * Canonicalizes a milestone URL to the manifest's own spelling for that
 * milestone (matched by slug) before turning it into a content key, so a
 * completion is written and read under the SAME key regardless of which
 * launch URL variant reached this call. `currentUrl` can be
 * `.../m1/content.json` (the package-content-json launch) while the
 * manifest's own `milestone.url` for the same milestone is `.../m1/` —
 * different strings, so different sanitized content keys, so a completion
 * recorded under one variant would be invisible to the cover page, the
 * toolbar, and the whole-journey membership check below, all of which read
 * by the manifest's own URL. Falls back to the input URL's own key when no
 * canonical match is available (no expected list, or a slug the list
 * doesn't contain) — unchanged behavior for those callers.
 */
function resolveMilestoneContentKey(url: string, expectedMilestoneUrls?: readonly string[]): string {
  const matchKey = milestoneMatchKey(url);
  const canonicalUrl = matchKey
    ? expectedMilestoneUrls?.find((candidate) => milestoneMatchKey(candidate) === matchKey)
    : undefined;
  return sanitizeContentKey(canonicalUrl ?? url);
}

// Learn step slugs repeat across sections, so a Learn step matches on its whole path.
function milestoneMatchKey(url: string): string {
  return resolveLearnStepCompletionIdentity(url)?.guideId ?? getMilestoneSlug(url);
}

/**
 * Grafana Learn's half of {@link markMilestoneDone}, after the URL-keyed progress write.
 * It keys records on the step's path and journey slug (`docs/design/GRAFANA_LEARN.md`,
 * section 7) and never touches the bare-slug completed-guides list, legacy slug
 * storage, curated paths or badges. A Learn URL above step depth records nothing.
 */
async function completeLearnMilestone(
  journeyBaseUrl: string,
  milestoneUrl: string,
  expectedMilestoneUrls: readonly string[] | undefined,
  context: CompletionContext | undefined
): Promise<void> {
  const step = resolveLearnStepCompletionIdentity(milestoneUrl);
  if (!step) {
    return;
  }
  const source = context?.source ?? 'objectives';
  recordGuideCompletion({
    kind: 'guide',
    ...learnStepAnalyticsIdentity(step, journeyBaseUrl),
    guideTitle: context?.guideTitle ?? step.guideId,
    guideCategory: 'learning-journey',
    pathId: step.pathId,
    completionPercent: 100,
    source,
    ...(context?.guideStats && { guideStats: context.guideStats }),
    ...(context?.durationMs !== undefined && { durationMs: context.durationMs }),
    completedAt: new Date().toISOString(),
  });

  const journey = learnJourneyOfStep(step, journeyBaseUrl);
  if (!journey || !expectedMilestoneUrls || expectedMilestoneUrls.length === 0) {
    return;
  }
  const recordKey = journeyBaseUrl.replace(/\/+$/, '');
  const stepKeys = expectedMilestoneUrls.map((url) => resolveMilestoneContentKey(url, expectedMilestoneUrls));
  const stepsAreCurrent = interactiveCompletionStorage.trackResets(stepKeys);
  const recordIsCurrent = learnJourneyRecordStorage.trackResets([recordKey]);
  const completions = await interactiveCompletionStorage.getAll();
  const allStepsDone = stepKeys.every((key) => (completions[key] ?? 0) >= 100);
  if (!allStepsDone || !stepsAreCurrent() || !recordIsCurrent()) {
    return;
  }
  recordJourneyCompletion(
    {
      kind: 'journey',
      ...journey,
      sourceConfirmed: true,
      guideTitle: journey.guideId,
      guideCategory: 'learning-journey',
      pathId: journey.guideId,
      completionPercent: 100,
      source,
      completedAt: new Date().toISOString(),
    },
    () => {
      void learnJourneyRecordStorage
        .set(recordKey, 100, () => stepsAreCurrent() && recordIsCurrent())
        .then(announceGuideProgressChanged);
    }
  );
}

export async function markMilestoneDone(
  journeyBaseUrl: string,
  milestoneSlug: string,
  milestoneUrl: string,
  expectedMilestoneUrls?: readonly string[],
  context?: CompletionContext,
  completionIsCurrent?: () => boolean
): Promise<void> {
  if (!milestoneSlug) {
    return;
  }
  const contentKey = resolveMilestoneContentKey(milestoneUrl, expectedMilestoneUrls);
  // Order terminal writes after queued legacy backfills.
  const isCurrent = completionIsCurrent ?? interactiveCompletionStorage.trackResets([contentKey]);
  await queueMilestoneCompletionWrite(contentKey, 100, isCurrent);
  if (!isCurrent()) {
    return;
  }
  dispatchProgress({ kind: 'guide', contentKey, percentage: 100, hasProgress: true });
  // PR-tester progress stays in the per-fetch content key; the writes below are slug-keyed and real.
  if (isPrTestUrl(milestoneUrl) || isPrTestUrl(journeyBaseUrl)) {
    return;
  }
  if (isGrafanaLearnUrl(milestoneUrl)) {
    await completeLearnMilestone(journeyBaseUrl, milestoneUrl, expectedMilestoneUrls, context);
    return;
  }
  await markGuideCompleted(milestoneSlug);

  // Same-source milestone slugs still share a durable key across journeys.
  recordGuideCompletion({
    kind: 'guide',
    ...milestoneAnalyticsIdentity(journeyBaseUrl, milestoneSlug, milestoneUrl, context),
    guideTitle: context?.guideTitle ?? milestoneSlug,
    guideCategory: 'learning-journey',
    pathId:
      context?.pathId ??
      ((context?.packageManifest?.type === 'journey' || context?.packageManifest?.type === 'path') &&
      typeof context.packageManifest.id === 'string'
        ? context.packageManifest.id
        : undefined) ??
      findPathByUrl(journeyBaseUrl)?.id,
    completionPercent: 100,
    source: context?.source ?? 'objectives',
    ...(context?.guideStats && { guideStats: context.guideStats }),
    ...(context?.durationMs !== undefined && { durationMs: context.durationMs }),
    completedAt: new Date().toISOString(),
  });

  // Current membership prevents removed milestones from satisfying a journey.
  if (expectedMilestoneUrls && expectedMilestoneUrls.length > 0) {
    const completions = await interactiveCompletionStorage.getAll();
    // Overlay launches can reach this boundary before legacy progress is backfilled.
    const legacyCompletedSlugs = milestoneCompletionStorage.getCompletedSync(
      journeyBaseUrl,
      expectedMilestoneUrls as string[]
    );
    const allMilestonesDone = expectedMilestoneUrls.every((url) => {
      const key = resolveMilestoneContentKey(url, expectedMilestoneUrls);
      const persisted = completions[key];
      if ((persisted ?? 0) >= 100) {
        return true;
      }
      const slug = getMilestoneSlug(url);
      if (slug && legacyCompletedSlugs.has(slug)) {
        backfillLegacyMilestoneCompletion(key, persisted);
        return true;
      }
      return false;
    });
    if (allMilestonesDone) {
      if (journeyBaseUrl.startsWith('backend-guide:')) {
        await journeyCompletionStorage.set(journeyBaseUrl, 100);
      }

      const path = findPathByUrl(journeyBaseUrl);
      if (path?.badgeId) {
        await awardBadge(path.badgeId);
      }

      // Loader URLs are not durable identities; unresolved journeys cannot emit.
      const journeyIdentity = journeyAnalyticsIdentity(journeyBaseUrl, context);
      if (journeyIdentity) {
        recordJourneyCompletion({
          kind: 'journey',
          ...journeyIdentity,
          guideTitle: context?.guideTitle ?? path?.title ?? journeyIdentity.guideId,
          guideCategory: 'learning-journey',
          pathId: context?.pathId ?? path?.id,
          completionPercent: 100,
          source: context?.source ?? 'objectives',
          completedAt: new Date().toISOString(),
        });
      }
    }
  }
}
