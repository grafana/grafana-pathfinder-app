import { CANONICAL_CONTENT_FILE } from '../guide-content-file';

export interface WhatsNewGuide {
  url: string;
  title: string;
}

/** Hand-authored, reviewed guides for specific entries, keyed by the entry's feed guid. */
export const WHATS_NEW_GUIDES: Readonly<Record<string, WhatsNewGuide>> = {
  'https://grafana.com/whats-new/2026-12-01-cross-dashboard-variables-are-now-generally-available': {
    url: `bundled:whats-new-cross-dashboard-variables/${CANONICAL_CONTENT_FILE}`,
    title: 'Create a cross-dashboard variable',
  },
};

export function guideForWhatsNewEntry(guid: string): WhatsNewGuide | undefined {
  return Object.hasOwn(WHATS_NEW_GUIDES, guid) ? WHATS_NEW_GUIDES[guid] : undefined;
}
