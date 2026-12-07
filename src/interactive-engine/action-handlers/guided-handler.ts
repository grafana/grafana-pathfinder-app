import { resolveWithRetry } from '../../lib/dom/selector-retry';
import { sleep } from '../../lib/async-utils';
import { InteractiveStateManager } from '../interactive-state-manager';
import { NavigationManager, type CommentBoxStepInfo } from '../navigation-manager';
import { INTERACTIVE_COMMENT_PROGRESS_BAR_CLASS } from '../constants';
import { InteractiveElementData } from '../../types/interactive.types';
import {
  describeElement,
  querySelectorAllEnhanced,
  findButtonByText,
  isElementVisible,
  resolveSelector,
} from '../../lib/dom';
import { logger } from '../../lib/logging';
import { withFaroUserAction } from '../../lib/faro';
import { createInteractionName, UserInteraction } from '../../lib/analytics';
import { type CompletionResult, outcomeFromCompletionResult } from '../outcome-classifier';
import { isCssSelector } from '../../lib/dom/selector-detector';
import { parseTargetState, resolveStateSource, satisfiesTargetState } from '../../lib/dom/toggle-state';
import {
  type AuthoredGuidedAction,
  type GuidedDomActionType,
  isGuidedDomActionType,
} from '../../types/interactive-actions.types';
import { INTERACTIVE_CONFIG } from '../../constants/interactive-config';
import { sanitizeDocumentationHTML } from '../../security/html-sanitizer';
import { matchFormValue } from '../auto-completion/action-matcher';
import { applyE2ECommentBoxAttributes } from '../e2e-attributes';
import { commentForTargetState } from './toggle-click';
import { assertExhaustive } from '../../lib/assert-exhaustive';
import { toAnalyticsValue } from '../../lib/analytics-values';

export type { CompletionResult };

interface ActiveListener {
  target: EventTarget;
  type: string;
  handler: EventListener;
  options?: AddEventListenerOptions;
}

interface GuidedStepArbiter {
  promise: Promise<CompletionResult>;
  settle: (result: CompletionResult, beforeSettle?: () => void) => Promise<CompletionResult>;
  getResult: () => CompletionResult | null;
}

let nextGuidedRunId = 0;

export class GuidedHandler {
  private activeListeners: ActiveListener[] = [];
  private pendingTimeouts: Array<ReturnType<typeof setTimeout>> = [];
  private pendingIntervals: Array<ReturnType<typeof setInterval>> = [];
  private runController: AbortController | null = null;
  private runId = '';
  private noopComment: HTMLElement | null = null;
  private highlightedTarget: HTMLElement | null = null;
  private currentAbortController: AbortController | null = null;
  private completedSteps: number[] = [];
  private currentCommentBox: HTMLElement | null = null;
  private completedCommentBox: HTMLElement | null = null;

  constructor(
    private stateManager: InteractiveStateManager,
    private navigationManager: NavigationManager,
    private waitForReactUpdates: () => Promise<void>
  ) {}

  /**
   * Execute a sequence of guided steps where user manually performs each action
   */
  async execute(data: InteractiveElementData, performGuided: boolean): Promise<void> {
    this.stateManager.setState(data, 'running');

    try {
      // Show mode not applicable for guided - it's inherently a "show and wait" pattern
      if (!performGuided) {
        await this.waitForReactUpdates();
        this.stateManager.setState(data, 'completed');
        return;
      }

      // Guided mode is handled by the component itself
      // This handler is just for compatibility with the action system
      await this.waitForReactUpdates();
      this.stateManager.setState(data, 'completed');
    } catch (error) {
      this.stateManager.handleError(error as Error, 'GuidedHandler', data, false);
    }
  }

  resetProgress(completedCount = 0): void {
    this.completedSteps = Array.from({ length: completedCount }, (_, index) => index);
  }
  async executeGuidedStep(
    action: AuthoredGuidedAction,
    stepIndex: number,
    totalSteps: number,
    timeout: number = INTERACTIVE_CONFIG.guided.stepTimeout,
    onActionCompleted?: () => void,
    options?: { signal?: AbortSignal; revalidate?: () => Promise<boolean> }
  ): Promise<CompletionResult> {
    if (this.runController) {
      return 'error';
    }
    document.querySelectorAll('.interactive-comment-box[data-guided-state="completed"]').forEach((box) => box.remove());
    if (stepIndex === 0) {
      this.resetProgress();
    }
    const controller = new AbortController();
    const cancel = () => this.cancel();
    try {
      this.runId = `guided-${++nextGuidedRunId}`;
      this.runController = controller;
      options?.signal?.addEventListener('abort', cancel, { once: true });
      if (options?.signal?.aborted) {
        controller.abort();
      }
      return await withFaroUserAction(
        createInteractionName(UserInteraction.DoItButtonClick),
        {
          target_action: toAnalyticsValue(action.targetAction),
          ref_target: action.refTarget ?? '',
          step_index: stepIndex,
          total_steps: totalSteps,
        },
        () => this.runGuidedStep(action, stepIndex, totalSteps, timeout, onActionCompleted, options?.revalidate),
        // Internal waits are bounded by `timeout`; the margin only catches a hung step.
        timeout + 10_000,
        { critical: true, outcomeFrom: outcomeFromCompletionResult }
      );
    } finally {
      options?.signal?.removeEventListener('abort', cancel);
      if (this.runController === controller) {
        this.runController = null;
      }
    }
  }

