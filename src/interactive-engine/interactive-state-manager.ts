import { waitForReactUpdates } from '../lib/async-utils';
import { logger } from '../lib/logging';
import { InteractiveElementData } from '../types/interactive.types';
import GlobalInteractionBlocker from './global-interaction-blocker';

export type InteractiveState = 'idle' | 'running' | 'completed' | 'error';

// Handlers report with shouldThrow=true and callers catch and report again
// (e.g. PopoutHandler → executeInteractiveAction), so the same Error can
// reach logError twice; report it to Faro only once.
const reportedErrors = new WeakSet<Error>();

export interface StateManagerOptions {
  enableLogging?: boolean;
  enableEvents?: boolean;
  enableGlobalBlocking?: boolean; // New option for safe interaction blocking
}

export class InteractiveStateManager {
  private options: StateManagerOptions;
  private globalBlocker: GlobalInteractionBlocker;

  constructor(options: StateManagerOptions = {}) {
    this.options = {
      enableLogging: true,
      enableEvents: true,
      enableGlobalBlocking: true, // Default to enabled for safety
      ...options,
    };

    this.globalBlocker = GlobalInteractionBlocker.getInstance();
  }

  /**
   * Set the interactive state and dispatch events if needed
   */
  async setState(data: InteractiveElementData, state: InteractiveState): Promise<void> {
    if (state === 'completed' && !data.signal?.aborted) {
      if (this.options.enableLogging) {
        // Interactive action completed
      }

      if (this.options.enableEvents) {
        // Dispatch event for any listeners
        await waitForReactUpdates();
        if (data.signal?.aborted) {
          return;
        }
        const event = new CustomEvent('interactive-action-completed', {
          detail: { data, state },
        });
        document.dispatchEvent(event);
      }
    }
  }

  /**
   * Log an interactive error with context
   */
  logError(context: string, error: Error | string, data: InteractiveElementData): void {
    if (!this.options.enableLogging) {
      return;
    }

    const errorMessage = typeof error === 'string' ? error : error.message;

    // A real Error is a failure while driving Grafana core's DOM — its stack
    // has no plugin frame, so it must be reported as an explicit Faro
    // exception (logger.error's Error branch) or it's invisible to Faro.
    if (error instanceof Error) {
      if (reportedErrors.has(error)) {
        return;
      }
      reportedErrors.add(error);
      logger.error(`${context}: ${errorMessage}`, error, {
        source: context,
        target_action: data.targetAction ?? '',
        ref_target: data.refTarget ?? '',
        element_id: data.id ?? '',
      });
      return;
    }

    logger.error(`${context}: ${errorMessage}`, { data });
  }

  /**
   * Handle an interactive error with state management
   */
  handleError(error: Error | string, context: string, data: InteractiveElementData, shouldThrow = true): void {
    this.logError(context, error, data);
    this.setState(data, 'error');

    if (shouldThrow) {
      throw typeof error === 'string' ? new Error(error) : error;
    }
  }

  /**
   * Start section-level blocking (persists until section completes)
   */
  startSectionBlocking(sectionId: string, data: InteractiveElementData, cancelCallback?: () => void): void {
    if (this.options.enableGlobalBlocking) {
      this.globalBlocker.startSectionBlocking(sectionId, data, cancelCallback);
    }
  }

  /**
   * Stop section-level blocking
   */
  stopSectionBlocking(sectionId: string, options?: { runContinues?: boolean }): void {
    if (this.options.enableGlobalBlocking) {
      this.globalBlocker.stopSectionBlocking(sectionId, options);
    }
  }

  /**
   * Check if section blocking is active
   */
  isSectionBlocking(): boolean {
    return !!(this.options.enableGlobalBlocking && this.globalBlocker.isSectionBlocking());
  }

  /**
   * Cancel the currently running section
   */
  cancelSection(): void {
    if (this.options.enableGlobalBlocking) {
      this.globalBlocker.cancelSection();
    }
  }

  /**
   * Emergency method to unblock all interactions
   */
  forceUnblock(): void {
    this.globalBlocker.forceUnblock();
  }
}
