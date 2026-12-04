import { readerReturnChannel } from '../../global-state/auto-launch';
import { waitFor } from '@testing-library/react';
import { config, getAppEvents, locationService } from '@grafana/runtime';
import { installLiveTabExecutor, resetLiveTabExecutorForTests, DEFAULT_PACING } from './live-tab-executor';
import { GUIDED_ACTION_TYPES, GUIDED_DOM_ACTION_TYPES } from '../../types/interactive-actions.types';
import { INTERACTIVE_ACTION_TYPES } from '../../types/interactive.types';
import { FocusHandler, ButtonHandler, NavigateHandler, GuidedHandler } from '../../interactive-engine/action-handlers';
import { checkPostconditions, checkRequirements, dispatchFix } from '../../requirements-manager';
import { sidebarState } from '../../global-state/sidebar';
import { isExtensionSidebarOwnedByOther } from '../../lib/storage/extension-sidebar';
import { FakeCrossTabTransport } from '../../test-utils/fake-cross-tab-transport';
import type { CrossTabMessage } from '../../types/cross-tab.types';
import { withFaroUserAction } from '../../lib/faro';
import { isInteractiveActionType } from '../../lib/interactive-action';

jest.mock('../../lib/interactive-action', () => {
  const actual = jest.requireActual('../../lib/interactive-action');
  return { ...actual, isInteractiveActionType: jest.fn(actual.isInteractiveActionType) };
});

jest.mock('../../requirements-manager', () => {
  const actual = jest.requireActual('../../requirements-manager');
  return { ...actual, checkRequirements: jest.fn(), checkPostconditions: jest.fn(), dispatchFix: jest.fn() };
});
jest.mock('../../lib/faro', () => ({
  withFaroUserAction: jest.fn((_name: string, _attributes: unknown, work: () => unknown) => work()),
  setFaroUserActionAttributes: jest.fn(),
  USER_ACTION_TIMEOUT_LONG_MS: 600000,
}));

jest.mock('../../interactive-engine/action-handlers', () => {
  const makeHandler = () => ({ execute: jest.fn().mockResolvedValue({ outcome: 'ok' }) });
  const makeGuided = () => ({
    resetProgress: jest.fn(),
    cancel: jest.fn(),
    executeGuidedStep: jest.fn().mockResolvedValue('completed'),
  });
  return {
    FocusHandler: jest.fn(makeHandler),
    ButtonHandler: jest.fn(makeHandler),
    FormFillHandler: jest.fn(makeHandler),
    HoverHandler: jest.fn(makeHandler),
    NavigateHandler: jest.fn(makeHandler),
    GuidedHandler: jest.fn(makeGuided),
  };
});

jest.mock('@grafana/runtime', () => {
  const actual = jest.requireActual('@grafana/runtime');
  const publish = jest.fn();
  return { ...actual, locationService: { push: jest.fn() }, getAppEvents: jest.fn(() => ({ publish })) };
});

jest.mock('../../global-state/sidebar', () => ({
  sidebarState: { getIsSidebarMounted: jest.fn(() => true), openSidebar: jest.fn() },
}));

jest.mock('../../lib/storage/extension-sidebar', () => {
  const actual = jest.requireActual('../../lib/storage/extension-sidebar');
  return { ...actual, isExtensionSidebarOwnedByOther: jest.fn(() => false) };
});

// Open gate: all side-effecting messages are pre-authorized (for non-auth tests).
const openAuthGate = {
  async verifySignedMessage(): Promise<boolean> {
    return true;
  },
  setPendingChallenge(): void {},
  setOwnLiveTabId(): void {},
  onSessionAccepted(): () => void {
    return () => {};
  },
};

// Closed gate: all side-effecting messages are rejected (negative auth tests).
const closedAuthGate = {
  async verifySignedMessage(): Promise<boolean> {
    return false;
  },
  setPendingChallenge(): void {},
  setOwnLiveTabId(): void {},
  onSessionAccepted(): () => void {
    return () => {};
  },
};

function controllerHeartbeat(): CrossTabMessage {
  return { source: 'pathfinder', senderId: 'controller', timestamp: 0, kind: 'heartbeat', role: 'controller' };
}

function stampStepCommand(
  phase: 'show' | 'do',
  targetAction: string,
  refTarget: string,
  runId = 'run-1'
): CrossTabMessage {
  return {
    source: 'pathfinder',
    senderId: 'controller',
    timestamp: 0,
    kind: 'step-command',
    phase,
    stepId: 's1',
    runId,
    action: { targetAction, refTarget },
  };
}

function stampSidebarHandoff(action: 'close' | 'reopen'): CrossTabMessage {
  return { source: 'pathfinder', senderId: 'controller', timestamp: 0, kind: 'sidebar-handoff', action };
}

function executeOf(handler: unknown): jest.Mock {
  const ctor = handler as jest.Mock;
  return (ctor.mock.results[0]?.value as { execute: jest.Mock }).execute;
}

