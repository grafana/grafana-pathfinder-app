import {
  saveObservationHandoff,
  takeObservationHandoff,
  OBSERVATION_HANDOFF_EVENT,
} from '../../global-state/observation/handoff';
import {
  REQUEST_SIDEBAR_HANDOFF_EVENT,
  PANEL_MODE_CHANGE_EVENT,
  StorageEvents,
  TERMINAL_STATUS_CHANGED_EVENT,
} from '../../lib/event-names';
import { useResolvedGuideContentKey } from '../../global-state/guide-content-key';
import { usePathfinderPluginConfig } from '../../hooks';
import { getFeatureFlagValue } from '../../utils/openfeature';
import React, { useEffect, useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { CompletionCoordinator, type ObservationCheck } from '../../global-state/observation/coordinator';
import { CompletionObservationContext } from '../../global-state/observation/context';
import { useGuideRequirements, splitGuideScopedRequirements } from '../../requirements-manager';
import { logger } from '../../lib/logging';
import { CLOUD_TOKEN_OBJECTIVE } from '../../lib/workflow-objectives';
import { conditionTokens } from '../../lib/condition-input';
import { onContextChange } from '../../lib/context-event-bus';
import { observeWorkflowStateChanges } from '../../lib/dom/workflow-observer';
import { subscribeProgressEvent } from '../../global-state/progress-events';
import { useInteractiveMode } from '../../global-state/interactive-mode-context';
import { useControllerChannel, useControllerConnected } from '../../global-state/controller-channel';
import {
  matchesFormfillState,
  matchesPassiveAction,
  observePassiveActions,
  matchesPassiveNavigation,
  observePassiveNavigation,
} from '../../interactive-engine';

let observationGeneration = 0;
const POLL_MS = 5000;
const MAX_POLL_MS = 60_000;
const ACTIVITY_MS = 250;

function outcome({ verdict }: { verdict?: string }): boolean | undefined {
  return verdict === 'satisfied' ? true : verdict === 'unsatisfied' || verdict === 'invalid' ? false : undefined;
}

interface CheckSettings {
  checkPostconditions: ReturnType<typeof useGuideRequirements>['checkPostconditions'];
  mode: ReturnType<typeof useInteractiveMode>;
  channel: ReturnType<typeof useControllerChannel>;
  timeout: number;
}

function createObservationCheck() {
  let settings: CheckSettings | undefined;
  const unavailable = new Map<string, { since: number; lastSeen: number }>();
  let driftReported = false;
  const inFlight = new Map<string, Promise<boolean | undefined>>();
  const check: ObservationCheck = async (conditions, step, signal, checkCommand = false) => {
    if (!settings) {
      return undefined;
    }
    const { checkPostconditions, mode, channel, timeout } = settings;
    const action = step.actions[0];
    const options = {
      requirements: conditions,
      allowCodaExecution: checkCommand,
      stepId: step.stepId,
      targetAction: action?.targetAction,
      refTarget: action?.refTarget,
      targetValue: action?.targetValue,
      lazyRender: false,
      maxRetries: 0,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const evaluate = async (requirements = conditions) => {
      if (mode !== 'controller') {
        return checkPostconditions({ ...options, requirements });
      }
      if (!channel) {
        return undefined;
      }
      const { guideScoped, remaining } = splitGuideScopedRequirements(requirements);
      if (conditionTokens(guideScoped).length) {
        const local = outcome(await checkPostconditions({ ...options, requirements: guideScoped }));
        if (local !== true) {
          return { verdict: local === false ? 'unsatisfied' : 'unavailable' };
        }
      }
      if (!conditionTokens(remaining).length) {
        return { verdict: 'satisfied' };
      }
      const remote = await channel.requestRequirementCheck(step.stepId, remaining, { ...options, passive: true });
      return remote ?? undefined;
    };
    const key = JSON.stringify([mode, conditions, step.actions[0], checkCommand]);
    let pending = inFlight.get(key);
    if (!pending) {
      if (inFlight.size >= 4) {
        return undefined;
      }
      pending = evaluate()
        .then(async (result) => {
          if (signal.aborted) {
            return undefined;
          }
          if (
            conditionTokens(conditions).some((token) => token.startsWith('on-page:')) &&
            result?.verdict !== 'satisfied'
          ) {
            unavailable.delete(step.id);
          }
          if (!driftReported && conditionTokens(conditions).includes(CLOUD_TOKEN_OBJECTIVE)) {
            const pages = conditionTokens(step.objectives).filter((token) => token.startsWith('on-page:'));
            const pageMatches =
              result?.verdict === 'unavailable' && pages.length > 0 && (await evaluate(pages))?.verdict === 'satisfied';
            if (!signal.aborted && pageMatches) {
              const now = Date.now();
              const previous = unavailable.get(step.id);
              const since = previous && now - previous.lastSeen <= MAX_POLL_MS + 5000 ? previous.since : now;
              if (unavailable.size >= 256 && !previous) {
                unavailable.delete(unavailable.keys().next().value!);
              }
              unavailable.set(step.id, { since, lastSeen: now });
              if (now - since >= 60_000) {
                driftReported = true;
                logger.warn('[pathfinder] Cloud token workflow remains unavailable on its expected page', {
                  workflow: 'cloud_access_policy_token',
                  reason: 'form_contract_unavailable',
                });
              }
            } else {
              unavailable.delete(step.id);
            }
          }
          return outcome(result ?? {});
        })
        .finally(() => {
          if (inFlight.get(key) === pending) {
            inFlight.delete(key);
          }
        });
      inFlight.set(key, pending);
    }
    let onAbort = () => {};
    try {
      return await Promise.race([
        new Promise<undefined>((resolve) => {
          onAbort = () => resolve(undefined);
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener('abort', onAbort, { once: true });
          }
        }),
        pending,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (inFlight.get(key) === pending) {
        inFlight.delete(key);
      }
    }
  };
  return {
    check,
    reset: () => {
      unavailable.clear();
      driftReported = false;
    },
    configure: (next: CheckSettings) => {
      settings = next;
    },
  };
}

export function CompletionObservationProvider({ children, contentKey }: PropsWithChildren<{ contentKey: string }>) {
  const resolveGuideContentKey = useResolvedGuideContentKey();
  const { checkPostconditions } = useGuideRequirements();
  const mode = useInteractiveMode();
  const channel = useControllerChannel();
  const connected = useControllerConnected();
  const { config } = usePathfinderPluginConfig();
  const enabled = config.enableAutoDetection !== false && getFeatureFlagValue('pathfinder.passive-completion', true);
  const observing =
    enabled && (mode === 'controller' || new URLSearchParams(window.location.search).get('controller') !== '1');
  const timeout = config.requirementsCheckTimeout ?? 4000;
  const [observationCheck] = useState(createObservationCheck);
  useLayoutEffect(() => {
    observationCheck.configure({ checkPostconditions, mode, channel, timeout });
  });
  const [coordinator] = useState(() => new CompletionCoordinator(observationCheck.check));

  useEffect(() => {
    if (!observing) {
      return;
    }
    const opened = takeObservationHandoff(contentKey);
    coordinator.restore(opened.cursors, opened.started);
    coordinator.start();
    let pollDelay = POLL_MS;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const recheckIfVisible = () => {
      if (mode === 'controller' || document.visibilityState !== 'hidden') {
        coordinator.recheck();
      }
    };
    const schedulePoll = () => {
      clearTimeout(poll);
      poll = setTimeout(() => {
        pollDelay = Math.min(pollDelay * 2, MAX_POLL_MS);
        recheckIfVisible();
        schedulePoll();
      }, pollDelay);
    };
    const visibleCheck = () => {
      pollDelay = POLL_MS;
      schedulePoll();
      recheckIfVisible();
    };
    const unsubscribeContext = onContextChange(visibleCheck);
    let stopWorkflowObservation: (() => void) | undefined;
    const syncWorkflowObservation = () => {
      if (mode === 'interactive' && coordinator.needsWorkflowObservation()) {
        stopWorkflowObservation ??= observeWorkflowStateChanges(visibleCheck);
      } else {
        stopWorkflowObservation?.();
        stopWorkflowObservation = undefined;
      }
    };
    syncWorkflowObservation();
    const unsubscribeWorkflow = coordinator.subscribe(syncWorkflowObservation);
    const unsubscribeProgress = subscribeProgressEvent((event) => {
      if (event.kind !== 'guide' && !event.completed) {
        coordinator.resetScope(event.kind === 'step' ? event.stepId : undefined, event.sectionId);
      } else {
        visibleCheck();
      }
    });
    let activity: ReturnType<typeof setTimeout> | undefined;
    const observeActions = () =>
      mode === 'interactive'
        ? observePassiveActions(
            (event) => {
              coordinator.observe((action) => matchesPassiveAction(action, event));
              if (event.type !== 'mouseover') {
                clearTimeout(activity);
                activity = setTimeout(visibleCheck, ACTIVITY_MS);
              }
            },
            (touched) =>
              coordinator.observe((action, since) => matchesFormfillState(action, (field) => touched(field, since))),
            coordinator.executing
          )
        : () => {};
    let observe = observeActions();
    let generation = coordinator.generation;
    const unsubscribeGeneration = coordinator.subscribe(() => {
      if (generation !== coordinator.generation) {
        generation = coordinator.generation;
        observe();
        observe = observeActions();
      }
    });
    const saveHandoff = () =>
      saveObservationHandoff(contentKey, {
        cursors: coordinator.exportCursors(),
        started: coordinator.exportStarted(),
      });
    const handoff = () => {
      saveHandoff();
      coordinator.stop();
    };
    const restoreHandoff = (event: StorageEvent) => {
      if (event.key === OBSERVATION_HANDOFF_EVENT && mode === 'controller') {
        const { cursors, started } = takeObservationHandoff(contentKey);
        if (Object.keys(cursors).length || started.length) {
          coordinator.restore(cursors, started);
          coordinator.recheck();
        }
      }
    };
    window.addEventListener('storage', restoreHandoff);
    const handleReset = (event: Event) => {
      const { contentKey: key, sectionId } =
        (event as CustomEvent<{ contentKey?: string; sectionId?: string }>).detail ?? {};
      if (sectionId !== undefined) {
        return;
      }
      if (!key || key === '*') {
        coordinator.reset(undefined, 'all');
      } else if (key === resolveGuideContentKey(contentKey)) {
        coordinator.reset();
      }
    };
    const history =
      mode === 'interactive'
        ? observePassiveNavigation(() => {
            coordinator.observe(matchesPassiveNavigation);
            visibleCheck();
          })
        : () => {};
    document.addEventListener(OBSERVATION_HANDOFF_EVENT, handoff);
    document.addEventListener(REQUEST_SIDEBAR_HANDOFF_EVENT, saveHandoff);
    document.addEventListener(PANEL_MODE_CHANGE_EVENT, saveHandoff);
    if (mode === 'controller') {
      window.addEventListener('pagehide', saveHandoff);
    }
    window.addEventListener(StorageEvents.InteractiveProgressCleared, handleReset);
    schedulePoll();
    window.addEventListener('popstate', visibleCheck);
    window.addEventListener('hashchange', visibleCheck);
    window.addEventListener('focus', visibleCheck);
    window.addEventListener(TERMINAL_STATUS_CHANGED_EVENT, visibleCheck);
    document.addEventListener('visibilitychange', visibleCheck);
    return () => {
      coordinator.stop();
      observationCheck.reset();
      window.removeEventListener('storage', restoreHandoff);
      history();
      document.removeEventListener(OBSERVATION_HANDOFF_EVENT, handoff);
      document.removeEventListener(REQUEST_SIDEBAR_HANDOFF_EVENT, saveHandoff);
      document.removeEventListener(PANEL_MODE_CHANGE_EVENT, saveHandoff);
      window.removeEventListener('pagehide', saveHandoff);
      window.removeEventListener(StorageEvents.InteractiveProgressCleared, handleReset);
      unsubscribeContext();
      unsubscribeWorkflow();
      stopWorkflowObservation?.();
      unsubscribeProgress();
      unsubscribeGeneration();
      observe();
      clearTimeout(activity);
      clearTimeout(poll);
      window.removeEventListener('popstate', visibleCheck);
      window.removeEventListener('hashchange', visibleCheck);
      window.removeEventListener('focus', visibleCheck);
      window.removeEventListener(TERMINAL_STATUS_CHANGED_EVENT, visibleCheck);
      document.removeEventListener('visibilitychange', visibleCheck);
    };
  }, [coordinator, mode, contentKey, observing, observationCheck, resolveGuideContentKey]);
  // Invalidate before the subscription effect below publishes, so the first
  // subscription already carries the new generation and is not rotated
  // (and cancelled) shortly after connecting.
  useEffect(() => {
    if (mode === 'controller') {
      coordinator.invalidate();
    }
  }, [connected, coordinator, mode]);

  useEffect(() => {
    if (!observing || mode !== 'controller' || !channel || !connected) {
      return;
    }
    let generation = coordinator.generation;
    let subscriptionId = crypto.randomUUID();
    let subscriptionGeneration = ++observationGeneration;
    let release = () => {};
    const listen = () =>
      channel.onObservation(subscriptionId, (evidence) => {
        if (evidence.guideKey === contentKey) {
          if (evidence.kind === 'observation-evidence') {
            coordinator.observeIndex(evidence.id, evidence.index);
          }
          coordinator.recheck();
        }
      });
    release = listen();
    const publish = () => {
      if (generation !== coordinator.generation) {
        channel.post({ kind: 'observation-cancel', subscriptionId });
        release();
        subscriptionId = crypto.randomUUID();
        subscriptionGeneration = ++observationGeneration;
        generation = coordinator.generation;
        release = listen();
      }
      channel.post({
        kind: 'observation-subscribe',
        generation: subscriptionGeneration,
        subscriptionId,
        guideKey: contentKey,
        revision: coordinator.snapshot(),
        steps: coordinator.pendingActions(),
        observeWorkflows: coordinator.needsWorkflowObservation(),
      });
    };
    publish();
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = coordinator.subscribe(() => {
      if (publishTimer === undefined) {
        publishTimer = setTimeout(() => {
          publishTimer = undefined;
          publish();
        }, 50);
      }
    });
    const heartbeat = setInterval(publish, 2000);
    coordinator.recheck();
    return () => {
      clearInterval(heartbeat);
      clearTimeout(publishTimer);
      unsubscribe();
      release();
      channel.post({ kind: 'observation-cancel', subscriptionId });
    };
  }, [channel, connected, contentKey, coordinator, mode, observing]);
  return (
    <CompletionObservationContext.Provider value={observing ? coordinator : null}>
      {children}
    </CompletionObservationContext.Provider>
  );
}
