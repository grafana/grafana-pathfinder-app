import { WHATS_NEW_AREAS, areaForPath, type WhatsNewArea } from './areas';
import { WHATS_NEW_WINDOW_DAYS, windowStart, type WhatsNewEntry } from './feed';

export const WHATS_NEW_MAX_CARDS = 3;

export interface WhatsNewSelection {
  area: WhatsNewArea;
  entries: WhatsNewEntry[];
}

export interface SelectWhatsNewOptions {
  entries: readonly WhatsNewEntry[];
  path: string;
  now: number;
  dismissed: ReadonlySet<string>;
  areas?: readonly WhatsNewArea[];
  windowDays?: number;
  maxCards?: number;
}

/**
 * The newest entries for the page's area. An entry tagged with any opted-out
 * area is left out everywhere, so an opt-out also holds on other areas' pages.
 */
export function selectWhatsNewEntries({
  entries,
  path,
  now,
  dismissed,
  areas = WHATS_NEW_AREAS,
  windowDays = WHATS_NEW_WINDOW_DAYS,
  maxCards = WHATS_NEW_MAX_CARDS,
}: SelectWhatsNewOptions): WhatsNewSelection | undefined {
  const area = areaForPath(path, areas);
  if (!area || area.optedOut) {
    return undefined;
  }
  const optedOutTags = new Set(areas.filter((candidate) => candidate.optedOut).flatMap((candidate) => candidate.tags));
  const cutoff = windowStart(now, windowDays);
  const eligible = entries
    .filter(
      (entry) =>
        entry.publishedAt >= cutoff &&
        entry.publishedAt <= now &&
        !dismissed.has(entry.guid) &&
        entry.tags.some((tag) => area.tags.includes(tag)) &&
        !entry.tags.some((tag) => optedOutTags.has(tag))
    )
    .sort((a, b) => b.publishedAt - a.publishedAt || a.guid.localeCompare(b.guid))
    .slice(0, maxCards);
  return { area, entries: eligible };
}
