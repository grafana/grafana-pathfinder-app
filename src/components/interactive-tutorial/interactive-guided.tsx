import { recordGuideAction } from '../../lib/guide-action-history';
import { useObservedCompletion } from '../../global-state/observation/use-observed-completion';
import { resolveWithRetry } from '../../lib/dom/selector-retry';
import { useGuideContentKey } from '../../global-state/guide-content-key-context';
import { getGuidedSession, hasPanelMoved } from './guided-session';
import type { ConditionInput } from '../../types/requirements.types';
import React, {
  useState,
  useCallback,
  forwardRef,
  useImperativeHandle,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { Button, Icon } from '@grafana/ui';
import { getAppEvents } from '@grafana/runtime';

import {
  reportAppInteraction,
  reportStepSkipped,
  UserInteraction,
  buildInteractiveStepProperties,
  type StepSkipReason,
} from '../../lib/analytics';
import { NavigationManager, performedStepPercent } from '../../interactive-engine';
import { waitForReactUpdates } from '../../lib/async-utils';
import { logger } from '../../lib/logging';
import {
  useStepChecker,
  validateInteractiveRequirements,
  useGuideRequirements,
  dispatchFix,
} from '../../requirements-manager';
import { type AuthoredGuidedAction } from '../../types/interactive-actions.types';
import { testIds } from '../../constants/testIds';
// Deep import (not the barrel): the barrel re-exports @grafana/assistant, which crashes under jsdom.
import { useAiFixEnabled } from '../../integrations/assistant-integration/use-ai-fix-enabled';
import { sanitizeDocumentationHTML } from '../../security';
import { STEP_STATES, type StepStateValue } from './step-states';
import { AiFixButton } from './ai-fix-button';
import { CompletionWaitingStatus } from './completion-waiting-status';
import { useStepCompletion } from '../../global-state/completion-store';
import { useScopedCompletionStore } from '../../global-state/use-scoped-completion-store';
import { useInteractiveMode } from '../../global-state/interactive-mode-context';
import { useControllerChannel } from '../../global-state/controller-channel';
import { isGrafanaDrivingHandoffNeeded, requestSidebarHandoffAndWait } from '../../global-state/panel-mode';
import { usePanelSurface } from '../../global-state/panel-surface-context';
import { guidedStepWaitMs, isGuidedLocalAction, toLiveTabSubsteps } from '../../types/cross-tab.types';
import { getTrackedStepRootAttributes } from './tracked-step-root-attributes';
import { useReportExecuting } from './hooks/use-report-executing';

/**
 * SafeHTML - Renders sanitized HTML as React components
 * Parses simple HTML (strong, em, code, etc.) into React elements without dangerouslySetInnerHTML
 * SECURITY: HTML is sanitized before parsing
 */
function SafeHTML({ html, className }: { html: string; className?: string }) {
  const sanitized = sanitizeDocumentationHTML(html);

  // Parse the sanitized HTML into React elements
  const elements = useMemo(() => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(sanitized, 'text/html');

    function nodeToReact(node: Node, key: number): React.ReactNode {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent;
      }

      if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element;
        const tagName = element.tagName.toLowerCase();

        // Only allow safe inline elements
        const allowedTags = ['strong', 'b', 'em', 'i', 'code', 'span', 'br', 'a'];
        if (!allowedTags.includes(tagName)) {
          // For disallowed tags, just render children
          return Array.from(node.childNodes).map((child, i) => nodeToReact(child, i));
        }

        const children = Array.from(node.childNodes).map((child, i) => nodeToReact(child, i));

        // Build props safely
        const props: Record<string, unknown> = { key };

        if (tagName === 'a') {
          const href = element.getAttribute('href');
          if (href) {
            props.href = href;
            props.target = '_blank';
            props.rel = 'noopener noreferrer';
          }
        }

        return React.createElement(tagName, props, ...children);
      }

      return null;
    }

    return Array.from(doc.body.childNodes).map((node, i) => nodeToReact(node, i));
  }, [sanitized]);

  return <span className={className}>{elements}</span>;
}

interface InteractiveGuidedProps {
  internalActions: AuthoredGuidedAction[];

  // State management (passed by parent section)
  stepId?: string;
  isEligibleForChecking?: boolean;
  isCurrentlyExecuting?: boolean;
  onStepComplete?: (stepId: string) => void;
  onStepReset?: (stepId: string) => void;

  // Content and styling
  title?: string;
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  onExecutingChange?: (executing: boolean) => void;
  hints?: string;
  requirements?: ConditionInput;
  objectives?: ConditionInput;
  onComplete?: () => void;
  skippable?: boolean;
  completeEarly?: boolean;