  private createGuidedStepArbiter(): GuidedStepArbiter {
    let result: CompletionResult | null = null;
    let resolvePromise!: (result: CompletionResult) => void;
    const promise = new Promise<CompletionResult>((resolve) => {
      resolvePromise = resolve;
    });

    return {
      promise,
      settle: async (nextResult, beforeSettle) => {
        if (result !== null) {
          return result;
        }

        result = nextResult;
        try {
          beforeSettle?.();
        } catch (error) {
          logger.error('Guided completion callback failed', { error });
          result = 'error';
        }

        resolvePromise(result);
        return result;
      },
      getResult: () => result,
    };
  }

  private async runGuidedStep(
    action: AuthoredGuidedAction,
    stepIndex: number,
    totalSteps: number,
    timeout: number,
    onActionCompleted?: () => void,
    revalidate?: () => Promise<boolean>
  ): Promise<CompletionResult> {
    const signal = this.runController!.signal;
    const deadline = Date.now() + timeout;
    let recoveryDeadline: number | undefined;
    let arbiter = this.createGuidedStepArbiter();
    try {
      this.cleanupListeners();
      this.completedCommentBox?.remove();
      this.completedCommentBox = null;
      this.currentCommentBox = null;
      signal.throwIfAborted();
      if (action.targetAction === 'noop') {
        if (revalidate && !(await revalidate())) {
          return this.finishGuidedStep('error', stepIndex, totalSteps);
        }
        signal.throwIfAborted();
        return await this.executeNoopStep(action, stepIndex, totalSteps, timeout);
      }
      if (!isGuidedDomActionType(action.targetAction)) {
        logger.warn('Guided handler cannot drive this action', { targetAction: action.targetAction });
        return this.finishGuidedStep(action.isSkippable ? 'skipped' : 'error', stepIndex, totalSteps);
      }
      if (!action.refTarget) {
        return this.finishGuidedStep('error', stepIndex, totalSteps);
      }
      await this.expandNavigationParentIfNeeded(action.refTarget);
      if (action.lazyRender) {
        await resolveWithRetry(action.refTarget, action.targetAction, {
          delays: [],
          lazyRender: true,
          scrollContainer: action.scrollContainer,
          signal,
        });
      }
      while (!signal.aborted) {
        arbiter = this.createGuidedStepArbiter();
        const remaining = Math.min(deadline, recoveryDeadline ?? deadline) - Date.now();
        if (remaining <= 0) {
          return this.finishGuidedStep(recoveryDeadline ? 'error' : 'timeout', stepIndex, totalSteps);
        }
        let target: HTMLElement;
        try {
          target = await this.findTargetElementWithRetry(
            action.refTarget,
            action.targetAction,
            remaining,
            recoveryDeadline ? 100 : INTERACTIVE_CONFIG.guided.retryInterval,
            !recoveryDeadline && action.isSkippable === true,
            signal,
            recoveryDeadline !== undefined,
            revalidate
          );
        } catch (_error) {
          if (signal.aborted) {
            return this.finishGuidedStep('cancelled', stepIndex, totalSteps);
          }
          return this.finishGuidedStep(
            !recoveryDeadline && action.isSkippable ? 'skipped' : 'error',
            stepIndex,
            totalSteps
          );
        }
        signal.throwIfAborted();
        await this.prepareElement(target);
        signal.throwIfAborted();
        if (revalidate && !(await revalidate())) {
          return this.finishGuidedStep('error', stepIndex, totalSteps);
        }
        signal.throwIfAborted();
        recoveryDeadline = undefined;
        let lostTarget = false;
        this.createCompletionListener(
          action,
          action.targetAction,
          target,
          Math.max(0, deadline - Date.now()),
          arbiter,
          onActionCompleted
        );
        const onAbort = () => arbiter.settle('cancelled');
        signal.addEventListener('abort', onAbort, { once: true });
        this.activeListeners.push({ target: signal, type: 'abort', handler: onAbort });
        const watch = setInterval(() => {
          if (!target.isConnected && arbiter.getResult() === null) {
            lostTarget = true;
            arbiter.settle('error');
          }
        }, INTERACTIVE_CONFIG.guided.connectivityCheckInterval);
        this.pendingIntervals.push(watch);
        if (action.isSkippable) {
          this.createSkipListener(stepIndex, arbiter);
        }
        this.createCancelListener(stepIndex, arbiter);
        try {
          await this.highlightTarget(
            target,
            action.targetAction,
            stepIndex,
            totalSteps,
            commentForTargetState(action.targetComment, target, action.targetState),
            action.isSkippable,
            action.formHint,
            action.targetValue,
            action.refTarget
          );
        } catch (error) {
          if (target.isConnected || signal.aborted || arbiter.getResult() === 'completed') {
            throw error;
          }
          lostTarget = true;
          arbiter.settle('error');
        }
        signal.throwIfAborted();
        const result = await arbiter.promise;
        this.finishGuidedStep(result, stepIndex, totalSteps);
        if (!lostTarget || signal.aborted) {
          return signal.aborted && result !== 'completed' ? 'cancelled' : result;
        }
        recoveryDeadline = Math.min(deadline, Date.now() + 5000);
        this.navigationManager.showNoopComment('The page changed. Looking for this step again…', () => this.cancel());
      }
      return this.finishGuidedStep('cancelled', stepIndex, totalSteps);
    } catch (error) {
      const settled = arbiter.getResult();
      if (settled === 'completed' || settled === 'skipped') {
        return this.finishGuidedStep(settled, stepIndex, totalSteps);
      }
      if (!signal.aborted) {
        logger.error('Guided setup failed', { error });
      }
      return this.finishGuidedStep(signal.aborted ? 'cancelled' : 'error', stepIndex, totalSteps);
    }
  }