describe('installLiveTabExecutor', () => {
  beforeEach(() => {
    resetLiveTabExecutorForTests();
    jest.clearAllMocks();
    (sidebarState.getIsSidebarMounted as jest.Mock).mockReturnValue(true);
    (isExtensionSidebarOwnedByOther as jest.Mock).mockReturnValue(false);
    (checkRequirements as jest.Mock).mockResolvedValue({ requirements: '', pass: true, error: [] });
    (dispatchFix as jest.Mock).mockResolvedValue({ ok: true });
  });

  it.each([
    [true, `${window.location.origin}/dashboards?orgId=1#recent`, '/dashboards?orgId=1#recent'],
    [false, `${window.location.origin}/dashboards`, null],
    [true, 'https://example.com/dashboards', null],
    [true, 'javascript:alert(1)', null],
    [true, `${window.location.origin}/logout`, null],
    [true, `${window.location.origin}//example.com`, null],
  ])('validates ordinary link navigation (authorized=%s, url=%s)', async (authorized, url, expected) => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, authorized ? openAuthGate : closedAuthGate);
    transport.emit({ source: 'pathfinder', senderId: 'controller', timestamp: 0, kind: 'navigate-link', url });
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (expected) {
      expect(locationService.push).toHaveBeenCalledWith(expected);
    } else {
      expect(locationService.push).not.toHaveBeenCalled();
    }
    expect(transport.postedMessages).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'step-complete' })])
    );
    uninstall();
  });

  it('reports passive completion evidence when an ordinary link matches a pending navigate step', async () => {
    const previousUrl = window.location.href;
    window.history.replaceState({}, '', '/dashboards');
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    try {
      transport.emit({
        source: 'pathfinder',
        senderId: 'controller',
        timestamp: 0,
        kind: 'observation-subscribe',
        generation: 1,
        subscriptionId: 'link-nav',
        guideKey: 'bundled:guide',
        revision: 0,
        steps: [{ id: 'open-explore', cursor: 0, actions: [{ targetAction: 'navigate', refTarget: '/explore' }] }],
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ kind: 'observation-evidence' }));
      jest.mocked(locationService.push).mockImplementationOnce((url) => {
        window.history.pushState({}, '', String(url));
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      transport.emit({
        source: 'pathfinder',
        senderId: 'controller',
        timestamp: 0,
        kind: 'navigate-link',
        url: `${window.location.origin}/explore`,
      });
      await waitFor(() =>
        expect(transport.postedMessages).toContainEqual(
          expect.objectContaining({ kind: 'observation-evidence', id: 'open-explore', index: 0 })
        )
      );
      expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ kind: 'step-complete' }));
    } finally {
      uninstall();
      window.history.replaceState({}, '', previousUrl);
    }
  });

  it.each([
    [`${window.location.origin}/grafana/explore?left=1`, '/explore?left=1'],
    [`${window.location.origin}/grafana`, '/'],
    [`${window.location.origin}/dashboards`, '/dashboards'],
    [`${window.location.origin}/grafanax/explore`, '/grafanax/explore'],
  ])('strips the Grafana subpath from %s before navigating', async (url, expected) => {
    const previous = config.appSubUrl;
    config.appSubUrl = '/grafana';
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    try {
      transport.emit({ source: 'pathfinder', senderId: 'controller', timestamp: 0, kind: 'navigate-link', url });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(locationService.push).toHaveBeenCalledWith(expected);
    } finally {
      uninstall();
      config.appSubUrl = previous;
    }
  });

  it('cancels an active guided run without waiting behind the execution queue', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    const guided = (GuidedHandler as unknown as jest.Mock).mock.results[0]!.value;
    guided.executeGuidedStep.mockImplementation(
      (_a: unknown, _i: number, _n: number, _t: unknown, _cb: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve) => options.signal.addEventListener('abort', () => resolve('cancelled'), { once: true }))
    );
    const command: CrossTabMessage = {
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'cancel-guide',
      runId: 'cancel-run',
      action: {
        targetAction: 'guided',
        refTarget: '',
        internalActions: [
          { targetAction: 'highlight', refTarget: '#one' },
          { targetAction: 'highlight', refTarget: '#two' },
        ],
      },
    };
    transport.emit(command);
    await waitFor(() => expect(guided.executeGuidedStep).toHaveBeenCalledTimes(1));
    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-cancel',
      stepId: 'cancel-guide',
      runId: 'cancel-run',
    });
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-complete', runId: 'cancel-run', ok: false })
      )
    );
    transport.emit(command);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(guided.executeGuidedStep).toHaveBeenCalledTimes(1);
    uninstall();
  });

  it('starts the transport on install and stops it on uninstall', () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    expect(transport.started).toBe(true);
    expect(transport.stopped).toBe(false);

    uninstall();
    expect(transport.stopped).toBe(true);
  });

  it('routes a "do" highlight command to FocusHandler.execute with click=true', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(stampStepCommand('do', 'highlight', '#target'));

    await waitFor(() => expect(executeOf(FocusHandler)).toHaveBeenCalled());
    expect(executeOf(FocusHandler)).toHaveBeenCalledWith(
      expect.objectContaining({ refTarget: '#target', targetAction: 'highlight' }),
      true
    );
    expect(withFaroUserAction).toHaveBeenCalledWith(
      'pathfinder_remote_step',
      expect.objectContaining({ target_action: 'highlight', ref_target: '#target', phase: 'do' }),
      expect.any(Function),
      600000,
      { privateSource: true }
    );
    uninstall();
  });

  it('routes a "show" command to the handler with click=false', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(stampStepCommand('show', 'highlight', '#target'));

    await waitFor(() => expect(executeOf(FocusHandler)).toHaveBeenCalled());
    expect(executeOf(FocusHandler)).toHaveBeenCalledWith(expect.objectContaining({ refTarget: '#target' }), false);
    uninstall();
  });

  it('routes button and navigate actions to their handlers', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(stampStepCommand('do', 'button', "button[type='submit']"));
    transport.emit(stampStepCommand('do', 'navigate', '/dashboards', 'run-2'));

    await waitFor(() => expect(executeOf(ButtonHandler)).toHaveBeenCalled());
    await waitFor(() => expect(executeOf(NavigateHandler)).toHaveBeenCalled());
    uninstall();
  });

  it('replays a multi-step internalActions sequence in order', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, { showToDoMs: 0, settleMs: 0, interStepMs: 0 }, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'ms1',
      runId: 'run-1',
      action: {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [
          { targetAction: 'highlight', refTarget: '#a' },
          { targetAction: 'button', refTarget: '#b' },
        ],
      },
    });

    await waitFor(() => expect(executeOf(FocusHandler)).toHaveBeenCalled());
    await waitFor(() => expect(executeOf(ButtonHandler)).toHaveBeenCalled());
    uninstall();
  });

  // Paired-tab runs replay the command on the live tab. Dropping targetState
  // here would make the live tab blind-click a toggle that the controller-side
  // guide explicitly asked to put in a given state.
  it('carries targetState from the command onto the replayed action', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, { showToDoMs: 0, settleMs: 0, interStepMs: 0 }, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'toggle-step',
      runId: 'run-1',
      action: { targetAction: 'highlight', refTarget: '#drawer-toggle', targetState: true },
    });

    await waitFor(() => expect(executeOf(FocusHandler)).toHaveBeenCalled());
    expect(executeOf(FocusHandler)).toHaveBeenCalledWith(expect.objectContaining({ targetState: true }), true);
    uninstall();
  });

  // Same guarantee one level down: a composite's internal actions carry the
  // field too, on both the auto-replay path and the guided relay.
  it('carries targetState onto each replayed internal action of a multistep', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, { showToDoMs: 0, settleMs: 0, interStepMs: 0 }, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'ms-toggle',
      runId: 'run-1',
      action: {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [{ targetAction: 'highlight', refTarget: '#drawer-toggle', targetState: true }],
      },
    });

    await waitFor(() => expect(executeOf(FocusHandler)).toHaveBeenCalledTimes(2));
    expect(executeOf(FocusHandler)).toHaveBeenNthCalledWith(1, expect.objectContaining({ targetState: true }), false);
    expect(executeOf(FocusHandler)).toHaveBeenNthCalledWith(2, expect.objectContaining({ targetState: true }), true);
    uninstall();
  });

  it('carries targetState onto each guided step handed to the guided handler', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'g-toggle',
      runId: 'run-g-toggle',
      action: {
        targetAction: 'guided',
        refTarget: '',
        internalActions: [{ targetAction: 'button', refTarget: '#explain', targetState: 'aria-expanded:true' }],
      },
    });

    const executeGuidedStep = (GuidedHandler as jest.Mock).mock.results[0]?.value.executeGuidedStep as jest.Mock;
    await waitFor(() => expect(executeGuidedStep).toHaveBeenCalled());
    expect(executeGuidedStep).toHaveBeenCalledWith(
      expect.objectContaining({ targetState: 'aria-expanded:true' }),
      0,
      1,
      undefined,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    uninstall();
  });

  it('paces each composite action through show then do', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, { showToDoMs: 0, settleMs: 0, interStepMs: 0 }, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'ms1',
      runId: 'run-1',
      action: {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [{ targetAction: 'highlight', refTarget: '#a' }],
      },
    });

    await waitFor(() => expect(executeOf(FocusHandler)).toHaveBeenCalledTimes(2));
    expect(executeOf(FocusHandler)).toHaveBeenNthCalledWith(1, expect.objectContaining({ refTarget: '#a' }), false);
    expect(executeOf(FocusHandler)).toHaveBeenNthCalledWith(2, expect.objectContaining({ refTarget: '#a' }), true);
    uninstall();
  });

  it('runs a guided command through the guided handler, not the auto replay', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'g1',
      runId: 'run-g1',
      action: {
        targetAction: 'guided',
        refTarget: '',
        internalActions: [
          { targetAction: 'highlight', refTarget: '#a' },
          { targetAction: 'button', refTarget: '#b' },
        ],
      },
    });

    const executeGuidedStep = (GuidedHandler as jest.Mock).mock.results[0]?.value.executeGuidedStep as jest.Mock;
    await waitFor(() => expect(executeGuidedStep).toHaveBeenCalledTimes(2));
    // Guided waits for the user — it must NOT auto-perform via the action handlers.
    expect(executeOf(FocusHandler)).not.toHaveBeenCalled();
    expect(executeOf(ButtonHandler)).not.toHaveBeenCalled();
    // And it reports completion so the controller doesn't mark the step done early.
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-complete', stepId: 'g1', runId: 'run-g1', ok: true })
      )
    );
    uninstall();
  });

  it('resumes a guided retry with predecessor credit and executes only the remaining substeps', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    const internalActions = [
      { targetAction: 'button', refTarget: '#one' },
      { targetAction: 'button', refTarget: '#two' },
    ];
    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'resume',
      runId: 'retry',
      startIndex: 1,
      action: { targetAction: 'guided', refTarget: '', internalActions },
    });
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-complete', runId: 'retry', ok: true })
      )
    );
    const guided = (GuidedHandler as jest.Mock).mock.results[0]!.value;
    expect(guided.resetProgress).toHaveBeenCalledWith(1);
    expect(guided.executeGuidedStep).toHaveBeenCalledTimes(1);
    expect(guided.executeGuidedStep).toHaveBeenCalledWith(
      internalActions[1],
      1,
      2,
      undefined,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(transport.postedMessages).toContainEqual(
      expect.objectContaining({ kind: 'step-progress', index: 1, total: 2 })
    );
    expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ kind: 'step-progress', index: 0 }));
    uninstall();
  });

  it.each(['queued', 'early'])(
    'does not execute a %s cancelled command after the active run settles',
    async (timing) => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
      let release!: () => void;
      executeOf(ButtonHandler).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ outcome: 'ok' });
          })
      );
      transport.emit(stampStepCommand('do', 'button', '#active', 'active'));
      await waitFor(() => expect(executeOf(ButtonHandler)).toHaveBeenCalledTimes(1));
      const command = stampStepCommand('do', 'button', '#cancelled', 'cancelled');
      const cancel: CrossTabMessage = {
        source: 'pathfinder',
        senderId: 'controller',
        timestamp: 0,
        kind: 'step-cancel',
        stepId: 's1',
        runId: 'cancelled',
      };
      transport.emit(timing === 'queued' ? command : cancel);
      transport.emit(timing === 'queued' ? cancel : command);
      transport.emit(stampStepCommand('do', 'button', '#after', 'after'));
      release();
      await waitFor(() =>
        expect(transport.postedMessages).toContainEqual(
          expect.objectContaining({ kind: 'step-complete', runId: 'after', ok: true })
        )
      );
      expect(executeOf(ButtonHandler).mock.calls.map(([data]) => data.refTarget)).toEqual(['#active', '#after']);
      if (timing === 'queued') {
        expect(transport.postedMessages).toContainEqual(
          expect.objectContaining({ kind: 'step-complete', runId: 'cancelled', ok: false })
        );
      }
      uninstall();
    }
  );

  it('starts successive guided runs on the same handler at step zero', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    const internalActions = [
      { targetAction: 'highlight', refTarget: '#a' },
      { targetAction: 'button', refTarget: '#b' },
    ];
    const executeGuidedStep = (GuidedHandler as jest.Mock).mock.results[0]?.value.executeGuidedStep as jest.Mock;

    for (const runId of ['run-A', 'run-B']) {
      transport.emit({
        source: 'pathfinder',
        senderId: 'controller',
        timestamp: 0,
        kind: 'step-command',
        phase: 'do',
        stepId: 'guided-restart',
        runId,
        action: { targetAction: 'guided', refTarget: '', internalActions },
      });
      await waitFor(() =>
        expect(transport.postedMessages).toContainEqual(
          expect.objectContaining({ kind: 'step-complete', stepId: 'guided-restart', runId, ok: true })
        )
      );
    }

    expect(GuidedHandler).toHaveBeenCalledTimes(1);
    expect(executeGuidedStep).toHaveBeenCalledTimes(4);
    expect(executeGuidedStep).toHaveBeenNthCalledWith(
      1,
      internalActions[0],
      0,
      2,
      undefined,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(executeGuidedStep).toHaveBeenNthCalledWith(
      2,
      internalActions[1],
      1,
      2,
      undefined,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(executeGuidedStep).toHaveBeenNthCalledWith(
      3,
      internalActions[0],
      0,
      2,
      undefined,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(executeGuidedStep).toHaveBeenNthCalledWith(
      4,
      internalActions[1],
      1,
      2,
      undefined,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    uninstall();
  });

  // The cross-tab receive gate keeps its own hand-written guided verb list,
  // deliberately not derived from GUIDED_ACTION_TYPES: deriving a wire contract
  // from a local action union lets a refactor widen what one tab accepts from
  // another (decision §5 on #1525). These cases pin the two in agreement
  // behaviourally, so drift fails here instead of reaching the guided handler
  // with a verb it has no listener for.
  const guidedSubstepCommand = (stepId: string, targetAction: string) => ({
    source: 'pathfinder' as const,
    senderId: 'controller',
    timestamp: 0,
    kind: 'step-command' as const,
    phase: 'do' as const,
    stepId,
    runId: `run-${stepId}`,
    action: {
      targetAction: 'guided',
      refTarget: '',
      internalActions: [{ targetAction, refTarget: '#a' }],
    },
  });

  const guidedStepMock = () => (GuidedHandler as jest.Mock).mock.results[0]?.value.executeGuidedStep as jest.Mock;

  const guidedVerbsHandled = () =>
    guidedStepMock().mock.calls.map((call) => (call[0] as { targetAction: string }).targetAction);

  // A verb refused at the envelope validator produces no reply, so there is no
  // reply of its own to await. Emitting a known-good command behind it and
  // awaiting THAT reply is the positive signal: a refusal is synchronous inside
  // `emit`, and an accepted command is queued serially ahead of the drain, so
  // either way the executor has finished with the message under test.
  const drainExecutor = async (transport: FakeCrossTabTransport) => {
    transport.emit(guidedSubstepCommand('g-drain', 'button'));
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-complete', stepId: 'g-drain', ok: true })
      )
    );
  };

  it.each([...GUIDED_DOM_ACTION_TYPES])('relays a guided "%s" substep to the guided handler', async (targetAction) => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(guidedSubstepCommand('g-ok', targetAction));

    await waitFor(() => expect(guidedStepMock()).toHaveBeenCalledTimes(1));
    expect(guidedStepMock().mock.calls[0]![0]).toEqual(expect.objectContaining({ targetAction }));
    uninstall();
  });

  it.each(INTERACTIVE_ACTION_TYPES.filter((a) => !GUIDED_ACTION_TYPES.includes(a as never)))(
    'never hands the guided handler a substep carrying the non-guided verb "%s"',
    async (targetAction) => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

      transport.emit(guidedSubstepCommand('g-bad', targetAction));

      // Refusal is legitimate at either layer — the envelope validator drops the
      // message outright for a verb outside the receive gate, and runGuided
      // refuses the rest. What must never happen is the verb reaching the
      // handler, or the step being reported complete.
      await drainExecutor(transport);
      expect(guidedVerbsHandled()).toEqual(['button']);
      expect(transport.postedMessages).not.toContainEqual(
        expect.objectContaining({ kind: 'step-complete', stepId: 'g-bad', ok: true })
      );
      uninstall();
    }
  );

  it('relays a guided noop substep to the guided handler and reports the step complete', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(guidedSubstepCommand('g-noop', 'noop'));

    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-complete', stepId: 'g-noop', ok: true })
      )
    );
    expect(guidedVerbsHandled()).toEqual(['noop']);
    uninstall();
  });

  it('still drops a noop outside a guided block at the receive gate', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    const base = guidedSubstepCommand('ms-noop', 'noop');

    transport.emit({ ...base, action: { ...base.action, targetAction: 'multistep' } });
    transport.emit({ ...guidedSubstepCommand('top-noop', 'noop'), action: { targetAction: 'noop', refTarget: '' } });

    await drainExecutor(transport);
    expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ stepId: 'ms-noop' }));
    expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ stepId: 'top-noop' }));
    uninstall();
  });

  it('posts step-progress for each action during a multi-step replay', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, { showToDoMs: 0, settleMs: 0, interStepMs: 0 }, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'ms3',
      runId: 'run-ms3',
      action: {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [
          { targetAction: 'highlight', refTarget: '#a' },
          { targetAction: 'button', refTarget: '#b' },
        ],
      },
    });

    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-progress', stepId: 'ms3', runId: 'run-ms3', index: 0, total: 2 })
      )
    );
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-progress', stepId: 'ms3', runId: 'run-ms3', index: 1, total: 2 })
      )
    );
    uninstall();
  });

  it('echoes the runId from step-command in step-complete and step-progress replies', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, { showToDoMs: 0, settleMs: 0, interStepMs: 0 }, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'echo-step',
      runId: 'echo-run-42',
      action: {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [{ targetAction: 'highlight', refTarget: '#a' }],
      },
    });

    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-progress', stepId: 'echo-step', runId: 'echo-run-42' })
      )
    );
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-complete', stepId: 'echo-step', runId: 'echo-run-42', ok: true })
      )
    );
    uninstall();
  });

  it('posts step-complete after a multi-step replay finishes', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, { showToDoMs: 0, settleMs: 0, interStepMs: 0 }, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'step-command',
      phase: 'do',
      stepId: 'ms2',
      runId: 'run-ms2',
      action: {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [{ targetAction: 'highlight', refTarget: '#a' }],
      },
    });

    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'step-complete', stepId: 'ms2', runId: 'run-ms2', ok: true })
      )
    );
    uninstall();
  });

  it('rejects an unsupported internal action at runAction without routing it', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    (isInteractiveActionType as unknown as jest.Mock).mockReturnValueOnce(false);

    transport.emit(stampStepCommand('do', 'highlight', '#x'));

    await waitFor(() => expect(isInteractiveActionType).toHaveBeenCalledWith('highlight'));
    expect(executeOf(FocusHandler)).not.toHaveBeenCalled();
    expect(executeOf(ButtonHandler)).not.toHaveBeenCalled();
    uninstall();
  });

  it('responds to a controller heartbeat with a live heartbeat', () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(controllerHeartbeat());

    expect(transport.postedMessages).toContainEqual({ kind: 'heartbeat', role: 'live' });
    uninstall();
  });

  it('closes the live-tab sidebar when a controller takes over', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(stampSidebarHandoff('close'));

    await waitFor(() =>
      expect(getAppEvents().publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'close-extension-sidebar' }))
    );
    uninstall();
  });

  it('reopens the sidebar when the controller leaves and the slot is free', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(stampSidebarHandoff('close'));
    transport.emit(stampSidebarHandoff('reopen'));

    await waitFor(() => expect(sidebarState.openSidebar).toHaveBeenCalled());
    uninstall();
  });

  it('returns the signed reader position when reopening the sidebar', async () => {
    const returned = jest.fn();
    const unsubscribe = readerReturnChannel.subscribe(returned);
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    const position = { doc: 'backend-guide:path', milestoneUrl: 'backend-guide:three', trackId: 'builder' };
    transport.emit(stampSidebarHandoff('close'));
    transport.emit({ ...stampSidebarHandoff('reopen'), position } as CrossTabMessage);
    await waitFor(() => expect(returned).toHaveBeenCalledWith(position));
    unsubscribe();
    uninstall();
  });

  it('does not reopen when another plugin occupies the sidebar', async () => {
    (isExtensionSidebarOwnedByOther as jest.Mock).mockReturnValue(true);
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit(stampSidebarHandoff('close'));
    transport.emit(stampSidebarHandoff('reopen'));

    await Promise.resolve();
    await Promise.resolve();
    expect(sidebarState.openSidebar).not.toHaveBeenCalled();
    uninstall();
  });

  it('evaluates a check-requirements request against the live tab and replies', async () => {
    (checkRequirements as jest.Mock).mockResolvedValue({
      requirements: 'navmenu-open',
      pass: false,
      error: [{ requirement: 'navmenu-open', pass: false, canFix: true, fixType: 'navigation' }],
    });
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'check-requirements',
      requestId: 'r1',
      stepId: 's1',
      requirements: 'navmenu-open',
    });

    await waitFor(() =>
      expect(checkRequirements).toHaveBeenCalledWith(expect.objectContaining({ requirements: 'navmenu-open' }))
    );
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({
          kind: 'requirement-result',
          requestId: 'r1',
          stepId: 's1',
          result: expect.objectContaining({ pass: false }),
        })
      )
    );
    uninstall();
  });
  it('preserves commas in condition arrays on the live tab', async () => {
    (checkRequirements as jest.Mock).mockResolvedValue({
      requirements: ['has-dashboard-named:CPU, memory'],
      pass: false,
      error: [{ requirement: 'navmenu-open', pass: false, canFix: true, fixType: 'navigation' }],
    });
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'check-requirements',
      requestId: 'r1',
      stepId: 's1',
      requirements: ['has-dashboard-named:CPU, memory'],
    });

    await waitFor(() =>
      expect(checkRequirements).toHaveBeenCalledWith(
        expect.objectContaining({ requirements: ['has-dashboard-named:CPU, memory'] })
      )
    );
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({
          kind: 'requirement-result',
          requestId: 'r1',
          stepId: 's1',
          result: expect.objectContaining({ pass: false }),
        })
      )
    );
    uninstall();
  });

  it('runs a fix-requirement against the live tab and replies with the outcome', async () => {
    (dispatchFix as jest.Mock).mockResolvedValue({ ok: true });
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'fix-requirement',
      requestId: 'f1',
      stepId: 's1',
      requirements: 'navmenu-open',
      fixType: 'navigation',
    });

    await waitFor(() =>
      expect(dispatchFix).toHaveBeenCalledWith(
        expect.objectContaining({ fixType: 'navigation', requirements: 'navmenu-open' })
      )
    );
    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'fix-result', requestId: 'f1', stepId: 's1', ok: true })
      )
    );
    uninstall();
  });

  it('replies with a failed fix-result when the live-tab fix throws', async () => {
    (dispatchFix as jest.Mock).mockRejectedValue(new Error('boom'));
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'fix-requirement',
      requestId: 'f2',
      stepId: 's1',
      requirements: 'navmenu-open',
      fixType: 'navigation',
    });

    await waitFor(() =>
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'fix-result', requestId: 'f2', ok: false })
      )
    );
    uninstall();
  });

  it('only installs once until uninstalled', () => {
    const first = new FakeCrossTabTransport('live-self');
    const second = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(first, DEFAULT_PACING, openAuthGate);
    installLiveTabExecutor(second, DEFAULT_PACING, openAuthGate);

    expect(first.started).toBe(true);
    expect(second.started).toBe(false);
    uninstall();
  });

  it('does not brick the executor if a handler constructor throws (NEW-1064-1)', () => {
    (ButtonHandler as unknown as jest.Mock).mockImplementationOnce(() => {
      throw new Error('constructor boom');
    });
    const first = new FakeCrossTabTransport('live-self');
    expect(() => installLiveTabExecutor(first, DEFAULT_PACING, openAuthGate)).toThrow('constructor boom');
    expect(first.started).toBe(false);

    // installed stayed false, so a later init installs cleanly rather than
    // being permanently blocked by the failed attempt.
    const second = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(second, DEFAULT_PACING, openAuthGate);
    expect(second.started).toBe(true);
    uninstall();
  });

  it('does not execute commands delivered after uninstall (NEW-1064-2)', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    uninstall();

    transport.emit(stampStepCommand('do', 'highlight', '#target'));
    await Promise.resolve();

    expect(executeOf(FocusHandler)).not.toHaveBeenCalled();
  });

  it('drops a command with an unrecognized action at the sink (T1 defense in depth)', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    const forged = {
      ...stampStepCommand('do', 'highlight', '#t'),
      action: { targetAction: 'exec', refTarget: '#t' },
    } as CrossTabMessage;
    transport.emit(forged);
    await Promise.resolve();

    expect(executeOf(FocusHandler)).not.toHaveBeenCalled();
    uninstall();
  });

  it('drops a forged fix-requirement missing required fields without dispatching a fix (T1 / security gate)', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    // fix-requirement is the highest-risk kind — runRemoteFix → dispatchFix
    // performs navigation / DOM mutation on the authenticated live tab. A message
    // missing the required `requirements` string must be dropped at the gate, so
    // dispatchFix is never reached and no fix-result is posted back.
    const forged = {
      source: 'pathfinder',
      senderId: 'attacker',
      timestamp: 0,
      kind: 'fix-requirement',
      requestId: 'x1',
      stepId: 's1',
      fixType: 'navigation',
    } as unknown as CrossTabMessage;
    transport.emit(forged);
    await Promise.resolve();

    expect(dispatchFix).not.toHaveBeenCalled();
    expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ kind: 'fix-result' }));
    uninstall();
  });

  it('drops a forged check-requirements missing required fields without probing the DOM (T1 / security gate)', async () => {
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

    const forged = {
      source: 'pathfinder',
      senderId: 'attacker',
      timestamp: 0,
      kind: 'check-requirements',
      requestId: 'x2',
      stepId: 's1',
    } as unknown as CrossTabMessage;
    transport.emit(forged);
    await Promise.resolve();

    expect(checkRequirements).not.toHaveBeenCalled();
    expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ kind: 'requirement-result' }));
    uninstall();
  });

  describe('auth gate — side-effecting commands require verified session', () => {
    it('drops step-command from an unpaired sender (closed gate)', async () => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, closedAuthGate);

      transport.emit(stampStepCommand('do', 'highlight', '#t'));
      await Promise.resolve();

      expect(executeOf(FocusHandler)).not.toHaveBeenCalled();
      uninstall();
    });

    it('drops check-requirements from unpaired sender (closed gate)', async () => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, closedAuthGate);

      transport.emit({
        source: 'pathfinder',
        senderId: 'attacker',
        timestamp: 0,
        kind: 'check-requirements',
        requestId: 'r1',
        stepId: 's1',
        requirements: 'navmenu-open',
      });
      await Promise.resolve();

      expect(checkRequirements).not.toHaveBeenCalled();
      uninstall();
    });

    it('drops fix-requirement from unpaired sender (closed gate)', async () => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, closedAuthGate);

      transport.emit({
        source: 'pathfinder',
        senderId: 'attacker',
        timestamp: 0,
        kind: 'fix-requirement',
        requestId: 'f1',
        stepId: 's1',
        requirements: 'navmenu-open',
        fixType: 'navigation',
      });
      await Promise.resolve();

      expect(dispatchFix).not.toHaveBeenCalled();
      uninstall();
    });

    it('executes step-command from a verified session (open gate)', async () => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

      transport.emit(stampStepCommand('do', 'highlight', '#t'));

      await waitFor(() => expect(executeOf(FocusHandler)).toHaveBeenCalled());
      uninstall();
    });

    it('executes check-requirements from a verified session (open gate)', async () => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

      transport.emit({
        source: 'pathfinder',
        senderId: 'controller',
        timestamp: 0,
        kind: 'check-requirements',
        requestId: 'r2',
        stepId: 's2',
        requirements: 'navmenu-open',
      });

      await waitFor(() => expect(checkRequirements).toHaveBeenCalled());
      uninstall();
    });

    it('executes fix-requirement from a verified session (open gate)', async () => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);

      transport.emit({
        source: 'pathfinder',
        senderId: 'controller',
        timestamp: 0,
        kind: 'fix-requirement',
        requestId: 'f2',
        stepId: 's2',
        requirements: 'navmenu-open',
        fixType: 'navigation',
      });

      await waitFor(() => expect(dispatchFix).toHaveBeenCalled());
      uninstall();
    });

    it('stores pending challenge when pairing-challenge arrives', () => {
      const challenges: unknown[] = [];
      const gate = {
        async verifySignedMessage(): Promise<boolean> {
          return false;
        },
        setPendingChallenge(c: unknown): void {
          challenges.push(c);
        },
        setOwnLiveTabId(): void {},
        onSessionAccepted(): () => void {
          return () => {};
        },
      };
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, gate);

      transport.emit({
        source: 'pathfinder',
        senderId: 'ctrl-1',
        timestamp: 0,
        kind: 'pairing-challenge',
        sessionId: 'sess-1',
        publicKeyB64: 'abc123',
        pairingId: 'pairing-1',
        pairingProof: 'proof-1',
      } as CrossTabMessage);

      expect(challenges).toHaveLength(1);
      expect(challenges[0]).toMatchObject({
        sessionId: 'sess-1',
        publicKeyB64: 'abc123',
        senderTabId: 'ctrl-1',
        pairingId: 'pairing-1',
        pairingProof: 'proof-1',
      });
      uninstall();
    });

    it('heartbeat from controller replies without auth check', () => {
      const transport = new FakeCrossTabTransport('live-self');
      const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, closedAuthGate);

      transport.emit(controllerHeartbeat());

      expect(transport.postedMessages).toContainEqual({ kind: 'heartbeat', role: 'live' });
      uninstall();
    });
  });
});

