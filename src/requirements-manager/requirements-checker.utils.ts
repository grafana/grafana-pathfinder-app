/**
 * Requirements checking — router and retry harness.
 *
 * The individual check implementations live next to their peers in
 * `./checks/*` (grafana-api, location, env, vars, terminal). This file holds
 * only:
 *   - The route map (which check string maps to which function)
 *   - The retry harness used by `checkRequirements` / `checkPostconditions`
 *   - The exported entry points
 *   - Author-time validation (`validateInteractiveRequirements`)
 *
 * Adding a new requirement type means:
 *   1. Implement the check in the right `./checks/*` file (or a new one)
 *   2. Add a case to `CHECK_HANDLERS`
 *   3. Add the requirement string to `isValidRequirement` in `types/requirements.types.ts`
 */

import { checkVerdict, combineCheckVerdicts } from '../lib/check-verdict';
import { conditionTokens, conditionLabel } from '../lib/condition-input';
import { reftargetExistsCheck, navmenuOpenCheck, formValidCheck } from '../lib/dom';
import { sectionCompletedCheck } from './checks/section-completed-check';
import {
  isValidRequirement,
  type CheckResultError,
  type ConditionInput,
  type CheckVerdict,
  conditionAlternatives,
  isValidConditionExpression,
} from '../types/requirements.types';
import { INTERACTIVE_CONFIG } from '../constants/interactive-config';
import { logger } from '../lib/logging';
import { TimeoutManager } from '../utils/timeout-manager';

import {
  hasPermissionCheck,
  hasRoleCheck,
  hasDataSourceCheck,
  hasPluginCheck,
  hasDashboardNamedCheck,
  isAdminCheck,
  isLoggedInCheck,
  isEditorCheck,
  hasDatasourcesCheck,
  pluginEnabledCheck,
  dashboardExistsCheck,
  datasourceConfiguredCheck,
} from './checks/grafana-api';
import { workflowReadyCheck } from './checks/workflow';
import { onPageCheck } from './checks/location';
import { hasFeatureCheck, inEnvironmentCheck, minVersionCheck, rendererCheck } from './checks/env';
import { guideVariableCheck } from './checks/vars';
import { terminalActiveCheck } from './checks/terminal';
import { codaExitZeroCheck } from './checks/coda';

export interface RequirementsCheckResult {
  verdict?: CheckVerdict;
  requirements: string;
  pass: boolean;
  error: CheckResultError[];
}

export interface RequirementsCheckOptions {
  requirements: ConditionInput;
  /** Guide scope for var-* checks; omit only for compatibility callers outside a renderer tree. */
  guideId?: string;
  /** Set only by an explicit user action, never from guide content or passive checks. */
  allowCodaExecution?: boolean;
  targetAction?: string;
  refTarget?: string;
  targetValue?: string;
  stepId?: string;
  retryCount?: number; // Current retry attempt (internal use)
  maxRetries?: number; // Maximum retry attempts (defaults to config)
  /** Enable progressive scroll discovery for virtualized containers */
  lazyRender?: boolean;
  /** CSS selector for scroll container when lazyRender is enabled */
  scrollContainer?: string;
}

type CheckMode = 'pre' | 'post';

interface CheckContext {
  guideId?: string;
  /** Set only by an explicit user action, never from guide content or passive checks. */
  allowCodaExecution?: boolean;
  targetAction?: string;
  refTarget?: string;
  /** Enable progressive scroll discovery for virtualized containers */
  lazyRender?: boolean;
  /** CSS selector for scroll container when lazyRender is enabled */
  scrollContainer?: string;
}

interface CheckHandler {
  /** Stable tag for tracing + parity tests; not used by dispatch (mirrors FixHandler.fixType). */
  id: string;
  match: (check: string) => boolean;
  run: (check: string, ctx: CheckContext) => Promise<CheckResultError>;
}