  // A user-performed final action dismisses the box; Skip and a continued final noop keep it.
  private finishGuidedStep(
    result: CompletionResult,
    stepIndex: number,
    totalSteps: number,
    retainOnCompletion = false
  ): CompletionResult {
    const successful = result === 'completed' || result === 'skipped';
    if (successful && !this.completedSteps.includes(stepIndex)) {
      this.completedSteps.push(stepIndex);
    }
    const retainDoneBox = result === 'skipped' || (result === 'completed' && retainOnCompletion);
    const completedBox = retainDoneBox && stepIndex === totalSteps - 1 ? this.prepareCompletedBox() : null;
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
    try {
      this.cleanupListeners(true);
    } catch (error) {
      logger.error('Guided cleanup failed', { error });
    }
    if (completedBox) {
      document.body.appendChild(completedBox);
      this.completedCommentBox = completedBox;
      completedBox.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    }
    return result;
  }

  /**
   * Execute a noop step - informational step with no target element
   * Shows a comment box and waits for user to click "Continue" or skip
   */
  private async executeNoopStep(
    action: AuthoredGuidedAction,
    stepIndex: number,
    totalSteps: number,
    timeout: number
  ): Promise<CompletionResult> {
    this.cleanupListeners();
    const arbiter = this.createGuidedStepArbiter();
    this.currentAbortController = new AbortController();
    const signal = this.currentAbortController.signal;
    if (action.isSkippable) {
      this.createSkipListener(stepIndex, arbiter);
    }
    this.createCancelListener(stepIndex, arbiter);
    const completionPromise = this.createNoopCompletionListener(stepIndex, timeout);
    void completionPromise.then((result) => void arbiter.settle(result));
    const handleAbort = () => {
      void arbiter.settle('cancelled');
    };
    signal.addEventListener('abort', handleAbort, { once: true });
    this.activeListeners.push({
      target: signal,
      type: 'abort',
      handler: handleAbort,
      options: { once: true },
    });
    await this.showNoopCommentBox(
      stepIndex,
      totalSteps,
      action.targetComment || 'Complete this step to continue',
      action.isSkippable
    );
    return this.finishGuidedStep(await arbiter.promise, stepIndex, totalSteps, true);
  }

  /**
   * Create a completion listener for noop steps - listens for "Continue" button click
   */
  private createNoopCompletionListener(stepIndex: number, timeout: number): Promise<CompletionResult> {
    return new Promise<CompletionResult>((resolve) => {
      const handleContinue = (event: Event) => {
        const customEvent = event as CustomEvent<{ stepIndex: number; runId?: string }>;
        if (
          (customEvent.detail?.runId === undefined || customEvent.detail.runId === this.runId) &&
          customEvent.detail?.stepIndex === stepIndex
        ) {
          resolve('completed');
        }
      };

      document.addEventListener('guided-noop-continue', handleContinue);
      this.activeListeners.push({
        target: document,
        type: 'guided-noop-continue',
        handler: handleContinue,
      });

      const timeoutId = setTimeout(() => resolve('timeout'), timeout);
      this.pendingTimeouts.push(timeoutId);
    });
  }

  /**
   * Show a comment box for noop steps (no element highlight)
   */
  private async showNoopCommentBox(
    stepIndex: number,
    totalSteps: number,
    comment: string,
    isSkippable?: boolean
  ): Promise<void> {
    const runId = this.runId;
    this.navigationManager.clearOwnedHighlights();

    const commentBox = document.createElement('div');
    commentBox.className = 'interactive-comment-box';
    commentBox.setAttribute('data-position', 'center');
    commentBox.setAttribute('data-ready', 'true');
    commentBox.setAttribute('data-noop', 'true');

    // Apply E2E testing contract attributes
    applyE2ECommentBoxAttributes(commentBox, {
      actionType: 'noop',
    });

    const content = document.createElement('div');
    content.className = 'interactive-comment-content interactive-comment-glow';

    const stepsContainer = document.createElement('div');
    stepsContainer.className = 'interactive-comment-steps-list';
    for (let i = 0; i < totalSteps; i++) {
      const stepItem = document.createElement('div');
      stepItem.className = 'interactive-comment-step-item';
      if (this.completedSteps.includes(i)) {
        stepItem.classList.add('interactive-comment-step-completed');
      }
      if (i === stepIndex) {
        stepItem.classList.add('interactive-comment-step-current');
      }
      stepsContainer.appendChild(stepItem);
    }

    const logoContainer = document.createElement('div');
    logoContainer.className = 'interactive-comment-logo';
    const logo = document.createElement('img');
    logo.src = 'public/plugins/grafana-pathfinder-app/img/logo.svg';
    logo.alt = 'Interactive learning';
    logoContainer.appendChild(logo);

    const textContainer = document.createElement('div');
    textContainer.className = 'interactive-comment-text';
    // eslint-disable-next-line no-restricted-syntax -- Sanitized with DOMPurify via sanitizeDocumentationHTML (F5)
    textContainer.innerHTML = sanitizeDocumentationHTML(comment);

    const contentWrapper = document.createElement('div');
    contentWrapper.className = 'interactive-comment-wrapper';
    contentWrapper.appendChild(logoContainer);
    contentWrapper.appendChild(textContainer);

    const buttonContainer = document.createElement('div');
    buttonContainer.className = 'interactive-comment-buttons';

    const continueButton = document.createElement('button');
    continueButton.className = 'interactive-comment-skip-btn'; // Reuse skip button styling
    continueButton.textContent = 'Continue →';
    continueButton.style.backgroundColor = '#3871dc'; // Primary color
    continueButton.onclick = () => {
      document.dispatchEvent(new CustomEvent('guided-noop-continue', { detail: { stepIndex, runId } }));
    };
    buttonContainer.appendChild(continueButton);

    if (isSkippable) {
      const skipButton = document.createElement('button');
      skipButton.className = 'interactive-comment-skip-btn';
      skipButton.textContent = 'Skip';
      skipButton.onclick = () => {
        document.dispatchEvent(new CustomEvent('guided-step-skipped', { detail: { stepIndex, runId } }));
      };
      buttonContainer.appendChild(skipButton);
    }

    const cancelButton = document.createElement('button');
    cancelButton.className = 'interactive-comment-cancel-btn';
    cancelButton.textContent = 'Cancel';
    cancelButton.onclick = () => {
      document.dispatchEvent(new CustomEvent('guided-step-cancelled', { detail: { stepIndex, runId } }));
    };
    buttonContainer.appendChild(cancelButton);

    content.appendChild(stepsContainer);
    content.appendChild(contentWrapper);
    content.appendChild(buttonContainer);
    commentBox.appendChild(content);

    document.body.appendChild(commentBox);
    this.currentCommentBox = commentBox;
    this.noopComment = commentBox;
  }

