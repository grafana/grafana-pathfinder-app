import type { Locator, Page } from '@playwright/test';

import type { StepTypeKind } from '../../../../../src/components/interactive-tutorial/step-type-registry';
import type { FixResult, RequirementResult, TestableStep } from '../types';

export interface StepDriverInspection {
  skippable: boolean;
  hasDoItButton: boolean;
  hasShowMeButton: boolean;
  isPreCompleted: boolean;
  targetAction?: string;
  actionCount: number;
  refTarget?: string;
}

export interface StepDriverExecutionContext {
  page: Page;
  step: TestableStep;
  timeout: number;
  verbose: boolean;
  artifactsDir?: string;
}

export type StepDriverExecutionResult =
  | { outcome: 'completed'; completedViaObjectives?: boolean }
  | { outcome: 'no-control' }
  | { outcome: 'skipped-unmet-requirements' };

export interface StepDriver {
  kind: StepTypeKind;
  supported: boolean;
  root(page: Page, stepId: string): Locator;
  detachmentCompletes: boolean;
  checkRequirements(context: StepDriverExecutionContext): Promise<{
    requirements: RequirementResult;
    fixResult?: FixResult;
  }>;
  inspect(page: Page, root: Locator, stepId: string): Promise<StepDriverInspection>;
  timeout(step: TestableStep): number;
  completionState(page: Page, stepId: string): Promise<boolean>;
  skip(page: Page, stepId: string, timeout?: number): Promise<void>;
  execute(context: StepDriverExecutionContext): Promise<StepDriverExecutionResult>;
}
