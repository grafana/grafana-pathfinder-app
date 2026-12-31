import { useSyncExternalStore } from 'react';

import { FLOATING_PANEL_MIN_VIEWPORT_HEIGHT, FLOATING_PANEL_MIN_VIEWPORT_WIDTH } from '../constants/floating-panel';
import { isExtensionSidebarOwnedByOther } from '../lib/storage/extension-sidebar';
import pluginJson from '../plugin.json';

function subscribeToResize(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

function isPopOutOffered(): boolean {
  const width = document.documentElement.clientWidth || window.innerWidth;
  const height = document.documentElement.clientHeight || window.innerHeight;
  return (
    (width >= FLOATING_PANEL_MIN_VIEWPORT_WIDTH && height >= FLOATING_PANEL_MIN_VIEWPORT_HEIGHT) ||
    isExtensionSidebarOwnedByOther(pluginJson.id)
  );
}

/** Gates the visible Pop out controls only; a reader who is already floating stays floating. */
export function usePopOutOffered(): boolean {
  return useSyncExternalStore(subscribeToResize, isPopOutOffered);
}