  /**
   * Find target element with retry logic - keeps trying every retryInterval until timeout
   * @param skipRetryOnFailure - If true, throw immediately on first failure (for skippable steps)
   */
  private async findTargetElementWithRetry(
    selector: string,
    actionType: GuidedDomActionType,
    timeout: number,
    retryInterval: number,
    skipRetryOnFailure = false,
    signal?: AbortSignal,
    recovering = false,
    prepareTarget?: () => Promise<boolean>
  ): Promise<HTMLElement> {
    const startTime = Date.now();
    let attemptCount = 0;
    let preparedTarget = false;

    while (Date.now() - startTime < timeout) {
      signal?.throwIfAborted();
      attemptCount++;
      try {
        if (recovering) {
          const resolved = resolveSelector(selector);
          const matches =
            actionType === 'button' && !isCssSelector(resolved)
              ? findButtonByText(resolved)
              : querySelectorAllEnhanced(resolved).elements;
          if (matches.length !== 1 || !matches[0]?.isConnected) {
            throw new Error('Target replacement is missing or ambiguous');
          }
        }
        const element = await this.findTargetElement(selector, actionType);
        return element;
      } catch (error) {
        if (!preparedTarget && prepareTarget) {
          preparedTarget = true;
          // A failed check can still repair prerequisites without ending target discovery.
          await prepareTarget();
          signal?.throwIfAborted();
          continue;
        }
        const elapsed = Date.now() - startTime;
        const remaining = timeout - elapsed;

        // For skippable steps, fail immediately on first attempt - don't retry
        if (skipRetryOnFailure) {
          throw error;
        }

        if (remaining <= 0) {
          logger.error(`Element not found after ${attemptCount} attempts (${elapsed}ms): ${selector}`, {
            selector,
            action_type: actionType,
            attempt_count: attemptCount,
            elapsed_ms: elapsed,
          });
          throw error;
        }
        // Wait before retrying, but don't exceed timeout
        await sleep(Math.min(retryInterval, remaining), signal);
      }
    }

    throw new Error(`Timeout finding element: ${selector}`);
  }

  private async expandNavigationParentIfNeeded(selector: string): Promise<void> {
    const targetHref = this.getNavigationTargetHref(selector);
    if (!targetHref) {
      return;
    }

    await this.navigationManager.expandParentNavigationSection(targetHref);
  }