// Order matters: dispatch takes the first handler whose `match` returns true,
// mirroring the original if/else chain (first-match-wins).
const CHECK_HANDLERS: readonly CheckHandler[] = [
  {
    id: 'exists-reftarget',
    match: (c) => c === 'exists-reftarget',
    run: (_c, ctx) =>
      reftargetExistsCheck(ctx.refTarget ?? '', ctx.targetAction ?? 'button', {
        lazyRender: ctx.lazyRender,
        scrollContainer: ctx.scrollContainer,
      }),
  },
  {
    id: 'exists:',
    match: (c) => c.startsWith('exists:'),
    // No fix is offered: the fix handlers act on the step's own reftarget, not on this selector.
    run: async (c) => {
      const { pass, error, verdict } = await reftargetExistsCheck(c.slice('exists:'.length).trim(), 'highlight');
      return { requirement: c, pass, error, verdict };
    },
  },
  { id: 'navmenu-open', match: (c) => c === 'navmenu-open', run: () => navmenuOpenCheck() },
  { id: 'has-datasources', match: (c) => c === 'has-datasources', run: (c) => hasDatasourcesCheck(c) },
  { id: 'is-admin', match: (c) => c === 'is-admin', run: (c) => isAdminCheck(c) },
  { id: 'is-logged-in', match: (c) => c === 'is-logged-in', run: (c) => isLoggedInCheck(c) },
  { id: 'is-editor', match: (c) => c === 'is-editor', run: (c) => isEditorCheck(c) },
  { id: 'has-permission:', match: (c) => c.startsWith('has-permission:'), run: (c) => hasPermissionCheck(c) },
  { id: 'has-role:', match: (c) => c.startsWith('has-role:'), run: (c) => hasRoleCheck(c) },
  { id: 'has-datasource:', match: (c) => c.startsWith('has-datasource:'), run: (c) => hasDataSourceCheck(c) },
  {
    id: 'datasource-configured:',
    match: (c) => c.startsWith('datasource-configured:'),
    run: (c) => datasourceConfiguredCheck(c),
  },
  { id: 'has-plugin:', match: (c) => c.startsWith('has-plugin:'), run: (c) => hasPluginCheck(c) },
  { id: 'plugin-enabled:', match: (c) => c.startsWith('plugin-enabled:'), run: (c) => pluginEnabledCheck(c) },
  {
    id: 'has-dashboard-named:',
    match: (c) => c.startsWith('has-dashboard-named:'),
    run: (c) => hasDashboardNamedCheck(c),
  },
  { id: 'dashboard-exists', match: (c) => c === 'dashboard-exists', run: (c) => dashboardExistsCheck(c) },
  { id: 'workflow-ready:', match: (c) => c.startsWith('workflow-ready:'), run: (c) => workflowReadyCheck(c) },
  { id: 'on-page:', match: (c) => c.startsWith('on-page:'), run: (c) => onPageCheck(c) },
  { id: 'has-feature:', match: (c) => c.startsWith('has-feature:'), run: (c) => hasFeatureCheck(c) },
  { id: 'in-environment:', match: (c) => c.startsWith('in-environment:'), run: (c) => inEnvironmentCheck(c) },
  { id: 'min-version:', match: (c) => c.startsWith('min-version:'), run: (c) => minVersionCheck(c) },
  { id: 'section-completed:', match: (c) => c.startsWith('section-completed:'), run: (c) => sectionCompletedCheck(c) },
  { id: 'form-valid', match: (c) => c === 'form-valid', run: (c) => formValidCheck(c) },
  { id: 'is-terminal-active', match: (c) => c === 'is-terminal-active', run: (c) => terminalActiveCheck(c) },
  {
    id: 'coda-exit-zero:',
    match: (c) => c.startsWith('coda-exit-zero:'),
    run: (c, ctx) => codaExitZeroCheck(c, ctx.allowCodaExecution),
  },
  { id: 'var-', match: (c) => c.startsWith('var-'), run: (c, ctx) => guideVariableCheck(c, ctx.guideId) },
  { id: 'renderer:', match: (c) => c.startsWith('renderer:'), run: (c) => rendererCheck(c) },
];

export { CHECK_HANDLERS };

// Only a settled verdict can be inverted: an unknown or unanswerable check stays what it was.
function negateCheck(result: CheckResultError, token: string): CheckResultError {
  const verdict = checkVerdict(result);
  if (verdict !== 'satisfied' && verdict !== 'unsatisfied') {
    return { ...result, requirement: token };
  }
  const pass = verdict === 'unsatisfied';
  return {
    requirement: token,
    pass,
    verdict: pass ? 'satisfied' : 'unsatisfied',
    error: pass ? undefined : `Condition '${token}' is not met`,
    context: result.context,
  };
}