  // Step position tracking for analytics (added by section)
  stepIndex?: number;
  totalSteps?: number;
  sectionId?: string;
  sectionTitle?: string;

  // Guided-specific configuration
  stepTimeout?: number; // Timeout per step in milliseconds (default: 120000ms = 2min)
  resetTrigger?: number;

  /** Resolved step/milestone/course location for the full-screen -> sidebar handoff. See interactive-engine/interactive.hook.ts. */
  fullScreenFallbackLocation?: string;
}

interface GuidedUiStateInput {
  isCompleted: boolean;
  isCompletedByObjectives: boolean;
  isExecuting: boolean;
  hasError: boolean;
  wasCancelled: boolean;
  isChecking: boolean;
  isEnabled: boolean;
  isWaiting?: boolean;
}

export function deriveGuidedUiState(input: GuidedUiStateInput): StepStateValue {
  if (input.isExecuting) {
    return STEP_STATES.EXECUTING;
  }
  if (input.isCompletedByObjectives) {
    return STEP_STATES.COMPLETED;
  }
  if (input.hasError) {
    return STEP_STATES.ERROR;
  }
  if (input.wasCancelled) {
    return STEP_STATES.CANCELLED;
  }
  if (input.isCompleted) {
    return STEP_STATES.COMPLETED;
  }
  if (input.isWaiting) {
    return STEP_STATES.WAITING;
  }
  if (input.isChecking) {
    return STEP_STATES.CHECKING;
  }
  return input.isEnabled ? STEP_STATES.IDLE : STEP_STATES.REQUIREMENTS_UNMET;
}

let anonymousGuidedCounter = 0;

/** Reset the anonymous guided counter (called by resetInteractiveCounters). */
export function resetGuidedCounter(): void {
  anonymousGuidedCounter = 0;
}