  private getNavigationTargetHref(selector: string): string | undefined {
    const resolvedSelector = resolveSelector(selector);
    const navigationMenuItemMatch = resolvedSelector.match(
      /a\[data-testid=['"]data-testid Nav menu item['"]\]\[href=['"]([^'"]+)['"]\]/
    );

    return navigationMenuItemMatch?.[1];
  }

  /**
   * Find target element using action-specific logic
   * Buttons support both CSS selectors and text matching with intelligent detection
   * Formfill targets form elements (input, textarea, select)
   */
  private async findTargetElement(selector: string, actionType: GuidedDomActionType): Promise<HTMLElement> {
    let targetElements: HTMLElement[];

    // Resolve grafana: prefix if present
    const resolvedSelector = resolveSelector(selector);

    // For button actions, try CSS selector first if it looks like one, then fall back to text
    if (actionType === 'button') {
      // Try CSS selector first if it looks like one
      if (isCssSelector(resolvedSelector)) {
        try {
          const enhancedResult = querySelectorAllEnhanced(resolvedSelector);
          targetElements = enhancedResult.elements.filter(
            (el) => el.tagName === 'BUTTON' || el.getAttribute('role') === 'button'
          );

          if (targetElements.length > 0) {
            if (targetElements.length > 1) {
              logger.warn(`Multiple buttons found matching selector: ${resolvedSelector}, using first button`);
            }
            return targetElements[0]!;
          }
        } catch (error) {
          logger.warn(`Button selector matching failed for "${resolvedSelector}", trying text match`, { error });
        }
      }

      // Fall back to text matching (existing behavior)
      try {
        targetElements = findButtonByText(resolvedSelector);
        if (targetElements.length > 0) {
          if (targetElements.length > 1) {
            logger.warn(`Multiple buttons found matching text: ${resolvedSelector}, using first button`);
          }
          return targetElements[0]!;
        }
      } catch (error) {
        // Fall through to enhanced selector as last resort
        logger.warn(`findButtonByText failed for "${resolvedSelector}", trying enhanced selector`, { error });
      }
    }

    // For formfill actions, find form elements (input, textarea, select)
    if (actionType === 'formfill') {
      const enhancedResult = querySelectorAllEnhanced(resolvedSelector);
      const formElements = enhancedResult.elements.filter((el) => {
        const tag = el.tagName.toLowerCase();
        return tag === 'input' || tag === 'textarea' || tag === 'select';
      });

      if (formElements.length > 0) {
        if (formElements.length > 1) {
          logger.warn(`Multiple form elements found matching selector: ${resolvedSelector}, using first element`);
        }
        return formElements[0]!;
      }

      // Try to find form element inside the matched element
      const container = enhancedResult.elements[0];
      if (container) {
        const nestedInput = container.querySelector('input:not([type="hidden"]), textarea, select');
        if (nestedInput instanceof HTMLElement) {
          return nestedInput;
        }
      }
    }

    // Fallback to enhanced selector for all action types
    const enhancedResult = querySelectorAllEnhanced(resolvedSelector);
    targetElements = enhancedResult.elements;

    if (targetElements.length === 0) {
      throw new Error(`No elements found matching selector: ${resolvedSelector}`);
    }

    if (targetElements.length > 1) {
      const visibleRadio = targetElements.find((element) => {
        if (!element.closest('[role="radiogroup"]')) {
          return false;
        }
        for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
          if (getComputedStyle(ancestor).display === 'none') {
            return false;
          }
        }
        return true;
      });
      if (visibleRadio) {
        return visibleRadio;
      }
      logger.warn(`Multiple elements found matching selector: ${resolvedSelector}, using first element`);
    }

    return targetElements[0]!;
  }

  /**
   * Prepare element for interaction (scroll, open navigation)
   */
  private async prepareElement(targetElement: HTMLElement): Promise<void> {
    // Validate visibility before interaction
    if (!isElementVisible(targetElement)) {
      logger.warn('Target element is not visible', { targetElement: describeElement(targetElement) });
      // Continue anyway (non-breaking)
    }

    await this.navigationManager.ensureNavigationOpen(targetElement);
    await this.navigationManager.ensureElementVisible(targetElement);
  }

  /**
   * Highlight target element with action-specific messaging
   */
  private async highlightTarget(
    element: HTMLElement,
    actionType: GuidedDomActionType,
    stepIndex: number,
    totalSteps: number,
    customComment?: string,
    isSkippable?: boolean,
    formHint?: string, // Hint for formfill validation
    targetValue?: string, // Target value for data-test-target-value attribute
    refTarget?: string // E2E contract: selector for current target (data-test-refTarget)
  ): Promise<void> {
    const runId = this.runId;
    // Use custom comment if provided, otherwise generate default message
    const message = customComment || this.getActionMessage(actionType);

    const stepInfo: CommentBoxStepInfo = {
      current: stepIndex,
      total: totalSteps,
      completedSteps: [...this.completedSteps], // Copy to avoid mutations
      progress: 'performed',
    };

    // Create skip callback if step is skippable
    const skipCallback = isSkippable
      ? () => {
          // Dispatch skip event when skip button is clicked
          const skipEvent = new CustomEvent('guided-step-skipped', {
            detail: { stepIndex, runId },
          });
          document.dispatchEvent(skipEvent);
        }
      : undefined;

    // Create cancel callback - always available during guided execution
    const cancelCallback = () => {
      // Dispatch cancel event when cancel button is clicked
      const cancelEvent = new CustomEvent('guided-step-cancelled', {
        detail: { stepIndex, runId },
      });
      document.dispatchEvent(cancelEvent);
    };

    // Use existing highlight system with persistent highlight
    // Disable auto-cleanup for guided mode - highlights should only clear when step completes
    // Skip animations after first step for smooth transitions
    await this.navigationManager.highlightWithComment(
      element,
      message,
      false,
      stepInfo,
      skipCallback,
      cancelCallback,
      undefined, // No next callback for guided mode
      undefined, // No previous callback for guided mode
      {
        signal: this.runController?.signal,
        skipAnimations: stepIndex > 0, // Instant transitions after first step
        actionType: actionType, // Pass action type for data-test-action attribute
        targetValue: targetValue, // Pass target value for data-test-target-value attribute
        refTarget: refTarget, // E2E contract: selector for current target
      }
    );

    this.currentCommentBox = this.navigationManager.getOwnedCommentBox();

    // Add a persistent highlight class that won't auto-remove
    this.runController?.signal.throwIfAborted();
    element.classList.add('interactive-guided-active');
    this.highlightedTarget = element;
  }

  /**
   * Generate user-friendly message for each action type
   */
  private getActionMessage(actionType: GuidedDomActionType): string {
    // Step number is now shown in checkbox list, so just show the instruction
    switch (actionType) {
      case 'hover':
        return 'Hover your mouse over this element';
      case 'button':
        return 'Click this element';
      case 'highlight':
        return 'Click this element';
      case 'formfill':
        return 'Fill in this form field';
      default:
        return 'Interact with this element';
    }
  }

  private createCompletionListener(
    action: AuthoredGuidedAction,
    actionType: GuidedDomActionType,
    targetElement: HTMLElement,
    timeout: number,
    arbiter: GuidedStepArbiter,
    onActionCompleted?: () => void
  ): void {
    this.currentAbortController = new AbortController();
    const signal = this.currentAbortController.signal;
    // Do not click an already-satisfied toggle away from its target state.
    if (actionType === 'button' || actionType === 'highlight') {
      const target = parseTargetState(action.targetState);
      if (target && satisfiesTargetState(resolveStateSource(targetElement, target), target) === true) {
        void arbiter.settle('completed');
        return;
      }
    }

    const completionPromise = this.attachCompletionListener(
      actionType,
      targetElement,
      signal,
      arbiter,
      action.targetValue,
      action.formHint,
      action.validateInput,
      onActionCompleted
    );
    void completionPromise.then(
      (result) => void arbiter.settle(result),
      (error) => {
        logger.error('Guided completion listener failed', { error });
        void arbiter.settle('error');
      }
    );

    const timeoutId = setTimeout(() => void arbiter.settle('timeout'), timeout);
    this.pendingTimeouts.push(timeoutId);
    const handleAbort = () => {
      void arbiter.settle('cancelled');
    };
    signal.addEventListener('abort', handleAbort, { once: true });
    this.activeListeners.push({
      target: signal,
      type: 'abort',
      handler: handleAbort,
      options: { once: true },
    });
  }

  private createSkipListener(stepIndex: number, arbiter: GuidedStepArbiter): void {
    const runId = this.runId;
    const handleSkip = (event: Event) => {
      const customEvent = event as CustomEvent<{ stepIndex: number; runId?: string }>;
      if (
        (customEvent.detail.runId === undefined || customEvent.detail.runId === runId) &&
        customEvent.detail.stepIndex === stepIndex
      ) {
        void arbiter.settle('skipped');
      }
    };

    document.addEventListener('guided-step-skipped', handleSkip);
    this.activeListeners.push({
      target: document,
      type: 'guided-step-skipped',
      handler: handleSkip,
    });
  }

  private createCancelListener(stepIndex: number, arbiter: GuidedStepArbiter): void {
    const runId = this.runId;
    const handleCancel = (event: Event) => {
      const customEvent = event as CustomEvent<{ stepIndex: number; runId?: string }>;
      if (
        (customEvent.detail.runId === undefined || customEvent.detail.runId === runId) &&
        customEvent.detail.stepIndex === stepIndex
      ) {
        void arbiter.settle('cancelled');
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void arbiter.settle('cancelled');
      }
    };

    document.addEventListener('guided-step-cancelled', handleCancel);
    document.addEventListener('keydown', handleKeyDown);
    this.activeListeners.push(
      {
        target: document,
        type: 'guided-step-cancelled',
        handler: handleCancel,
      },
      {
        target: document,
        type: 'keydown',
        handler: handleKeyDown as EventListener,
      }
    );
  }

  private async attachCompletionListener(
    actionType: GuidedDomActionType,
    element: HTMLElement,
    signal: AbortSignal,
    arbiter: GuidedStepArbiter,
    targetValue?: string,
    formHint?: string,
    validateInput?: boolean,
    onActionCompleted?: () => void
  ): Promise<CompletionResult> {
    switch (actionType) {
      case 'hover':
        return this.waitForHover(element, signal);
      case 'button':
      case 'highlight':
        return this.waitForClick(element, signal, arbiter, onActionCompleted);
      case 'formfill':
        return this.waitForFormfill(element, signal, targetValue, formHint, validateInput);
      default:
        assertExhaustive(actionType);
        return 'error';
    }
  }

  private async waitForHover(element: HTMLElement, signal: AbortSignal): Promise<CompletionResult> {
    return new Promise<CompletionResult>((resolve) => {
      let hoverTimeout: NodeJS.Timeout | null = null;
      let isResolved = false;
      const dwellTime = INTERACTIVE_CONFIG.guided.hoverDwell;
      const cleanup = (result: CompletionResult) => {
        if (isResolved) {
          return;
        }
        isResolved = true;
        if (hoverTimeout) {
          clearTimeout(hoverTimeout);
          hoverTimeout = null;
        }
        resolve(result);
      };

      const startDwellTimer = () => {
        if (hoverTimeout) {
          clearTimeout(hoverTimeout);
          hoverTimeout = null;
        }
        hoverTimeout = setTimeout(() => {
          cleanup('completed');
        }, dwellTime);
      };

      const handleMouseEnter = () => {
        if (!isResolved) {
          startDwellTimer();
        }
      };

      const handleMouseLeave = () => {
        if (hoverTimeout) {
          clearTimeout(hoverTimeout);
          hoverTimeout = null;
        }
      };

      element.addEventListener('mouseenter', handleMouseEnter);
      element.addEventListener('mouseleave', handleMouseLeave);
      this.activeListeners.push(
        { target: element, type: 'mouseenter', handler: handleMouseEnter },
        { target: element, type: 'mouseleave', handler: handleMouseLeave }
      );

      if (element.matches(':hover')) {
        startDwellTimer();
      }
      signal.addEventListener('abort', () => {
        cleanup('cancelled');
      });
    });
  }

  private async waitForClick(
    element: HTMLElement,
    signal: AbortSignal,
    arbiter: GuidedStepArbiter,
    onActionCompleted?: () => void
  ): Promise<CompletionResult> {
    return new Promise<CompletionResult>((resolve) => {
      let isResolved = false;
      const cleanup = (result: CompletionResult) => {
        if (isResolved) {
          return;
        }
        isResolved = true;
        resolve(result);
      };
      let completing = false;
      const complete = async () => {
        if (isResolved || completing) {
          return;
        }
        completing = true;
        try {
          cleanup(await arbiter.settle('completed', onActionCompleted));
        } catch (error) {
          logger.error('Guided completion failed', { error });
          cleanup('error');
        }
      };

      const handleClick = (event: Event) => {
        if (isResolved || completing || arbiter.getResult() !== null) {
          return;
        }

        const mouseEvent = event as MouseEvent;
        const clickedElement = mouseEvent.target as HTMLElement;

        const isTargetOrChild = element === clickedElement || element.contains(clickedElement);

        if (isTargetOrChild) {
          void complete();
          return;
        }

        const elementRect = element.getBoundingClientRect();
        const padding = 16;
        const clickX = mouseEvent.clientX;
        const clickY = mouseEvent.clientY;

        const isWithinBounds =
          clickX >= elementRect.left - padding &&
          clickX <= elementRect.right + padding &&
          clickY >= elementRect.top - padding &&
          clickY <= elementRect.bottom + padding;

        if (isWithinBounds) {
          if (element.isConnected) {
            element.click();
          }
          void complete();
        }
      };

      document.addEventListener('click', handleClick, { capture: true });
      this.activeListeners.push({
        target: document,
        type: 'click',
        handler: handleClick,
        options: { capture: true },
      });

      signal.addEventListener('abort', () => {
        cleanup('cancelled');
      });
    });
  }

  /**
   * Wait for user to fill a form field with valid content
   * Uses debounced validation with 2-second delay and regex pattern support
   *
   * @param element - The form input element to monitor
   * @param signal - AbortSignal for cancellation
   * @param targetValue - Expected value (may be regex pattern)
   * @param formHint - Hint to show when validation fails
   * @param validateInput - Enable strict validation (require targetValue match)
   */
  private async waitForFormfill(
    element: HTMLElement,
    signal: AbortSignal,
    targetValue?: string,
    formHint?: string,
    validateInput?: boolean
  ): Promise<CompletionResult> {
    return new Promise<CompletionResult>((resolve) => {
      let isResolved = false;
      let debounceTimer: NodeJS.Timeout | null = null;
      const DEBOUNCE_DELAY = 2000; // 2 second debounce
      const SUCCESS_ANIMATION_DELAY = 800; // Show success tick for 800ms

      // Centralized cleanup function
      const cleanup = (result: CompletionResult) => {
        if (isResolved) {
          return;
        }
        isResolved = true;
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        resolve(result);
      };

      // Get element value
      const getElementValue = (): string => {
        if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
          return element.value;
        }
        if (element instanceof HTMLSelectElement) {
          return element.value;
        }
        return element.textContent || '';
      };

      // Show success animation then complete
      const showSuccessAndComplete = () => {
        this.updateFormValidationFeedback(element, 'valid');
        const successTimeoutId = setTimeout(() => {
          if (!isResolved) {
            cleanup('completed');
          }
        }, SUCCESS_ANIMATION_DELAY);
        this.pendingTimeouts.push(successTimeoutId);
      };

      // Validate current value against expected
      const validateValue = () => {
        const currentValue = getElementValue();

        // Clear any previous feedback before checking
        this.clearFormValidationFeedback();

        // If validation is disabled (default), accept any non-empty value
        if (validateInput !== true) {
          if (currentValue.trim() !== '') {
            showSuccessAndComplete();
          }
          return;
        }

        // Strict validation enabled - require targetValue match
        // If no targetValue even with validation enabled, accept any non-empty
        if (!targetValue || targetValue === '') {
          if (currentValue.trim() !== '') {
            showSuccessAndComplete();
          }
          return;
        }

        // Show checking state briefly while validating
        this.updateFormValidationFeedback(element, 'checking');

        // Use matchFormValue which supports regex patterns
        const matchResult = matchFormValue(currentValue, targetValue);

        if (matchResult.isMatch) {
          // Show success animation before completing
          showSuccessAndComplete();
        } else {
          // Validation failed - update comment box with hint
          this.updateFormValidationFeedback(element, 'invalid', formHint || `Expected: ${matchResult.expectedPattern}`);
        }
      };

      // Handle input events with debounce
      const handleInput = () => {
        if (isResolved) {
          return;
        }

        // Clear existing timer
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }

        // Show "Checking..." while user is typing to indicate we're watching
        this.updateFormValidationFeedback(element, 'checking');

        // Start debounce timer - validate after user stops typing
        debounceTimer = setTimeout(() => {
          if (!isResolved) {
            validateValue();
          }
        }, DEBOUNCE_DELAY);
      };

      // Focus the element to help user start typing
      element.focus();

      // Check if initial value already matches (auto-complete without showing checking state)
      const initialValue = getElementValue();
      if (initialValue.trim() !== '' || (validateInput === true && targetValue)) {
        // If validation disabled, any non-empty initial value completes the step
        if (validateInput !== true) {
          showSuccessAndComplete();
          return;
        }
        // Validation enabled - check if initial value matches targetValue
        if (targetValue) {
          const matchResult = matchFormValue(initialValue, targetValue);
          if (matchResult.isMatch) {
            showSuccessAndComplete();
            return;
          }
        }
        // Don't show any feedback for initial values - wait for user to type
      }

      // Attach input listeners
      element.addEventListener('input', handleInput);
      element.addEventListener('change', handleInput);

      // Store for cleanup
      this.activeListeners.push(
        { target: element, type: 'input', handler: handleInput },
        { target: element, type: 'change', handler: handleInput }
      );

      // Handle cancellation
      signal.addEventListener('abort', () => {
        cleanup('cancelled');
      });
    });
  }

