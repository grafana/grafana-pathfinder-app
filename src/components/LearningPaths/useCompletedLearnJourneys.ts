import { useEffect, useState, useSyncExternalStore } from 'react';

import { listCompletedLearnJourneys, resolveLearnJourneyTitle } from '../../docs-retrieval';
import {
  announceGuideProgressChanged,
  getGuideProgressRevision,
  subscribeGuideProgressRevision,
} from '../../global-state/progress-events';
import { StorageKeys } from '../../lib/storage-keys';
import { formatSlug } from '../../utils/doc-page-title';

export interface CompletedLearnJourneyEntry {
  id: string;
  url: string;
  title: string;
}

const NO_JOURNEYS: CompletedLearnJourneyEntry[] = [];

/** The finished Learn journeys, titled by the Learn directory once it answers and by slug until then. */
export function useCompletedLearnJourneys(enabled = true): CompletedLearnJourneyEntry[] {
  const revision = useSyncExternalStore(
    subscribeGuideProgressRevision,
    getGuideProgressRevision,
    getGuideProgressRevision
  );
  const [journeys, setJourneys] = useState<CompletedLearnJourneyEntry[]>([]);

  // Another tab finishing or restarting a journey changes the marker without any in-page event.
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === StorageKeys.LEARN_JOURNEY_RECORDED) {
        announceGuideProgressChanged();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    void listCompletedLearnJourneys()
      .then((completed) => {
        if (cancelled) {
          return;
        }
        const placeholders = completed.map(({ id, url }) => ({ id, url, title: formatSlug(id) }));
        setJourneys((current) => (sameJourneys(current, placeholders) ? current : placeholders));
        if (placeholders.length === 0) {
          return;
        }
        return Promise.all(
          placeholders.map(async (entry) => ({
            ...entry,
            title: (await resolveLearnJourneyTitle(entry.url)) ?? entry.title,
          }))
        ).then((titled) => {
          if (!cancelled) {
            setJourneys(titled);
          }
        });
      })
      .catch(() => {
        if (!cancelled) {
          setJourneys([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [revision, enabled]);

  return enabled ? journeys : NO_JOURNEYS;
}

function sameJourneys(a: CompletedLearnJourneyEntry[], b: CompletedLearnJourneyEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.url === b[index]?.url);
}
