import {
  invalidateEmittedCompletion,
  resolveLearnJourneyCompletionIdentity,
  resolveLearnStepCompletionIdentity,
} from '../completion-records';
import { sanitizeContentKey } from '../global-state/content-key';
import { evictContentCache } from '../global-state/completion-store';
import { StorageEvents } from '../lib/event-names';
import {
  guideCompletionMarkStorage,
  interactiveCompletionStorage,
  interactiveStepStorage,
  journeyCompletionStorage,
  learnJourneyRecordStorage,
  milestoneCompletionStorage,
} from '../lib/user-storage';
import { learnJourneyRestartBlocker, type LearnJourneyRestartInput } from './learn-journey-restart-guard';

export interface CompletedLearnJourney {
  /** The journey slug, which is also its durable completion identity. */
  id: string;
  /** The journey URL, without a trailing slash. */
  url: string;
}

/** The Learn journeys whose journey record was confirmed; a progress percentage never counts. */
export async function listCompletedLearnJourneys(): Promise<CompletedLearnJourney[]> {
  const recorded = await learnJourneyRecordStorage.getAll();
  return Object.entries(recorded).flatMap(([url, percent]) => {
    const journey = resolveLearnJourneyCompletionIdentity(url);
    return journey && percent >= 100 ? [{ id: journey.guideId, url }] : [];
  });
}

/** Clears a journey's local progress and lifts its completion guards; records already sent stay. */
export async function restartLearnJourney(
  journeyBaseUrl: string,
  stepUrls: readonly string[],
  options: Pick<LearnJourneyRestartInput, 'hasUnavailableMilestones'> = {}
): Promise<void> {
  const blocker = learnJourneyRestartBlocker({ stepUrls, ...options });
  if (blocker) {
    throw new Error(`Cannot restart this journey: ${blocker}`);
  }
  const contentKeys = stepUrls.map((url) => sanitizeContentKey(url));
  const baseUrl = journeyBaseUrl.replace(/\/+$/, '');

  // No `await` before the steps are gone, or another tab could save its old ones under the new token.
  interactiveCompletionStorage.stampReset(contentKeys);
  await Promise.all(contentKeys.map((key) => interactiveStepStorage.clearAllForContent(key)));
  await guideCompletionMarkStorage.clearMany(contentKeys);
  // The legacy slug store would otherwise backfill the progress just cleared.
  await milestoneCompletionStorage.clear(baseUrl);
  // After everything a percentage is computed from, because this stamps the reset again.
  await interactiveCompletionStorage.clearMany(contentKeys);
  await journeyCompletionStorage.clear(baseUrl);
  await learnJourneyRecordStorage.clear(baseUrl);
  contentKeys.forEach((key) => evictContentCache(key));

  for (const url of stepUrls) {
    const step = resolveLearnStepCompletionIdentity(url);
    if (step) {
      invalidateEmittedCompletion(step.guideSource, step.guideId);
    }
  }
  const journey = resolveLearnJourneyCompletionIdentity(baseUrl);
  if (journey) {
    invalidateEmittedCompletion(journey.guideSource, journey.guideId);
  }

  // One event per key that was cleared. A '*' would reset the in-memory completion state of every mounted reader.
  for (const contentKey of [...contentKeys, baseUrl]) {
    window.dispatchEvent(
      new CustomEvent(StorageEvents.InteractiveProgressCleared, { detail: { contentKey, pathId: journey?.guideId } })
    );
  }
}