  /**
   * Clear the form validation feedback from comment box
   */
  private clearFormValidationFeedback(): void {
    const commentBox = document.querySelector('.interactive-comment-box');
    if (!commentBox) {
      return;
    }

    const statusElement = commentBox.querySelector('.interactive-form-validation-status');
    if (statusElement) {
      statusElement.remove();
    }
  }

  /**
   * Update the comment box with form validation feedback
   * Places the feedback inline with the Cancel button
   */
  private updateFormValidationFeedback(
    element: HTMLElement,
    state: 'checking' | 'invalid' | 'valid',
    hint?: string
  ): void {
    // Find the comment box associated with this element
    const commentBox = document.querySelector('.interactive-comment-box');
    if (!commentBox) {
      return;
    }

    // Find or create the validation status element - place it in the button container for inline display
    let statusElement = commentBox.querySelector('.interactive-form-validation-status') as HTMLElement;
    if (!statusElement) {
      statusElement = document.createElement('div');
      statusElement.className = 'interactive-form-validation-status';

      // Find the button container to place status inline with Cancel
      const buttonContainer = commentBox.querySelector('.interactive-comment-buttons');
      if (buttonContainer) {
        // Insert at the beginning of button container (before Cancel)
        buttonContainer.insertBefore(statusElement, buttonContainer.firstChild);
      } else {
        // Fallback to content wrapper if no button container
        const contentWrapper = commentBox.querySelector('.interactive-comment-wrapper');
        if (contentWrapper) {
          contentWrapper.appendChild(statusElement);
        }
      }
    }

    // Update status based on state
    /* eslint-disable no-restricted-syntax -- Static status icons + sanitized hint via sanitizeDocumentationHTML */
    if (state === 'checking') {
      statusElement.className = 'interactive-form-validation-status form-checking';
      statusElement.innerHTML = '<span class="interactive-form-spinner">⟳</span> Checking...';
    } else if (state === 'valid') {
      statusElement.className = 'interactive-form-validation-status form-valid';
      statusElement.innerHTML = '<span class="interactive-form-success-icon">✓</span> Looks good!';
    } else if (state === 'invalid' && hint) {
      statusElement.className = 'interactive-form-validation-status form-hint-warning';
      statusElement.innerHTML = `<span class="interactive-form-warning-icon">⚠</span> ${sanitizeDocumentationHTML(hint)}`;
    }
    /* eslint-enable no-restricted-syntax */
  }

