import type { JsonValue } from '@openfeature/web-sdk';
import { config, locationService } from '@grafana/runtime';
import type { ExperimentTargeting } from '../../types/openfeature.types';
import { createExperimentCohortGate, isExperimentTargeting } from './cohort-targeting';
import { getOnboardingIntentContextKey } from '../../global-state/onboarding-exploring-intent';
import { isPathfinderOpen, onPathfinderSurfaceChange } from '../../lib/telemetry/surface';
import { reportFeatureFlagExposure } from '../openfeature-tracking';

import {
  getFeatureFlagClient,
  parseExperimentVariant,
  warnExperimentRejection,
  type ExperimentConfig,
  type FeatureFlagName,
} from '../openfeature';
import { notifyEnrollment } from './enrollment-notifier';
import { logger } from '../../lib/logging';

export const INTERACTIVE_LEARNING_BANNER_FLAG: FeatureFlagName = 'pathfinder.interactive-learning-banner-experiment';

export interface InteractiveLearningBannerConfig extends ExperimentTargeting {
  variant: ExperimentConfig['variant'];
}

export const DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG: InteractiveLearningBannerConfig = {
  variant: 'excluded',
};

let enrolledConfig: InteractiveLearningBannerConfig | null = null;
let targeting: InteractiveLearningBannerConfig | undefined;
let identity: string | undefined;
let email: string | undefined;
const isCurrent = () => identity === getOnboardingIntentContextKey() && email === config.bootData.user.email;
let gate: ReturnType<typeof createExperimentCohortGate> | undefined;
let stopWaiting: (() => void) | undefined;

function readConfig(): InteractiveLearningBannerConfig {
  const flagName = INTERACTIVE_LEARNING_BANNER_FLAG;
  try {
    const client = getFeatureFlagClient();
    const value = client.getObjectValue(flagName, DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG as unknown as JsonValue);
    const variant = parseExperimentVariant(value);
    if (!variant || !isExperimentTargeting(value)) {
      warnExperimentRejection('remote', flagName, value);
      return DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG;
    }
    return { variant, ...('cohorts' in value ? { cohorts: value.cohorts } : {}) };
  } catch (error) {
    logger.error(`[OpenFeature] Error evaluating flag '${flagName}'`, { error });
    return DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG;
  }
}

function updateEnrollment(): void {
  if (!targeting || !isCurrent()) {
    gate?.dispose();
    stopWaiting?.();
    return;
  }
  if (targeting.variant !== 'excluded' && !gate?.isEligible()) {
    return;
  }
  enrolledConfig = targeting;
  stopWaiting?.();
  stopWaiting = undefined;
  if (targeting.variant !== 'excluded') {
    reportFeatureFlagExposure(INTERACTIVE_LEARNING_BANNER_FLAG, targeting as unknown as JsonValue);
  }
  notifyEnrollment();
}

export function enrollInteractiveLearningBannerExperiment(): InteractiveLearningBannerConfig {
  if (identity !== undefined && !isCurrent()) {
    gate?.dispose();
    stopWaiting?.();
    gate = undefined;
    targeting = undefined;
    enrolledConfig = null;
  }
  if (enrolledConfig) {
    return enrolledConfig;
  }
  if (!targeting) {
    identity = getOnboardingIntentContextKey();
    email = config.bootData.user.email;
    targeting = readConfig();
    gate = createExperimentCohortGate(targeting, () => {
      if (isPathfinderOpen() && document.visibilityState === 'visible') {
        updateEnrollment();
      }
    });
    const retry = () => {
      if (isPathfinderOpen() && document.visibilityState === 'visible') {
        gate?.refresh();
        updateEnrollment();
      }
    };
    if (targeting.cohorts?.length) {
      const unsubscribeSurface = onPathfinderSurfaceChange(retry);
      let unsubscribeLocation: () => void;
      try {
        unsubscribeLocation = locationService.getHistory().listen(retry);
      } catch {
        window.addEventListener('popstate', retry);
        unsubscribeLocation = () => window.removeEventListener('popstate', retry);
      }
      document.addEventListener('visibilitychange', retry);
      stopWaiting = () => {
        unsubscribeSurface();
        unsubscribeLocation();
        document.removeEventListener('visibilitychange', retry);
      };
    }
  }
  gate?.refresh();
  updateEnrollment();
  return enrolledConfig ?? DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG;
}

export function getEnrolledInteractiveLearningBannerConfig(): InteractiveLearningBannerConfig | null {
  return isCurrent() && (!enrolledConfig?.cohorts?.length || gate?.isEligible()) ? enrolledConfig : null;
}
