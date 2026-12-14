/**
 * TerminalStep Component
 *
 * Renders a terminal command block with "Copy" and "Exec" buttons.
 * Participates in section step counting and sequential execution
 * the same way InteractiveStep does.
 */

import type { ConditionInput } from '../../types/requirements.types';
import React, { useState, useCallback, useEffect, forwardRef, useImperativeHandle, useRef, useMemo } from 'react';
import { Button, Icon, useStyles2 } from '@grafana/ui';
import { testIds } from '../../constants/testIds';
import { GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';

import {
  reportAppInteraction,
  reportStepSkipped,
  UserInteraction,
  buildInteractiveStepProperties,
} from '../../lib/analytics';
import { useStepChecker, validateInteractiveRequirements } from '../../requirements-manager';
import { useTerminalContext } from '../../integrations/coda/TerminalContext';
import {
  codaUnavailableMessage,
  useCodaSessionEligibility,
  useReportSandboxUnavailable,
  useCodaTerminalGate,
} from '../../integrations/coda/useCodaAvailability.hook';
import { STEP_STATES, type StepStateValue } from './step-states';
import type { ProgressReason } from '../../global-state/progress-events';
import { useStepCompletion } from '../../global-state/completion-store';
import { useScopedCompletionStore } from '../../global-state/use-scoped-completion-store';
import { logger } from '../../lib/logging';
import { getTrackedStepRootAttributes } from './tracked-step-root-attributes';

const SANDBOX_SUBJECT = 'This step runs its command in a Coda sandbox VM';

export interface TerminalStepProps {
  command: string;
  requirements?: ConditionInput;
  objectives?: ConditionInput;
  skippable?: boolean;
  hints?: string;
  children?: React.ReactNode;
  onComplete?: () => void;
  disabled?: boolean;
  className?: string;

  // Unified state management props (passed by parent section)
  stepId?: string;
  isEligibleForChecking?: boolean;
  isCurrentlyExecuting?: boolean;
  onStepComplete?: (stepId: string) => void;
  resetTrigger?: number;

  stepIndex?: number;
  totalSteps?: number;
  sectionId?: string;
  sectionTitle?: string;
}

let terminalStepCounter = 0;

export function resetTerminalStepCounter(): void {
  terminalStepCounter = 0;
}

const getStyles = (theme: GrafanaTheme2) => ({
  disabled: css({
    opacity: 0.5,
  }),
  content: css({
    marginBottom: theme.spacing(1),
    '& p:last-child': {
      marginBottom: 0,
    },
  }),
  commandBlock: css({
    fontFamily: 'JetBrains Mono, Menlo, Monaco, Consolas, monospace',
    fontSize: theme.typography.bodySmall.fontSize,
    backgroundColor: theme.colors.background.canvas,
    color: theme.colors.text.primary,
    padding: theme.spacing(1),
    borderRadius: theme.shape.radius.default,
    marginBottom: theme.spacing(1),
    overflowX: 'auto' as const,
    whiteSpace: 'pre-wrap' as const,
    wordBreak: 'break-all' as const,
    border: `1px solid ${theme.colors.border.weak}`,
  }),
  actions: css({
    display: 'flex',
    gap: theme.spacing(1),
    alignItems: 'center',
  }),
  completedBadge: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    color: theme.colors.success.text,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  requirementMessage: css({
    padding: theme.spacing(1),
    marginBottom: theme.spacing(1),
    backgroundColor: theme.colors.warning.transparent,
    borderRadius: theme.shape.radius.default,
    border: `1px solid ${theme.colors.warning.border}`,
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
  }),
  copyFeedback: css({
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.success.text,
  }),
});

export const TerminalStep = forwardRef<
  { executeStep: () => Promise<boolean>; markSkipped?: () => void },
  TerminalStepProps
>(
  (
    {
      command,
      requirements,
      objectives,
      skippable = false,
      hints,
      children,
      onComplete,
      disabled = false,
      className,
      stepId,
      isEligibleForChecking = true,
      isCurrentlyExecuting = false,
      onStepComplete,
      resetTrigger,
      stepIndex,
      totalSteps,
      sectionId,
      sectionTitle,
    },
    ref
  ) => {
    const styles = useStyles2(getStyles);
    const terminalCtx = useTerminalContext();
    const codaGate = useCodaTerminalGate();
    const codaEligibility = useCodaSessionEligibility(codaGate !== 'disabled');
    useReportSandboxUnavailable(codaGate, codaEligibility, !!terminalCtx?.isTerminalRegistered, 'terminal');

    const generatedStepIdRef = useRef<string | undefined>(undefined);
    if (!generatedStepIdRef.current) {
      terminalStepCounter += 1;
      generatedStepIdRef.current = `terminal-step-${terminalStepCounter}`;
    }
    const renderedStepId = stepId ?? generatedStepIdRef.current;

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

    const [copyFeedback, setCopyFeedback] = useState(false);
    const [isExecRunning, setIsExecRunning] = useState(false);
    const [execError, setExecError] = useState<string | null>(null);

    const { markStepCompleted, resetStep } = useScopedCompletionStore();
    const { completed: storedCompleted } = useStepCompletion(renderedStepId, sectionId);
    const isStandalone = !onStepComplete;
    const isCompleted = storedCompleted;

    useMemo(() => {
      validateInteractiveRequirements({ requirements, stepId: renderedStepId }, 'TerminalStep');
    }, [requirements, renderedStepId]);

    const checker = useStepChecker({
      requirements: requirements || '',
      objectives: objectives || '',
      hints,
      targetAction: 'noop',
      refTarget: '',
      stepId: renderedStepId,
      isEligibleForChecking,
      skippable,
      sectionId,
    });

    const persistReset = useCallback(() => {
      if (isStandalone) {
        resetStep(renderedStepId, sectionId);
      }
    }, [isStandalone, renderedStepId, resetStep, sectionId]);

    // The section owns store resets so preceding completions survive a later step's redo.
    useEffect(() => {
      if (resetTrigger && resetTrigger > 0) {
        persistReset();
        setCopyFeedback(false);
        setExecError(null);
        if (checker.resetStep) {
          checker.resetStep({ skipStoreWrite: true });
        }
      }
    }, [resetTrigger, renderedStepId, sectionId]); // eslint-disable-line react-hooks/exhaustive-deps -- checker.resetStep and persistReset are stable but including checker rebuilds every render

    const markComplete = useCallback(
      (reason: ProgressReason = 'manual') => {
        if (isCompleted) {
          return;
        }
        if (isStandalone) {
          markStepCompleted(renderedStepId, sectionId, reason);
        }
        if (onStepComplete && renderedStepId) {
          onStepComplete(renderedStepId);
        }
        onComplete?.();
      },
      [isCompleted, isStandalone, onStepComplete, renderedStepId, onComplete, markStepCompleted, sectionId]
    );

    const handleSkip = useCallback(() => {
      if (isCompleted) {
        return;
      }
      markComplete('skipped');
      reportStepSkipped(
        { targetAction: 'terminal', interactionLocation: 'terminal_step', skipReason: 'requirements_unmet' },
        analyticsStepMeta
      );
    }, [isCompleted, markComplete, analyticsStepMeta]);

    const handleCopy = useCallback(async () => {
      reportAppInteraction(
        UserInteraction.DoItButtonClick,
        buildInteractiveStepProperties(
          { target_action: 'terminal', interaction_location: 'terminal_step', completion_method: 'copy' },
          analyticsStepMeta
        )
      );
      try {
        await navigator.clipboard.writeText(command);
        setCopyFeedback(true);
        markComplete();
        setTimeout(() => setCopyFeedback(false), 2000);
      } catch (err) {
        logger.error('[TerminalStep] Copy failed', { error: err });
      }
    }, [command, markComplete, analyticsStepMeta]);

    const handleExec = useCallback(async () => {
      if (!terminalCtx || terminalCtx.status !== 'connected') {
        terminalCtx?.openTerminal();
        return;
      }
      reportAppInteraction(
        UserInteraction.DoItButtonClick,
        buildInteractiveStepProperties(
          { target_action: 'terminal', interaction_location: 'terminal_step', completion_method: 'exec' },
          analyticsStepMeta
        )
      );
      setExecError(null);
      setIsExecRunning(true);
      try {
        await terminalCtx.sendCommand(command);
        markComplete();
      } catch (err) {
        setExecError('The command could not be sent. Check the terminal connection and retry.');
        logger.error('[TerminalStep] Exec failed', { error: err });
      } finally {
        setIsExecRunning(false);
      }
    }, [command, terminalCtx, markComplete, analyticsStepMeta]);

    const handleConnect = useCallback(() => {
      terminalCtx?.openTerminal();
    }, [terminalCtx]);

    useImperativeHandle(
      ref,
      () => ({
        executeStep: async () => {
          if (isCompleted) {
            return true;
          }
          if (terminalCtx?.status === 'connected') {
            await terminalCtx.sendCommand(command);
            markComplete();
            return true;
          }
          return false;
        },
        markSkipped: () => {
          markComplete();
        },
      }),
      [isCompleted, command, terminalCtx, markComplete]
    );

    const isEnabled = checker.isEnabled && !disabled;
    const isTerminalConnected = terminalCtx?.status === 'connected';
    // A mounted provider may have no terminal panel registered to handle Connect.
    const sandboxUnavailable = codaUnavailableMessage(
      codaGate,
      codaEligibility,
      !!terminalCtx?.isTerminalRegistered,
      SANDBOX_SUBJECT
    );

    const terminalError =
      isEligibleForChecking && isEnabled && !checker.isChecking
        ? (execError ?? (terminalCtx?.status === 'error' ? terminalCtx.error || 'Terminal connection failed.' : null))
        : null;

    let stepState: StepStateValue = STEP_STATES.IDLE;
    if (isCompleted) {
      stepState = STEP_STATES.COMPLETED;
    } else if (isExecRunning || isCurrentlyExecuting) {
      stepState = STEP_STATES.EXECUTING;
    } else if (terminalError) {
      stepState = STEP_STATES.ERROR;
    } else if (checker.isChecking) {
      stepState = STEP_STATES.CHECKING;
    } else if (!isEnabled) {
      stepState = STEP_STATES.REQUIREMENTS_UNMET;
    }

    const containerClasses = [
      'interactive-step',
      isCompleted && 'completed',
      (isExecRunning || isCurrentlyExecuting) && 'executing',
      !isEnabled && styles.disabled,
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        className={containerClasses}
        {...getTrackedStepRootAttributes('terminal', renderedStepId)}
        data-test-step-state={stepState}
        data-test-terminal-status={terminalCtx?.status ?? 'disconnected'}
        data-test-terminal-unavailable={!!sandboxUnavailable && !isTerminalConnected}
        data-test-terminal-checking={codaGate === 'checking'}
        data-test-skippable={skippable}
        data-testid={testIds.interactive.terminalStep(renderedStepId)}
      >
        {children && <div className={styles.content}>{children}</div>}

        <div className={styles.commandBlock}>
          <code>{command}</code>
        </div>

        {!isEnabled && !isCompleted && checker.explanation && (
          <div className={styles.requirementMessage} data-testid={testIds.interactive.requirementCheck(renderedStepId)}>
            {checker.explanation}
            {skippable && isEligibleForChecking && checker.canSkip && (
              <Button
                size="sm"
                variant="secondary"
                fill="text"
                onClick={handleSkip}
                data-testid={testIds.interactive.terminalSkipButton(renderedStepId)}
              >
                Skip
              </Button>
            )}
          </div>
        )}

        {isEnabled && !isCompleted && (
          <div className={styles.actions}>
            <Button
              size="sm"
              variant="secondary"
              icon="copy"
              onClick={handleCopy}
              tooltip="Copy command to clipboard"
              data-testid={testIds.interactive.terminalCopyButton(renderedStepId)}
            >
              Copy
            </Button>

            {isTerminalConnected && (
              <Button
                size="sm"
                variant="primary"
                icon="play"
                onClick={handleExec}
                disabled={isExecRunning}
                tooltip="Execute command in terminal"
                data-testid={testIds.interactive.terminalExecButton(renderedStepId)}
              >
                {isExecRunning ? 'Running...' : 'Exec'}
              </Button>
            )}
            {!isTerminalConnected && !sandboxUnavailable && (
              <Button
                size="sm"
                variant="primary"
                icon="link"
                onClick={handleConnect}
                tooltip="Connect to terminal to execute commands"
                data-testid={testIds.interactive.terminalConnectButton(renderedStepId)}
              >
                Connect terminal
              </Button>
            )}

            {copyFeedback && <span className={styles.copyFeedback}>Copied!</span>}
          </div>
        )}

        {isEnabled && !isCompleted && !isTerminalConnected && sandboxUnavailable && (
          <div className={styles.requirementMessage} data-testid={testIds.interactive.requirementCheck(renderedStepId)}>
            {sandboxUnavailable}
            {skippable && (
              <Button
                size="sm"
                variant="secondary"
                fill="text"
                onClick={handleSkip}
                data-testid={testIds.interactive.terminalSkipButton(renderedStepId)}
              >
                Skip
              </Button>
            )}
          </div>
        )}

        {terminalError && !isCompleted && (
          <div
            role={execError && terminalCtx?.status !== 'error' ? 'alert' : undefined}
            data-testid={testIds.interactive.errorMessage(renderedStepId)}
          >
            {terminalError}
          </div>
        )}

        {isCompleted && (
          <div className={styles.completedBadge}>
            <Icon name="check-circle" size="sm" />
            <span>Done</span>
          </div>
        )}
      </div>
    );
  }
);

TerminalStep.displayName = 'TerminalStep';
