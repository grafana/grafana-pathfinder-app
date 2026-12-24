// Auto-launch the guide an administrator saved as "Auto-launch tutorial URL".
//
// Nothing read that setting before: the value was saved and no guide opened.
// The configured guide now opens once per browser session, the first time a
// Pathfinder surface mounts. A `?doc=` link and kiosk mode both win and use up
// the session's one opening, so the configured guide never opens on top of a
// page the user asked for.

import { markConfigGuideLaunched } from '../global-state/auto-launch';
import { kioskState } from '../global-state/kiosk';
import { logger } from '../lib/logging';
import { StorageKeys } from '../lib/storage-keys';
import { normalizeTelemetryUrl } from '../lib/telemetry';
import { validateTutorialUrl } from '../security/url-validator';
import { installAutoLaunchOnMount } from './experiments/auto-open-guide/auto-launch';
import { getAutoOpenGuideEnrollment } from './experiments/auto-open-guide/state';
import { findDocPage, type DocPage } from './find-doc-page';
import { parsePathfinderDeepLink } from './pathfinder-search-params';

/**
 * Resolve the saved setting to a launchable guide. An empty value, a URL the
 * validator rejects, or a guide this build does not know all resolve to `null`,
 * so a disallowed URL is never fetched.
 */
export function resolveConfiguredGuide(url: string | undefined): DocPage | null {
  const trimmed = url?.trim() ?? '';
  if (!trimmed) {
    return null;
  }
  if (!validateTutorialUrl(trimmed).isValid) {
    logger.info('Configured auto-launch guide ignored: the URL is not allowed', {
      url: normalizeTelemetryUrl(trimmed),
    });
    return null;
  }
  return findDocPage(trimmed);
}

function hasLaunchedThisSession(): boolean {
  try {
    return sessionStorage.getItem(StorageKeys.CONFIG_GUIDE_AUTO_LAUNCHED) === 'true';
  } catch {
    // Blocked storage: assume it already opened, so a reload does not reopen it.
    return true;
  }
}

/**
 * Record that this browser session has spent its one configured-guide opening.
 * Called when the guide launches, and when a `?doc=` link or kiosk session owns
 * the opening instead.
 */
export function markConfigGuideSessionUsed(): void {
  try {
    sessionStorage.setItem(StorageKeys.CONFIG_GUIDE_AUTO_LAUNCHED, 'true');
  } catch {
    // Blocked storage keeps the guide to this page load only.
  }
}

export interface ConfigGuideAutoLaunchOptions {
  /** The saved `tutorialUrl` setting, read from the plugin configuration. */
  tutorialUrl: string | undefined;
  /** Defaults to the current page's query string. */
  search?: string;
  /** Defaults to the kiosk state at setup time. */
  isKiosk?: boolean;
}

/**
 * Install the configured guide's launch for this page load. Returns a cancel
 * function, which is a no-op when nothing was installed.
 */
export function setupConfigGuideAutoLaunch(options: ConfigGuideAutoLaunchOptions): () => void {
  const noop = () => {};
  const { tutorialUrl, search = window.location.search, isKiosk = Boolean(kioskState.getSnapshot()) } = options;
  const guide = resolveConfiguredGuide(tutorialUrl);
  if (!guide || hasLaunchedThisSession()) {
    return noop;
  }

  const deepLink = parsePathfinderDeepLink(search);
  if (isKiosk || deepLink.pathfinderKiosk || deepLink.doc || deepLink.controller) {
    // The user asked for this page, or kiosk mode owns the surface; the
    // configured guide waits for a new browser session.
    markConfigGuideSessionUsed();
    return noop;
  }

  // The auto-open guide experiment picks the page and the guide, so an offer it
  // has actually made for this visit wins. A bare enrollment does not: only a
  // treatment arm with an offer opens a guide, and enrollment resolves later
  // than this call, so the check runs again at delivery.
  const experimentOffersAGuide = () => Boolean(getAutoOpenGuideEnrollment()?.offeredGuide);
  if (experimentOffersAGuide()) {
    // The experiment's guide owns this session's opening; do not reopen ours later.
    markConfigGuideSessionUsed();
    return noop;
  }

  // Re-checked at delivery: kiosk mode mounts asynchronously, and an in-app
  // navigation can add a `?doc=` link after this runs. Either taking over spends
  // the session's one opening.
  const isStillEligible = () => {
    if (experimentOffersAGuide()) {
      markConfigGuideSessionUsed();
      return false;
    }
    if (kioskState.getSnapshot()) {
      markConfigGuideSessionUsed();
      return false;
    }
    const current = parsePathfinderDeepLink(window.location.search);
    if (current.doc || current.controller || current.pathfinderKiosk) {
      markConfigGuideSessionUsed();
      return false;
    }
    return true;
  };

  const onLaunch = () => {
    markConfigGuideSessionUsed();
    markConfigGuideLaunched();
  };

  return installAutoLaunchOnMount(guide, isStillEligible, { onLaunch, source: 'config_auto_launch' });
}
