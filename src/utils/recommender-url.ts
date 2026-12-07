import { ALLOWED_RECOMMENDER_DOMAINS } from '../constants';
import { logger } from '../lib/logging';
import { parseUrlSafely } from '../security';
import { isDevModeEnabledGlobal } from './dev-mode';

// SECURITY: HTTPS and an exact allowlisted host outside dev mode, so recommender traffic cannot be redirected.
export function isAllowedRecommenderUrl(url: string): boolean {
  const parsedUrl = parseUrlSafely(url);

  if (!parsedUrl) {
    logger.error('Invalid recommender service URL');
    return false;
  }

  if (isDevModeEnabledGlobal()) {
    console.log('Dev mode enabled: Allowing recommender URL', url);
    return true;
  }

  if (parsedUrl.protocol !== 'https:') {
    logger.error('Recommender service URL must use HTTPS (dev mode disabled)');
    return false;
  }

  if (!ALLOWED_RECOMMENDER_DOMAINS.some((domain) => parsedUrl.hostname === domain)) {
    logger.error('Recommender service domain not in allowlist');
    return false;
  }

  return true;
}
