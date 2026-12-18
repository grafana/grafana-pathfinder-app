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
import {
  learnJourneyRestartBlocker,
  LearnJourneyRestartBlockedError,
  type LearnJourneyRestartInput,
} from './learn-journey-restart-guard';
import { clearLearnJourneyRecord, learnJourneyRecordKey, withLearnJourneyReset } from './learn-journey-record';
import { trackLearnJourneyRestart } from './learn-journey-restart-pending';

export interface CompletedLearnJourney {
  /** The journey slug, which is also its durable completion identity. */
  id: string;
  /** The journey URL, without a trailing slash. */
  url: string;
}

/** The Learn journeys whose journey record was confirmed; a progress percentage never counts. */
export async function listCompletedLearnJourneys(): Promise<CompletedLearnJourney[]> {
  const recorded = await learnJourneyRecordStorage.getAll();
  const seen = new Set<string>();
  return Object.entries(recorded).flatMap(([storedUrl, percent]) => {
    const url = learnJourneyRecordKey(storedUrl);
    const journey = resolveLearnJourneyCompletionIdentity(url);
    if (!journey || percent < 100 || seen.has(url)) {
      return [];
    }
    seen.add(url);
    return [{ id: journey.guideId, url }];
  });
}

/**
 * Clears a journey's local progress and lifts its completion guards; records already sent stay.
 * The guards go first, so a record still waiting in the recorder's startup buffer cannot write
 * the marker after it is cleared, and completion work that overlaps the restart is dropped. The
 * marker goes before the step progress, so a failure part way leaves a journey that is not listed
 * as completed and that Restart can run again. The stores swallow their own write errors, so every
 * clear is read back and the restart fails unless the progress is really gone.
 */
export async function restartLearnJourney(
  journeyBaseUrl: string,
  stepUrls: readonly string[],
  options: Pick<LearnJourneyRestartInput, 'hasUnavailableMilestones'> = {}
): Promise<void> {
  const blocker = learnJourneyRestartBlocker({ stepUrls, ...options });
  if (blocker) {
    throw new LearnJourneyRestartBlockedError(blocker);
  }
  const baseUrl = journeyBaseUrl.replace(/\/+$/, '');
  return trackLearnJourneyRestart(baseUrl, () => withLearnJourneyReset(baseUrl, () => clearJourney(baseUrl, stepUrls)));
}

async function clearJourney(baseUrl: string, stepUrls: readonly string[]): Promise<void> {
  const contentKeys = stepUrls.map((url) => sanitizeContentKey(url));
  const journey = resolveLearnJourneyCompletionIdentity(baseUrl);

  for (const url of stepUrls) {
    const step = resolveLearnStepCompletionIdentity(url);
    if (step) {
      invalidateEmittedCompletion(step.guideSource, step.guideId);
    }
  }
  if (journey) {
    invalidateEmittedCompletion(journey.guideSource, journey.guideId);
  }

  const objectiveCleared = new Set<string>();
  let aggregateCleared = false;
  let thrown: unknown;
  try {
    await clearLearnJourneyRecord(baseUrl);
    // The journey's aggregate goes before the step percentages that expose Restart, and is verified first,
    // so a failure here leaves the action in place for a retry.
    await milestoneCompletionStorage.clear(baseUrl, [...stepUrls]);
    await journeyCompletionStorage.clear(baseUrl);
    if (
      (await journeyCompletionStorage.get(baseUrl)) > 0 ||
      milestoneCompletionStorage.getCompletedSync(baseUrl, [...stepUrls]).size > 0
    ) {
      throw new Error('Some progress of the journey could not be cleared');
    }
    aggregateCleared = true;
    // A surviving mark reads as 100%, so it is verified before the step percentages that expose Restart go.
    await guideCompletionMarkStorage.clearMany(contentKeys);
    if (contentKeys.some((key) => guideCompletionMarkStorage.isMarked(key))) {
      throw new Error('Some progress of the journey could not be cleared');
    }
    // Each clear verifies its own removal and rejects early, so wait for every one before reading back.
    const stepClears = await Promise.allSettled(
      contentKeys.map((key) => interactiveStepStorage.clearAllForContent(key))
    );
    stepClears.forEach(({ status }, index) => {
      if (status === 'fulfilled') {
        objectiveCleared.add(contentKeys[index]!);
      }
    });
    const stepFailure = stepClears.find((result) => result.status === 'rejected');
    if (stepFailure?.status === 'rejected') {
      throw stepFailure.reason;
    }
    await interactiveCompletionStorage.clearMany(contentKeys);
  } catch (error) {
    thrown = error;
  }

  const completions = await interactiveCompletionStorage.getAll();
  const cleared = contentKeys.filter(
    (key) => objectiveCleared.has(key) && (completions[key] ?? 0) <= 0 && !guideCompletionMarkStorage.isMarked(key)
  );
  const journeyCleared = aggregateCleared && (await journeyCompletionStorage.get(baseUrl)) <= 0;
  cleared.forEach((key) => evictContentCache(key));
  // One event per verified key. A '*' would reset the in-memory completion state of every mounted reader.
  for (const contentKey of [...cleared, ...(journeyCleared ? [baseUrl] : [])]) {
    window.dispatchEvent(
      new CustomEvent(StorageEvents.InteractiveProgressCleared, { detail: { contentKey, pathId: journey?.guideId } })
    );
  }

  if (thrown !== undefined) {
    throw thrown;
  }
  if (cleared.length !== contentKeys.length || !journeyCleared) {
    throw new Error('Some progress of the journey could not be cleared');
  }
}
