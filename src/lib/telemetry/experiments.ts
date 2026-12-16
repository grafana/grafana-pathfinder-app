import { createExperiments } from '@grafana-experiments/sdk';

import { getPathfinderFaro } from './faro-adapter';

export function isExperimentTelemetryAvailable(): boolean {
  return getPathfinderFaro() !== null;
}

export function createPathfinderExperiments(options: Omit<Parameters<typeof createExperiments>[0], 'faro'>) {
  const instance = getPathfinderFaro();
  return instance ? createExperiments({ ...options, faro: { instance } }) : null;
}

export function experimentSessionId(): string | undefined {
  try {
    return getPathfinderFaro()?.api.getSession()?.id;
  } catch {
    return undefined;
  }
}

export function watchExperimentSession(onChange: () => void): () => void {
  const faro = getPathfinderFaro();
  let previous = experimentSessionId();
  const check = () => {
    const next = experimentSessionId();
    if (next !== previous) {
      previous = next;
      onChange();
    }
  };
  faro?.metas.addListener(check);
  return () => faro?.metas.removeListener(check);
}