async function routeConditionExpression(check: string, ctx: CheckContext, mode: CheckMode): Promise<CheckResultError> {
  if (!isValidConditionExpression(check)) {
    return { requirement: check, pass: false, verdict: 'invalid', error: 'Invalid conditional expression' };
  }
  const results: CheckResultError[] = [];
  const alternatives = conditionAlternatives(check);
  for (const { negated, requirement } of alternatives) {
    if (!negated && alternatives.length === 1 && requirement.startsWith('coda-exit-zero:') && !ctx.allowCodaExecution) {
      return { requirement, pass: false, verdict: 'unsatisfied' };
    }
    if (negated && requirement.startsWith('min-version:') && !/^min-version:\d+(?:\.\d+){0,2}$/.test(requirement)) {
      return { requirement, pass: false, verdict: 'invalid' };
    }
    if (requirement === 'exists-reftarget' && !ctx.refTarget?.trim()) {
      // Legacy guides fall back to whenFalse. A missing target cannot prove a negated match.
      results.push({
        requirement,
        pass: false,
        verdict: negated ? 'invalid' : 'unsatisfied',
        error: 'Missing conditional target',
      });
      continue;
    }
    const result = await routeRequirementCheck(requirement, ctx, mode);
    const evaluated = negated ? negateCheck(result, `!${requirement}`) : result;
    if (checkVerdict(evaluated) === 'satisfied') {
      return { ...evaluated, requirement: check };
    }
    results.push(evaluated);
  }
  if (results.length === 1) {
    return results[0]!;
  }
  return {
    requirement: check,
    pass: false,
    verdict: combineCheckVerdicts(results),
    error: results
      .map((result) => result.error)
      .filter(Boolean)
      .join('; '),
    context: null,
  };
}

async function routeRequirementCheck(check: string, ctx: CheckContext, mode: CheckMode): Promise<CheckResultError> {
  if (!isValidRequirement(check) || check.endsWith(':') || check === 'var-') {
    logger.warn(
      `Unknown requirement type: '${check}'. Check the requirement syntax and ensure it's supported. Allowing step to proceed.`
    );

    return {
      requirement: check,
      pass: mode === 'pre' && ctx.targetAction !== 'conditional',
      verdict: 'invalid',
      error: `Warning: Unknown requirement type '${check}' - ${mode === 'pre' ? 'step allowed to proceed' : 'verification refused'}`,
      context: null,
    };
  }

  if (ctx.targetAction === 'conditional' && check.startsWith('coda-exit-zero:') && !ctx.allowCodaExecution) {
    return { requirement: check, pass: false, verdict: 'unavailable' };
  }

  const handler = CHECK_HANDLERS.find((h) => h.match(check));
  if (handler) {
    try {
      const result = await handler.run(check, ctx);
      return { ...result, verdict: checkVerdict(result) };
    } catch (error) {
      return { requirement: check, pass: false, verdict: 'unavailable', error: String(error) };
    }
  }

  // Should never be reached due to the validation above, but keep as a fallback.
  logger.error(
    `Unexpected requirement type reached end of router: '${check}'. This indicates a bug in the type validation.`
  );

  return {
    requirement: check,
    pass: mode === 'pre' && ctx.targetAction !== 'conditional',
    verdict: 'invalid',
    error: `Warning: Unexpected requirement type '${check}' - ${mode === 'pre' ? 'step allowed to proceed' : 'verification refused'}`,
    context: null,
  };
}

async function runUnifiedChecks(
  checksString: ConditionInput,
  mode: CheckMode,
  ctx: CheckContext
): Promise<RequirementsCheckResult> {
  const checks = conditionTokens(checksString);

  const route = ctx.targetAction === 'conditional' ? routeConditionExpression : routeRequirementCheck;
  const results = await Promise.all(checks.map((check) => route(check, ctx, mode)));

  return {
    requirements: conditionLabel(checksString),
    pass: results.every((r) => r.pass),
    verdict: combineCheckVerdicts(results),
    error: results,
  };
}

/**
 * Shared retry logic for requirements and postconditions checking.
 */
