import type { Experiment, ExperimentConfig, ExperimentDefinition } from '@grafana-experiments/sdk';
import type { EvaluationDetails, JsonValue } from '@openfeature/web-sdk';
import { config, locationService } from '@grafana/runtime';

import { getOnboardingIntentContextKey } from '../../global-state/onboarding-exploring-intent';
import { createPathfinderExperiments as createTelemetryExperiments } from '../../lib/telemetry/experiments';
import type { ExperimentTargeting } from '../../types/openfeature.types';
import { createExperimentCohortGate, isExperimentTargeting } from './cohort-targeting';

const INACTIVE = { status: 'inactive' } as const;

type TargetedConfig = ExperimentConfig & ExperimentTargeting;
type TargetedDefinition<T extends TargetedConfig> = ExperimentDefinition<T> & {
  flag: Extract<ExperimentDefinition<T>['flag'], { type: 'object' }>;
};

export function createPathfinderExperiments(options: Parameters<typeof createTelemetryExperiments>[0]) {
  const identity = getOnboardingIntentContextKey();
  const email = config.bootData.user.email;
  let disposed = false;
  const isCurrent = () =>
    !disposed &&
    config.analytics?.enabled !== false &&
    config.bootData.user.isSignedIn &&
    identity === getOnboardingIntentContextKey() &&
    email === config.bootData.user.email;
  const snapshots = new Map<string, EvaluationDetails<JsonValue>>();
  const read = (flagKey: string) => {
    let details = snapshots.get(flagKey);
    if (!details) {
      try {
        details = structuredClone(options.client.getObjectDetails(flagKey, { variant: 'excluded' }));
      } catch {
        details = { flagKey, flagMetadata: {}, value: { variant: 'excluded' } };
      }
      snapshots.set(flagKey, details);
    }
    return details;
  };
  const client = new Proxy(options.client, {
    get(target, key) {
      if (key === 'getObjectDetails') {
        return read;
      }
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const sdk = createTelemetryExperiments({
    ...options,
    client,
    recordFlagValue: false,
    isEnabled: () => isCurrent() && (options.isEnabled?.() ?? true),
  });
  if (!sdk) {
    return null;
  }
  const gates = new Map<string, () => boolean>();
  const refreshers = new Set<() => void>();
  const disposers = new Set<() => void>();
  const refresh = () => {
    sdk.refreshSession();
    refreshers.forEach((refresh) => refresh());
  };
  document.addEventListener('visibilitychange', refresh);
  let unlisten: () => void;
  try {
    unlisten = locationService.getHistory().listen(refresh);
  } catch {
    window.addEventListener('popstate', refresh);
    unlisten = () => window.removeEventListener('popstate', refresh);
  }

  return {
    ...sdk,
    get development() {
      return sdk.development;
    },
    defineExperiment<T extends TargetedConfig>(definition: TargetedDefinition<T>, initialConfig?: T) {
      if (initialConfig) {
        snapshots.set(definition.flagKey, {
          flagKey: definition.flagKey,
          flagMetadata: {},
          value: structuredClone(initialConfig) as unknown as JsonValue,
        });
      }
      const listeners = new Set<() => void>();
      let gate: ReturnType<typeof createExperimentCohortGate> | undefined;
      let targeting: T | null | undefined;
      const notify = () => [...listeners].forEach((listener) => listener());
      const getConfig = (): T | null => {
        if (targeting !== undefined) {
          return targeting;
        }
        const details = read(definition.flagKey);
        const value = details.value;
        targeting =
          !details.errorCode && definition.flag.validate(value) && isExperimentTargeting(value) ? value : null;
        if (targeting && targeting.variant !== 'excluded') {
          gate = createExperimentCohortGate(targeting, notify);
        }
        return targeting;
      };
      const isEligible = () => {
        if (!isCurrent()) {
          return false;
        }
        if (options.development) {
          return true;
        }
        const value = getConfig();
        return !!value && value.variant !== 'excluded' && (gate?.isEligible() ?? true);
      };
      const refreshEligibility = () => {
        if (!options.development && isCurrent()) {
          getConfig();
          if (document.visibilityState === 'visible') {
            gate?.refresh();
          }
        }
      };
      const experiment = sdk.defineExperiment<T>({
        ...definition,
        flag: {
          ...definition.flag,
          validate: (value): value is T =>
            definition.flag.validate(value) &&
            isExperimentTargeting(value) &&
            (options.development === true || (isEligible() && JSON.stringify(value) === JSON.stringify(getConfig()))),
        },
      });
      gates.set(definition.id, isEligible);
      refreshers.add(() => {
        refreshEligibility();
        notify();
      });
      disposers.add(() => {
        gate?.dispose();
        listeners.clear();
      });
      const getSnapshot: Experiment<T>['getSnapshot'] = () =>
        (targeting !== undefined || options.development) && isEligible() ? experiment.getSnapshot() : INACTIVE;
      return {
        ...experiment,
        getConfig,
        isEligible,
        refreshEligibility,
        subscribeToEligibility: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        getSnapshot,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          const unsubscribe = experiment.subscribe(listener);
          return () => {
            listeners.delete(listener);
            unsubscribe();
          };
        },
        activate: async (...args: Parameters<Experiment<T>['activate']>) => {
          await sdk.ready;
          if (args[0]?.signal?.aborted) {
            return { status: 'inactive' } as const;
          }
          refreshEligibility();
          if (!isEligible()) {
            return { status: 'unavailable', reason: 'disabled' } as const;
          }
          await experiment.activate(...args);
          return getSnapshot();
        },
      };
    },
    getActiveAssignments: () => sdk.getActiveAssignments().filter((entry) => gates.get(entry.experiment_id)?.()),
    dispose: () => {
      disposed = true;
      document.removeEventListener('visibilitychange', refresh);
      unlisten();
      disposers.forEach((dispose) => dispose());
      sdk.dispose();
    },
  };
}
