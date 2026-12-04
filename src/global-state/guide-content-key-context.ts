import { createContext, useContext } from 'react';
import { getContentKey } from './content-key';

export const GuideContentKeyContext = createContext<(() => string) | undefined>(undefined);

/** Keep a mounted reader's progress independent of other rendered surfaces. */
export function useGuideContentKeyResolver(): () => string {
  return useContext(GuideContentKeyContext) ?? getContentKey;
}

export function useGuideContentKey(): string {
  return useGuideContentKeyResolver()();
}