export const InteractiveGuided = forwardRef<{ executeStep: () => Promise<boolean> }, InteractiveGuidedProps>(
  (
    {
      internalActions,
      stepId,
      isEligibleForChecking = true,
      isCurrentlyExecuting = false,
      onStepComplete: notifyStepComplete,
      onStepReset,
      title,
      children,
      className,
      disabled = false,
      onExecutingChange,
      hints,
      requirements,
      objectives,
      onComplete: notifyComplete,
      skippable = false,
      completeEarly = false, // Default to false - only mark early if explicitly set
      stepTimeout = 120000, // 2 minute default timeout per step
      resetTrigger,
      stepIndex,
      totalSteps,
      sectionId,
      sectionTitle,
      fullScreenFallbackLocation,
    },
    ref
  ) => {
    const [generatedStepId] = useState(() => {
      anonymousGuidedCounter += 1;
      return `guided-step-${anonymousGuidedCounter}`;
    });
    const renderedStepId = stepId ?? generatedStepId;
    const analyticsStepMeta = useMemo(
      () => ({
        stepId: stepId ?? renderedStepId,
        stepIndex,
        totalSteps,
        sectionId,
        sectionTitle,
      }),
      [stepId, renderedStepId, stepIndex, totalSteps, sectionId, sectionTitle]
    );

    const mode = useInteractiveMode();
    const controllerChannel = useControllerChannel();
    const contentKey = useGuideContentKey();
    const sessionKey = JSON.stringify([contentKey, sectionId, renderedStepId, internalActions]);
    const session = useMemo(() => getGuidedSession(sessionKey), [sessionKey]);
    const { isExecuting, currentStepIndex, failedStepIndex, currentStepStatus, executionError, wasCancelled } =
      useSyncExternalStore(session.subscribe, session.getSnapshot);
    const {
      runRef,
      isExecutingRef,
      setIsExecuting,
      setCurrentStepIndex,
      setFailedStepIndex,
      setCurrentStepStatus,
      setExecutionError,
      setWasCancelled,
      handler: guidedHandler,
    } = session;
    const controllerCancelledRef = useRef(false);
    const activeRunIdRef = useRef<string>('');
    const allowCompletedRetryRef = useRef(false);
    const hostRef = useRef(Symbol());
    const panelSurface = usePanelSurface();

    // Completion lives in the store. Section-managed steps notify the parent;
    // standalone steps write directly.
    //
    // `reason` flows into the unified `pathfinder:progress` event so
    // downstream consumers can distinguish a normal completion
    // (`'manual'`) from a user-initiated skip (`'skipped'`). The
    // checker's own skip bridge writes `'skipped'` first; without this
    // reason plumbing the standalone store write here would silently
    // overwrite it with `'manual'`, making the event lie about intent.
    const { resetStep } = useScopedCompletionStore();
    const { completed: storedCompleted, reason: storedReason } = useStepCompletion(renderedStepId, sectionId);
    const isStandalone = !notifyStepComplete;
    const observation = useObservedCompletion({
      stepId: renderedStepId,
      sectionId,
      objectives,
      actions: internalActions,
      eligible: isEligibleForChecking && !disabled,
      executing: isExecuting || isCurrentlyExecuting,
      resetTrigger,
      onStepComplete: notifyStepComplete,
      onComplete: notifyComplete,
      analytics: {
        location: 'interactive_guided_auto',
        targetAction: 'guided',
        refTarget: renderedStepId,
        stepMeta: analyticsStepMeta,
      },
    });
    const { complete: persistCompletion, onStepComplete, onComplete } = observation;
    const persistReset = useCallback(() => {
      if (isStandalone) {
        resetStep(renderedStepId, sectionId);
      }
    }, [isStandalone, renderedStepId, resetStep, sectionId]);

    useEffect(() => {
      const host = hostRef.current;
      session.attach(host);
      return () => {
        session.detach(host, hasPanelMoved(panelSurface));
      };
    }, [session, panelSurface]);

    useEffect(() => {
      return session.bindCompletion(hostRef.current, () => {
        persistCompletion();
        if (onStepComplete && stepId) {
          onStepComplete(stepId);
        }
        onComplete?.();
      });
    }, [session, persistCompletion, onStepComplete, stepId, onComplete]);

    useEffect(() => {
      if (resetTrigger && resetTrigger > 0) {
        session.cancel();
        runRef.current = null;
        isExecutingRef.current = false;
        setIsExecuting(false);
        persistReset();
        setExecutionError(null);
        setCurrentStepIndex(0);
        setFailedStepIndex(-1);
        setCurrentStepStatus('waiting');
        setWasCancelled(false);
      }
    }, [
      resetTrigger,
      persistReset,
      isExecutingRef,
      setIsExecuting,
      session,
      runRef,
      setExecutionError,
      setCurrentStepIndex,
      setFailedStepIndex,
      setCurrentStepStatus,
      setWasCancelled,
    ]);

    // Single source of truth: the completion store.
    const isCompleted = storedCompleted;

    // For exists-reftarget requirement, use the first internal action's target
    // This ensures the requirement checker knows which element to look for
    const firstActionRefTarget = internalActions.length > 0 ? internalActions[0]!.refTarget : undefined;
    const firstActionTargetAction = internalActions.length > 0 ? internalActions[0]!.targetAction : undefined;

    // Runtime validation: check for impossible requirement configurations
    useEffect(() => {
      validateInteractiveRequirements(
        {
          requirements,
          refTarget: firstActionRefTarget, // Use first internal action's refTarget for validation
          stepId: renderedStepId,
        },
        'InteractiveGuided'
      );
    }, [requirements, renderedStepId, firstActionRefTarget]);

    // Use step checker hook for requirements and objectives
    const rawChecker = useStepChecker({
      observedCompletion: observation.completion,
      requirements,
      objectives: observation.managed ? undefined : objectives,
      hints,
      stepId: stepId || renderedStepId,
      isEligibleForChecking: isEligibleForChecking && !isCompleted,
      skippable,
      refTarget: firstActionRefTarget,
      targetAction: firstActionTargetAction,
      lazyRender: internalActions[0]?.lazyRender,
      scrollContainer: internalActions[0]?.scrollContainer,
      disabled, // Pass through for auto-completion suppression
      sectionId, // Lets the checker write skip / objectives transitions to the store
      onStepComplete, // Pass through for objectives auto-completion
      onComplete, // Pass through for objectives auto-completion
    });
    const checker = { ...rawChecker, isEnabled: rawChecker.isEnabled && !observation.waiting };

    const { checkRequirements } = useGuideRequirements();
    const aiFixEnabled = useAiFixEnabled();

    // Combined completion state: objectives always win
    const isCompletedWithObjectives = storedCompleted || checker.completionReason === 'objectives';

    const executeStep = useCallback(
      async (startIndex = 0): Promise<boolean> => {
        if (
          (startIndex === 0 && !checker.isEnabled) ||
          (isCompletedWithObjectives && !allowCompletedRetryRef.current) ||
          isExecuting ||
          isExecutingRef.current
        ) {
          return false;
        }
        const run = session.acquire();
        if (!run) {
          getAppEvents().publish({
            type: 'alert-info',
            payload: ['Another guided interaction is in progress', 'Finish or cancel it before starting this step.'],
          });
          return false;
        }
        isExecutingRef.current = true;
        setIsExecuting(true);

        try {
          if (checker.completionReason === 'objectives') {
            persistCompletion();
            if (onStepComplete && stepId) {
              onStepComplete(stepId);
            }
            if (onComplete) {
              onComplete();
            }
            return true;
          }

          // Guided actions bypass the hook that normally owns sidebar handoff.
          if (internalActions.some((action) => isGrafanaDrivingHandoffNeeded(action.targetAction))) {
            await session.handOffDuring(() => requestSidebarHandoffAndWait({ targetPath: fullScreenFallbackLocation }));
          }

          await session.waitForHost(run.signal);
          setIsExecuting(true);
          setExecutionError(null);
          setCurrentStepIndex(startIndex);
          setFailedStepIndex(-1);
          setCurrentStepStatus('waiting');
          setWasCancelled(false);
          // Commit execution before overlay creation so idle controls and the overlay never overlap.
          await waitForReactUpdates();

          let completionPersisted = false;
          const completeStep = () => {
            if (completionPersisted || runRef.current !== run) {
              return;
            }
            session.complete();
            completionPersisted = true;
          };

          try {
            for (let i = startIndex; i < internalActions.length; i++) {
              await session.waitForHost(run.signal);
              const action = internalActions[i];
              setCurrentStepIndex(i);
              setCurrentStepStatus('waiting');
              const validateAction = async () => {
                if (!action!.requirements) {
                  return true;
                }
                const options = {
                  requirements: action!.requirements,
                  targetAction: action!.targetAction,
                  refTarget: action!.refTarget ?? '',
                  targetValue: action!.targetValue,
                  lazyRender: action!.lazyRender,
                  scrollContainer: action!.scrollContainer,
                };
                const checked = await checkRequirements(options);
                run.signal.throwIfAborted();
                if (checked.pass) {
                  return true;
                }
                const fixable = checked.error?.find((error) => error.canFix);
                if (!fixable) {
                  return false;
                }
                if (fixable.fixType === 'lazy-scroll' && action!.lazyRender) {
                  await resolveWithRetry(options.refTarget, action!.targetAction, {
                    delays: [],
                    lazyRender: true,
                    scrollContainer: action!.scrollContainer,
                    signal: run.signal,
                  });
                } else {
                  const navigationManager = new NavigationManager();
                  const runFix = () =>
                    dispatchFix({
                      fixType: fixable.fixType,
                      targetHref: fixable.targetHref,
                      scrollContainer: action!.scrollContainer,
                      requirements: action!.requirements,
                      stepId: renderedStepId,
                      navigationManager,
                      fixNavigationRequirements: () => navigationManager.fixNavigationRequirements(),
                    });
                  // Only the location fix changes the route; the others click open menus and groups.
                  const fixed = fixable.fixType === 'location' ? await session.handOffDuring(runFix) : await runFix();
                  if (!fixed.ok) {
                    return false;
                  }
                }
                run.signal.throwIfAborted();
                const rechecked = await checkRequirements(options);
                run.signal.throwIfAborted();
                return rechecked.pass;
              };

              const completeBeforeActionEffect =
                completeEarly && i === internalActions.length - 1 ? completeStep : undefined;
              const result = await guidedHandler.executeGuidedStep(
                action!,
                i,
                internalActions.length,
                stepTimeout,
                completeBeforeActionEffect,
                {
                  signal: run.signal,
                  revalidate: validateAction,
                }
              );

              if (runRef.current !== run) {
                return false;
              }
              if (result === 'completed' || result === 'skipped') {
                if (i === internalActions.length - 1) {
                  completeStep();
                  return true;
                }
                setCurrentStepStatus('completed');
                await new Promise((resolve) => setTimeout(resolve, 500));
              } else if (result === 'timeout') {
                setCurrentStepStatus('timeout');
                setFailedStepIndex(i);
                setExecutionError(`Step ${i + 1} timed out. Click "Skip" to continue or "Retry" to try again.`);
                return false;
              } else if (result === 'cancelled') {
                setWasCancelled(true);
                return false;
              } else if (result === 'error') {
                setFailedStepIndex(i);
                setExecutionError(`Step ${i + 1} failed. Click "Retry" to try again.`);
                return false;
              }
            }
            run.signal.throwIfAborted();
            completeStep();
            return true;
          } catch (error) {
            if (run.signal.aborted) {
              if (runRef.current === run) {
                setWasCancelled(true);
              }
              return false;
            }
            logger.error(`Guided execution failed: ${stepId}`, { error });
            const errorMessage = error instanceof Error ? error.message : 'Guided execution failed';
            setExecutionError(errorMessage);
            return false;
          }
        } catch (_error) {
          if (!run.signal.aborted) {
            setExecutionError('Could not start the guided interaction.');
          }
          return false;
        } finally {
          const ownsRun = runRef.current === run;
          session.release(run);
          if (ownsRun) {
            isExecutingRef.current = false;
            setIsExecuting(false);
            setCurrentStepIndex(0);
          }
        }
      },
      [
        session,
        runRef,
        isExecutingRef,
        setIsExecuting,
        setCurrentStepIndex,
        setFailedStepIndex,
        setCurrentStepStatus,
        setExecutionError,
        setWasCancelled,
        checker.isEnabled,
        checkRequirements,
        renderedStepId,
        isCompletedWithObjectives,
        isExecuting,
        completeEarly,
        stepId,
        internalActions,
        guidedHandler,
        stepTimeout,
        onStepComplete,
        onComplete,
        persistCompletion,
        checker.completionReason,
        fullScreenFallbackLocation,
      ]
    );

    // Expose execute method for parent (section execution)
    useImperativeHandle(ref, () => {
      return {
        executeStep,
      };
    }, [executeStep]);

    // Handle "Do it" button click
    const handleDoAction = useCallback(
      async (startIndex = 0) => {
        if (
          disabled ||
          isExecuting ||
          (isCompletedWithObjectives && !allowCompletedRetryRef.current) ||
          (startIndex === 0 && !checker.isEnabled)
        ) {
          return;
        }

        recordGuideAction();
        reportAppInteraction(
          UserInteraction.DoItButtonClick,
          buildInteractiveStepProperties(
            {
              target_action: 'guided',
              ref_target: renderedStepId,
              interaction_location: 'interactive_guided',
              internal_actions_count: internalActions.length,
            },
            analyticsStepMeta
          )
        );

        if (mode === 'controller') {
          if (isExecutingRef.current) {
            return;
          }
          if (!controllerChannel) {
            getAppEvents().publish({
              type: 'alert-info',
              payload: ['No live tab connected', 'Open a live Grafana tab to run this step there.'],
            });
            return;
          }
          // Guided keeps noop on the wire, so only popout stays local here.
          const posted = toLiveTabSubsteps(internalActions, isGuidedLocalAction);
          const postedStart = posted.authoredIndex.findIndex((index) => index >= startIndex);
          if (postedStart < 0) {
            persistCompletion();
            if (onStepComplete && stepId) {
              onStepComplete(stepId);
            }
            if (onComplete) {
              onComplete();
            }
            return;
          }
          // Composite requirements use the entry gate to avoid repeated cross-tab round trips.
          isExecutingRef.current = true;
          setExecutionError(null);
          setWasCancelled(false);
          setCurrentStepStatus('waiting');
          setCurrentStepIndex(startIndex);
          controllerCancelledRef.current = false;
          const runId = crypto.randomUUID();
          activeRunIdRef.current = runId;
          setIsExecuting(true);
          // Subscribe before posting so the first live-tab progress tick cannot be lost.
          let lastIndex = startIndex;
          const stopProgress = controllerChannel.onStepProgress(renderedStepId, runId, (index) => {
            const authoredIndex = posted.authoredIndex[index] ?? index;
            lastIndex = authoredIndex;
            setCurrentStepIndex(authoredIndex);
            setCurrentStepStatus('waiting');
          });
          const completion = controllerChannel.awaitStepComplete(
            renderedStepId,
            runId,
            guidedStepWaitMs(posted.actions.length - postedStart)
          );
          controllerChannel.post({
            kind: 'step-command',
            startIndex: postedStart,
            phase: 'do',
            stepId: renderedStepId,
            runId,
            action: {
              targetAction: 'guided',
              refTarget: '',
              internalActions: posted.actions,
            },
          });
          try {
            const finished = await completion;
            if (finished) {
              persistCompletion();
              if (onStepComplete && stepId) {
                onStepComplete(stepId);
              }
              if (onComplete) {
                onComplete();
              }
            } else if (!controllerCancelledRef.current) {
              setFailedStepIndex(lastIndex);
              setExecutionError('The live tab did not finish this step. Retry the current step.');
              getAppEvents().publish({
                type: 'alert-warning',
                payload: ['Step not completed', 'The live tab did not finish this step — please retry.'],
              });
            }
          } finally {
            isExecutingRef.current = false;
            stopProgress?.();
            setIsExecuting(false);
          }
          return;
        }

        await executeStep();
      },
      [
        isExecutingRef,
        setIsExecuting,
        setCurrentStepIndex,
        setFailedStepIndex,
        setCurrentStepStatus,
        setExecutionError,
        setWasCancelled,
        disabled,
        isExecuting,
        isCompletedWithObjectives,
        checker.isEnabled,
        executeStep,
        internalActions,
        renderedStepId,
        analyticsStepMeta,
        mode,
        controllerChannel,
        persistCompletion,
        onStepComplete,
        onComplete,
        stepId,
      ]
    );

    // Handle step reset (redo functionality)
    const handleStepRedo = useCallback(() => {
      if (disabled || isExecuting) {
        return;
      }

      persistReset();
      setExecutionError(null);
      setCurrentStepIndex(0);
      setCurrentStepStatus('waiting');
      setWasCancelled(false);

      if (onStepReset && stepId) {
        onStepReset(stepId);
      }
    }, [
      disabled,
      isExecuting,
      stepId,
      onStepReset,
      persistReset,
      setExecutionError,
      setCurrentStepIndex,
      setCurrentStepStatus,
      setWasCancelled,
    ]);

    const markSkipped = checker.markSkipped;
    const handleSkipStep = useCallback(
      async (skipReason: StepSkipReason) => {
        if (!markSkipped || storedReason === 'skipped') {
          return;
        }
        await markSkipped();
        setExecutionError(null);
        setFailedStepIndex(-1);
        setWasCancelled(false);
        persistCompletion('skipped');
        reportStepSkipped(
          { targetAction: 'guided', interactionLocation: 'interactive_guided', skipReason },
          analyticsStepMeta
        );

        if (onStepComplete && stepId) {
          onStepComplete(stepId);
        }

        if (onComplete) {
          onComplete();
        }
      },
      [
        stepId,
        onStepComplete,
        onComplete,
        persistCompletion,
        markSkipped,
        storedReason,
        analyticsStepMeta,
        setExecutionError,
        setFailedStepIndex,
        setWasCancelled,
      ]
    );

    // Handle retry after timeout or cancellation
    const handleRetry = useCallback(async () => {
      allowCompletedRetryRef.current = true;
      try {
        const startIndex = !wasCancelled && failedStepIndex >= 0 ? failedStepIndex : 0;
        if (mode === 'controller') {
          await handleDoAction(startIndex);
        } else {
          await executeStep(startIndex);
        }
      } finally {
        allowCompletedRetryRef.current = false;
      }
    }, [executeStep, wasCancelled, failedStepIndex, mode, handleDoAction]);

    // Handle cancel during guided execution
    const handleCancel = useCallback(async () => {
      controllerCancelledRef.current = true;
      controllerChannel?.cancelStepComplete(renderedStepId, activeRunIdRef.current);
      session.cancel();

      setIsExecuting(false);
      setExecutionError(null);
      setCurrentStepIndex(0);
      setCurrentStepStatus('waiting');
      setWasCancelled(true);
    }, [
      session,
      controllerChannel,
      renderedStepId,
      setIsExecuting,
      setExecutionError,
      setCurrentStepIndex,
      setCurrentStepStatus,
      setWasCancelled,
    ]);

    useReportExecuting(isExecuting || isCurrentlyExecuting, onExecutingChange);

    const isAnyActionRunning = isExecuting || isCurrentlyExecuting;

    // Get current action info for display
    const currentAction = internalActions[currentStepIndex];
    const currentActionComment = currentAction?.targetComment || 'Complete this step';

    const uiState = deriveGuidedUiState({
      isCompleted: isCompletedWithObjectives,
      isCompletedByObjectives: checker.completionReason === 'objectives',
      isExecuting,
      hasError: Boolean(executionError),
      wasCancelled,
      isChecking: checker.isChecking,
      isEnabled: checker.isEnabled,
      isWaiting: observation.waiting,
    });

    return (
      <div
        className={`interactive-step interactive-guided${className ? ` ${className}` : ''}${uiState === 'completed' ? ' completed' : ''} interactive-guided--${uiState}`}
        {...getTrackedStepRootAttributes('guided', stepId || renderedStepId)}
        data-step-id={stepId || renderedStepId}
        data-state={uiState}
        data-testid={testIds.interactive.step(renderedStepId)}
        data-test-step-state={uiState}
        data-test-substep-index={isExecuting ? currentStepIndex : undefined}
        data-test-substep-total={internalActions.length}
        data-test-requirements-state={
          checker.isChecking ? 'checking' : rawChecker.isEnabled ? 'met' : checker.explanation ? 'unmet' : 'unknown'
        }
      >
        {/* Title and description - always shown */}
        <div className="interactive-step-content">
          {title && <div className="interactive-step-title">{title}</div>}
          {observation.waiting && (
            <CompletionWaitingStatus id={renderedStepId} unmet={observation.unmet} onCheck={observation.retry} />
          )}
          {children}
        </div>

        {/* ═══════════════════════════════════════════════════════════════════
            STATE: IDLE - Ready to start
        ═══════════════════════════════════════════════════════════════════ */}
        {uiState === 'idle' && (
          <div className="interactive-guided-idle">
            <div className="interactive-guided-actions">
              <Button
                onClick={() => void handleDoAction()}
                disabled={disabled || isAnyActionRunning}
                size="sm"
                variant="primary"
                className="interactive-guided-start-btn"
                data-testid={testIds.interactive.doItButton(renderedStepId)}
                title={
                  hints || `Guide you through ${internalActions.length} step${internalActions.length > 1 ? 's' : ''}`
                }
              >
                ▶ Start guided interaction
              </Button>
              {skippable && (
                <Button
                  onClick={() => handleSkipStep('user')}
                  disabled={disabled || isAnyActionRunning}
                  size="sm"
                  variant="secondary"
                  className="interactive-guided-skip-btn"
                  data-testid={testIds.interactive.skipButton(renderedStepId)}
                >
                  Skip
                </Button>
              )}
            </div>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            STATE: CHECKING - Verifying requirements (only show if no explanation to recheck)
        ═══════════════════════════════════════════════════════════════════ */}
        {uiState === 'checking' && !checker.explanation && (
          <div className="interactive-guided-checking">
            <div className="interactive-guided-status">
              <span className="interactive-guided-spinner" />
              <span className="interactive-guided-status-text">
                {checker.isRetrying
                  ? `Checking requirements (${checker.retryCount}/${checker.maxRetries})...`
                  : 'Checking requirements...'}
              </span>
            </div>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            STATE: REQUIREMENTS NOT MET (also show during rechecking)
        ═══════════════════════════════════════════════════════════════════ */}
        {(uiState === STEP_STATES.REQUIREMENTS_UNMET || (uiState === 'checking' && checker.explanation)) &&
          checker.explanation && (
            <div className={`interactive-guided-requirements${checker.isChecking ? ' rechecking' : ''}`}>
              <div className="interactive-guided-requirement-box">
                <span className="interactive-notice-icon" aria-hidden="true">
                  <Icon name="lock" size="md" />
                </span>
                <span id={`requirement-explanation-${renderedStepId}`} className="interactive-guided-requirement-text">
                  {checker.explanation}
                </span>
                {checker.isChecking && <span className="interactive-requirement-spinner">⟳</span>}
              </div>
              <div className="interactive-step-requirement-buttons">
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={
                    checker.canFixRequirement
                      ? testIds.interactive.requirementFixButton(renderedStepId)
                      : testIds.interactive.requirementRetryButton(renderedStepId)
                  }
                  title={
                    checker.canFixRequirement
                      ? 'Apply the automatic fix for this requirement'
                      : 'Check whether this requirement is now met'
                  }
                  aria-describedby={`requirement-explanation-${renderedStepId}`}
                  onClick={async () => {
                    if (checker.canFixRequirement && checker.fixRequirement) {
                      await checker.fixRequirement();
                    } else {
                      checker.checkStep();
                    }
                  }}
                >
                  {checker.canFixRequirement ? 'Fix this' : 'Check again'}
                </Button>
                {isEligibleForChecking && aiFixEnabled && checker.requiresDomElement && !checker.canFixRequirement && (
                  <AiFixButton
                    testId={testIds.interactive.guidedAiFixButton(renderedStepId)}
                    detail={{
                      stepId: stepId ?? renderedStepId,
                      renderedStepId,
                      refTarget: firstActionRefTarget,
                      action: firstActionTargetAction,
                    }}
                  />
                )}
              </div>
            </div>
          )}

        {/* ═══════════════════════════════════════════════════════════════════
            STATE: EXECUTING - Waiting for user action
        ═══════════════════════════════════════════════════════════════════ */}
        {uiState === 'executing' && (
          <div className="interactive-guided-executing">
            {/* Step indicator */}
            <div className="interactive-guided-step-indicator">
              <span className="interactive-guided-step-badge">
                Step {currentStepIndex + 1} of {internalActions.length}
              </span>
              {currentStepStatus === 'completed' && <span className="interactive-guided-step-done">✓</span>}
            </div>

            {/* Current instruction */}
            <div className="interactive-guided-instruction">
              {currentStepStatus === 'waiting' && (
                <>
                  <span className="interactive-guided-instruction-icon">👆</span>
                  <SafeHTML html={currentActionComment} className="interactive-guided-instruction-text" />
                </>
              )}
              {currentStepStatus === 'completed' && (
                <>
                  <span className="interactive-guided-instruction-icon">✓</span>
                  <span className="interactive-guided-instruction-text">Step completed! Moving on...</span>
                </>
              )}
            </div>

            {/* Progress bar */}
            <div className="interactive-guided-progress">
              <div
                className="interactive-guided-progress-fill"
                style={{
                  width: `${performedStepPercent(currentStepIndex + (currentStepStatus === 'completed' ? 1 : 0), internalActions.length)}%`,
                }}
              />
              <div
                className="interactive-guided-progress-active"
                style={{
                  left: `${(currentStepIndex / internalActions.length) * 100}%`,
                  width: `${(1 / internalActions.length) * 100}%`,
                }}
              />
            </div>

            {/* Cancel button */}
            <Button
              onClick={handleCancel}
              disabled={disabled}
              size="sm"
              variant="secondary"
              className="interactive-guided-cancel-btn"
              title="Cancel guided tour"
            >
              Cancel tour
            </Button>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            STATE: ERROR - Timeout or execution failure
        ═══════════════════════════════════════════════════════════════════ */}
        {uiState === 'error' && (
          <div className="interactive-guided-error" data-testid={testIds.interactive.errorMessage(renderedStepId)}>
            <div className="interactive-guided-error-box">
              <span className="interactive-notice-icon" aria-hidden="true">
                <Icon name="exclamation-triangle" size="md" />
              </span>
              <div className="interactive-guided-error-content">
                <span className="interactive-guided-error-title">Step {failedStepIndex + 1} didn&apos;t complete</span>
                <span className="interactive-guided-error-detail">
                  {executionError ||
                    (currentStepStatus === 'timeout' ? 'Timed out waiting for action' : 'Something went wrong')}
                </span>
              </div>
            </div>
            <div className="interactive-guided-error-actions">
              <Button
                onClick={handleRetry}
                size="sm"
                variant="primary"
                className="interactive-guided-retry-btn"
                data-testid={testIds.interactive.requirementRetryButton(renderedStepId)}
              >
                ↻ Retry current step
              </Button>
              {aiFixEnabled && failedStepIndex >= 0 && (
                <AiFixButton
                  testId={testIds.interactive.guidedAiFixButton(`${renderedStepId}-runtime`)}
                  detail={{
                    stepId: stepId ?? renderedStepId,
                    renderedStepId,
                    refTarget: internalActions[failedStepIndex]?.refTarget,
                    action: internalActions[failedStepIndex]?.targetAction,
                    containerInfo: {
                      containerId: stepId ?? renderedStepId,
                      containerKind: 'guided',
                      subStepIndex: failedStepIndex,
                    },
                  }}
                />
              )}
              {skippable && (
                <Button
                  onClick={() => handleSkipStep('after_failure')}
                  size="sm"
                  variant="secondary"
                  className="interactive-guided-skip-btn"
                  data-testid={testIds.interactive.requirementSkipButton(renderedStepId)}
                >
                  Skip this step
                </Button>
              )}
            </div>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            STATE: CANCELLED - User cancelled the tour
        ═══════════════════════════════════════════════════════════════════ */}
        {uiState === 'cancelled' && (
          <div className="interactive-guided-cancelled" data-testid={testIds.interactive.errorMessage(renderedStepId)}>
            <div className="interactive-guided-cancelled-box">
              <span className="interactive-guided-cancelled-text">Tour cancelled</span>
            </div>
            <div className="interactive-guided-cancelled-actions">
              <Button
                onClick={handleRetry}
                size="sm"
                variant="primary"
                className="interactive-guided-restart-btn"
                data-testid={testIds.interactive.requirementRetryButton(renderedStepId)}
              >
                ↻ Restart tour
              </Button>
              {skippable && (
                <Button
                  onClick={() => handleSkipStep('user')}
                  size="sm"
                  variant="secondary"
                  className="interactive-guided-skip-btn"
                  data-testid={testIds.interactive.requirementSkipButton(renderedStepId)}
                >
                  Skip entirely
                </Button>
              )}
            </div>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            STATE: COMPLETED
        ═══════════════════════════════════════════════════════════════════ */}
        {uiState === 'completed' && (
          <div className="interactive-guided-completed">
            <div className="interactive-guided-completed-badge">
              <span
                className="interactive-guided-completed-icon"
                data-testid={testIds.interactive.stepCompleted(renderedStepId)}
              >
                ✓
              </span>
              <span className="interactive-guided-completed-text">Completed</span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={handleStepRedo}
              disabled={disabled || isAnyActionRunning}
              data-testid={testIds.interactive.redoButton(renderedStepId)}
              title="Redo this guided tour"
            >
              ↻ Redo
            </Button>
          </div>
        )}
      </div>
    );
  }
);

// Add display name for debugging
InteractiveGuided.displayName = 'InteractiveGuided';
