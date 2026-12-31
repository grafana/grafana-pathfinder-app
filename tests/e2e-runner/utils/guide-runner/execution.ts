/**
 * Guide Test Runner Execution
 *
 * Functions for executing interactive steps and reporting results.
 * Implements step execution with proper timing, artifact collection,
 * and session validation per the E2E Test Runner design.
 *
 * @see docs/developer/E2E_TESTING.md#how-it-works
 */

import type { Page } from '@playwright/test';

import {
  GUIDE_INITIAL_TIMEOUT_MS,
  STEP_OVERHEAD_TIMEOUT_MS,
  SCROLL_SETTLE_DELAY_MS,
  SCROLL_INTO_VIEW_TIMEOUT_MS,
  LATE_COMPLETION_CHECK_TIMEOUT_MS,
  DEFAULT_SESSION_CHECK_INTERVAL,
  STEP_DEADLINE_CLEANUP_GRACE_MS,
} from './constants';
import { classifyError } from './classification';
import {
  captureFailureArtifacts,
  captureSuccessArtifacts,
  capturePreStepArtifacts,
  captureFinalScreenshot,
} from './artifacts';
import { validateSession } from './requirements';
import { getStepDriver, selectStepAction as selectDriverAction, stepTimeout } from './drivers';
import { ConditionalBranchChangedError, StepDisappearedError, waitForStepToReturn } from './drivers/shared';
import type {
  TestableStep,
  SkipReason,
  AbortReason,
  ArtifactPaths,
  StepTestResult,
  AllStepsResult,
  OnStepCompleteCallback,
} from './types';
import type { SessionValidationResult } from '../../auth/grafana-auth';
const STEP_CLOSE_TIMEOUT_MS = 1000;
const STEP_WORK_DRAIN_TIMEOUT_MS = 1000;
const STEP_DEADLINE_ARTIFACT_TIMEOUT_MS = 2000;
export { STEP_DEADLINE_CLEANUP_GRACE_MS } from './constants';

// ============================================
// Utility Functions
// ============================================

export async function scrollStepIntoView(
  page: Page,
  step: Pick<TestableStep, 'stepKind' | 'stepId'>,
  scrollDelay = SCROLL_SETTLE_DELAY_MS,
  scrollTimeout = SCROLL_INTO_VIEW_TIMEOUT_MS
): Promise<void> {
  const stepElement = getStepDriver(step.stepKind).root(page, step.stepId);
  await stepElement.scrollIntoViewIfNeeded({ timeout: scrollTimeout });
  if (scrollDelay > 0) {
    await page.waitForTimeout(scrollDelay);
  }
}

/**
 * Calculate the appropriate timeout for a step based on its type (L3-3C).
 *
 * Per design doc: 30s base timeout for simple steps, +5s per internal action
 * for multisteps. This accommodates multisteps with many internal actions.
 *
 * @param step - The testable step
 * @returns Timeout in milliseconds
 */
export function calculateStepTimeout(step: TestableStep): number {
  return stepTimeout(step);
}

export function calculateStepDeadline(step: TestableStep, stepTimeout = calculateStepTimeout(step)): number {
  return stepTimeout * 2 + STEP_OVERHEAD_TIMEOUT_MS;
}

export function calculateGuideTimeout(steps: TestableStep[]): number {
  return (
    GUIDE_INITIAL_TIMEOUT_MS +
    steps.reduce((total, step) => total + calculateStepDeadline(step), 0) +
    (steps.length > 0 ? STEP_DEADLINE_CLEANUP_GRACE_MS : 0)
  );
}

export type StepAction = 'do-it' | 'show-me';

export function selectStepAction(
  step: Pick<TestableStep, 'hasDoItButton' | 'hasShowMeButton'>
): StepAction | undefined {
  return selectDriverAction(step);
}

export function determineUnmetRequirementOutcome(skippable: boolean): 'skip' | 'fail' {
  return skippable ? 'skip' : 'fail';
}

