import { reservePresentation, type Presentation } from '../presentation';
import type { Experiment } from '@grafana-experiments/sdk';

export type HelpToolbarTarget = 'help' | 'learn';

export interface LearnButton {
  element: HTMLButtonElement;
  ready?: Promise<void>;
  setAttention: (attention: boolean) => void;
  setActive: (active: boolean) => void;
  remove: () => void;
}

interface Options {
  experiment: Experiment;
  isEligible: () => boolean;
  isMembershipExpired: () => boolean;
  attentionKey: string;
  reportPresentation: (attention: boolean, exposureId: string) => void;
  subscribeToEligibility: (listener: () => void) => () => void;
  helpLabel?: string;
  minWidth?: number;
  prepareLearnUI?: () => Promise<void>;
  isOpen: () => boolean;
  subscribeToOpen: (listener: () => void) => () => void;
  isEnrolled: () => boolean;
  markEnrolled: () => void;
  isAttentionExpired: () => boolean;
  isAttentionDismissed: () => boolean;
  dismissAttention: () => void;
  reportClick: (target: HelpToolbarTarget) => void;
  reportSmallScreen?: () => void;
  openLearning: () => void;
  showLearnButton: (help: HTMLButtonElement, onClick: () => void, animate: boolean) => LearnButton;
  showTooltip: (anchor: HTMLButtonElement, dismiss: () => void, expire: () => void) => () => void;
  isTooltipDismissed: () => boolean;
  dismissTooltip: () => void;
  expireTooltip: () => void;
}

export function findHelpButton(helpLabel?: string, requireClosed = true, minWidth = 0): HTMLButtonElement | undefined {
  // Below Grafana's small-screen breakpoint Help is a Dropdown trigger, which also carries aria-expanded.
  if (window.innerWidth < minWidth) {
    return undefined;
  }
  const buttons = Array.from(
    document.querySelectorAll('[data-testid="data-testid Nav toolbar"] [data-testid="icon-question-circle"]')
  )
    .map((icon) => icon.closest('button'))
    .filter((button): button is HTMLButtonElement => {
      const expanded = button?.getAttribute('aria-expanded');
      if (
        !button ||
        button.disabled ||
        (helpLabel !== undefined && button.getAttribute('aria-label') !== helpLabel) ||
        (requireClosed ? expanded !== 'false' : expanded !== 'false' && expanded !== 'true')
      ) {
        return false;
      }
      const rect = button.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < window.innerHeight &&
        rect.left < window.innerWidth &&
        getComputedStyle(button).visibility === 'visible'
      );
    });
  return buttons.length === 1 ? buttons[0] : undefined;
}

