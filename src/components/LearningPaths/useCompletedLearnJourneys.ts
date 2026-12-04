import { useEffect, useState, useSyncExternalStore } from 'react';

import { listCompletedLearnJourneys, resolveLearnJourneyTitle } from '../../docs-retrieval';
import { getGuideProgressRevision, subscribeGuideProgressRevision } from '../../global-state/progress-events';
import { formatSlug } from '../../utils/doc-page-title';

export interface CompletedLearnJourneyEntry {
  id: string;
  url: string;
  title: string;
}

/**
 * The Grafana Learn journeys the learner has finished. A title is the website's own once the Learn directory
 * answers; until then, or when it cannot, the journey slug stands in, so the count never waits on the network.
 */
export function useCompletedLearnJourneys(): CompletedLearnJourneyEntry[] {
  const revision = useSyncExternalStore(
    subscribeGuideProgressRevision,
    getGuideProgressRevision,
    getGuideProgressRevision
  );
  const [journeys, setJourneys] = useState<CompletedLearnJourneyEntry[]>([]);

  useEffect(() => {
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
  }, [revision]);

  return journeys;
}

function sameJourneys(a: CompletedLearnJourneyEntry[], b: CompletedLearnJourneyEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.url === b[index]?.url);
}