type LateCompletionOutcome = 'completed' | 'not-complete';

async function checkLateCompletion(
  page: Page,
  step: TestableStep,
  deadline: number,
  timeout = LATE_COMPLETION_CHECK_TIMEOUT_MS
): Promise<LateCompletionOutcome> {
  const driver = getStepDriver(step.stepKind);
  const stepLocator = driver.root(page, step.stepId);
  const resolveMissingStep = async (): Promise<LateCompletionOutcome> =>
    driver.waitsForMissingStep &&
    (await waitForStepToReturn(page, step, deadline, { canResume: () => true })) === 'completed'
      ? 'completed'
      : 'not-complete';
  if ((await stepLocator.count()) === 0) {
    return resolveMissingStep();
  }

  let state: string | null;
  try {
    state = await stepLocator.getAttribute('data-test-step-state', { timeout });
  } catch (err) {
    if ((await stepLocator.count()) === 0) {
      return resolveMissingStep();
    }
    throw err;
  }
  return state === 'completed' ? 'completed' : 'not-complete';
}

async function prepareAttachedStep<T>(
  page: Page,
  step: TestableStep,
  deadline: number,
  prepare: () => Promise<T>
): Promise<T> {
  const driver = getStepDriver(step.stepKind);
  if (!driver.waitsForMissingStep) {
    return prepare();
  }
  const root = driver.root(page, step.stepId);
  let retriedReplacement = false;
  for (;;) {
    const handles = await root.elementHandles();
    // A step that left and is back is a new element. What was read in between can be wrong, so it is
    // prepared once more, but only once: a requirement fix can also replace the step.
    const findChange = async (): Promise<'missing' | 'replaced' | null> => {
      if ((await root.count()) === 0) {
        return 'missing';
      }
      const connected = await Promise.all(
        handles.map((handle) => handle.evaluate((element) => element.isConnected).catch(() => false))
      );
      return retriedReplacement || (handles.length > 0 && connected.every(Boolean)) ? null : 'replaced';
    };
    let change: Awaited<ReturnType<typeof findChange>>;
    let cause: unknown;
    try {
      const prepared = await prepare();
      change = await findChange();
      if (change === null) {
        return prepared;
      }
    } catch (error) {
      change = Date.now() < deadline ? await findChange().catch(() => null) : null;
      if (change === null) {
        throw error;
      }
      cause = error;
    } finally {
      await Promise.all(handles.map((handle) => handle.dispose().catch(() => undefined)));
    }
    if (change === 'missing') {
      await waitForStepToReturn(page, step, deadline, { canResume: () => true, cause });
    } else {
      retriedReplacement = true;
    }
  }
}

type StepErrorOutcome = { status: 'passed' } | { status: 'skipped' } | { status: 'failed'; error: unknown };

async function resolveStepError(
  page: Page,
  step: TestableStep,
  error: unknown,
  { started, deadline }: { started: boolean; deadline: number }
): Promise<StepErrorOutcome> {
  if (error instanceof ConditionalBranchChangedError) {
    return { status: 'skipped' };
  }
  const driver = getStepDriver(step.stepKind);
  if (!started || error instanceof StepDisappearedError || !driver.waitsForMissingStep) {
    return { status: 'failed', error };
  }
  try {
    if ((await driver.root(page, step.stepId).count()) > 0) {
      return { status: 'failed', error };
    }
    await waitForStepToReturn(page, step, deadline, { cause: error });
    return { status: 'passed' };
  } catch (returnError) {
    if (returnError instanceof ConditionalBranchChangedError) {
      return { status: 'skipped' };
    }
    if (returnError instanceof StepDisappearedError) {
      return { status: 'failed', error: returnError };
    }
    return { status: 'failed', error };
  }
}

export type { GuidedCommentBoxWaitOutcome } from './drivers/guided';
export {
  parseNthMatchSelector,
  runGuidedSubstepLoop,
  waitForFormfillSettle,
  waitForGuidedCommentBoxReady,
  waitForGuidedExecutionStart,
} from './drivers/guided';