async function executeChecksWithRetry(
  options: RequirementsCheckOptions,
  mode: CheckMode,
  checkType: 'requirements' | 'postconditions'
): Promise<RequirementsCheckResult> {
  const {
    requirements,
    guideId,
    allowCodaExecution = false,
    targetAction = 'button',
    refTarget = '',
    retryCount = 0,
    maxRetries = INTERACTIVE_CONFIG.delays.requirements.maxRetries,
    lazyRender,
    scrollContainer,
  } = options;

  if (!requirements) {
    return {
      requirements: conditionLabel(requirements),
      pass: true,
      verdict: 'satisfied',
      error: [],
    };
  }

  const timeoutKey = `${checkType}-retry-${JSON.stringify(requirements)}-${retryCount}`;
  const errorTimeoutKey = `${checkType}-retry-error-${JSON.stringify(requirements)}-${retryCount}`;

  try {
    const result = await runUnifiedChecks(requirements, mode, {
      guideId,
      allowCodaExecution,
      targetAction,
      refTarget,
      lazyRender,
      scrollContainer,
    });

    if (result.pass || (targetAction === 'conditional' && result.verdict === 'invalid')) {
      return result;
    }

    // If the check fails and we haven't exhausted retries, retry after delay
    if (retryCount < maxRetries) {
      const timeoutManager = TimeoutManager.getInstance();

      return new Promise((resolve) => {
        timeoutManager.setTimeout(
          timeoutKey,
          async () => {
            const retryResult = await executeChecksWithRetry(
              { ...options, retryCount: retryCount + 1 },
              mode,
              checkType
            );
            resolve(retryResult);
          },
          INTERACTIVE_CONFIG.delays.requirements.retryDelay
        );
      });
    }

    // If we've exhausted retries, return the last failed result
    return result;
  } catch (error) {
    // On error, retry if we haven't exhausted attempts
    if (retryCount < maxRetries) {
      const timeoutManager = TimeoutManager.getInstance();

      return new Promise((resolve) => {
        timeoutManager.setTimeout(
          errorTimeoutKey,
          async () => {
            const retryResult = await executeChecksWithRetry(
              { ...options, retryCount: retryCount + 1 },
              mode,
              checkType
            );
            resolve(retryResult);
          },
          INTERACTIVE_CONFIG.delays.requirements.retryDelay
        );
      });
    }

    // If we've exhausted retries, return error result
    const checkTypeName = checkType.charAt(0).toUpperCase() + checkType.slice(1);
    return {
      requirements: conditionLabel(requirements),
      pass: false,
      verdict: 'unavailable',
      error: [
        {
          requirement: conditionLabel(requirements),
          pass: false,
          error: `${checkTypeName} check failed after ${maxRetries + 1} attempts: ${error}`,
          context: { error: String(error), retryCount, maxRetries },
        },
      ],
    };
  }
}

/**
 * Pre-action requirements checker. Validates requirements before an action can run.
 */
export async function checkRequirements(options: RequirementsCheckOptions): Promise<RequirementsCheckResult> {
  return executeChecksWithRetry(options, 'pre', 'requirements');
}

/**
 * Post-action verification checker. Same underlying checks as `checkRequirements`,
 * intended for verifying outcomes AFTER an action.
 */
export async function checkPostconditions(options: RequirementsCheckOptions): Promise<RequirementsCheckResult> {
  return executeChecksWithRetry(options, 'post', 'postconditions');
}

/**
 * Validates interactive element props and logs errors for impossible configurations.
 *
 * Specifically catches steps with `exists-reftarget` requirement but no refTarget,
 * which would make the step impossible to pass. Used at author-time to surface
 * mistakes in the block editor.
 */
export function validateInteractiveRequirements(
  props: {
    requirements?: ConditionInput;
    refTarget?: string;
    stepId?: string;
    originalHTML?: string;
  },
  elementType: string
): boolean {
  const { requirements, refTarget, stepId, originalHTML } = props;

  // If no requirements, nothing to validate
  if (!requirements) {
    return true;
  }

  // Check if requirements include 'exists-reftarget'
  const requirementList = conditionTokens(requirements);
  const hasExistsReftarget = requirementList.includes('exists-reftarget');

  // If 'exists-reftarget' is present but no refTarget, this is an impossible configuration
  if (hasExistsReftarget && !refTarget) {
    const errorMessage = [
      `[${elementType}] Invalid requirement configuration:`,
      `  - Element has 'exists-reftarget' requirement but no refTarget`,
      `  - Step ID: ${stepId || 'unknown'}`,
      `  - This step can never pass because there is no target element to check`,
      `  - Fix: Either add a data-reftarget attribute or remove 'exists-reftarget' from requirements`,
    ];

    if (originalHTML) {
      errorMessage.push(
        `  - Original HTML: ${originalHTML.substring(0, 200)}${originalHTML.length > 200 ? '...' : ''}`
      );
    }

    logger.error(errorMessage.join('\n'));

    return false;
  }

  return true;
}
