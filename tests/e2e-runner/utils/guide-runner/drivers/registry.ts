import type { Locator, Page } from '@playwright/test';

import { testIds } from '../../../../../src/constants/testIds';
import {
  STEP_TYPE_KIND_KEYS,
  type StepTypeKind,
} from '../../../../../src/components/interactive-tutorial/step-type-registry';
import {
  DEFAULT_STEP_TIMEOUT_MS,
  MAX_FIX_ATTEMPTS,
  TIMEOUT_PER_GUIDED_SUBSTEP_MS,
  TIMEOUT_PER_MULTISTEP_ACTION_MS,
} from '../constants';
import { handleRequirementsWithFix } from '../requirements';
import { codeblockDriver } from './codeblock';
import { terminalCommandDriver, terminalConnectDriver } from './terminal';
import type { TestableStep } from '../types';
import { clickSkipButtonAndSync, executeStandardStep, inspectCommonStep, isStepComplete } from './shared';
import { executeGuidedStep } from './guided';
import type { StepDriver, StepDriverInspection } from './types';

async function inspectPlain(page: Page, root: Locator, stepId: string): Promise<StepDriverInspection> {
  return {
    ...(await inspectCommonStep(page, root, stepId)),
    actionCount: 0,
  };
}

async function inspectMultistep(page: Page, root: Locator, stepId: string): Promise<StepDriverInspection> {
  const common = await inspectCommonStep(page, root, stepId);
  const authoredSkippable = await root.getAttribute('data-test-skippable');
  const rawActions = await root.getAttribute('data-internal-actions');
  let actionCount = 3;
  if (rawActions) {
    try {
      const actions = JSON.parse(rawActions);
      actionCount = Array.isArray(actions) ? actions.length : 0;
    } catch {
      actionCount = 3;
    }
  }
  return {
    ...common,
    skippable: authoredSkippable === null ? common.skippable : authoredSkippable === 'true',
    actionCount,
  };
}

async function inspectGuided(page: Page, root: Locator, stepId: string): Promise<StepDriverInspection> {
  const common = await inspectCommonStep(page, root, stepId);
  const rawTotal = await root.getAttribute('data-test-substep-total');
  const parsedTotal = rawTotal ? Number.parseInt(rawTotal, 10) : Number.NaN;
  return {
    ...common,
    actionCount: Number.isFinite(parsedTotal) && parsedTotal >= 1 ? parsedTotal : 1,
  };
}

function supportedDriver(
  kind: 'plain' | 'multistep' | 'guided',
  inspect: StepDriver['inspect'],
  timeout: StepDriver['timeout'],
  execute: StepDriver['execute']
): StepDriver {
  return {
    kind,
    supported: true,
    root: (page, stepId) => page.getByTestId(testIds.interactive.step(stepId)),
    detachmentCompletes: true,
    checkRequirements: ({ page, step, verbose }) =>
      handleRequirementsWithFix(page, step, { verbose, attemptFix: true, maxFixAttempts: MAX_FIX_ATTEMPTS }),
    inspect,
    timeout,
    completionState: isStepComplete,
    skip: clickSkipButtonAndSync,
    execute,
  };
}

function unsupportedDriver(
  kind: Exclude<StepTypeKind, 'plain' | 'multistep' | 'guided' | 'codeblock' | 'terminal' | 'terminal-connect'>
): StepDriver {
  const unsupported = (): never => {
    throw new Error(`Step kind "${kind}" does not have an E2E driver`);
  };
  return {
    kind,
    supported: false,
    root: unsupported,
    detachmentCompletes: false,
    checkRequirements: unsupported,
    inspect: unsupported,
    timeout: () => DEFAULT_STEP_TIMEOUT_MS,
    completionState: unsupported,
    skip: unsupported,
    execute: unsupported,
  };
}

const drivers = [
  supportedDriver('plain', inspectPlain, () => DEFAULT_STEP_TIMEOUT_MS, executeStandardStep),
  supportedDriver(
    'multistep',
    inspectMultistep,
    (step) => DEFAULT_STEP_TIMEOUT_MS + (step.actionCount > 0 ? step.actionCount * TIMEOUT_PER_MULTISTEP_ACTION_MS : 0),
    executeStandardStep
  ),
  supportedDriver(
    'guided',
    inspectGuided,
    (step) => DEFAULT_STEP_TIMEOUT_MS + (step.actionCount > 0 ? step.actionCount * TIMEOUT_PER_GUIDED_SUBSTEP_MS : 0),
    executeGuidedStep
  ),
  unsupportedDriver('quiz'),
  terminalCommandDriver,
  terminalConnectDriver,
  codeblockDriver,
  unsupportedDriver('challenge'),
  unsupportedDriver('datasource-check'),
] as const satisfies readonly StepDriver[];

export const STEP_DRIVERS: ReadonlyMap<StepTypeKind, StepDriver> = new Map(
  drivers.map((driver) => [driver.kind, driver])
);

export function isStepTypeKind(value: string): value is StepTypeKind {
  return (STEP_TYPE_KIND_KEYS as readonly string[]).includes(value);
}

export function getStepDriver(kind: StepTypeKind): StepDriver {
  const driver = STEP_DRIVERS.get(kind);
  if (!driver) {
    throw new Error(`No E2E driver is registered for step kind "${kind}"`);
  }
  return driver;
}

export async function resolveLegacyStepKind(root: Locator): Promise<StepTypeKind> {
  const targetAction = (await root.getAttribute('data-targetaction')) ?? undefined;
  if (targetAction === 'multistep') {
    return 'multistep';
  }
  const rawTotal = await root.getAttribute('data-test-substep-total');
  const hasSubsteps = rawTotal !== null && rawTotal !== '' && Number.parseInt(rawTotal, 10) >= 1;
  if (targetAction === 'guided' || (hasSubsteps && !targetAction)) {
    return 'guided';
  }
  return 'plain';
}

export function stepTimeout(step: TestableStep): number {
  return getStepDriver(step.stepKind).timeout(step);
}