// ============================================
// Step Execution Functions (L3-3C Enhanced)
// ============================================

/**
 * Create a skipped result for a step.
 *
 * @param step - The step that was skipped
 * @param page - Playwright Page object
 * @param startTime - Start time for duration calculation
 * @param consoleErrors - Any console errors captured
 * @param skipReason - Why the step was skipped
 * @returns StepTestResult with skipped status
 */
function createSkippedResult(
  step: TestableStep,
  page: Page,
  startTime: number,
  consoleErrors: string[],
  skipReason: SkipReason
): StepTestResult {
  return {
    stepId: step.stepId,
    status: 'skipped',
    durationMs: Date.now() - startTime,
    currentUrl: page.url(),
    consoleErrors,
    skipReason,
    skippable: step.skippable,
  };
}

/**
 * Build the success-path artifact bundle for a step, merging in a
 * previously-captured PRE screenshot if there is one. Returns undefined when
 * artifact capture isn't enabled, matching every success-return call site.
 */
async function buildSuccessArtifacts(
  page: Page,
  stepId: string,
  artifactsDir: string | undefined,
  alwaysScreenshot: boolean,
  preScreenshotPath: string | undefined
): Promise<ArtifactPaths | undefined> {
  if (!artifactsDir || !alwaysScreenshot) {
    return undefined;
  }
  const artifacts = await captureSuccessArtifacts(page, stepId, artifactsDir);
  if (artifacts && preScreenshotPath) {
    artifacts.screenshotPre = preScreenshotPath;
    return artifacts;
  }
  return artifacts ?? (preScreenshotPath ? { screenshotPre: preScreenshotPath } : undefined);
}

/**
 * Build the failure-path artifact bundle for a step, merging in a
 * previously-captured PRE screenshot if there is one. Returns undefined when
 * no artifacts directory was configured, matching every failure-return call site.
 */
async function buildFailureArtifacts(
  page: Page,
  stepId: string,
  consoleErrors: string[],
  artifactsDir: string | undefined,
  preScreenshotPath: string | undefined
): Promise<ArtifactPaths | undefined> {
  if (!artifactsDir) {
    return undefined;
  }
  const artifacts = await captureFailureArtifacts(page, stepId, consoleErrors, artifactsDir);
  if (artifacts && preScreenshotPath) {
    artifacts.screenshotPre = preScreenshotPath;
    return artifacts;
  }
  return artifacts ?? (preScreenshotPath ? { screenshotPre: preScreenshotPath } : undefined);
}

interface StepExecutionOptions {
  timeout?: number;
  deadlineMs?: number;
  verbose?: boolean;
  artifactsDir?: string;
  alwaysScreenshot?: boolean;
  onDeadline?(): void;
}

interface AllStepsOptions extends StepExecutionOptions {
  stopOnMandatoryFailure?: boolean;
  sessionCheckInterval?: number;
  sessionValidator?: (page: Page) => Promise<SessionValidationResult>;
  onStepComplete?: OnStepCompleteCallback;
}

export type BoundedSettlement<T> =
  { status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown } | { status: 'timed_out' };

export async function settleWithin<T>(work: Promise<T>, timeoutMs: number): Promise<BoundedSettlement<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(
        (value): BoundedSettlement<T> => ({ status: 'fulfilled', value }),
        (reason): BoundedSettlement<T> => ({ status: 'rejected', reason })
      ),
      new Promise<BoundedSettlement<T>>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'timed_out' }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

