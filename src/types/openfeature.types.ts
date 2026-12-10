export const EXPERIMENT_VARIANTS = ['excluded', 'control', 'treatment'] as const;

export type ExperimentVariant = (typeof EXPERIMENT_VARIANTS)[number];

export interface ExperimentTargeting {
  cohorts?: string[];
}

/** Experiment configuration returned by GOFF. */
export interface ExperimentConfig extends ExperimentTargeting {
  variant: ExperimentVariant;
  pages: string[];
  resetCache?: boolean;
}
