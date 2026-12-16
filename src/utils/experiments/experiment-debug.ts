import { getOnboardingIntentContextKey } from '../../global-state/onboarding-exploring-intent';
import { clearSpotlightPopOutMarkers } from '../../lib/storage/spotlight-pop-out';
import { pathfinderFeatureFlags } from '../openfeature';
import { clearAutoOpenGuideMarkers, listAutoOpenGuidesShown } from './auto-open-guide/markers';
import { getAutoOpenGuideEnrollment } from './auto-open-guide/state';

/**
 * Creates the debug object exposed on window.__pathfinderExperiment
 */
export function createExperimentDebugger(): void {
  const hostname = window.location.hostname;

  window.__pathfinderExperiment = {
    loadedAt: new Date().toISOString(),

    autoOpenGuide: () => ({
      variant: getAutoOpenGuideEnrollment()?.variant ?? 'not-enrolled',
      shown: listAutoOpenGuidesShown(hostname, getOnboardingIntentContextKey()),
    }),
    clearAutoOpenGuideMarkers: () => {
      const cleared = clearAutoOpenGuideMarkers(hostname);
      console.log(`[Pathfinder] Cleared ${cleared} auto-open guide marker(s). Reload to be offered them again.`);
      return { cleared };
    },

    clearSpotlightPopOutMarkers: () => {
      const cleared = clearSpotlightPopOutMarkers(hostname);
      console.log(`[Pathfinder] Cleared ${cleared} spotlight pop-out marker(s). Reload to pop out again.`);
      return { cleared };
    },

    flags: Object.keys(pathfinderFeatureFlags),
  };
}
