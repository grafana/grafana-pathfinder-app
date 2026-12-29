import { getFeatureFlagValue } from './openfeature';

export const WHATS_NEW_FLAG = 'pathfinder.whats-new';

export function isWhatsNewEnabled(): boolean {
  return getFeatureFlagValue(WHATS_NEW_FLAG, false);
}