async function closePageWithin(page: Page, timeoutMs: number): Promise<void> {
  await settleWithin(page.close({ runBeforeUnload: false }), timeoutMs);
}
async function executeStepCore(
  page: Page,
  step: TestableStep,
  options: StepExecutionOptions = {}
): Promise<StepTestResult> {
  const timeout = options.timeout ?? calculateStepTimeout(step);
  const deadlineMs = options.deadlineMs ?? calculateStepDeadline(step, timeout);
  const startedAt = Date.now();
  const work = executeStepWork(page, step, { ...options, timeout });

  return new Promise<StepTestResult>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      const currentUrl = page.url();
      options.onDeadline?.();
      void (async () => {
        const deadlineArtifactResult = options.artifactsDir
          ? await settleWithin(
              captureFailureArtifacts(page, `${step.stepId}-deadline`, [], options.artifactsDir),
              STEP_DEADLINE_ARTIFACT_TIMEOUT_MS
            )
          : undefined;
        const deadlineArtifacts =
          deadlineArtifactResult?.status === 'fulfilled' ? deadlineArtifactResult.value : undefined;
        await closePageWithin(page, STEP_CLOSE_TIMEOUT_MS);
        const drained = await settleWithin(work, STEP_WORK_DRAIN_TIMEOUT_MS);
        const evidence = drained.status === 'fulfilled' ? drained.value : undefined;
        resolve({
          stepId: step.stepId,
          status: 'failed',
          durationMs: Date.now() - startedAt,
          currentUrl: evidence?.currentUrl ?? currentUrl,
          consoleErrors: evidence?.consoleErrors ?? [],
          error: `Step ${step.stepId} exceeded its ${deadlineMs}ms runner deadline`,
          deadlineExceeded: true,
          skippable: step.skippable,
          classification: 'infrastructure',
          artifacts: deadlineArtifacts ?? evidence?.artifacts,
        });
      })();
    }, deadlineMs);

    work.then(
      (result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      (error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function executeStepWork(
  page: Page,
  step: TestableStep,
  options: StepExecutionOptions & { timeout: number }
): Promise<StepTestResult> {
  const { timeout, verbose = false, artifactsDir, alwaysScreenshot = false } = options;
  const startTime = Date.now();
  const driver = getStepDriver(step.stepKind);
  const consoleErrors: string[] = [];

  const consoleHandler = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  };
  page.on('console', consoleHandler);

  let preScreenshotPath: string | undefined;
  let started = false;

  try {
    if (step.isPreCompleted) {
      if (verbose) {
        console.log(`   ⊘ Step ${step.stepId} already completed (discovered as pre-completed)`);
      }
      return createSkippedResult(step, page, startTime, consoleErrors, 'pre_completed');
    }

    const lateOutcome = await checkLateCompletion(page, step, startTime + timeout);
    if (lateOutcome !== 'not-complete') {
      const lateArtifacts = await buildSuccessArtifacts(
        page,
        step.stepId,
        artifactsDir,
        alwaysScreenshot,
        preScreenshotPath
      );
      if (verbose) {
        console.log(`   ✓ Step ${step.stepId} completed via objectives before scroll`);
        if (lateArtifacts) {
          console.log(`   📸 Success screenshot captured`);
        }
      }
      return {
        stepId: step.stepId,
        status: 'passed',
        durationMs: Date.now() - startTime,
        currentUrl: page.url(),
        consoleErrors,
        skippable: step.skippable,
        artifacts: lateArtifacts,
      };
    }

    started = true;
    const prepare = async () => {
      await scrollStepIntoView(page, step, SCROLL_SETTLE_DELAY_MS);

      if (artifactsDir && alwaysScreenshot) {
        preScreenshotPath = await capturePreStepArtifacts(page, step.stepId, artifactsDir);
        if (verbose && preScreenshotPath) {
          console.log(`   📸 PRE screenshot captured`);
        }
      }

      if (verbose) {
        console.log(`   🔍 Checking requirements for step ${step.stepId}...`);
      }
      return driver.checkRequirements({ page, step, timeout, verbose, artifactsDir });
    };
    const { requirements, fixResult } = await prepareAttachedStep(page, step, startTime + timeout, prepare);

    if (!requirements.requirementsMet && requirements.status === 'unmet') {
      if (determineUnmetRequirementOutcome(step.skippable && requirements.skippable) === 'skip') {
        try {
          await driver.skip(page, step.stepId);
        } catch (syncError) {
          const syncErrorMsg = syncError instanceof Error ? syncError.message : String(syncError);
          if (verbose) {
            console.log(`   ✗ Step ${step.stepId} failed: skip sync did not complete (${syncErrorMsg})`);
          }
          return {
            stepId: step.stepId,
            status: 'failed',
            durationMs: Date.now() - startTime,
            currentUrl: page.url(),
            consoleErrors,
            error: `Step is skippable but Skip sync failed: ${syncErrorMsg}`,
            skippable: step.skippable,
            classification: classifyError(syncErrorMsg),
            artifacts: await buildFailureArtifacts(page, step.stepId, consoleErrors, artifactsDir, preScreenshotPath),
          };
        }
        if (verbose) {
          console.log(`   ⊘ Step ${step.stepId} skipped due to unmet requirements (skippable)`);
        }
        return createSkippedResult(step, page, startTime, consoleErrors, 'requirements_unmet');
      }
      const errorMsg = fixResult
        ? `Requirements not met after ${fixResult.totalAttempts} fix attempt(s): ${fixResult.failureReason || 'unknown reason'}`
        : `Requirements not met: ${requirements.explanationText || 'no automatic fix is available'}`;
      if (verbose) {
        console.log(`   ✗ Step ${step.stepId} failed: ${errorMsg}`);
      }
      return {
        stepId: step.stepId,
        status: 'failed',
        durationMs: Date.now() - startTime,
        currentUrl: page.url(),
        consoleErrors,
        error: errorMsg,
        skippable: step.skippable,
        classification: classifyError(errorMsg),
        artifacts: await buildFailureArtifacts(page, step.stepId, consoleErrors, artifactsDir, preScreenshotPath),
      };
    }

    const preClickCompleted = await driver.completionState(page, step.stepId);
    if (preClickCompleted) {
      if (verbose) {
        console.log(`   ✓ Step ${step.stepId} auto-completed via objectives before clicking`);
      }

      const artifacts = await buildSuccessArtifacts(
        page,
        step.stepId,
        artifactsDir,
        alwaysScreenshot,
        preScreenshotPath
      );
      if (verbose && artifacts) {
        console.log(`   📸 Success screenshot captured`);
      }

      return {
        stepId: step.stepId,
        status: 'passed',
        durationMs: Date.now() - startTime,
        currentUrl: page.url(),
        consoleErrors,
        skippable: step.skippable,
        artifacts,
      };
    }

    const execution = await driver.execute({ page, step, timeout, verbose, artifactsDir });
    if (execution.outcome === 'no-control') {
      if (step.skippable) {
        return createSkippedResult(step, page, startTime, consoleErrors, 'no_do_it_button');
      }
      throw new Error(`No executable Do it or Show me control appeared for mandatory step ${step.stepId}`);
    }

    if (verbose && execution.completedViaObjectives) {
      console.log(`   ℹ Step ${step.stepId} completed quickly (possibly via objectives)`);
    }

    const successArtifacts = await buildSuccessArtifacts(
      page,
      step.stepId,
      artifactsDir,
      alwaysScreenshot,
      preScreenshotPath
    );
    if (verbose && successArtifacts) {
      console.log(`   📸 Success screenshot captured`);
    }

    return {
      stepId: step.stepId,
      status: 'passed',
      durationMs: Date.now() - startTime,
      currentUrl: page.url(),
      consoleErrors,
      skippable: step.skippable,
      artifacts: successArtifacts,
    };
  } catch (caughtError) {
    const outcome = await resolveStepError(page, step, caughtError, { started, deadline: startTime + timeout });
    if (outcome.status === 'skipped') {
      if (verbose) {
        console.log(`   ⊘ Step ${step.stepId} skipped: a conditional block removed it`);
      }
      return createSkippedResult(step, page, startTime, consoleErrors, 'conditional_branch_changed');
    }
    if (outcome.status === 'passed') {
      return {
        stepId: step.stepId,
        status: 'passed',
        durationMs: Date.now() - startTime,
        currentUrl: page.url(),
        consoleErrors,
        skippable: step.skippable,
        artifacts: await buildSuccessArtifacts(page, step.stepId, artifactsDir, alwaysScreenshot, preScreenshotPath),
      };
    }
    const { error } = outcome;
    const errorMsg = error instanceof Error ? error.message : String(error);

    const artifacts = await buildFailureArtifacts(page, step.stepId, consoleErrors, artifactsDir, preScreenshotPath);
    if (verbose && artifacts) {
      console.log(`   📸 Artifacts captured to ${artifactsDir}`);
    }

    return {
      stepId: step.stepId,
      status: 'failed',
      durationMs: Date.now() - startTime,
      currentUrl: page.url(),
      consoleErrors,
      error: errorMsg,
      skippable: step.skippable,
      classification: classifyError(errorMsg),
      artifacts,
    };
  } finally {
    page.off('console', consoleHandler);
  }
}

export async function executeStep(
  page: Page,
  step: TestableStep,
  options: StepExecutionOptions = {}
): Promise<StepTestResult> {
  return {
    ...(await executeStepCore(page, step, options)),
    stepKind: step.stepKind,
  };
}
/**
 * Execute all discovered steps in sequence (L3-3D enhanced).
 *
 * This function iterates through all steps and executes them in order.
 * It handles:
 * - Pre-completed steps (skipped)
 * - Steps without "Do it" buttons (skipped)
 * - Failed mandatory steps (stops execution, marks remaining as not_reached)
 * - Session validation every N steps to detect auth expiry (L3-3D)
 * - Real-time progress reporting via onStepComplete callback (L3-5A)
 * - Artifact collection on failure (L3-5D)
 *
 * Session validation (L3-3D):
 * - Checks session validity every `sessionCheckInterval` steps (default: 5)
 * - Validates at step indices 0, N, 2N, etc. to ensure session is valid
 * - Uses AUTH_EXPIRED only for clear authentication evidence
 * - Uses infrastructure failure for transport, server, or browser loss
 * - Remaining steps marked as not_reached
 *
 * Artifact collection (L3-5D):
 * - If artifactsDir is specified, captures screenshot, DOM snapshot, and console errors on failure
 * - Artifacts are only captured for failed steps to save space
 *
 * @param page - Playwright Page object
 * @param steps - Array of testable steps to execute
 * @param options - Execution options
 * @returns AllStepsResult with step results and abort information
 */
export async function executeAllSteps(
  page: Page,
  steps: TestableStep[],
  options: AllStepsOptions = {}
): Promise<AllStepsResult> {
  const {
    verbose = false,
    stopOnMandatoryFailure = true,
    sessionCheckInterval = DEFAULT_SESSION_CHECK_INTERVAL,
    sessionValidator = validateSession,
    onStepComplete,
    artifactsDir,
    alwaysScreenshot = false,
  } = options;
  const results: StepTestResult[] = [];
  let aborted = false;
  let abortReason: AbortReason | undefined;
  let abortMessage: string | undefined;
  let infrastructureError = false;

  if (verbose) {
    console.log(`\n🚀 Executing ${steps.length} steps...`);
    console.log(`   Session validation: every ${sessionCheckInterval} steps`);
  }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];

    // If we've aborted, mark remaining steps as not_reached
    if (aborted) {
      results.push({
        stepId: step.stepId,
        stepKind: step.stepKind,
        status: 'not_reached',
        durationMs: 0,
        currentUrl: page.url(),
        consoleErrors: [],
        skippable: step.skippable,
      });
      continue;
    }

    // L3-3D: Session validation every N steps
    // Check at step indices 0, sessionCheckInterval, 2*sessionCheckInterval, etc.
    if (i % sessionCheckInterval === 0) {
      if (verbose) {
        console.log(`\n   🔐 Validating session (step ${i + 1})...`);
      }

      const session = await sessionValidator(page);

      if (!session.valid) {
        if (verbose) {
          console.log(`   ❌ Session validation failed, aborting remaining steps`);
        }
        aborted = true;
        abortReason = session.failureKind === 'auth_expired' ? 'AUTH_EXPIRED' : undefined;
        abortMessage = session.error;
        infrastructureError = session.failureKind === 'infrastructure_error';

        // Mark current and remaining steps as not_reached.
        for (let j = i; j < steps.length; j++) {
          results.push({
            stepId: steps[j].stepId,
            stepKind: steps[j].stepKind,
            status: 'not_reached',
            durationMs: 0,
            currentUrl: page.url(),
            consoleErrors: [],
            skippable: steps[j].skippable,
            classification: 'infrastructure',
          });
        }
        break;
      }

      if (verbose) {
        console.log(`   ✓ Session valid`);
      }
    }

    if (verbose) {
      console.log(`\n   [${i + 1}/${steps.length}] Step: ${step.stepId}`);
    }

    // L3-5D: Pass artifactsDir to executeStep for artifact capture
    const result = await executeStep(page, step, { ...options, artifactsDir, alwaysScreenshot });
    results.push(result);

    // L3-5A: Real-time progress callback
    if (onStepComplete) {
      onStepComplete(result, i, steps.length);
    }

    // Log result (verbose mode only - regular output uses onStepComplete)
    if (verbose) {
      logStepResult(result);
    }

    // L3-4C: Skippable vs Mandatory Logic
    // Only abort on mandatory step failures. Skippable step failures are logged but don't stop the test.
    // Per design doc decision tree:
    // - Skippable steps: if fail for any reason, log and continue (does NOT fail overall test)
    // - Mandatory steps: if fail for any reason, abort and mark remaining as NOT_REACHED
    if (result.status === 'failed') {
      if (result.deadlineExceeded) {
        aborted = true;
        infrastructureError = true;
        abortMessage = result.error;
      } else if (!step.skippable && stopOnMandatoryFailure) {
        // Mandatory step failed - abort test
        if (verbose) {
          console.log(`   ❌ Mandatory step failed, aborting remaining steps`);
        }
        aborted = true;
        abortReason = 'MANDATORY_FAILURE';
        abortMessage = `Mandatory step ${step.stepId} failed: ${result.error || 'unknown error'}`;
      } else if (step.skippable) {
        // Skippable step failed - log but continue
        if (verbose) {
          console.log(`   ⚠ Skippable step failed, continuing to next step`);
        }
        // Note: Result is already recorded as 'failed', but test continues
      }
    }
  }

  // Capture final screenshot if alwaysScreenshot is enabled
  let finalScreenshot: string | undefined;
  if (artifactsDir && alwaysScreenshot && !results.some((result) => result.deadlineExceeded) && !page.isClosed()) {
    finalScreenshot = await captureFinalScreenshot(page, artifactsDir);
    if (verbose && finalScreenshot) {
      console.log(`\n   📸 Final screenshot captured: ${finalScreenshot}`);
    }
  }

  return {
    results,
    aborted,
    abortReason,
    abortMessage,
    infrastructureError,
    finalScreenshot,
  };
}

