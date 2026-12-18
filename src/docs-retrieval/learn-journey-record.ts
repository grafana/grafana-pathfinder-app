import { recordJourneyCompletion, resolveLearnJourneyCompletionIdentity } from '../completion-records';
import type { CompletionSource } from '../completion-records/types';
import { sanitizeContentKey } from '../global-state/content-key';
import { announceGuideProgressChanged } from '../global-state/progress-events';
import { classifyDocsUrl } from '../lib/docs-url-family';
import { logger } from '../lib/logging';
import { interactiveCompletionStorage, learnJourneyRecordStorage } from '../lib/user-storage';

/** The one spelling of a journey URL that the marker is written, read and cleared under. */
export function learnJourneyRecordKey(journeyUrl: string): string {
  const base = classifyDocsUrl(journeyUrl).learn?.journeyBaseUrl;
  return (base ?? journeyUrl).replace(/\/+$/, '');
}

/** Removes the marker under every spelling a stored key may have, so no stale entry survives a spelling mismatch. */
export async function clearLearnJourneyRecord(journeyUrl: string): Promise<void> {
  const target = learnJourneyRecordKey(journeyUrl);
  const stored = Object.keys(await learnJourneyRecordStorage.getAll());
  await learnJourneyRecordStorage.clearMany([target, ...stored.filter((key) => learnJourneyRecordKey(key) === target)]);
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
 * the marker. Returns whether the journey was recognised as complete.
 */
export async function recordLearnJourneyIfComplete(input: LearnJourneyRecordInput): Promise<boolean> {
  const { journeyBaseUrl, stepUrls, source } = input;
  const journey = resolveLearnJourneyCompletionIdentity(journeyBaseUrl);
  if (!journey || stepUrls.length === 0) {
    return false;
  }
  const completions = await interactiveCompletionStorage.getAll();
  if (!stepUrls.every((url) => (completions[sanitizeContentKey(url)] ?? 0) >= 100)) {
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
      void learnJourneyRecordStorage.set(learnJourneyRecordKey(journeyBaseUrl), 100).then(announceGuideProgressChanged);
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
    if ((await learnJourneyRecordStorage.get(learnJourneyRecordKey(input.journeyBaseUrl))) < 100) {
      await recordLearnJourneyIfComplete(input);
    }
  } catch (error) {
    logger.warn('Failed to back-fill a Learn journey record', { error });
  }
}
