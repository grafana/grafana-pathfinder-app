import { useCallback, useEffect } from 'react';
import { parseBcp47Tag } from '../lib/guide-language';
import { observeGuideClose, observeGuideOpen, setGuideLanguageOverride } from '../global-state/guide-language';
import { isGuideTranslationsEnabled } from '../utils/guide-translations-enablement';

/**
 * The part of the guide language that needs no account storage, so it also works in the floating panel's own
 * React root, where plugin context is not available.
 */
export function useGuideLanguageOverride(guideKey?: string) {
  const enabled = isGuideTranslationsEnabled();

  useEffect(() => {
    if (!enabled || guideKey === undefined) {
      return;
    }
    observeGuideOpen(guideKey);
    return () => observeGuideClose(guideKey);
  }, [enabled, guideKey]);

  const applyOneShotOverride = useCallback(
    (language: string, forGuideKey?: string) => {
      const tag = parseBcp47Tag(language);
      if (enabled && tag !== null) {
        setGuideLanguageOverride(tag, forGuideKey);
      }
    },
    [enabled]
  );

  return { enabled, applyOneShotOverride };
}
