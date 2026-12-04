// Whether a Learn journey can be started over without clearing anything outside it. Pure, so a component can
// decide what to offer without reading storage.
import { sanitizeContentKey } from '../global-state/content-key';

export type LearnJourneyRestartBlocker = 'unavailable-steps' | 'lossy-step-key';

export interface LearnJourneyRestartInput {
  stepUrls: readonly string[];
  /** The journey tree is missing a section, so some of its steps are not in `stepUrls`. */
  hasUnavailableMilestones?: boolean;
}

/**
 * Why a restart must not run, or `null` when it can. A tree with a missing section lists only some of its steps, so
 * clearing it would leave the rest with progress and with completion guards still lifted. A step URL the progress key
 * rewrites (the key is cut at 200 characters) names a key another URL can share, and a restart would clear that
 * one too; `path-member-join.ts` refuses a rewritten key for the same reason.
 */
export function learnJourneyRestartBlocker({
  stepUrls,
  hasUnavailableMilestones,
}: LearnJourneyRestartInput): LearnJourneyRestartBlocker | null {
  if (hasUnavailableMilestones) {
    return 'unavailable-steps';
  }
  return stepUrls.some((url) => sanitizeContentKey(url) !== url) ? 'lossy-step-key' : null;
}