// ============================================
// Logging and Summary Functions
// ============================================

/**
 * Log a step execution result in a human-readable format (L3-4C enhanced).
 *
 * Shows skippable/mandatory indicator for failed steps to clarify
 * whether the failure affects overall test success.
 *
 * @param result - The step test result
 */
export function logStepResult(result: StepTestResult): void {
  const statusIcon = {
    passed: '✓',
    failed: '✗',
    skipped: '⊘',
    not_reached: '○',
  }[result.status];

  const statusColor = {
    passed: 'passed',
    failed: 'FAILED',
    skipped: 'skipped',
    not_reached: 'not reached',
  }[result.status];

  let message = `   ${statusIcon} ${result.stepId} - ${statusColor} (${result.durationMs}ms)`;

  // L3-4C: Show skippable indicator for failed steps
  if (result.status === 'failed') {
    message += result.deadlineExceeded
      ? ' [runner deadline - guide stops]'
      : result.skippable
        ? ' [skippable - test continues]'
        : ' [mandatory - test stops]';
  }

  if (result.skipReason) {
    message += ` [${result.skipReason}]`;
  }

  if (result.error) {
    message += `\n      Error: ${result.error}`;
  }

  if (result.consoleErrors.length > 0) {
    message += `\n      Console errors: ${result.consoleErrors.length}`;
  }

  console.log(message);
}

