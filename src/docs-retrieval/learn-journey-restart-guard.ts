import { sanitizeContentKey } from '../global-state/content-key';

export type LearnJourneyRestartBlocker = 'unavailable-steps' | 'lossy-step-key';

export interface LearnJourneyRestartInput {
  stepUrls: readonly string[];
  /** The journey tree is missing a section, so some of its steps are not in `stepUrls`. */
  hasUnavailableMilestones?: boolean;
}

/** Why a restart must not run (a partial tree, or a step key another URL shares), or `null` when it can. */
export function learnJourneyRestartBlocker({
  stepUrls,
  hasUnavailableMilestones,
}: LearnJourneyRestartInput): LearnJourneyRestartBlocker | null {
  if (hasUnavailableMilestones) {
    return 'unavailable-steps';
  }
  return stepUrls.some((url) => sanitizeContentKey(url) !== url) ? 'lossy-step-key' : null;
}

export class LearnJourneyRestartBlockedError extends Error {
  readonly blocker: LearnJourneyRestartBlocker;

  constructor(blocker: LearnJourneyRestartBlocker) {
    super(`Cannot restart this journey: ${blocker}`);
    this.name = 'LearnJourneyRestartBlockedError';
    this.blocker = blocker;
  }
}
