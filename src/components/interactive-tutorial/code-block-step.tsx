/**
 * CodeBlockStep Component
 *
 * Renders a code block with "Show me" and "Insert" buttons for Monaco editors.
 * Show me highlights the target Monaco editor; Insert clears the editor and inserts the code.
 * Participates in section step counting and sequential execution the same way InteractiveStep does.
 */

import { recordGuideAction } from '../../lib/guide-action-history';
import type { ConditionInput } from '../../types/requirements.types';
import React, { useState, useCallback, useEffect, forwardRef, useImperativeHandle, useRef, useMemo } from 'react';
import {
  reportAppInteraction,
  reportStepSkipped,
  UserInteraction,
  buildInteractiveStepProperties,
} from '../../lib/analytics';
import { Button, Icon, useStyles2 } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';

import { useStepChecker, validateInteractiveRequirements } from '../../requirements-manager';
import { clearAndInsertCode, useInteractiveElements } from '../../interactive-engine';
import { STEP_STATES, type StepStateValue } from './step-states';
import type { ProgressReason } from '../../global-state/progress-events';
import { useStepCompletion } from '../../global-state/completion-store';
import { useScopedCompletionStore } from '../../global-state/use-scoped-completion-store';
import { panelModeManager, requestSidebarHandoffAndWait } from '../../global-state/panel-mode';
import { CodeBlock } from '../../docs-retrieval';
import { testIds } from '../../constants/testIds';
import { logger } from '../../lib/logging';
import { useAssistantBlockValue } from '../../integrations/assistant-integration';
import { getTrackedStepRootAttributes } from './tracked-step-root-attributes';

export interface CodeBlockStepProps {
  code: string;
  language?: string;
  refTarget: string;
  requirements?: ConditionInput;
  objectives?: ConditionInput;
  skippable?: boolean;
  hints?: string;
  children?: React.ReactNode;
  onComplete?: () => void;
  disabled?: boolean;
  className?: string;

  stepId?: string;
  isEligibleForChecking?: boolean;
  isCurrentlyExecuting?: boolean;
  onStepComplete?: (stepId: string) => void;
  resetTrigger?: number;

  stepIndex?: number;
  totalSteps?: number;
  sectionId?: string;
  sectionTitle?: string;

  /** Resolved step/milestone/course location for the full-screen -> sidebar handoff. See interactive-engine/interactive.hook.ts. */
  fullScreenFallbackLocation?: string;
}

let codeBlockStepCounter = 0;

