/**
 * Unified hook for checking both tutorial-specific requirements and objectives
 * Combines and replaces useStepRequirements and useStepObjectives
 *
 * Priority Logic (per interactiveRequirements.mdc):
 * 1. Check objectives first (they always win)
 * 2. If not eligible (sequential dependency), block regardless of requirements/objectives
 * 3. Check requirements only if objectives not met
 * 4. Smart performance: skip requirements if objectives are satisfied
 */

import { decideStepCheck } from './step-decision';
import { checkVerdict, combineCheckVerdicts } from '../lib/check-verdict';
import { conditionTokens, conditionLabel, hasConditionPrefix, hasConditionToken } from '../lib/condition-input';
import { useReducer, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { subscribeProgressEvent, type ProgressOrigin } from '../global-state/progress-events';
import { useScopedCompletionStore } from '../global-state/use-scoped-completion-store';
import { STANDALONE_SECTION_ID } from '../global-state/completion-store';
// getRequirementExplanation is used in check-phases.ts
import {
  createObjectivesCompletedState,
  createBlockedState,
  createRequirementsState,
  createEnabledState,
  createErrorState,
} from './check-phases';
import { SequentialRequirementsManager } from './requirements-checker.hook';
import { useRequirementsManager } from './requirements-context';
import { dispatchFix } from './fix-registry';
import { stepReducer, createInitialState, toLegacyState, type StepAction } from './step-state';
// eslint-disable-next-line no-restricted-imports -- [ratchet] ALLOWED_LATERAL_VIOLATIONS: requirements-manager -> interactive-engine
import { useInteractiveElements, useSequentialStepState } from '../interactive-engine';
import { INTERACTIVE_CONFIG, isFirstStep } from '../constants/interactive-config';
import { TERMINAL_STATUS_CHANGED_EVENT } from '../lib/event-names';
import { FixedRequirementType, ParameterizedRequirementPrefix, type ConditionInput } from '../types/requirements.types';
import { logger } from '../lib/logging';
import { useTimeoutManager } from '../utils/timeout-manager';
import { useIsAlignmentPaused } from '../global-state/alignment-pending-context';
import { type RequirementsCheckResult } from './requirements-checker.utils';
import { useGuideRequirements } from './guide-requirements-context';
import { splitGuideScopedRequirements, stripTabLocalRequirements } from './controller-requirements';
import { useInteractiveMode } from '../global-state/interactive-mode-context';
import { useControllerChannel } from '../global-state/controller-channel';
import type { UseStepCheckerProps, UseStepCheckerReturn } from '../types/hooks.types';

// Re-export for convenience
export type { UseStepCheckerProps, UseStepCheckerReturn };

// The legacy state shape returned by check-phases.ts factory functions.
// Used here as the input to `actionFromBaseStepState` (the FSM adapter).
type LegacyStateShape = ReturnType<typeof createObjectivesCompletedState>;

/**
 * Translate a legacy `BaseStepState` (from a check-phases factory) into the
 * matching `StepAction`. This is a transitional adapter: phase factories still
 * compute the user-facing state, the reducer owns transitions. A follow-up
 * refactor will collapse the two by having phase functions return actions
 * directly.
 */
function actionFromBaseStepState(s: LegacyStateShape): StepAction {
  if (s.isCompleted) {
    return { type: 'SET_COMPLETED', reason: s.completionReason, explanation: s.explanation };
  }
  // Structural marker set only by `createBlockedState` (see check-phases.ts).
  // Replaces a fragile `error === 'Sequential dependency not met'` check that
  // would silently misclassify the state as SET_ERROR if the message changed.
  if (s.isSequentialBlock) {
    return { type: 'SET_BLOCKED', error: s.error ?? 'Sequential dependency not met', explanation: s.explanation };
  }
  if (s.isEnabled) {
    return {
      type: 'SET_ENABLED',
      canFix: s.canFixRequirement,
      fixType: s.fixType,
      targetHref: s.targetHref,
      scrollContainer: s.scrollContainer,
    };
  }
  // Failed requirements or check-time errors land here (status -> 'blocked' with metadata).
  return {
    type: 'SET_ERROR',
    error: s.error ?? 'Unknown error',
    explanation: s.explanation,
    canFix: s.canFixRequirement,
    fixType: s.fixType,
    targetHref: s.targetHref,
    scrollContainer: s.scrollContainer,
  };
}

/** Conjunction of partial verdicts, reported against the original requirements string. */
function mergeRequirementResults(
  requirements: ConditionInput,
  parts: Array<RequirementsCheckResult | undefined>
): RequirementsCheckResult {
  const present = parts.filter((part): part is RequirementsCheckResult => part !== undefined);
  return {
    requirements: conditionLabel(requirements),
    pass: present.every((part) => part.pass),
    verdict: combineCheckVerdicts(present),
    error: present.flatMap((part) => part.error ?? []),
  };
}

/**
 * Unified step checker that handles both requirements and objectives
 * Integrates with SequentialRequirementsManager for state propagation
 */
export function useStepChecker(props: UseStepCheckerProps): UseStepCheckerReturn {
  const { markStepCompleted, resetStep: resetStepInStore } = useScopedCompletionStore();
  const {
    requirements: rawRequirements,
    objectives,
    hints,
    stepId,
    targetAction,
    refTarget,
    isEligibleForChecking: rawIsEligibleForChecking = true,
    skippable = false,
    stepIndex,
    lazyRender,
    scrollContainer,
    disabled = false,
    sectionId,
    onStepComplete,
    onComplete,
  } = props;

  const mode = useInteractiveMode();
  const controllerChannel = useControllerChannel();
  const { checkRequirements } = useGuideRequirements();
  // Keep the full requirements string in controller mode; tab-local ones are
  // evaluated on the live tab via the round-trip in `attemptCheck`.
  const requirements = rawRequirements;

  /**
   * Resolve the store-write target for this checker.
   *
   * - `null` ⇒ skip writes (used by the section's own objectives
   *   checker; `stepId` is the sectionId, not a real step).
   * - `undefined` ⇒ standalone step.
   * - `string` ⇒ section-managed step.
   *
   * Returns `undefined` when no write should happen, otherwise the
   * `sectionId` argument to pass to `markStepCompleted`.
   */
  const storeSectionTarget: string | null | undefined = sectionId;
  const writeStoreCompletion = useCallback(
    (reason: 'manual' | 'skipped' | 'objectives', origin?: ProgressOrigin): void => {
      if (storeSectionTarget === null) {
        return;
      }
      markStepCompleted(stepId, storeSectionTarget ?? STANDALONE_SECTION_ID, reason, undefined, origin);
    },
    [markStepCompleted, stepId, storeSectionTarget]
  );

  // Mirror of `writeStoreCompletion` for the reset axis. Closes the
  // pre-pushback divergence where `useStepChecker.resetStep` dispatched
  // the FSM RESET + updateManager but never wrote to the canonical
  // store — leaving the store with a stale "completed" entry that
  // resurfaced on the next reload. Idempotent at the store level
  // (empty bySteps short-circuits), so safe alongside caller-site
  // `resetStep(stepId, sectionId)` invocations.
  const writeStoreReset = useCallback((): void => {
    if (storeSectionTarget === null) {
      return;
    }
    resetStepInStore(stepId, storeSectionTarget ?? STANDALONE_SECTION_ID);
  }, [resetStepInStore, stepId, storeSectionTarget]);

  // Pause requirement checks while an implied-0th-step alignment prompt is
  // pending — keeps step 1 from racing the user's redirect decision and
  // showing a redundant "Fix this" alongside the prompt.
  const isAlignmentPaused = useIsAlignmentPaused();
  const isEligibleForChecking = rawIsEligibleForChecking && !isAlignmentPaused;

  const [fsmState, dispatch] = useReducer(stepReducer, undefined, () => createInitialState({ canSkip: skippable }));
  // Memoize the legacy projection so its identity only changes on real FSM
  // transitions. `toLegacyState` returns a fresh object literal every call, so
  // without this memo every parent re-render would produce a new `state` and
  // recreate downstream `useCallback`s (e.g. `markCompleted` depends on
  // `[state, updateManager]`), propagating new function references to children.
  const state = useMemo(() => toLegacyState(fsmState), [fsmState]);

  // REACT: Track mounted state to prevent state updates after unmount (R4)
  const isMountedRef = useRef(true);
  // Mirrors the passive coordinator's baseline: objectives met on their first
  // answered check save as 'load', on the assumption the reader already had them.
  // A reset swaps in a new baseline, so a check started before it cannot mark it.
  const objectivesBaselineRef = useRef({ seenUnmet: false });
  const [objectivesOrigin, setObjectivesOrigin] = useState<ProgressOrigin>('change');
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Safe dispatch wrapper that checks if component is still mounted
  const safeDispatch = useCallback((action: StepAction) => {
    if (isMountedRef.current) {
      dispatch(action);
    }
  }, []);

  // Track previous isEnabled state to detect actual transitions
  const prevIsEnabledRef = useRef(state.isEnabled);

  // Track when step became enabled to prevent immediate rechecks
  const enabledTimestampRef = useRef<number>(0);

  // CRITICAL: Track the LATEST eligibility value via ref to avoid stale closures in async checkStep
  // The async checkStep function can be mid-execution when eligibility changes, causing it to
  // use a stale captured value. This ref always has the current value.
  const isEligibleRef = useRef(isEligibleForChecking);
  const isCheckingRef = useRef(state.isChecking);
  // eslint-disable-next-line react-hooks/refs -- latest-value ref: checkStep omits state from its deps, so a rebuild mid-check must not keep isChecking true after a reset
  isCheckingRef.current = state.isChecking;
  /** A terminal status change seen while a check was running, still to be acted on. */
  const pendingTerminalRecheckRef = useRef(false);
  // eslint-disable-next-line react-hooks/refs -- intentional latest-value ref read by async checkStep to avoid stale closures
  isEligibleRef.current = isEligibleForChecking;

  // Same stale-closure rationale as `isEligibleRef`. Tracked separately so the
  // alignment pause can short-circuit Phase 1 (objectives) explicitly — the
  // eligibility gate alone only blocks Phase 2/3, which lets a coincidentally
  // satisfied objective auto-complete the step out from under the prompt.
  const isAlignmentPausedRef = useRef(isAlignmentPaused);
  // eslint-disable-next-line react-hooks/refs -- intentional latest-value ref; same stale-closure rationale as isEligibleRef
  isAlignmentPausedRef.current = isAlignmentPaused;

  const timeoutManager = useTimeoutManager();

  // Subscribe to manager state changes via useSyncExternalStore
  // This ensures React renders are synchronized with manager state updates
  // Note: We keep this subscription active but don't use the value directly in effects
  // to prevent infinite loops. The registered step checker callback handles rechecks instead.
  useSequentialStepState(stepId);

  // Unified condition checker: handles both requirements and objectives.
  // Objectives pass `maxRetriesOverride: 0` and a short `timeoutMs`; requirements
  // get the default retry behaviour and (optional) lazyRender gating.
  const checkRequirementsWithStateUpdates = useCallback(
    async (
      options: {
        requirements: ConditionInput;
        targetAction?: string;
        refTarget?: string;
        stepId?: string;
        /** Force a specific retry count (0 disables retries entirely). */
        maxRetriesOverride?: number;
        /** Wrap the entire call in Promise.race with this timeout. Reject propagates to caller. */
        timeoutMs?: number;
        /** In controller mode, evaluate against the live tab instead of this tab's DOM. */
        remote?: boolean;
      },
      onStateUpdate: (retryCount: number, maxRetries: number, isRetrying: boolean) => void
    ) => {
      const {
        requirements,
        targetAction = 'button',
        refTarget = '',
        stepId: optionsStepId,
        maxRetriesOverride,
        timeoutMs,
        remote,
      } = options;
      // The live tab runs its own retry loop, so a remote check must not retry
      // here — each attempt would post a fresh round-trip and stall the warning.
      const isRemote = remote === true && mode === 'controller' && controllerChannel != null;
      // When lazyRender is enabled, don't do automatic retries - let the button handle lazy scroll.
      // The explicit override (passed by the objectives path) takes precedence.
      const maxRetries = isRemote
        ? 0
        : (maxRetriesOverride ?? (lazyRender ? 0 : INTERACTIVE_CONFIG.delays.requirements.maxRetries));

      // Typed (not `any`) so the live-tab RemoteRequirementResult and the local
      // RequirementsCheckResult must stay structurally interchangeable — a future
      // drift between the wire mirror and the real type becomes a compile error
      // here rather than a silent runtime mismatch (NEW-1070-1).
      const attemptCheck = async (retryCount: number): Promise<RequirementsCheckResult> => {
        // REACT: Check mounted before state updates to prevent updates after unmount (R4)
        if (!isMountedRef.current) {
          return { requirements: conditionLabel(requirements), pass: false, error: [] };
        }

        // Update state with current retry info
        onStateUpdate(retryCount, maxRetries, retryCount > 0);

        const checkHere = (localRequirements: ConditionInput) =>
          checkRequirements({
            requirements: localRequirements,
            targetAction,
            refTarget,
            stepId: optionsStepId,
            retryCount: 0, // Disable internal retry since we're handling it here
            maxRetries: 0,
            lazyRender,
            scrollContainer,
          });

        try {
          // In controller mode the live tab is the source of truth for DOM/URL
          // requirements; round-trip the check there. Guide-scoped answers stay
          // on this side — where the renderer's identity is known — and their
          // verdict is ANDed with the live tab's (#1574). When no live tab
          // answers within the timeout we deliberately fail OPEN, not closed:
          // strip the tab-local DOM/URL tokens and evaluate the rest locally
          // (§6.5). A fail-closed block would strand the two-monitor driver
          // whenever the live tab briefly disconnects; session/permission/role
          // requirements are NOT stripped, so genuine authorization failures
          // still gate.
          let result: RequirementsCheckResult;
          if (isRemote) {
            const { guideScoped, remaining } = splitGuideScopedRequirements(requirements);
            const checkOnLiveTab = async (): Promise<RequirementsCheckResult> => {
              const remote = await controllerChannel?.requestRequirementCheck(optionsStepId ?? stepId, remaining, {
                targetAction,
                refTarget,
              });
              return remote ?? checkHere(stripTabLocalRequirements(remaining) ?? '');
            };

            const [guideScopedResult, remainingResult] = await Promise.all([
              conditionTokens(guideScoped).length ? checkHere(guideScoped) : undefined,
              conditionTokens(remaining).length ? checkOnLiveTab() : undefined,
            ]);
            result = mergeRequirementResults(requirements, [guideScopedResult, remainingResult]);
          } else {
            result = await checkHere(requirements);
          }

          // REACT: Check mounted before continuing recursive calls (R4)
          if (!isMountedRef.current) {
            return result;
          }

          // If successful, return result
          if (result.pass) {
            return result;
          }

          // If failed and we have retries left, wait and retry
          if (retryCount < maxRetries) {
            await new Promise((resolve) => setTimeout(resolve, INTERACTIVE_CONFIG.delays.requirements.retryDelay));
            // Check mounted again after delay
            if (!isMountedRef.current) {
              return result;
            }
            return attemptCheck(retryCount + 1);
          }

          // No more retries, return failure
          return result;
        } catch (error) {
          // REACT: Check mounted before retry (R4)
          if (!isMountedRef.current) {
            return { requirements: conditionLabel(requirements), pass: false, error: [] };
          }

          // On error, retry if we have attempts left
          if (retryCount < maxRetries) {
            await new Promise((resolve) => setTimeout(resolve, INTERACTIVE_CONFIG.delays.requirements.retryDelay));
            // Check mounted again after delay
            if (!isMountedRef.current) {
              return { requirements: conditionLabel(requirements), pass: false, error: [] };
            }
            return attemptCheck(retryCount + 1);
          }

          // No more retries, return error
          return {
            requirements: conditionLabel(requirements),
            pass: false,
            verdict: 'unavailable',
            error: [
              {
                requirement: conditionLabel(requirements) || 'unknown',
                pass: false,
                error: `Requirements check failed after ${maxRetries + 1} attempts: ${error}`,
              },
            ],
          };
        }
      };

      const work = attemptCheck(0);
      if (timeoutMs === undefined) {
        return work;
      }
      // Capture the timer ID so we can clear it once `work` settles. Without
      // this the rejection handler keeps firing after unmount or success,
      // constructing an Error and rejecting an already-settled promise.
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`Conditions check timed out after ${timeoutMs}ms`)), timeoutMs);
      });
      return Promise.race([work, timeoutPromise]).finally(() => {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      });
    },
    [checkRequirements, lazyRender, scrollContainer, mode, controllerChannel, stepId]
  );

  // `checkStep` intentionally omits this callback from its deps (see the
  // eslint-disable on its dep array). The callback now closes over the
  // renderer-scoped checker, so a stale closure would evaluate `var-*` against
  // the guide that was mounted at the time — read the latest through a ref.
  const checkRequirementsWithStateUpdatesRef = useRef(checkRequirementsWithStateUpdates);
  // eslint-disable-next-line react-hooks/refs -- latest-callback ref read by checkStep so guide identity can never stale out
  checkRequirementsWithStateUpdatesRef.current = checkRequirementsWithStateUpdates;

  // Manager integration for state propagation
  // Use context-based hook with fallback to singleton for backward compatibility
  const { manager } = useRequirementsManager();
  const managerRef = useRef<SequentialRequirementsManager>(manager);

  // Ensure manager has the latest stepIndex
  useEffect(() => {
    if (stepIndex !== undefined && managerRef.current) {
      managerRef.current.updateStep(stepId, { stepIndex });
    }
  }, [stepId, stepIndex]);

  /**
   * Update manager with unified state for cross-step propagation
   */
  const updateManager = useCallback(
    (newState: LegacyStateShape | typeof state) => {
      if (managerRef.current) {
        managerRef.current.updateStep(stepId, {
          isEnabled: newState.isEnabled,
          isCompleted: newState.isCompleted,
          isChecking: newState.isChecking,
          error: newState.error,
          explanation: newState.explanation,
          // Add completion reason for future extensibility
          ...(newState.completionReason !== 'none' && { completionReason: newState.completionReason }),
          stepIndex,
        });
      }
    },
    [stepId, stepIndex]
  );

  // Get the interactive elements hook for proper requirements checking
  const { fixNavigationRequirements } = useInteractiveElements();

  // Import NavigationManager for parent expansion functionality
  const navigationManagerRef = useRef<any>(null);
  useEffect(() => {
    if (!navigationManagerRef.current) {
      // Lazy import to avoid circular dependencies
      import('../interactive-engine').then(({ NavigationManager }) => {
        navigationManagerRef.current = new NavigationManager();
      });
    }
  }, []);

  /**
   * Check step conditions with priority logic:
   * 1. Objectives (auto-complete if met)
   * 2. Sequential eligibility (block if previous steps incomplete)
   * 3. Requirements (validate if eligible)
   */
  const checkStep = useCallback(async () => {
    if (state.isChecking && isCheckingRef.current) {
      return;
    }

    if (!isMountedRef.current) {
      return;
    }

    // Prevent checking too soon after becoming enabled (let DOM settle)
    const timeSinceEnabled = Date.now() - enabledTimestampRef.current;
    if (state.isEnabled && timeSinceEnabled < 200) {
      return;
    }

    safeDispatch({ type: 'START_CHECK' });
    const objectivesBaseline = objectivesBaselineRef.current;

    try {
      const decisionInput = {
        alignmentPaused: isAlignmentPausedRef.current,
        hasObjectives: conditionTokens(objectives).length > 0,
        hasRequirements: conditionTokens(requirements).length > 0,
      };
      let decision = decideStepCheck({ ...decisionInput, eligible: isEligibleRef.current });
      if (decision === 'blocked') {
        const blockedState = createBlockedState(stepId);
        safeDispatch(actionFromBaseStepState(blockedState));
        updateManager(blockedState);
        return;
      }

      if (decision === 'check-objectives') {
        let objectivesPassed = false;
        try {
          const objectivesResult = await checkRequirementsWithStateUpdatesRef.current(
            {
              requirements: objectives ?? [],
              targetAction: targetAction || 'button',
              refTarget: refTarget || stepId,
              stepId,
              maxRetriesOverride: 0,
              timeoutMs: 3000,
            },
            () => {
              /* no-op: objectives don't surface retry state to the UI */
            }
          );
          // Only an explicit `satisfied` verdict is completion evidence. `pass`
          // alone fails open for invalid tokens in `pre` mode, which is correct
          // for prerequisites but must never auto-complete a step.
          const verdict = checkVerdict(objectivesResult);
          objectivesPassed = verdict === 'satisfied';
          objectivesBaseline.seenUnmet ||= verdict === 'unsatisfied';
        } catch (objectivesError) {
          // Unavailable objectives must not prevent prerequisite checking.
          logger.warn('Objectives check failed; falling through to requirements', { error: objectivesError });
        }

        decision = decideStepCheck({ ...decisionInput, eligible: isEligibleRef.current, objectivesPassed });
      }

      if (decision === 'completed') {
        if (objectivesBaseline !== objectivesBaselineRef.current) {
          return;
        }
        const finalState = createObjectivesCompletedState(skippable);
        if (isMountedRef.current) {
          setObjectivesOrigin(objectivesBaseline.seenUnmet ? 'change' : 'load');
          dispatch(actionFromBaseStepState(finalState));
          prevIsEnabledRef.current = true;
          enabledTimestampRef.current = Date.now();
          updateManager(finalState);
        }
        return;
      }
      if (decision === 'blocked') {
        const blockedState = createBlockedState(stepId);
        safeDispatch(actionFromBaseStepState(blockedState));
        updateManager(blockedState);
        return;
      }
      if (decision === 'check-requirements') {
        const requirementsResult = await checkRequirementsWithStateUpdatesRef.current(
          {
            requirements: requirements ?? [],
            targetAction: targetAction || 'button',
            refTarget: refTarget || stepId,
            stepId,
            remote: true,
          },
          (retryCount, _maxRetries, isRetrying) => {
            safeDispatch({ type: 'UPDATE_RETRY', retryCount, isRetrying });
          }
        );

        const requirementsState = createRequirementsState(
          requirementsResult,
          conditionLabel(requirements),
          hints,
          skippable
        );

        if (!isMountedRef.current) {
          return;
        }

        const action = actionFromBaseStepState(requirementsState);
        const isTransitioningToEnabled = !prevIsEnabledRef.current && requirementsResult.pass;
        if (isTransitioningToEnabled) {
          dispatch(action);
          prevIsEnabledRef.current = true;
          enabledTimestampRef.current = Date.now();
          updateManager(requirementsState);
        } else {
          safeDispatch(action);
          prevIsEnabledRef.current = requirementsResult.pass;
          if (requirementsResult.pass) {
            enabledTimestampRef.current = Date.now();
          }
          updateManager(requirementsState);
        }
        return;
      }

      const enabledState = createEnabledState(skippable);

      if (!isMountedRef.current) {
        return;
      }

      const enabledAction = actionFromBaseStepState(enabledState);
      const wasDisabled = !prevIsEnabledRef.current;
      if (wasDisabled) {
        dispatch(enabledAction);
        prevIsEnabledRef.current = true;
        enabledTimestampRef.current = Date.now();
      } else {
        safeDispatch(enabledAction);
      }
      updateManager(enabledState);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to check step conditions';
      const errorState = createErrorState(errorMessage, conditionLabel(requirements || objectives), hints, skippable);
      safeDispatch(actionFromBaseStepState(errorState));
      updateManager(errorState);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refTarget/targetAction rebuild checkStep when an AI patch swaps the selector; remaining deps intentionally omitted to avoid loops
  }, [
    objectives,
    requirements,
    hints,
    stepId,
    isEligibleForChecking,
    skippable,
    updateManager,
    safeDispatch,
    refTarget,
    targetAction,
  ]);

  // Re-check requirements at click time (cross-tab state can be stale), fold the
  // result into the FSM so a regressed prerequisite re-surfaces, and return
  // whether the action may proceed.
  const revalidate = useCallback(async (): Promise<boolean> => {
    if (conditionTokens(requirements).length === 0) {
      return true;
    }
    const result = await checkRequirementsWithStateUpdates(
      {
        requirements: requirements ?? [],
        targetAction: targetAction || 'button',
        refTarget: refTarget || stepId,
        stepId,
        remote: true,
      },
      (retryCount, _maxRetries, isRetrying) => {
        safeDispatch({ type: 'UPDATE_RETRY', retryCount, isRetrying });
      }
    );
    if (!isMountedRef.current) {
      return result.pass;
    }
    const requirementsState = createRequirementsState(result, conditionLabel(requirements), hints, skippable);
    safeDispatch(actionFromBaseStepState(requirementsState));
    updateManager(requirementsState);
    prevIsEnabledRef.current = result.pass;
    if (result.pass) {
      enabledTimestampRef.current = Date.now();
    }
    return result.pass;
  }, [
    requirements,
    targetAction,
    refTarget,
    stepId,
    hints,
    skippable,
    checkRequirementsWithStateUpdates,
    safeDispatch,
    updateManager,
  ]);

  /**
   * Attempt to automatically fix failed requirements via the fix-handler registry.
   * Wraps `dispatchFix` with mount-safety, the post-fix recheck, and error reporting.
   */
  const fixRequirement = useCallback(async () => {
    if (!state.canFixRequirement) {
      return;
    }

    // REACT: Check mounted before starting async operation (R4)
    if (!isMountedRef.current) {
      return;
    }

    // `lazy-scroll` is a hint to the consumer (the action button in
    // `interactive-step.tsx` runs the discovery scroll via `tryLazyScrollAndExecute`),
    // not a fix the registry can dispatch. Short-circuit so we don't call
    // `dispatchFix` (which would return `{ ok: false }` for an unmatched handler
    // and clobber the state into `SET_ERROR`). Leaving state untouched keeps
    // `canFixRequirement` and `fixType` intact so the action button remains
    // available — matching the pre-FSM behaviour.
    if (state.fixType === 'lazy-scroll') {
      return;
    }

    try {
      safeDispatch({ type: 'START_CHECK' });

      // A controller's fix must run on the live tab's DOM, not this tab's.
      const result =
        mode === 'controller' && controllerChannel != null
          ? await controllerChannel.requestFix(stepId, {
              requirements: requirements ?? '',
              fixType: state.fixType,
              targetHref: state.targetHref,
              scrollContainer: state.scrollContainer,
            })
          : await dispatchFix({
              fixType: state.fixType,
              targetHref: state.targetHref,
              scrollContainer: state.scrollContainer,
              requirements,
              stepId,
              navigationManager: navigationManagerRef.current,
              fixNavigationRequirements,
            });

      if (!result.ok) {
        logger.warn('Fix failed', { error: result.error });
        if (isMountedRef.current) {
          // Preserve the existing fix metadata so the user can retry.
          // The reducer's `SET_ERROR` defaults `canFix` to `false` and clears
          // the rest, so we must pass them explicitly — otherwise the fix
          // button vanishes after a single failed attempt. (The pre-FSM code
          // used `setState(prev => ({ ...prev, error }))`, which preserved
          // these fields via spread.)
          safeDispatch({
            type: 'SET_ERROR',
            error: result.error ?? 'Failed to fix requirements',
            canFix: state.canFixRequirement,
            fixType: state.fixType,
            targetHref: state.targetHref,
            scrollContainer: state.scrollContainer,
          });
        }
        return;
      }

      // REACT: Check mounted before continuing after async operations (R4)
      if (!isMountedRef.current) {
        return;
      }

      // After fixing, recheck the requirements
      await new Promise<void>((resolve) =>
        timeoutManager.setTimeout(
          `fix-recheck-${stepId}`,
          () => resolve(),
          INTERACTIVE_CONFIG.delays.debouncing.stateSettling
        )
      );
      await checkStep();
    } catch (error) {
      logger.error('Failed to fix requirements', { error });
      // Same preservation rationale as the `!result.ok` branch above.
      safeDispatch({
        type: 'SET_ERROR',
        error: 'Failed to fix requirements',
        canFix: state.canFixRequirement,
        fixType: state.fixType,
        targetHref: state.targetHref,
        scrollContainer: state.scrollContainer,
      });
    }
  }, [
    state.canFixRequirement,
    state.fixType,
    state.targetHref,
    state.scrollContainer,
    requirements,
    fixNavigationRequirements,
    checkStep,
    stepId,
    timeoutManager,
    safeDispatch,
    mode,
    controllerChannel,
  ]);

  /**
   * Manual completion (for user-executed steps)
   *
   * Persists to the completion store in addition to the FSM + manager so
   * the store stays authoritative across reloads. Idempotent on
   * `(stepId, reason)`; safe to call alongside the step component's own
   * `markStepCompleted` for the same step.
   */
  const markCompleted = useCallback(() => {
    dispatch({ type: 'SET_COMPLETED', reason: 'manual', explanation: 'Completed' });
    updateManager({
      ...state,
      isCompleted: true,
      isEnabled: false,
      isSkipped: false,
      completionReason: 'manual',
      explanation: 'Completed',
      isSequentialBlock: false,
    });
    writeStoreCompletion('manual');
  }, [state, updateManager, writeStoreCompletion]);

  /**
   * Mark step as skipped (for steps that can't meet requirements but are skippable)
   *
   * Closes the pre-relocate divergence where the FSM thought the step
   * was done (skipped) but the store had no entry — meaning the user's
   * skip was lost on reload.
   */
  const markSkipped = useCallback(() => {
    dispatch({ type: 'SET_COMPLETED', reason: 'skipped', explanation: 'Skipped due to requirements' });
    updateManager({
      ...state,
      isCompleted: true,
      isEnabled: false,
      isSkipped: true,
      completionReason: 'skipped',
      explanation: 'Skipped due to requirements',
      isSequentialBlock: false,
    });
    writeStoreCompletion('skipped');

    // Trigger check for dependent steps when this step is skipped
    if (managerRef.current) {
      timeoutManager.setTimeout(
        `skip-reactive-check-${stepId}`,
        () => {
          managerRef.current?.triggerReactiveCheck();
        },
        100
      );
    }
  }, [updateManager, stepId, timeoutManager, writeStoreCompletion]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Reset step to initial state (including skipped state) and recheck requirements.
   *
   * Writes through to the completion store BEFORE the FSM RESET so the
   * store and the FSM cannot disagree on the reset axis. Symmetric with
   * `markCompleted` / `markSkipped` / objectives-auto-complete on the
   * write side.
   *
   * Callers that have already updated the store (e.g. a section
   * broadcast that just ran `resetSteps(tailStepIds, sectionId)`) must
   * pass `{ skipStoreWrite: true }` so the FSM-only reset doesn't fan
   * out into a section-wide store wipe. Without that, every child
   * step's broadcast effect would re-clear ITS OWN store entry —
   * including preceding steps that the user wanted to keep complete.
   */
  const resetStep = useCallback(
    (options?: { skipStoreWrite?: boolean }) => {
      if (!options?.skipStoreWrite) {
        writeStoreReset();
      }
      objectivesBaselineRef.current = { seenUnmet: false };
      dispatch({ type: 'RESET', canSkip: skippable });
      updateManager({
        isEnabled: false,
        isCompleted: false,
        isChecking: false,
        isSkipped: false,
        completionReason: 'none',
        explanation: undefined,
        error: undefined,
        canFixRequirement: false,
        canSkip: skippable,
        fixType: undefined,
        targetHref: undefined,
        scrollContainer: undefined,
        retryCount: 0,
        maxRetries: INTERACTIVE_CONFIG.delays.requirements.maxRetries,
        isRetrying: false,
        isSequentialBlock: false,
      });

      // Recheck requirements after reset
      timeoutManager.setTimeout(
        `reset-recheck-${stepId}`,
        () => {
          checkStepRef.current();
        },
        50
      );
    },
    [skippable, updateManager, stepId, timeoutManager, writeStoreReset] // checkStep intentionally excluded (called via ref) to prevent infinite loops
  );

  /**
   * Stable reference to checkStep function for event-driven triggers
   */
  const checkStepRef = useRef(checkStep);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability -- latest-callback ref: event-driven triggers invoke the current checkStep without re-subscribing on its identity change
    checkStepRef.current = checkStep;
  });

  const persistedCompletion = props.observedCompletion;
  useEffect(() => {
    if (sectionId !== null && persistedCompletion?.completed && !state.isCompleted) {
      const reason = persistedCompletion.reason ?? 'manual';
      safeDispatch({ type: 'SET_COMPLETED', reason });
      updateManager({ ...state, isCompleted: true, isChecking: false, isEnabled: false, completionReason: reason });
    }
  }, [persistedCompletion?.completed, persistedCompletion?.reason, sectionId, state, safeDispatch, updateManager]);

  // Initial requirements check for first steps when component mounts
  useEffect(() => {
    // Use helper function to detect first step in a section or standalone step
    if (isFirstStep(stepId) && !state.isCompleted && !state.isChecking) {
      checkStepRef.current();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- Intentionally empty - only run on mount

  // Auto-complete notification when objectives are met
  // When a step's objectives are satisfied, notify the parent via callbacks.
  // This centralizes a bug fix needed across
  // interactive-step, interactive-guided, and interactive-multi-step components.
  //
  // Also writes the store directly here so standalone steps (which don't
  // pass `onStepComplete`) and section steps that take the objectives
  // shortcut both end up in the canonical store. Idempotent on
  // (stepId, 'objectives') — safe alongside the section's own
  // `markStepsCompleted(..., 'objectives')` bulk write.
  useEffect(() => {
    if (state.completionReason === 'objectives' && !disabled) {
      writeStoreCompletion('objectives', objectivesOrigin);
      onStepComplete?.(stepId);
      onComplete?.();
    }
  }, [state.completionReason, stepId, disabled, onStepComplete, onComplete, writeStoreCompletion, objectivesOrigin]);

  // Register step checker with global manager for targeted re-checking
  // This is called by context changes (EchoSrv), watchNextStep, and triggerStepCheck
  useEffect(() => {
    if (managerRef.current) {
      const unregisterChecker = managerRef.current.registerStepCheckerByID(stepId, () => {
        const currentState = managerRef.current?.getStepState(stepId);
        // Recheck if:
        // 1. Step is not completed
        // 2. Step is not currently checking (prevent concurrent checks)
        // 3. Step is either eligible OR has failed requirements (needs recheck on context change)
        const shouldRecheck = !currentState?.isCompleted && !currentState?.isChecking;

        if (shouldRecheck) {
          checkStepRef.current();
        }
      });

      return () => {
        unregisterChecker();
      };
    }
    return undefined;
  }, [stepId]);

  // Check requirements when step eligibility OR refTarget changes (both true and false).
  // refTarget is included so a runtime selector swap (the orchestrator rewriting the guide)
  // re-runs the check against the new target instead of leaving the step blocked.
  // Note: We removed managerStepState from deps to prevent infinite loops
  // The manager state changes are handled by the registered step checker callback instead
  useEffect(() => {
    if (!state.isCompleted && !state.isChecking) {
      // Always recheck when eligibility changes, whether becoming eligible or ineligible
      // This ensures steps show the correct "blocked" state when they become ineligible
      checkStepRef.current();
    }
  }, [isEligibleForChecking, refTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for section completion events (for `section-completed:` requirements).
  // `step-auto-skipped` was a listener with no dispatcher anywhere in the
  // repo — removed in C3 as confirmed dead code.
  useEffect(() => {
    const unsubscribe = subscribeProgressEvent((detail) => {
      if (
        detail.kind === 'section' &&
        detail.completed &&
        !state.isCompleted &&
        hasConditionPrefix(requirements, ParameterizedRequirementPrefix.SECTION_COMPLETED)
      ) {
        checkStep();
      }
    });
    return unsubscribe;
  }, [checkStep, state.isCompleted, requirements]);

  // Track state values in refs to avoid re-subscribing when they change during checks.
  /* eslint-disable react-hooks/refs -- intentional latest-value refs; read asynchronously by checkStep and event callbacks to avoid stale closures */
  const isCompletedRef = useRef(state.isCompleted);
  isCompletedRef.current = state.isCompleted;

  const isEnabledRef = useRef(state.isEnabled);
  isEnabledRef.current = state.isEnabled;

  // Track objectives in ref to avoid stale closure issues
  const objectivesRef = useRef(objectives);
  objectivesRef.current = objectives;
  /* eslint-enable react-hooks/refs */

  // Subscribe to context changes (EchoSrv events) AND URL changes for blocked steps
  // This ensures steps in "requirements not met" state get rechecked when user performs actions
  useEffect(() => {
    // Only subscribe when step is eligible for checking (sequential dependency met)
    // We check isBlocked inside the callbacks using refs to avoid re-subscription cycles
    if (!isEligibleForChecking) {
      return;
    }

    // If already completed, no need to subscribe
    if (state.isCompleted) {
      return;
    }

    // For lazyRender steps with lazy-scroll fixType, skip continuous rechecking
    // Let the user click the button to trigger lazy scroll instead of auto-rechecking
    if (lazyRender && state.fixType === 'lazy-scroll') {
      return;
    }

    // Subscribe to context changes from EchoSrv
    let contextUnsubscribe: (() => void) | undefined;
    let isSubscribed = true;

    // Shared recheck function that checks current state via refs
    const triggerRecheckIfBlocked = () => {
      // Use refs to get current state without causing re-subscription
      const isCompleted = isCompletedRef.current;
      const isEnabled = isEnabledRef.current;
      const isChecking = isCheckingRef.current;
      const currentObjectives = objectivesRef.current; // Get latest objectives from ref

      // Recheck if:
      // 1. Step is blocked (not enabled) - might become enabled after navigation
      // 2. Step is enabled with objectives - objectives might be satisfied after navigation
      const hasObjectives = conditionTokens(currentObjectives).length > 0;
      const shouldRecheck = !isCompleted && !isChecking && (!isEnabled || hasObjectives);

      if (shouldRecheck) {
        checkStepRef.current();
      }
    };

    import('../lib/context-event-bus').then(({ onContextChange }) => {
      if (!isSubscribed) {
        return; // Component unmounted or state changed before import resolved
      }
      contextUnsubscribe = onContextChange(() => triggerRecheckIfBlocked());
    });

    // Also subscribe to URL changes (navigation) since EchoSrv doesn't capture menu clicks
    let lastUrl = window.location.href;
    const handleUrlChange = () => {
      const currentUrl = window.location.href;
      if (currentUrl !== lastUrl) {
        lastUrl = currentUrl;
        // Small delay to let the page settle
        setTimeout(() => {
          if (isSubscribed) {
            triggerRecheckIfBlocked();
          }
        }, 500);
      }
    };

    // Listen for navigation events
    window.addEventListener('popstate', handleUrlChange);
    window.addEventListener('hashchange', handleUrlChange);

    // Also check periodically for SPA navigation that doesn't fire events
    const urlCheckInterval = setInterval(handleUrlChange, 2000);

    // A terminal connecting unblocks `is-terminal-active` and `coda-exit-zero:`,
    // and nothing above would notice: the heartbeat watchdog only polls
    // DOM-fragile requirements, and provisioning a VM takes about a minute, so
    // every terminal step has long since answered "not connected". No delay
    // here — unlike navigation there is no DOM to settle, and the module state
    // this reads is already written when the event fires.
    //
    // Only steps that actually read the terminal subscribe. Every step in the
    // guide holds one of these listeners, and a reconnect is three status
    // changes, so an ungated listener would run a full requirements check for
    // every blocked step in the guide three times over a connect that concerns
    // two of them.
    const handleTerminalStatusChange = () => {
      if (!isSubscribed) {
        return;
      }
      // `triggerRecheckIfBlocked` declines while a check is in flight, and this
      // event is a one-shot — dropping it leaves the step stale for good. A
      // reconnect flips disconnected → connecting → connected inside ~100ms
      // (`openTerminal` re-connects on a timer), so the decisive status really
      // can arrive mid-check. Remember it and recheck when the check settles.
      if (isCheckingRef.current) {
        pendingTerminalRecheckRef.current = true;
        return;
      }
      triggerRecheckIfBlocked();
    };
    const readsTerminalStatus = [requirements, objectivesRef.current].some(
      (clause) =>
        hasConditionToken(clause, FixedRequirementType.IS_TERMINAL_ACTIVE) ||
        hasConditionPrefix(clause, ParameterizedRequirementPrefix.CODA_EXIT_ZERO)
    );
    if (readsTerminalStatus) {
      window.addEventListener(TERMINAL_STATUS_CHANGED_EVENT, handleTerminalStatusChange);
    }

    return () => {
      isSubscribed = false;
      if (contextUnsubscribe) {
        contextUnsubscribe();
      }
      window.removeEventListener('popstate', handleUrlChange);
      window.removeEventListener('hashchange', handleUrlChange);
      window.removeEventListener(TERMINAL_STATUS_CHANGED_EVENT, handleTerminalStatusChange);
      clearInterval(urlCheckInterval);
    };
  }, [isEligibleForChecking, state.isCompleted, state.fixType, lazyRender, stepId, requirements]); // Only re-subscribe when eligibility, completion, lazy-scroll state, or the requirement text changes (objectives tracked via ref)

  // Drain a terminal status change that arrived while a check was in flight.
  useEffect(() => {
    if (state.isChecking || !pendingTerminalRecheckRef.current) {
      return;
    }
    pendingTerminalRecheckRef.current = false;
    if (!state.isCompleted && !state.isEnabled) {
      checkStepRef.current();
    }
  }, [state.isChecking, state.isCompleted, state.isEnabled]);

  // Scoped heartbeat recheck for fragile prerequisites
  useEffect(() => {
    // Guard: feature flag
    if (!INTERACTIVE_CONFIG.requirements?.heartbeat?.enabled) {
      return;
    }

    // Only run when not completed and requirements are fragile.
    const reqTokens = conditionTokens(requirements);
    const isFragile = INTERACTIVE_CONFIG.requirements.heartbeat.onlyForFragile
      ? hasConditionToken(requirements, FixedRequirementType.NAVMENU_OPEN) ||
        hasConditionToken(requirements, FixedRequirementType.EXISTS_REFTARGET) ||
        hasConditionPrefix(requirements, ParameterizedRequirementPrefix.EXISTS) ||
        hasConditionPrefix(requirements, ParameterizedRequirementPrefix.ON_PAGE)
      : reqTokens.length > 0;

    // A controller's fragile step often starts blocked; poll the live tab while
    // blocked too so the warning surfaces and later clears. In-tab keeps the
    // original enabled-only watchdog.
    const watchWhileBlocked = mode === 'controller';
    if (!isFragile || state.isCompleted || (!state.isEnabled && !watchWhileBlocked)) {
      return;
    }

    const intervalMs = INTERACTIVE_CONFIG.requirements.heartbeat.intervalMs;
    const watchWindowMs = INTERACTIVE_CONFIG.requirements.heartbeat.watchWindowMs;

    let stopped = false;
    const start = Date.now();

    const tick = async () => {
      if (stopped) {
        return;
      }
      await checkStepRef.current();
      if (watchWindowMs > 0 && Date.now() - start >= watchWindowMs) {
        stopped = true;
        return;
      }
      // schedule next tick
      setTimeout(tick, intervalMs);
    };

    // Add initial delay before first heartbeat check to let DOM settle
    // This prevents immediate recheck right after step becomes enabled
    const initialDelay = intervalMs + 500; // Add 500ms buffer to normal interval
    const timeoutId = setTimeout(tick, initialDelay);

    return () => {
      stopped = true;
      clearTimeout(timeoutId);
    };
  }, [requirements, state.isEnabled, state.isCompleted, mode]);

  // A missing DOM element is the only failure the AI "Fix this" affordance can address;
  // the UI tier ANDs this with assistant availability to decide whether to surface it.
  const requiresDomElement = (requirements ?? '').includes('exists-reftarget');

  return {
    ...state,
    objectivesOrigin,
    checkStep,
    revalidate,
    markCompleted,
    markSkipped: skippable ? markSkipped : undefined,
    resetStep,
    canFixRequirement: state.canFixRequirement,
    fixType: state.fixType,
    fixRequirement: state.canFixRequirement ? fixRequirement : undefined,
    requiresDomElement,
  };
}
