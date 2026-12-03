import { readerReturnChannel } from '../../global-state/auto-launch';
import { OBSERVATION_HANDOFF_EVENT } from '../../global-state/observation/handoff';
import { createPassiveObserver } from './passive-observer';
import { conditionLabel } from '../../lib/condition-input';
import { config, getAppEvents, locationService } from '@grafana/runtime';
import { addGlobalInteractiveStyles, updateInteractiveThemeColors } from '../../styles/interactive.styles';
import { sleep, waitForReactUpdates } from '../../lib/async-utils';
import { INTERACTIVE_CONFIG } from '../../constants/interactive-config';
import type { InteractiveElementData, ActionExecutionResult } from '../../types/interactive.types';
import { isInteractiveActionType } from '../../lib/interactive-action';
import { assertExhaustive } from '../../lib/assert-exhaustive';
import {
  ButtonHandler,
  FocusHandler,
  FormFillHandler,
  GuidedHandler,
  HoverHandler,
  InteractiveStateManager,
  NavigateHandler,
  NavigationManager,
} from '../../interactive-engine';
import type { GuidedAction } from '../../types/interactive-actions.types';
import { CrossTabTransport, createSenderId } from '../../lib/cross-tab-transport';
import {
  checkRequirements,
  checkPostconditions,
  dispatchFix,
  type RequirementsCheckResult,
} from '../../requirements-manager';
import {
  SIGNED_MESSAGE_KINDS,
  validateCrossTabMessage,
  type CheckRequirementsMessage,
  type CrossTabInternalAction,
  type CrossTabMessage,
  type CrossTabPayload,
  type FixRequirementMessage,
  type RemoteRequirementResult,
  type WireMirrors,
  type StepCommandMessage,
} from '../../types/cross-tab.types';
import * as pairingManager from '../../lib/pairing-manager';
import { acquireGuidedRun } from '../../global-state/guided-run';
import { sidebarState } from '../../global-state/sidebar';
import { isExtensionSidebarOwnedByOther } from '../../lib/storage/extension-sidebar';
import pluginJson from '../../plugin.json';
import { parseUrlSafely, validateInternalNavigationPath } from '../../security/url-validator';
import { currentUserIsAdmin } from '../../utils/current-user-role';
import { logger } from '../../lib/logging';
import { setFaroUserActionAttributes, USER_ACTION_TIMEOUT_LONG_MS, withFaroUserAction } from '../../lib/faro';
import { TELEMETRY_ACTIONS } from '../../lib/telemetry';
import { toAnalyticsValue } from '../../lib/analytics-values';

// The verbs the guided handler can actually drive — narrower than the receive
// gate's KNOWN_TARGET_ACTIONS, so runGuided checks against this before casting.
const GUIDED_VERBS: ReadonlySet<GuidedAction['targetAction']> = new Set([
  'hover',
  'button',
  'highlight',
  'noop',
  'formfill',
]);

interface ExecutorTransport {
  start(): void;
  stop(): void;
  post(payload: CrossTabPayload): void;
  onMessage(listener: (message: CrossTabMessage) => void): () => void;
  getSenderId(): string;
}

interface AuthGate {
  verifySignedMessage(message: pairingManager.SignedMessageFields, ownTabId: string): Promise<boolean>;
  setPendingChallenge(challenge: pairingManager.PendingChallenge): Promise<void> | void;
  setOwnLiveTabId(id: string): void;
  onSessionAccepted(listener: (liveTabId: string) => void): () => void;
}

interface ExecutorPacing {
  showToDoMs: number;
  settleMs: number;
  interStepMs: number;
}

/** @internal Exported for tests so they can pass it with a third authGate arg. */
export const DEFAULT_PACING: ExecutorPacing = {
  showToDoMs: INTERACTIVE_CONFIG.delays.multiStep.showToDoIterations * INTERACTIVE_CONFIG.delays.multiStep.baseInterval,
  settleMs: INTERACTIVE_CONFIG.delays.multiStep.settleAfterActionMs,
  interStepMs: INTERACTIVE_CONFIG.delays.multiStep.defaultStepDelay,
};

