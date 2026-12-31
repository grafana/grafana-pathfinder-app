import { useEffect } from 'react';
import { locationService } from '@grafana/runtime';
import type { LearningJourneyTab } from '../../../types/content-panel.types';

interface AlignmentArrivalModel {
  clearReachedAlignments(pathname: string): void;
}

/** Clears a tab's alignment prompt once the reader reaches its start page. */
export function useAlignmentArrival(model: AlignmentArrivalModel, tabs: LearningJourneyTab[]): void {
  const hasPrompt = tabs.some((tab) => tab.pendingAlignment);

  useEffect(() => {
    if (!hasPrompt) {
      return;
    }
    const clearReached = ({ pathname }: { pathname: string }) => model.clearReachedAlignments(pathname);
    clearReached(locationService.getLocation());
    return locationService.getHistory().listen(clearReached);
  }, [model, hasPrompt]);
}