/**
 * Summarize execution results (L3-4C enhanced).
 *
 * Per design doc, overall test success is determined by:
 * - Mandatory step failures always fail the overall test
 * - Skippable step failures fail the test only when no step has a verified pass
 * - A clean all-skipped run succeeds
 *
 * @param results - Array of step test results
 * @returns Summary object with counts and overall status
 */
export interface ExecutionSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  notReached: number;
  /** L3-4C: Count of mandatory step failures (determines overall success) */
  mandatoryFailed: number;
  /** L3-4C: Count of skippable failures (affect success when no step passed) */
  skippableFailed: number;
  success: boolean;
  totalDurationMs: number;
}

export function summarizeResults(results: StepTestResult[]): ExecutionSummary {
  const failedResults = results.filter((r) => r.status === 'failed');

  // L3-4C: Separate mandatory vs skippable failures
  const mandatoryFailed = failedResults.filter((r) => !r.skippable).length;
  const skippableFailed = failedResults.filter((r) => r.skippable).length;

  const counts = {
    total: results.length,
    passed: results.filter((r) => r.status === 'passed').length,
    failed: failedResults.length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    notReached: results.filter((r) => r.status === 'not_reached').length,
    mandatoryFailed,
    skippableFailed,
  };

  return {
    ...counts,
    success: mandatoryFailed === 0 && (counts.passed > 0 || counts.failed === 0),
    totalDurationMs: results.reduce((sum, r) => sum + r.durationMs, 0),
  };
}