// F-1056-4: the tier-0 wire mirror (RemoteRequirementResult) and the tier-2 real
// result (RequirementsCheckResult) must stay structurally interchangeable in BOTH
// directions — evaluateRequirements posts the real type as the mirror, and the
// controller reads the mirror back as the real type. `WireMirrors` also compares
// the key set and the required-key set, because mutual assignability alone
// cannot see a field added as optional on one side only.
const _resultMirrorIsExact: WireMirrors<RemoteRequirementResult, RequirementsCheckResult> = true;
void _resultMirrorIsExact;

// Double rAF: one frame to flush the action's state update, a second to let the
// browser paint it, so the next internal action sees a settled DOM.
const settleDom = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

let installed = false;

/** @internal Test-only reset of the install-once guard. */
export function resetLiveTabExecutorForTests(): void {
  installed = false;
}

export function installLiveTabExecutor(
  transport: ExecutorTransport = new CrossTabTransport(createSenderId()),
  pacing: ExecutorPacing = DEFAULT_PACING,
  authGate: AuthGate = pairingManager
): () => void {
  if (installed || typeof window === 'undefined') {
    return () => undefined;
  }

  try {
    addGlobalInteractiveStyles();
    updateInteractiveThemeColors(config.theme2);
  } catch (error) {
    logger.warn('[Pathfinder] cross-tab executor: style init failed', { error });
  }

  const stateManager = new InteractiveStateManager();
  const navigationManager = new NavigationManager();
  const focusHandler = new FocusHandler(stateManager, navigationManager, waitForReactUpdates);
  const buttonHandler = new ButtonHandler(stateManager, navigationManager, waitForReactUpdates);
  const formFillHandler = new FormFillHandler(stateManager, navigationManager, waitForReactUpdates);
  const navigateHandler = new NavigateHandler(stateManager, waitForReactUpdates);
  const hoverHandler = new HoverHandler(stateManager, navigationManager, waitForReactUpdates);
  const guidedHandler = new GuidedHandler(stateManager, navigationManager, waitForReactUpdates);

  // Claim the install slot only after every handler is constructed, so a
  // throwing constructor leaves installed=false and a later init can retry
  // instead of permanently bricking the executor for the session (NEW-1064-1).
  installed = true;

  const ownLiveTabId = transport.getSenderId();
  authGate.setOwnLiveTabId(ownLiveTabId);

  // When the user accepts pairing, post pairing-accept so the controller can
  // bind its liveTabId and start signing commands.
  const unsubscribeAccepted = authGate.onSessionAccepted(() => {
    void (async () => {
      const accept = await pairingManager.createPairingAcceptForSession();
      const accepted = pairingManager.getAcceptedSession();
      if (accepted && accept) {
        transport.post({
          kind: 'pairing-accept',
          sessionId: accepted.sessionId,
          pairingId: accept.pairingId,
          acceptProof: accept.acceptProof,
        });
      }
    })();
  });

  // Teardown flag: a replay in flight (or queued) must not touch the DOM after
  // uninstall (NEW-1064-2).
  let cancelled = false;
  // Serialize replays onto a single chain so a slow paced replay finishes (or
  // is cancelled) before the next command starts — commands cannot interleave
  // and race on shared highlight state (F-1069-1).
  let queue: Promise<void> = Promise.resolve();
  const runs = new Map<string, { controller: AbortController; finished: boolean }>();
  const passiveObserver = createPassiveObserver(
    (message) => transport.post(message),
    () => [...runs.values()].some((run) => !run.finished)
  );
  const runKey = (message: { senderId: string; sessionId?: string; stepId: string; runId: string }) =>
    JSON.stringify([message.senderId, message.sessionId, message.stepId, message.runId]);
  const pruneRuns = () => {
    for (const [key, run] of runs) {
      if (runs.size <= 256) {
        break;
      }
      if (run.finished) {
        runs.delete(key);
      }
    }
  };

  const runAction = async (
    action: CrossTabInternalAction,
    isShow: boolean,
    signal: AbortSignal
  ): Promise<ActionExecutionResult> => {
    signal.throwIfAborted();
    if (!isInteractiveActionType(action.targetAction)) {
      logger.warn(`[Pathfinder] cross-tab executor: unsupported action "${action.targetAction}"`);
      return { outcome: 'error', reason: 'unsupported_action' };
    }

    const data: InteractiveElementData = {
      signal,
      lazyRender: action.lazyRender,
      scrollContainer: action.scrollContainer,
      refTarget: action.refTarget ?? '',
      targetAction: action.targetAction,
      targetValue: action.targetValue,
      targetState: action.targetState,
      targetComment: action.targetComment,
      openGuide: action.openGuide,
      tagName: 'button',
      textContent: `${isShow ? 'Show me' : 'Do'}: ${action.refTarget ?? ''}`,
      timestamp: Date.now(),
    };

    switch (action.targetAction) {
      case 'highlight':
        return focusHandler.execute(data, !isShow);
      case 'button':
        return buttonHandler.execute(data, !isShow);
      case 'formfill':
        return formFillHandler.execute(data, !isShow);
      case 'navigate':
        return navigateHandler.execute(data, !isShow);
      case 'hover':
        return hoverHandler.execute(data, !isShow);
      case 'noop':
        return { outcome: 'ok' };
      case 'guided':
      case 'multistep':
        // A composite verb reaching runAction means its internalActions were
        // empty/absent — runStepCommand expands them before dispatch, so this
        // is a malformed command, not a directly-executable action.
        logger.warn(
          `[Pathfinder] cross-tab executor: composite action "${action.targetAction}" carried no internalActions to replay`
        );
        return { outcome: 'error', reason: 'unsupported_action' };
      case 'popout':
        logger.warn(`[Pathfinder] cross-tab executor: unsupported action "${action.targetAction}"`);
        return { outcome: 'error', reason: 'unsupported_action' };
      default:
        logger.warn(`[Pathfinder] cross-tab executor: unsupported action "${action.targetAction}"`);
        assertExhaustive(action.targetAction);
        return { outcome: 'error', reason: 'unsupported_action' };
    }
  };

  type ActionList = NonNullable<StepCommandMessage['action']['internalActions']>;
  type OnProgress = (index: number) => void;

  // multi-step / guided replay each internal action the way a live tab paces a
  // normal multi-step: highlight (show) → pause → perform (do) → settle → pause,
  // so the user watches the same staged sequence rather than an instant burst.
  // Composites always run the full show→do sequence; the command's wire `phase`
  // is not consulted (controllers only ever post composites as a 'do').
  const runComposite = async (actions: ActionList, onProgress: OnProgress, signal: AbortSignal): Promise<void> => {
    for (let i = 0; i < actions.length; i++) {
      // Paced replay holds the loop open for seconds; bail between actions if a
      // teardown set cancelled so we never touch the DOM post-uninstall (NEW-1064-2).
      signal.throwIfAborted();
      onProgress(i);
      const action = actions[i]!;
      if ((await runAction(action, true, signal)).outcome !== 'ok') {
        throw new Error('Remote preview failed');
      }
      await sleep(pacing.showToDoMs, signal);
      if ((await runAction(action, false, signal)).outcome !== 'ok') {
        throw new Error('Remote action failed');
      }
      await settleDom();
      await sleep(pacing.settleMs, signal);
      if (i < actions.length - 1) {
        await sleep(pacing.interStepMs, signal);
      }
    }
  };

  // Guided is human-driven: highlight each target and wait for the user to perform
  // it on the live tab, rather than the auto replay a multi-step uses.
  const runGuided = async (
    actions: ActionList,
    onProgress: OnProgress,
    signal: AbortSignal,
    startIndex = 0
  ): Promise<boolean> => {
    guidedHandler.resetProgress(startIndex);
    for (let i = startIndex; i < actions.length; i++) {
      onProgress(i);
      const action = actions[i]!;
      // The receive gate accepts any KNOWN_TARGET_ACTIONS verb, which is wider than
      // the guided verb set — guard the cast so a non-guided verb (e.g. navigate)
      // fails loud instead of being mistyped into the guided handler (F-1073-nit-cast).
      if (!GUIDED_VERBS.has(action.targetAction as GuidedAction['targetAction'])) {
        logger.warn(`[Pathfinder] cross-tab executor: guided step has non-guided verb "${action.targetAction}"`);
        return false;
      }
      const result = await guidedHandler.executeGuidedStep(
        { ...action, targetAction: action.targetAction as GuidedAction['targetAction'] },
        i,
        actions.length,
        // Default per-substep budget; the controller's guidedStepWaitMs assumes it.
        undefined,
        undefined,
        { signal }
      );
      if (result !== 'completed' && result !== 'skipped') {
        return false;
      }
    }
    return true;
  };

  const runStepCommand = async (command: StepCommandMessage, signal: AbortSignal): Promise<void> => {
    if (cancelled) {
      return;
    }
    const { stepId, runId } = command;
    const internalActions = command.action.internalActions;
    const postProgress = (index: number) =>
      transport.post({ kind: 'step-progress', stepId, runId, index, total: internalActions?.length ?? 0 });
    await withFaroUserAction(
      TELEMETRY_ACTIONS.remoteStep,
      {
        target_action: toAnalyticsValue(command.action.targetAction),
        ref_target: command.action.refTarget ?? '',
        phase: command.phase,
        step_id: stepId,
        run_id: runId,
        internal_action_count: internalActions?.length ?? 0,
      },
      async () => {
        let ok = false;
        let lease: ReturnType<typeof acquireGuidedRun> = null;
        try {
          signal.throwIfAborted();
          if (command.action.targetAction === 'guided') {
            lease = acquireGuidedRun();
            if (!lease) {
              throw new Error('Another guided interaction is active');
            }
          }
          if (internalActions?.length) {
            if (command.action.targetAction === 'guided') {
              ok = await runGuided(internalActions, postProgress, signal, command.startIndex);
            } else {
              await runComposite(internalActions, postProgress, signal);
              ok = true;
            }
          } else {
            ok = (await runAction(command.action, command.phase === 'show', signal)).outcome === 'ok';
          }
        } catch (error) {
          logger.error('[Pathfinder] cross-tab executor: failed to run remote step', { error });
          ok = false;
        } finally {
          lease?.release();
        }
        ok = ok && !signal.aborted;
        setFaroUserActionAttributes({ step_ok: ok });
        transport.post({ kind: 'step-complete', stepId, runId, ok });
      },
      USER_ACTION_TIMEOUT_LONG_MS,
      // Remote commands do not carry a trusted content source.
      { privateSource: true }
    );
  };

  // Evaluate the controller's tab-local requirements against this tab's DOM.
  const evaluateRequirements = async (message: CheckRequirementsMessage): Promise<void> => {
    try {
      if (message.passive && document.visibilityState === 'hidden') {
        transport.post({
          kind: 'requirement-result',
          requestId: message.requestId,
          stepId: message.stepId,
          result: { requirements: '', pass: false, verdict: 'unavailable', error: [] },
        });
        return;
      }
      const result = await (message.passive ? checkPostconditions : checkRequirements)({
        requirements: message.requirements,
        allowCodaExecution: message.allowCodaExecution === true,
        targetAction: message.targetAction ?? 'button',
        refTarget: message.refTarget ?? '',
        targetValue: message.targetValue,
        stepId: message.stepId,
        ...(message.passive && { maxRetries: 0, lazyRender: false }),
      });
      transport.post({ kind: 'requirement-result', requestId: message.requestId, stepId: message.stepId, result });
    } catch (error) {
      transport.post({
        kind: 'requirement-result',
        requestId: message.requestId,
        stepId: message.stepId,
        result: {
          requirements: conditionLabel(message.requirements),
          pass: false,
          error: [{ requirement: conditionLabel(message.requirements), pass: false, error: `${error}` }],
        },
      });
    }
  };

  // Run the controller's "Fix this" against this tab's DOM, not the controller's.
  const runRemoteFix = async (message: FixRequirementMessage): Promise<void> => {
    let ok = false;
    let error: string | undefined;
    try {
      const result = await dispatchFix({
        fixType: message.fixType,
        targetHref: message.targetHref,
        scrollContainer: message.scrollContainer,
        requirements: message.requirements,
        stepId: message.stepId,
        navigationManager,
        fixNavigationRequirements: () => navigationManager.fixNavigationRequirements(),
      });
      ok = result.ok;
      error = result.ok ? undefined : result.error;
    } catch (caught) {
      error = `${caught}`;
    }
    transport.post({ kind: 'fix-result', requestId: message.requestId, stepId: message.stepId, ok, error });
  };

  // Only restore a sidebar this tab actually gave up to a controller.
  let handedOffSidebar = false;

  const unsubscribe = transport.onMessage((message) => {
    // Defense in depth: re-validate at the DOM sink before dispatch.
    const validated = validateCrossTabMessage(message);
    if (!validated) {
      return;
    }

    // Pairing-challenge: controller announces its public key; show the banner.
    if (validated.kind === 'pairing-challenge') {
      void authGate.setPendingChallenge({
        sessionId: validated.sessionId,
        publicKeyB64: validated.publicKeyB64,
        senderTabId: validated.senderId,
        pairingId: validated.pairingId,
        pairingProof: validated.pairingProof,
      });
      return;
    }

    if (validated.kind === 'heartbeat' && validated.role === 'controller') {
      transport.post({ kind: 'heartbeat', role: 'live' });
      return;
    }

    if (SIGNED_MESSAGE_KINDS.has(validated.kind)) {
      void (async () => {
        const authorized = await authGate.verifySignedMessage(validated, ownLiveTabId);
        if (!authorized || cancelled) {
          return;
        }
        if (validated.kind === 'observation-subscribe') {
          passiveObserver.update(validated);
        } else if (validated.kind === 'observation-cancel') {
          passiveObserver.cancel(validated.subscriptionId);
        } else if (validated.kind === 'step-command') {
          const key = runKey(validated);
          if (runs.has(key)) {
            return;
          }
          const run = { controller: new AbortController(), finished: false };
          runs.set(key, run);
          queue = queue
            .then(() => runStepCommand(validated, run.controller.signal))
            .finally(() => {
              run.finished = true;
              pruneRuns();
            });
        } else if (validated.kind === 'step-cancel') {
          const key = runKey(validated);
          const run = runs.get(key) ?? { controller: new AbortController(), finished: true };
          runs.set(key, run);
          run.controller.abort();
          pruneRuns();
        } else if (validated.kind === 'check-requirements') {
          void evaluateRequirements(validated);
        } else if (validated.kind === 'fix-requirement') {
          void runRemoteFix(validated);
        } else if (validated.kind === 'navigate-link') {
          const url = parseUrlSafely(validated.url);
          if (
            url &&
            ['http:', 'https:'].includes(url.protocol) &&
            url.origin === window.location.origin &&
            !url.username &&
            !url.password
          ) {
            const appSubUrl = config.appSubUrl ?? '';
            const pathname =
              appSubUrl && (url.pathname === appSubUrl || url.pathname.startsWith(`${appSubUrl}/`))
                ? url.pathname.slice(appSubUrl.length) || '/'
                : url.pathname;
            const path = validateInternalNavigationPath(pathname + url.search + url.hash, currentUserIsAdmin());
            if (path) {
              locationService.push(path);
            }
          }
        } else if (validated.kind === 'sidebar-handoff') {
          if (validated.action === 'close') {
            if (sidebarState.getIsSidebarMounted()) {
              document.dispatchEvent(new Event(OBSERVATION_HANDOFF_EVENT));
              getAppEvents().publish({ type: 'close-extension-sidebar', payload: {} });
              handedOffSidebar = true;
            }
          } else if (validated.action === 'reopen') {
            if (handedOffSidebar && !isExtensionSidebarOwnedByOther(pluginJson.id)) {
              if (validated.position) {
                readerReturnChannel.emit(validated.position);
              }
              sidebarState.openSidebar('Interactive learning');
            }
            handedOffSidebar = false;
          }
        }
      })();
    }
  });
  transport.start();

  return () => {
    cancelled = true;
    passiveObserver.stop();
    runs.forEach((run) => run.controller.abort());
    guidedHandler.cancel();
    unsubscribe();
    unsubscribeAccepted();
    transport.stop();
    navigationManager.clearAllHighlights();
    installed = false;
  };
}
