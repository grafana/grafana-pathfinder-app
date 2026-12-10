import type { ExperimentTargeting } from '../../types/openfeature.types';
import type { createCohortMembershipReader } from './cohort-membership';

export function isExperimentTargeting(value: unknown): value is ExperimentTargeting {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  // Reject the retired button payload rather than silently dropping its restriction.
  if ('cohort' in value) {
    return false;
  }
  if (!('cohorts' in value)) {
    return true;
  }
  return (
    Array.isArray(value.cohorts) &&
    value.cohorts.every((cohort) => typeof cohort === 'string' && cohort.trim().length > 0)
  );
}

export function createExperimentCohortGate(targeting: ExperimentTargeting, onChange: () => void) {
  const cohorts = targeting.cohorts ?? [];
  let reader: ReturnType<typeof createCohortMembershipReader> | undefined;
  let loading = false;
  let disposed = false;
  return {
    isEligible: () => !disposed && (cohorts.length === 0 || cohorts.some((cohort) => reader?.has(cohort))),
    refresh: () => {
      if (disposed || cohorts.length === 0) {
        return;
      }
      if (reader) {
        reader.refresh();
        return;
      }
      if (loading) {
        return;
      }
      loading = true;
      void import('./cohort-membership')
        .then((module) => {
          if (disposed) {
            return;
          }
          reader = module.createCohortMembershipReader(onChange);
          reader.refresh();
          onChange();
        })
        .catch(() => {
          loading = false;
        });
    },
    dispose: () => {
      disposed = true;
      reader?.dispose();
    },
  };
}
