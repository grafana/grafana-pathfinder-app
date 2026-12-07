import { useContext, useMemo } from 'react';
import * as store from './completion-store';
import { GuideContentKeyContext } from './guide-content-key-context';
import type { ProgressOrigin, ProgressReason } from './progress-events';

/** Bind evidence reads and writes to the reader that owns the mounted controls. */
export function useScopedCompletionStore() {
  const resolveKey = useContext(GuideContentKeyContext);
  return useMemo(() => {
    if (!resolveKey) {
      return store;
    }
    const contentKey = resolveKey();
    return {
      markStepCompleted: (
        stepId: string,
        sectionId: string | undefined,
        reason: ProgressReason,
        key = contentKey,
        origin: ProgressOrigin = 'change'
      ) => store.markStepCompleted(stepId, sectionId, reason, key, origin),
      resetStep: (stepId: string, sectionId?: string) => store.resetStep(stepId, sectionId, contentKey),
      resetSteps: (stepIds: readonly string[], sectionId: string) => store.resetSteps(stepIds, sectionId, contentKey),
      resetSection: (sectionId: string) => store.resetSection(sectionId, contentKey),
      markStepsCompleted: (
        stepIds: readonly string[],
        sectionId: string,
        reason: ProgressReason = 'manual',
        origin: ProgressOrigin = 'change'
      ) => store.markStepsCompleted(stepIds, sectionId, reason, origin, contentKey),
      reconcileSection: (sectionId: string, roster: readonly string[]) =>
        store.reconcileSection(sectionId, roster, contentKey),
      getSectionSkippedSteps: (sectionId: string, completed: ReadonlySet<string>) =>
        store.getSectionSkippedSteps(sectionId, completed, contentKey),
      evictSectionCache: (sectionId: string) => store.evictSectionCacheForKey(contentKey, sectionId),
    };
  }, [resolveKey]);
}