export function observeHelpButton(options: Options): () => void {
  let stopped = false;
  let learningOpened = options.isOpen();
  let uiReady = !options.prepareLearnUI;
  let uiRequested = false;
  let frame: number | undefined;
  let button: HTMLButtonElement | undefined;
  let learn: LearnButton | undefined;
  let attentionExposure: string | undefined;
  let reserving = false;
  let cancelReservation = () => {};
  let entranceReady = false;
  let pending: AbortController | undefined;
  let attempted: HTMLButtonElement | undefined;
  let smallScreenReported = false;
  let removeTooltip: (() => void) | undefined;
  const hideTooltip = () => {
    removeTooltip?.();
    removeTooltip = undefined;
  };
  const removeLearn = () => {
    cancelReservation();
    reserving = false;
    learn?.remove();
    hideTooltip();
    learn = undefined;
  };
  const findTarget = () =>
    document.visibilityState === 'visible' ? findHelpButton(options.helpLabel, false, options.minWidth) : undefined;

  const detach = () => {
    removeLearn();
    button?.removeEventListener('click', onHelpClick, true);
    button = undefined;
  };
  const hasAttention = () =>
    !options.isAttentionDismissed() && !options.isAttentionExpired() && !options.isTooltipDismissed();
  const fadeAttention = () => {
    attentionExposure = undefined;
    hideTooltip();
    learn?.setAttention(false);
  };
  const endAttention = () => {
    if (!options.isAttentionDismissed()) {
      options.dismissAttention();
    }
    fadeAttention();
  };
  const toolbarClick = (target: HelpToolbarTarget) => {
    if (!options.isEligible()) {
      return;
    }
    if (!options.isAttentionDismissed() && !options.isOpen()) {
      options.reportClick(target);
    }
    endAttention();
  };
  const onHelpClick = () => {
    if (document.visibilityState === 'visible' && !options.isOpen() && button === findTarget()) {
      toolbarClick('help');
    }
  };
  const canRetainButton = () =>
    learn?.element.isConnected &&
    !attentionExposure &&
    options.isMembershipExpired() &&
    button === findHelpButton(options.helpLabel, false, options.minWidth);
  const onLearnClick = () => {
    if (!options.isEligible() && !canRetainButton()) {
      return;
    }
    toolbarClick('learn');
    options.openLearning();
  };
  const update = () => {
    frame = undefined;
    if (stopped) {
      return;
    }
    learningOpened ||= options.isOpen();
    if (!options.isEligible()) {
      pending?.abort();
      pending = undefined;
      attempted = undefined;
      if (canRetainButton()) {
        learn?.setActive(button?.getAttribute('aria-expanded') === 'true');
        return;
      }
      detach();
      return;
    }
    if (learningOpened) {
      endAttention();
    }
    const next = findTarget();
    if (next !== button) {
      pending?.abort();
      pending = undefined;
      attempted = undefined;
      detach();
      button = next;
    }
    if (!button) {
      if (
        !smallScreenReported &&
        window.innerWidth < (options.minWidth ?? 0) &&
        document.visibilityState === 'visible' &&
        !options.isEnrolled() &&
        !options.isOpen() &&
        findHelpButton(options.helpLabel)
      ) {
        smallScreenReported = true;
        options.reportSmallScreen?.();
      }
      return;
    }
    const state = options.experiment.getSnapshot();
    if (state.status === 'excluded') {
      stop();
      return;
    }
    if (state.status === 'active') {
      options.markEnrolled();
      button.addEventListener('click', onHelpClick, true);
      if (state.variant === 'control') {
        removeLearn();
        return;
      }
      if (!uiReady) {
        if (!uiRequested) {
          uiRequested = true;
          void options.prepareLearnUI!().then(
            () => {
              uiReady = true;
              schedule();
            },
            () => stop()
          );
        }
        return;
      }
      const exposureId = state.assignment.exposure_id;
      if (attentionExposure && attentionExposure !== exposureId) {
        attentionExposure = undefined;
        removeLearn();
      }
      if (!learn || !learn.element.isConnected || learn.element.nextElementSibling !== button) {
        if (reserving) {
          return;
        }
        removeLearn();
        const target = button;
        const mount = (claim?: Presentation) => {
          reserving = false;
          if (
            stopped ||
            !options.isEligible() ||
            target !== findTarget() ||
            options.experiment.getSnapshot() !== state
          ) {
            claim?.cancel();
            schedule();
            return;
          }
          const animate = !!claim && hasAttention();
          const shown = options.showLearnButton(target, onLearnClick, animate);
          learn = shown;
          const attentionActive =
            shown.element.isConnected &&
            hasAttention() &&
            (attentionExposure === exposureId || claim?.commit() === true);
          attentionExposure = attentionActive ? exposureId : undefined;
          claim?.cancel();
          shown.setAttention(attentionActive);
          shown.setActive(target.getAttribute('aria-expanded') === 'true');
          if (shown.element.isConnected) {
            options.reportPresentation(attentionActive, exposureId);
          }
          entranceReady = !shown.ready;
          void shown.ready?.then(() => {
            if (!stopped && learn === shown) {
              entranceReady = true;
              schedule();
            }
          });
          schedule();
        };
        if (!attentionExposure && hasAttention()) {
          reserving = true;
          cancelReservation = reservePresentation(options.attentionKey, mount);
        } else {
          mount();
        }
        if (!learn) {
          return;
        }
      }
      const attention = attentionExposure === exposureId && hasAttention();
      learn.setAttention(attention);
      learn.setActive(button.getAttribute('aria-expanded') === 'true');
      if (entranceReady && attention && !options.isTooltipDismissed() && !removeTooltip) {
        removeTooltip = options.showTooltip(
          learn.element,
          () => {
            if (options.isEligible()) {
              options.dismissTooltip();
            }
            fadeAttention();
          },
          () => {
            if (options.isEligible()) {
              options.expireTooltip();
            }
            fadeAttention();
          }
        );
      }
      return;
    }
    removeLearn();
    button.removeEventListener('click', onHelpClick, true);
    if (pending || attempted === button) {
      return;
    }
    attempted = button;
    const activation = new AbortController();
    pending = activation;
    void options.experiment
      .activate({ signal: activation.signal })
      .then(() => {
        if (pending === activation) {
          pending = undefined;
          schedule();
        }
      })
      .catch(() => {
        if (pending === activation) {
          pending = undefined;
        }
      });
  };
  const schedule = () => {
    if (pending && (!options.isEligible() || document.visibilityState !== 'visible' || button !== findTarget())) {
      pending.abort();
    }
    if (!stopped && frame === undefined) {
      frame = requestAnimationFrame(update);
    }
  };
  const observer = new MutationObserver(schedule);
  const unsubscribeEligibility = options.subscribeToEligibility(schedule);
  const unsubscribeOpen = options.subscribeToOpen(() => {
    learningOpened ||= options.isOpen();
    if (learningOpened && options.isEligible()) {
      endAttention();
    }
    schedule();
  });
  const unsubscribeExperiment = options.experiment.subscribe(() => {
    if (options.experiment.getSnapshot().status === 'inactive') {
      attempted = undefined;
    }
    schedule();
  });
  const stop = () => {
    stopped = true;
    pending?.abort();
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
    }
    observer.disconnect();
    unsubscribeOpen();
    unsubscribeEligibility();
    unsubscribeExperiment();
    document.removeEventListener('visibilitychange', schedule);
    window.removeEventListener('resize', schedule);
    detach();
  };
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-expanded', 'aria-label', 'class', 'style', 'hidden'],
  });
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('resize', schedule);
  schedule();
  return stop;
}
