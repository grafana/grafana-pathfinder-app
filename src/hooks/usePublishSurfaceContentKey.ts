import { useLayoutEffect } from 'react';

import { getActiveTabUrl, setActiveTabUrl } from '../global-state/content-key';

/**
 * Publish the rendered guide's content key into the ambient content-key state
 * for as long as this surface is mounted, so progress written while it renders
 * lands under that guide rather than under whatever the sidebar last published.
 *
 * Pass the sidebar's spelling (`currentUrl || baseUrl`). A layout effect, for
 * the same reason as `useGlobalActiveTabExposure`: children restore progress in
 * passive effects and must see this key.
 *
 * Default cleanup leaves the sidebar's legacy global intact during handoff.
 * Nested previews restore the previous key so a companion keeps its progress.
 */
export function usePublishSurfaceContentKey(
  contentKey: string | undefined,
  { restorePrevious = false }: { restorePrevious?: boolean } = {}
): void {
  useLayoutEffect(() => {
    if (!contentKey) {
      return;
    }
    const previousKey = getActiveTabUrl();
    try {
      setActiveTabUrl(contentKey);
      window.__DocsPluginActiveTabUrl = contentKey;
    } catch {
      // frozen window globals in sandboxed embeds
    }
    return () => {
      if (getActiveTabUrl() === contentKey) {
        setActiveTabUrl(undefined);
        if (restorePrevious && window.__DocsPluginActiveTabUrl === contentKey) {
          setActiveTabUrl(previousKey);
          if (previousKey === undefined) {
            delete window.__DocsPluginActiveTabUrl;
          } else {
            window.__DocsPluginActiveTabUrl = previousKey;
          }
        }
      }
    };
  }, [contentKey, restorePrevious]);
}
