import { logger } from '../logging';
import { getPathfinderFaro, setFaroSessionAttributes } from './faro-adapter';

// Wire schema of the `experiments` session attribute:
// `{ v, cohorts: [{ flag, variant }] }` — bump on shape changes.
export const SESSION_EXPERIMENTS_SCHEMA_VERSION = 1;

// Must stay at or below faro-adapter's MAX_ATTRIBUTE_LENGTH (500), or
// stringifyAttributes would slice the JSON mid-document into an unparsable string.
const MAX_SESSION_EXPERIMENTS_LENGTH = 500;

export interface SessionExperimentCohort {
  flag: string;
  variant: string;
}

interface ExperimentEntryLike {
  flag: string;
  variant: string;
  [key: string]: unknown;
}

export function buildSessionExperimentsValue(entries: ExperimentEntryLike[]): string | null {
  if (entries.length === 0) {
    return null;
  }
  const cohorts: SessionExperimentCohort[] = entries.map((entry) => ({ flag: entry.flag, variant: entry.variant }));
  const serialized = JSON.stringify({ v: SESSION_EXPERIMENTS_SCHEMA_VERSION, cohorts });
  if (serialized.length > MAX_SESSION_EXPERIMENTS_LENGTH) {
    logger.warn('Session experiments payload exceeds the attribute cap; stamping empty cohorts', {
      length: serialized.length,
    });
    return JSON.stringify({ v: SESSION_EXPERIMENTS_SCHEMA_VERSION, cohorts: [] });
  }
  return serialized;
}

// Keep analytics lazy so the OpenFeature SDK stays out of the telemetry chunk.
export async function stampSessionExperiments(): Promise<void> {
  try {
    const { getBoundActiveExperiments } = await import('../analytics');
    const value = buildSessionExperimentsValue(getBoundActiveExperiments());
    if (value !== null || getPathfinderFaro()?.api.getSession()?.attributes?.experiments !== undefined) {
      setFaroSessionAttributes({ experiments: value });
    }
  } catch {
    // Telemetry must never break the app it's observing.
  }
}