describe('passive observation messages', () => {
  const subscription = (senderId: string): CrossTabMessage =>
    ({
      source: 'pathfinder',
      senderId,
      timestamp: 0,
      kind: 'observation-subscribe',
      generation: 1,
      subscriptionId: `sub-${senderId}`,
      guideKey: 'bundled:guide',
      revision: 0,
      steps: [{ id: 'save', cursor: 0, actions: [{ targetAction: 'button', refTarget: '#observed-save' }] }],
    }) as CrossTabMessage;

  afterEach(() => {
    document.body.replaceChildren();
    jest.mocked(checkPostconditions).mockReset();
  });

  it('installs no matcher for an unpaired subscription (closed gate)', async () => {
    document.body.innerHTML = '<button id="observed-save">Save</button>';
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, closedAuthGate);
    transport.emit(subscription('attacker'));
    await Promise.resolve();
    document.querySelector<HTMLButtonElement>('#observed-save')!.click();
    expect(transport.postedMessages).not.toContainEqual(expect.objectContaining({ kind: 'observation-evidence' }));
    uninstall();
  });

  it('reports identifiers only for a verified subscription (open gate)', async () => {
    document.body.innerHTML = '<button id="observed-save">Save</button>';
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    transport.emit(subscription('controller'));
    await waitFor(async () => {
      document.querySelector<HTMLButtonElement>('#observed-save')!.click();
      expect(transport.postedMessages).toContainEqual(
        expect.objectContaining({ kind: 'observation-evidence', id: 'save', index: 0 })
      );
    });
    const evidence = (transport.postedMessages as Array<Record<string, unknown>>).find(
      (message) => message.kind === 'observation-evidence'
    )!;
    expect(Object.keys(evidence).sort()).toEqual(['guideKey', 'id', 'index', 'kind', 'subscriptionId']);
    uninstall();
  });

  it('routes a passive check to postconditions without retries', async () => {
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    jest.mocked(checkPostconditions).mockResolvedValue({ requirements: 'has-datasources', pass: true, error: [] });
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'check-requirements',
      requestId: 'passive-1',
      stepId: 's1',
      requirements: 'has-datasources',
      passive: true,
    } as CrossTabMessage);
    await waitFor(() =>
      expect(checkPostconditions).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0, lazyRender: false }))
    );
    expect(checkRequirements).not.toHaveBeenCalledWith(expect.objectContaining({ requirements: 'has-datasources' }));
    uninstall();
  });
});

it.each([undefined, false, true])(
  'forwards command opt-in only when explicitly true (%s)',
  async (allowCodaExecution) => {
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    jest.mocked(checkPostconditions).mockResolvedValue({ requirements: 'coda-exit-zero:true', pass: true, error: [] });
    const transport = new FakeCrossTabTransport('live-self');
    const uninstall = installLiveTabExecutor(transport, DEFAULT_PACING, openAuthGate);
    transport.emit({
      source: 'pathfinder',
      senderId: 'controller',
      timestamp: 0,
      kind: 'check-requirements',
      requestId: 'explicit-command',
      stepId: 's1',
      requirements: 'coda-exit-zero:true',
      passive: true,
      allowCodaExecution,
    } as CrossTabMessage);
    await waitFor(() =>
      expect(checkPostconditions).toHaveBeenCalledWith(
        expect.objectContaining({
          requirements: 'coda-exit-zero:true',
          allowCodaExecution: allowCodaExecution === true,
        })
      )
    );
    uninstall();
  }
);