export function resetCodeBlockStepCounter(): void {
  codeBlockStepCounter = 0;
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
  codeBlock: css({
    '&.code-block': {
      margin: theme.spacing(0, 0, 1),
    },
  }),
  actions: css({
    display: 'flex',
    flexWrap: 'wrap',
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
  feedback: css({
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.success.text,
  }),
  errorMessage: css({
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.error.text,
    marginTop: theme.spacing(0.5),
  }),
});

export const CodeBlockStep = forwardRef<
  { executeStep: () => Promise<boolean>; markSkipped?: () => void },
  CodeBlockStepProps
>(
  (
    {
      code,
      language = 'javascript',
      refTarget,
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
      fullScreenFallbackLocation,
    },
    ref
  ) => {
    const generatedStepIdRef = useRef<string | undefined>(undefined);
    if (!generatedStepIdRef.current) {
      codeBlockStepCounter += 1;
      generatedStepIdRef.current = `code-block-step-${codeBlockStepCounter}`;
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

    const [isShowRunning, setIsShowRunning] = useState(false);
    const [isInsertRunning, setIsInsertRunning] = useState(false);
    const [insertError, setInsertError] = useState<string | null>(null);

    const assistantBlockValue = useAssistantBlockValue();

    const [currentCode, setCurrentCode] = useState(assistantBlockValue?.customizedValue ?? code);

    useEffect(() => {
      const customizedValue = assistantBlockValue?.customizedValue;
      if (customizedValue !== null && customizedValue !== undefined) {
        setCurrentCode(customizedValue);
      } else {
        setCurrentCode(code);
      }
    }, [assistantBlockValue?.customizedValue, code]);

    const { executeInteractiveAction } = useInteractiveElements();

    const { markStepCompleted, resetStep } = useScopedCompletionStore();
    const { completed: storedCompleted } = useStepCompletion(renderedStepId, sectionId);
    const isStandalone = !onStepComplete;
    const isCompleted = storedCompleted;

    useMemo(() => {
      validateInteractiveRequirements({ requirements, stepId: renderedStepId }, 'CodeBlockStep');
    }, [requirements, renderedStepId]);

    const checker = useStepChecker({
      requirements: requirements || '',
      objectives: objectives || '',
      hints,
      targetAction: 'noop',
      refTarget,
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
        setInsertError(null);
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
        { targetAction: 'code-block', interactionLocation: 'code_block_step', skipReason: 'requirements_unmet' },
        analyticsStepMeta
      );
    }, [isCompleted, markComplete, analyticsStepMeta]);

    const handleShowMe = useCallback(async () => {
      if (isShowRunning) {
        return;
      }
      recordGuideAction();
      reportAppInteraction(
        UserInteraction.ShowMeButtonClick,
        buildInteractiveStepProperties(
          { target_action: 'code_block', ref_target: refTarget, interaction_location: 'code_block_step' },
          analyticsStepMeta
        )
      );
      setIsShowRunning(true);
      try {
        await executeInteractiveAction({
          targetAction: 'highlight',
          refTarget,
          buttonType: 'show',
          fullScreenFallbackLocation,
        });
      } catch (err) {
        logger.error('[CodeBlockStep] Show me failed', { error: err });
      } finally {
        setIsShowRunning(false);
      }
    }, [refTarget, isShowRunning, executeInteractiveAction, fullScreenFallbackLocation, analyticsStepMeta]);

    // Insert bypasses executeInteractiveAction, so it must hand off from full screen itself.
    const handOffFromFullScreenIfNeeded = useCallback(async () => {
      if (panelModeManager.getMode() === 'fullscreen') {
        await requestSidebarHandoffAndWait({ targetPath: fullScreenFallbackLocation });
      }
    }, [fullScreenFallbackLocation]);

    const handleInsert = useCallback(async () => {
      recordGuideAction();
      reportAppInteraction(
        UserInteraction.DoItButtonClick,
        buildInteractiveStepProperties(
          { target_action: 'code_block', ref_target: refTarget, interaction_location: 'code_block_step' },
          analyticsStepMeta
        )
      );
      setIsInsertRunning(true);
      setInsertError(null);
      try {
        await handOffFromFullScreenIfNeeded();
        const result = await clearAndInsertCode(refTarget, currentCode);
        if (result.success) {
          markComplete();
        } else {
          setInsertError(result.error || 'Failed to insert code');
        }
      } catch (err) {
        logger.error('[CodeBlockStep] Insert failed', { error: err });
        setInsertError(err instanceof Error ? err.message : 'Insert failed');
      } finally {
        setIsInsertRunning(false);
      }
    }, [currentCode, refTarget, markComplete, handOffFromFullScreenIfNeeded, analyticsStepMeta]);

    useImperativeHandle(
      ref,
      () => ({
        executeStep: async () => {
          if (isCompleted) {
            return true;
          }
          await handOffFromFullScreenIfNeeded();
          const result = await clearAndInsertCode(refTarget, currentCode);
          if (result.success) {
            markComplete();
            return true;
          }
          return false;
        },
        markSkipped: () => {
          markComplete();
        },
      }),
      [isCompleted, currentCode, refTarget, markComplete, handOffFromFullScreenIfNeeded]
    );

    const isEnabled = checker.isEnabled && !disabled;
    const styles = useStyles2(getStyles);

    let stepState: StepStateValue = STEP_STATES.IDLE;
    if (isCompleted) {
      stepState = STEP_STATES.COMPLETED;
    } else if (isInsertRunning || isShowRunning || isCurrentlyExecuting) {
      stepState = STEP_STATES.EXECUTING;
    } else if (insertError) {
      stepState = STEP_STATES.ERROR;
    } else if (checker.isChecking) {
      stepState = STEP_STATES.CHECKING;
    } else if (!isEnabled) {
      stepState = STEP_STATES.REQUIREMENTS_UNMET;
    }

    const containerClasses = [
      'interactive-step interactive-code-block-step',
      isCompleted && 'completed',
      (isInsertRunning || isShowRunning || isCurrentlyExecuting) && 'executing',
      !isEnabled && styles.disabled,
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        className={containerClasses}
        {...getTrackedStepRootAttributes('codeblock', renderedStepId)}
        data-test-step-state={stepState}
        data-test-skippable={skippable}
        data-testid={testIds.codeBlock.step(renderedStepId)}
      >
        {children && <div className={styles.content}>{children}</div>}

        <CodeBlock code={currentCode} language={language} showCopy={false} className={styles.codeBlock} />

        {!isEnabled && !isCompleted && checker.explanation && (
          <div className={styles.requirementMessage} data-testid={testIds.interactive.requirementCheck(renderedStepId)}>
            {checker.explanation}
            {skippable && (
              <Button
                size="sm"
                variant="secondary"
                fill="text"
                onClick={handleSkip}
                data-testid={testIds.interactive.skipButton(renderedStepId)}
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
              onClick={handleShowMe}
              disabled={isShowRunning}
              tooltip="Highlight the target code editor"
              data-testid={testIds.codeBlock.showMeButton(renderedStepId)}
            >
              {isShowRunning ? 'Showing...' : 'Show me'}
            </Button>

            <Button
              size="sm"
              variant="primary"
              icon="arrow-right"
              iconPlacement="right"
              onClick={handleInsert}
              disabled={isInsertRunning}
              tooltip="Clear editor and insert code"
              data-testid={testIds.codeBlock.insertButton(renderedStepId)}
            >
              {isInsertRunning ? 'Inserting...' : 'Insert'}
            </Button>
          </div>
        )}

        {insertError && !isCompleted && (
          <div className={styles.errorMessage} data-testid={testIds.interactive.errorMessage(renderedStepId)}>
            {insertError}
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

CodeBlockStep.displayName = 'CodeBlockStep';