export function skippableFailuresAffectSuccess(summary: ExecutionSummary): boolean {
  return !summary.success && summary.mandatoryFailed === 0 && summary.skippableFailed > 0;
}

/**
 * Log execution summary in a human-readable format (L3-4C enhanced).
 *
 * Shows breakdown of mandatory vs skippable failures to help understand
 * why the test passed or failed per the L3-4C decision tree.
 *
 * @param results - Array of step test results
 */
export function logExecutionSummary(results: StepTestResult[]): void {
  const summary = summarizeResults(results);

  console.log(`\n📊 Execution Summary`);
  console.log(`   Total steps: ${summary.total}`);
  console.log(`   ✓ Passed: ${summary.passed}`);

  // L3-4C: Show breakdown of failures
  if (summary.failed > 0) {
    console.log(`   ✗ Failed: ${summary.failed}`);
    if (summary.mandatoryFailed > 0) {
      console.log(`      └─ Mandatory: ${summary.mandatoryFailed} (affects result)`);
    }
    if (summary.skippableFailed > 0) {
      const impact = skippableFailuresAffectSuccess(summary)
        ? 'affects result: no verified pass'
        : 'does not affect result';
      console.log(`      └─ Skippable: ${summary.skippableFailed} (${impact})`);
    }
  } else {
    console.log(`   ✗ Failed: 0`);
  }

  console.log(`   ⊘ Skipped: ${summary.skipped}`);
  console.log(`   ○ Not reached: ${summary.notReached}`);
  console.log(`   Total duration: ${summary.totalDurationMs}ms`);
  console.log(`   Overall: ${summary.success ? '✅ SUCCESS' : '❌ FAILURE'}`);
}
