import { ONBOARDING_EXPLORING_EXPERIMENT_FLAG } from '../../constants/auto-open-guide-experiment';
import type { ExperimentAnalyticsEntry } from '../openfeature';
import { getAutoOpenGuideEnrollment } from './auto-open-guide/state';

// Enrichment runs on every interaction. Only read previously activated assignments.
export function getActiveExperiments(): ExperimentAnalyticsEntry[] {
  const enrollment = getAutoOpenGuideEnrollment();
  return enrollment ? [{ flag: ONBOARDING_EXPLORING_EXPERIMENT_FLAG, variant: enrollment.variant }] : [];
}