  private cleanupListeners(clearHighlights = false): void {
    for (const timeoutId of this.pendingTimeouts) {
      clearTimeout(timeoutId);
    }
    this.pendingTimeouts = [];
    for (const intervalId of this.pendingIntervals) {
      clearInterval(intervalId);
    }
    this.pendingIntervals = [];

    this.activeListeners.forEach(({ target, type, handler, options }) => {
      if (options) {
        target.removeEventListener(type, handler, options);
      } else {
        target.removeEventListener(type, handler);
      }
    });
    this.activeListeners = [];
    if (clearHighlights) {
      this.completedCommentBox?.remove();
      this.completedCommentBox = null;
      this.highlightedTarget?.classList.remove('interactive-guided-active');
      this.highlightedTarget = null;
      this.noopComment?.remove();
      this.noopComment = null;
      this.navigationManager.clearOwnedHighlights();
    }
  }
  private prepareCompletedBox(): HTMLElement | null {
    const box = this.currentCommentBox;
    if (!box?.isConnected) {
      return null;
    }
    // Detach before highlight cleanup so the done box no longer tracks the action target.
    box.remove();
    box.setAttribute('data-guided-state', 'completed');
    box.setAttribute('data-ready', 'true');
    box.querySelectorAll('button').forEach((button) => button.remove());
    box.querySelector('.interactive-comment-buttons')?.remove();
    let progressBar = box.querySelector<HTMLElement>(`.${INTERACTIVE_COMMENT_PROGRESS_BAR_CLASS}`);
    if (!progressBar) {
      const container = document.createElement('div');
      container.className = 'interactive-comment-progress-container';
      progressBar = document.createElement('div');
      progressBar.className = INTERACTIVE_COMMENT_PROGRESS_BAR_CLASS;
      container.appendChild(progressBar);
      box.querySelector('.interactive-comment-content')?.prepend(container);
    }
    progressBar.style.width = '100%';
    box.querySelectorAll('.interactive-comment-dot').forEach((dot) => {
      dot.classList.remove('interactive-comment-dot--current');
      dot.classList.add('interactive-comment-dot--completed');
    });
    box.querySelectorAll('.interactive-comment-step-item').forEach((step) => {
      step.classList.remove('interactive-comment-step-current');
      step.classList.add('interactive-comment-step-completed');
    });
    const close = document.createElement('button');
    close.className = 'interactive-comment-nav-btn';
    close.textContent = 'Close';
    close.onclick = (event) => {
      event.stopPropagation();
      box.remove();
    };
    const buttons = document.createElement('div');
    buttons.className = 'interactive-comment-buttons';
    buttons.appendChild(close);
    (box.querySelector('.interactive-comment-content') ?? box).appendChild(buttons);
    return box;
  }

  cancel(): void {
    this.runController?.abort();
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
    try {
      this.cleanupListeners(true);
    } catch (error) {
      logger.error('Guided cleanup failed', { error });
    }
  }
}
