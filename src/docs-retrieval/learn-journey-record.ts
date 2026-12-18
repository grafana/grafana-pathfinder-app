import { recordJourneyCompletion, resolveLearnJourneyCompletionIdentity } from '../completion-records';
import type { CompletionSource } from '../completion-records/types';
import { sanitizeContentKey } from '../global-state/content-key';
import { announceGuideProgressChanged } from '../global-state/progress-events';
import { classifyDocsUrl } from '../lib/docs-url-family';
import { logger } from '../lib/logging';
import { interactiveCompletionStorage, learnJourneyRecordStorage } from '../lib/user-storage';

/** The one spelling of a journey URL that the marker is written under. */
export function learnJourneyRecordKey(journeyUrl: string): string {
  const base = classifyDocsUrl(journeyUrl).learn?.journeyBaseUrl;
  return (base ?? journeyUrl).replace(/\/+$/, '');
}

// A reset must beat any completion work that started before it finished: a read held across a reset or a
// recorder callback that fires late would otherwise record the journey again from evidence the reset erased.
const resetsInFlight = new Map<string, number>();
const resetGenerations = new Map<string, number>();

function bumpResetGeneration(key: string): void {
  resetGenerations.set(key, (resetGenerations.get(key) ?? 0) + 1);
}

/** Runs a reset of a journey's progress or marker; completion work that overlaps it is dropped. */
export async function withLearnJourneyReset<T>(journeyUrl: string, reset: () => Promise<T>): Promise<T> {
  const key = learnJourneyRecordKey(journeyUrl);
  bumpResetGeneration(key);
  resetsInFlight.set(key, (resetsInFlight.get(key) ?? 0) + 1);
  try {
    return await reset();
  } finally {
    bumpResetGeneration(key);
    const remaining = (resetsInFlight.get(key) ?? 1) - 1;
    if (remaining > 0) {
      resetsInFlight.set(key, remaining);
    } else {
      resetsInFlight.delete(key);
    }
  }
}

function completionWorkStaysValid(key: string): () => boolean {
  const generation = resetGenerations.get(key) ?? 0;
  return () => !resetsInFlight.has(key) && (resetGenerations.get(key) ?? 0) === generation;
}

function recordedKeys(recorded: Record<string, number>, journeyUrl: string): string[] {
  const target = learnJourneyRecordKey(journeyUrl);
  return Object.keys(recorded).filter((key) => learnJourneyRecordKey(key) === target);
}

/** Whether a marker exists under any spelling of the journey URL. */
export async function hasLearnJourneyRecord(journeyUrl: string): Promise<boolean> {
  const recorded = await learnJourneyRecordStorage.getAll();
  return recordedKeys(recorded, journeyUrl).some((key) => (recorded[key] ?? 0) >= 100);
}

/** Removes the marker under every spelling a stored key may have, and throws when one survives the write. */
export async function clearLearnJourneyRecord(journeyUrl: string): Promise<void> {
  const keys = recordedKeys(await learnJourneyRecordStorage.getAll(), journeyUrl);
  await learnJourneyRecordStorage.clearMany([learnJourneyRecordKey(journeyUrl), ...keys]);
  if (recordedKeys(await learnJourneyRecordStorage.getAll(), journeyUrl).length > 0) {
    throw new Error('The journey marker could not be cleared');
  }
}

export interface LearnJourneyRecordInput {
  journeyBaseUrl: string;
  /** Every step of a fully resolved journey tree. */
  stepUrls: readonly string[];
  source: CompletionSource;
}

/**
 * Records the journey as complete when the whole tree shows every step at 100,
 * and writes the My learning marker only once the recorder accepts the record.
 * Idempotent: an identity already recorded is accepted again and only restores
 * the marker. Work that overlaps a reset of the journey is dropped.
 */
export async function recordLearnJourneyIfComplete(input: LearnJourneyRecordInput): Promise<boolean> {
  const { journeyBaseUrl, stepUrls, source } = input;
  const journey = resolveLearnJourneyCompletionIdentity(journeyBaseUrl);
  const key = learnJourneyRecordKey(journeyBaseUrl);
  if (!journey || stepUrls.length === 0 || resetsInFlight.has(key)) {
    return false;
  }
  const stillValid = completionWorkStaysValid(key);
  const completions = await interactiveCompletionStorage.getAll();
  if (!stillValid() || !stepUrls.every((url) => (completions[sanitizeContentKey(url)] ?? 0) >= 100)) {
    return false;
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
      if (stillValid()) {
        void learnJourneyRecordStorage.set(key, 100).then(announceGuideProgressChanged);
      }
    }
  );
  return true;
}

/**
 * Heals a journey finished before its marker existed: a full tree with every
 * step done and no marker. A partial tree, a missing identity or a journey that
 * already has its marker is left alone, and a record nobody accepts writes no
 * marker, so a later load tries again.
 */
export async function backfillLearnJourneyRecord(
  input: LearnJourneyRecordInput & { hasUnavailableMilestones?: boolean }
): Promise<void> {
  if (input.hasUnavailableMilestones) {
    return;
  }
  try {
    if (!(await hasLearnJourneyRecord(input.journeyBaseUrl))) {
      await recordLearnJourneyIfComplete(input);
    }
  } catch (error) {
    logger.warn('Failed to back-fill a Learn journey record', { error });
  }
}
