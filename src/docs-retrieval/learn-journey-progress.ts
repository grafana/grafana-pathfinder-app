// Local progress for a Grafana Learn journey: which journeys the learner has finished, and starting one over.
// Design: docs/design/GRAFANA_LEARN.md, section 7.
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
  milestoneCompletionStorage,
} from '../lib/user-storage';

export interface CompletedLearnJourney {
  /** The journey slug, which is also its durable completion identity. */
  id: string;
  /** The journey URL, without a trailing slash. */
  url: string;
}

/**
 * The Learn journeys whose every step the learner finished. The marker is written beside the durable journey
 * record, which is never written from a partial tree, so a journey with finished steps and no record is absent.
 */
export async function listCompletedLearnJourneys(): Promise<CompletedLearnJourney[]> {
  const completions = await journeyCompletionStorage.getAll();
  return Object.entries(completions).flatMap(([url, percent]) => {
    const journey = resolveLearnJourneyCompletionIdentity(url);
    return journey && percent >= 100 ? [{ id: journey.guideId, url }] : [];
  });
}

/**
 * Starts a Learn journey over: every step and the journey itself lose their local progress, so the cover shows
 * 0 of N. Durable completion records stay, as history. Lifting the write-side guard for each identity starts a new
 * attempt, so finishing again writes new records instead of deduping against the ones already sent.
 */
export async function restartLearnJourney(journeyBaseUrl: string, stepUrls: readonly string[]): Promise<void> {
  const contentKeys = stepUrls.map((url) => sanitizeContentKey(url));
  const baseUrl = journeyBaseUrl.replace(/\/+$/, '');

  await Promise.all(contentKeys.map((key) => interactiveStepStorage.clearAllForContent(key)));
  await interactiveCompletionStorage.clearMany(contentKeys);
  await guideCompletionMarkStorage.clearMany(contentKeys);
  // The legacy slug store would otherwise backfill the progress just cleared.
  await milestoneCompletionStorage.clear(baseUrl);
  await journeyCompletionStorage.clear(baseUrl);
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

  window.dispatchEvent(
    new CustomEvent(StorageEvents.InteractiveProgressCleared, {
      detail: { contentKey: '*', pathId: journey?.guideId },
    })
  );
}
