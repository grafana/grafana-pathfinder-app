import content from '../bundled-interactives/create-your-first-guide/content.json';
import manifest from '../bundled-interactives/create-your-first-guide/manifest.json';
import { panelModeManager } from './panel-mode';
import { COMPANION_GUIDE_CHANGE_EVENT } from '../lib/event-names';
import { CANONICAL_CONTENT_FILE } from '../lib/guide-content-file';
import type { LearningJourneyTab } from '../types/content-panel.types';
import { AUTHORING_GUIDE_URI } from '../constants/authoring-guide';
import { isAuthoringGuideAvailable } from '../utils/authoring-guide-enablement';
import { reportAuthoringGuideOpened, type AuthoringGuideOpenSource } from '../lib/authoring-guide-analytics';

let guide: LearningJourneyTab | null = null;

export function openAuthoringGuide(source: Exclude<AuthoringGuideOpenSource, 'direct_link'> = 'empty_editor'): void {
  if (panelModeManager.getMode() !== 'sidebar' || !isAuthoringGuideAvailable(AUTHORING_GUIDE_URI)) {
    return;
  }
  if (guide) {
    return;
  }
  const url = `${AUTHORING_GUIDE_URI}/${CANONICAL_CONTENT_FILE}`;
  guide = {
    id: 'authoring-instructions',
    type: 'interactive',
    title: content.title,
    baseUrl: url,
    currentUrl: url,
    isLoading: false,
    error: null,
    content: {
      content: JSON.stringify(content),
      type: 'interactive',
      url,
      metadata: { title: content.title, packageManifest: manifest },
      lastFetched: new Date().toISOString(),
      isNativeJson: true,
    },
  };
  document.dispatchEvent(new CustomEvent(COMPANION_GUIDE_CHANGE_EVENT, { detail: { open: true } }));
  reportAuthoringGuideOpened(url, source);
}

export function closeCompanionGuide(): void {
  if (!guide) {
    return;
  }
  guide = null;
  document.dispatchEvent(new CustomEvent(COMPANION_GUIDE_CHANGE_EVENT, { detail: { open: false } }));
}

export function getCompanionGuide(): LearningJourneyTab | null {
  return guide;
}

export function subscribeCompanionGuide(listener: () => void): () => void {
  document.addEventListener(COMPANION_GUIDE_CHANGE_EVENT, listener);
  return () => document.removeEventListener(COMPANION_GUIDE_CHANGE_EVENT, listener);
}
