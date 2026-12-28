import React from 'react';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { clearHeldCompletionRequests, renderWithCoordinator as render } from '../../test-utils/completion-coordinator';
import { InteractiveStep, executeWithLazyScroll } from './interactive-step';
import { InteractiveModeContext } from '../../global-state/interactive-mode-context';
import { ControllerChannelProvider } from '../../global-state/controller-channel';
import { TEST_PAIRING } from '../../test-utils/fake-cross-tab-transport';
import { createPairingAcceptProof } from '../../lib/pairing-manager';
import { testIds } from '../../constants/testIds';
import { resetCompletionStoreForTests } from '../../global-state/completion-store';
import { reportStepSkipped } from '../../lib/analytics';

jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportStepSkipped: jest.fn(),
}));

describe('executeWithLazyScroll: step outcome propagation', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('propagates the action result for non-DOM actions instead of assuming success', async () => {
    const failed = await executeWithLazyScroll('', false, undefined, async () => false, 'noop');
    expect(failed).toEqual({ outcome: 'error', elementFound: true });

    const passed = await executeWithLazyScroll('', false, undefined, async () => true, 'noop');
    expect(passed).toEqual({ outcome: 'ok', elementFound: true });
  });

  it('reports outcome: error when the element is found but the step itself fails', async () => {
    const target = document.createElement('div');
    target.id = 'step-target';
    document.body.appendChild(target);

    // executeStep resolves false on execution/post-verification failure —
    // element discovery succeeding must not mask that.
    const result = await executeWithLazyScroll('#step-target', false, undefined, async () => false, 'highlight');

    expect(result.elementFound).toBe(true);
    expect(result.outcome).toBe('error');
  });

  it('reports element-not-found failures with outcome: error and an error message', async () => {
    const action = jest.fn(async () => true);
    const result = await executeWithLazyScroll('#missing', false, undefined, action, 'highlight');

    expect(result).toEqual({
      outcome: 'error',
      elementFound: false,
      error: 'Element not found: #missing',
    });
    expect(action).not.toHaveBeenCalled();
  });
});

describe('InteractiveStep: showMeText label override', () => {
  it('renders custom Show me label when showMeText is provided', () => {
    render(
      <InteractiveStep
        targetAction="highlight"
        refTarget="a[href='/dashboards']"
        showMe
        doIt={false}
        showMeText="Reveal"
      >
        Example
      </InteractiveStep>
    );

    expect(screen.getByRole('button', { name: 'Reveal' })).toBeInTheDocument();
  });

  it('keeps a show-only step incomplete when the action fails', async () => {
    render(
      <InteractiveStep
        stepId="show-only-failure"
        targetAction="highlight"
        refTarget="#missing-show-target"
        showMe
        doIt={false}
      >
        Example
      </InteractiveStep>
    );

    const showMeButton = await screen.findByRole('button', { name: /show me/i });
    await waitFor(() => expect(showMeButton).toBeEnabled());
    fireEvent.click(showMeButton);

    const step = screen.getByTestId(testIds.interactive.step('show-only-failure'));
    await waitFor(() => expect(step).toHaveAttribute('data-test-step-state', 'error'));
    expect(screen.queryByTestId(testIds.interactive.stepCompleted('show-only-failure'))).not.toBeInTheDocument();
  });
});

it('tells its section while Do it runs', async () => {
  const onExecutingChange = jest.fn();
  render(
    <InteractiveStep
      stepId="do-running"
      targetAction="highlight"
      refTarget="#missing-do-target"
      showMe={false}
      onExecutingChange={onExecutingChange}
    >
      Example
    </InteractiveStep>
  );
  const doIt = await screen.findByTestId(testIds.interactive.doItButton('do-running'));
  await waitFor(() => expect(doIt).toBeEnabled());
  fireEvent.click(doIt);
  await waitFor(() => expect(onExecutingChange.mock.calls).toEqual([[true], [false]]));
});

describe('InteractiveStep: objectives', () => {
  const SATISFIED_OBJECTIVE_TARGET = '#objectives-target';
  const UNSATISFIABLE_REQUIREMENT = 'on-page:/pathfinder-objectives-never-here';

  beforeEach(() => {
    const target = document.createElement('div');
    target.id = 'objectives-target';
    document.body.appendChild(target);
  });

  afterEach(() => {
    document.getElementById('objectives-target')?.remove();
    resetCompletionStoreForTests();
  });

  it('auto-completes a step whose objectives are satisfied even while its requirements fail', async () => {
    const onComplete = jest.fn();

    render(
      <InteractiveStep
        stepId="objectives-autocomplete"
        targetAction="highlight"
        refTarget={SATISFIED_OBJECTIVE_TARGET}
        requirements={UNSATISFIABLE_REQUIREMENT}
        objectives="exists-reftarget"
        onComplete={onComplete}
      >
        Example
      </InteractiveStep>
    );

    const step = screen.getByTestId(testIds.interactive.step('objectives-autocomplete'));
    await waitFor(() => expect(step).toHaveAttribute('data-test-step-state', 'completed'));
    expect(screen.getByTestId(testIds.interactive.stepCompleted('objectives-autocomplete'))).toBeInTheDocument();
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
  });

  it('suppresses the blocking requirements explanation once objectives are satisfied', async () => {
    render(
      <InteractiveStep
        stepId="objectives-suppress"
        targetAction="highlight"
        refTarget={SATISFIED_OBJECTIVE_TARGET}
        requirements={UNSATISFIABLE_REQUIREMENT}
        objectives="exists-reftarget"
      >
        Example
      </InteractiveStep>
    );

    const step = screen.getByTestId(testIds.interactive.step('objectives-suppress'));
    await waitFor(() => expect(step).toHaveAttribute('data-test-step-state', 'completed'));
    expect(screen.queryByTestId(testIds.interactive.requirementCheck('objectives-suppress'))).not.toBeInTheDocument();
  });

  it('still blocks on the same failing requirements when no objectives are authored', async () => {
    render(
      <InteractiveStep
        stepId="objectives-absent"
        targetAction="highlight"
        refTarget={SATISFIED_OBJECTIVE_TARGET}
        requirements={UNSATISFIABLE_REQUIREMENT}
      >
        Example
      </InteractiveStep>
    );

    expect(await screen.findByTestId(testIds.interactive.requirementCheck('objectives-absent'))).toBeInTheDocument();
    expect(screen.getByTestId(testIds.interactive.step('objectives-absent'))).toHaveAttribute(
      'data-test-step-state',
      'requirements-unmet'
    );
  });

  it('reports a section-managed step complete through the objectives path', async () => {
    const onStepComplete = jest.fn();

    render(
      <InteractiveStep
        stepId="section-1-step-1"
        sectionId="section-1"
        targetAction="highlight"
        refTarget={SATISFIED_OBJECTIVE_TARGET}
        requirements={UNSATISFIABLE_REQUIREMENT}
        objectives="exists-reftarget"
        onStepComplete={onStepComplete}
      >
        Example
      </InteractiveStep>
    );

    await waitFor(() => expect(onStepComplete).toHaveBeenCalledWith('section-1-step-1'));
    expect(screen.getByTestId(testIds.interactive.stepCompleted('section-1-step-1'))).toBeInTheDocument();
  });
});

describe('InteractiveStep: formfill validation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  it('shows the form hint for a mismatch and becomes valid when the value matches', async () => {
    const input = document.createElement('input');
    input.name = 'validated-form';
    document.body.appendChild(input);

    render(
      <InteractiveStep
        stepId="validated-form-step"
        targetAction="formfill"
        refTarget="input[name='validated-form']"
        targetValue="expected value"
        formHint="Please enter the expected value"
        validateInput
      >
        Enter the expected value
      </InteractiveStep>
    );

    const step = screen.getByTestId(testIds.interactive.step('validated-form-step'));
    fireEvent.input(input, { target: { value: 'wrong value' } });
    await act(async () => jest.advanceTimersByTime(2000));
    expect(step).toHaveAttribute('data-test-form-state', 'invalid');
    expect(screen.getByTestId(testIds.interactive.formHintWarning('validated-form-step'))).toHaveTextContent(
      'Please enter the expected value'
    );

    fireEvent.input(input, { target: { value: 'expected value' } });
    await act(async () => jest.advanceTimersByTime(2000));
    await waitFor(() => expect(step).toHaveAttribute('data-test-step-state', 'completed'));
    expect(screen.getByTestId(testIds.interactive.stepCompleted('validated-form-step'))).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.interactive.formHintWarning('validated-form-step'))).not.toBeInTheDocument();
  });

  it('validates a form target that appears after the step mounts', async () => {
    render(
      <InteractiveStep
        stepId="late-form-step"
        targetAction="formfill"
        refTarget="input[name='late-validated-form']"
        targetValue="expected value"
        formHint="Please enter the expected value"
        validateInput
      >
        Enter the expected value
      </InteractiveStep>
    );

    const input = document.createElement('input');
    input.name = 'late-validated-form';
    document.body.appendChild(input);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => jest.advanceTimersByTime(50));
    await act(async () => {});

    const step = screen.getByTestId(testIds.interactive.step('late-form-step'));
    fireEvent.input(input, { target: { value: 'wrong value' } });
    await act(async () => {});
    await act(async () => jest.advanceTimersByTime(2000));
    expect(step).toHaveAttribute('data-test-form-state', 'invalid');
    expect(screen.getByTestId(testIds.interactive.formHintWarning('late-form-step'))).toHaveTextContent(
      'Please enter the expected value'
    );

    fireEvent.input(input, { target: { value: 'expected value' } });
    await act(async () => {});
    await act(async () => jest.advanceTimersByTime(2000));
    await waitFor(() => expect(step).toHaveAttribute('data-test-step-state', 'completed'));
  });
});

describe('InteractiveStep: navigate action type', () => {
  it('renders "Go there" button instead of "Do it" for navigate actions', () => {
    render(
      <InteractiveStep targetAction="navigate" refTarget="/d/qD-rVv6Mz/state-timeline">
        Navigate to the dashboard
      </InteractiveStep>
    );

    expect(screen.getByRole('button', { name: 'Go there' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /do it/i })).not.toBeInTheDocument();
  });

  it('does not render "Show me" button for navigate actions', () => {
    render(
      <InteractiveStep targetAction="navigate" refTarget="/d/qD-rVv6Mz/state-timeline" showMe={true}>
        Navigate to the dashboard
      </InteractiveStep>
    );

    // Even with showMe={true}, navigate actions should not show "Show me" button
    expect(screen.queryByRole('button', { name: /show me/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go there' })).toBeInTheDocument();
  });

  it('renders correct content for navigate action', () => {
    render(
      <InteractiveStep targetAction="navigate" refTarget="/d/qD-rVv6Mz/state-timeline" stepId="section-1-step-1">
        <strong>State Timeline</strong> — Dashboard for tracking service status
      </InteractiveStep>
    );

    expect(screen.getByText(/State Timeline/)).toBeInTheDocument();

    const stepContainer = screen.getByText(/State Timeline/).closest('.interactive-step');
    expect(stepContainer).toBeInTheDocument();
    expect(stepContainer).toHaveAttribute('data-targetaction', 'navigate');
  });
});

describe('InteractiveStep: noop action type', () => {
  it('renders no buttons when both showMe and doIt are false (noop behavior)', () => {
    render(
      <InteractiveStep targetAction="noop" refTarget="" showMe={false} doIt={false}>
        This is an instructional step with no actions
      </InteractiveStep>
    );

    expect(screen.getByText('This is an instructional step with no actions')).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: /show me/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /do it/i })).not.toBeInTheDocument();
  });

  it('renders content correctly for noop action in a sequence context', () => {
    render(
      <InteractiveStep targetAction="noop" refTarget="" showMe={false} doIt={false} stepId="section-1-step-2">
        <p>Read the documentation before proceeding</p>
      </InteractiveStep>
    );

    expect(screen.getByText('Read the documentation before proceeding')).toBeInTheDocument();

    const stepContainer = screen.getByText('Read the documentation before proceeding').closest('.interactive-step');
    expect(stepContainer).toBeInTheDocument();
    expect(stepContainer).toHaveAttribute('data-targetaction', 'noop');
  });
});

describe('InteractiveStep: popout action type', () => {
  it("renders an 'Undock' button when targetvalue is 'floating'", () => {
    render(
      <InteractiveStep targetAction="popout" refTarget="" targetValue="floating">
        Move me out of the way
      </InteractiveStep>
    );

    expect(screen.getByRole('button', { name: 'Undock' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /do it/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /show me/i })).not.toBeInTheDocument();
  });

  it("renders a 'Dock' button when targetvalue is 'sidebar'", () => {
    render(
      <InteractiveStep targetAction="popout" refTarget="" targetValue="sidebar">
        Put me back in the sidebar
      </InteractiveStep>
    );

    expect(screen.getByRole('button', { name: 'Dock' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /do it/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /show me/i })).not.toBeInTheDocument();
  });

  it('does not render a "Show me" button even when showMe is true', () => {
    render(
      <InteractiveStep targetAction="popout" refTarget="" targetValue="floating" showMe={true}>
        Pop out
      </InteractiveStep>
    );

    expect(screen.queryByRole('button', { name: /show me/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undock' })).toBeInTheDocument();
  });

  it("dispatches 'pathfinder-request-pop-out' when Undock is clicked", async () => {
    const dispatchSpy = jest.spyOn(document, 'dispatchEvent');
    try {
      render(
        <InteractiveStep targetAction="popout" refTarget="" targetValue="floating" stepId="popout-undock-step">
          Pop out
        </InteractiveStep>
      );

      const button = screen.getByRole('button', { name: 'Undock' });
      button.click();
      // Allow the async pipeline to dispatch
      await new Promise((resolve) => setTimeout(resolve, 0));

      const popOutCall = dispatchSpy.mock.calls.find(
        (call) => (call[0] as Event).type === 'pathfinder-request-pop-out'
      );
      expect(popOutCall).toBeDefined();
    } finally {
      dispatchSpy.mockRestore();
    }
  });

  it("dispatches 'pathfinder-request-dock' when Dock is clicked", async () => {
    const dispatchSpy = jest.spyOn(document, 'dispatchEvent');
    try {
      render(
        <InteractiveStep targetAction="popout" refTarget="" targetValue="sidebar" stepId="popout-dock-step">
          Dock
        </InteractiveStep>
      );

      const button = screen.getByRole('button', { name: 'Dock' });
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const dockCall = dispatchSpy.mock.calls.find((call) => (call[0] as Event).type === 'pathfinder-request-dock');
      expect(dockCall).toBeDefined();
    } finally {
      dispatchSpy.mockRestore();
    }
  });
});

describe('InteractiveStep: controller mode emits over the channel instead of executing', () => {
  function makeTransport() {
    let listener: ((message: any) => void) | null = null;
    return {
      start: jest.fn(),
      stop: jest.fn(),
      post: jest.fn(),
      onMessage: jest.fn((l: (message: any) => void) => {
        listener = l;
        return () => {
          listener = null;
        };
      }),
      emit: (message: any) => listener?.(message),
    };
  }

  function countRequirementChecks(transport: ReturnType<typeof makeTransport>): number {
    return transport.post.mock.calls.map((c) => c[0]).filter((p: any) => p.kind === 'check-requirements').length;
  }

  async function pairWithLive(transport: ReturnType<typeof makeTransport>, liveId = 'live') {
    await waitFor(() =>
      expect(transport.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pairing-challenge' }))
    );
    const challenges = transport.post.mock.calls.map((c) => c[0]).filter((p: any) => p.kind === 'pairing-challenge');
    const challenge = challenges[challenges.length - 1];
    const acceptProof = await createPairingAcceptProof(TEST_PAIRING.pairingSecret, {
      pairingId: TEST_PAIRING.pairingId,
      sessionId: challenge.sessionId,
      liveTabId: liveId,
    });
    act(() =>
      transport.emit({
        source: 'pathfinder',
        senderId: liveId,
        timestamp: 0,
        kind: 'pairing-accept',
        sessionId: challenge.sessionId,
        pairingId: TEST_PAIRING.pairingId,
        acceptProof,
      })
    );
    await waitFor(() =>
      expect(transport.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'sidebar-handoff' }))
    );
  }

  async function renderPairedController(transport: ReturnType<typeof makeTransport>, children: React.ReactNode) {
    const view = render(
      <InteractiveModeContext.Provider value="controller">
        <ControllerChannelProvider transport={transport} pairing={TEST_PAIRING}>
          {null}
        </ControllerChannelProvider>
      </InteractiveModeContext.Provider>
    );
    await pairWithLive(transport);
    view.rerender(
      <InteractiveModeContext.Provider value="controller">
        <ControllerChannelProvider transport={transport} pairing={TEST_PAIRING}>
          {children}
        </ControllerChannelProvider>
      </InteractiveModeContext.Provider>
    );
    return view;
  }

  function replyToRequirementCheck(transport: ReturnType<typeof makeTransport>, pass: boolean, extra = {}) {
    const requests = transport.post.mock.calls.map((c) => c[0]).filter((p: any) => p.kind === 'check-requirements');
    const request = requests[requests.length - 1];
    if (!request) {
      return false;
    }
    transport.emit({
      source: 'pathfinder',
      senderId: 'live',
      timestamp: 0,
      kind: 'requirement-result',
      requestId: request.requestId,
      stepId: request.stepId,
      result: {
        requirements: request.requirements,
        pass,
        error: pass ? [] : [{ requirement: request.requirements, pass: false, ...extra }],
      },
    });
    return true;
  }

  it('emits a "show" step-command when Show me is clicked', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep targetAction="highlight" refTarget="#panel-add" stepId="ctrl-show" showMe doIt={false}>
        Step
      </InteractiveStep>
    );

    const button = await screen.findByRole('button', { name: /show me/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);

    await waitFor(() =>
      expect(transport.post).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'step-command',
          phase: 'show',
          stepId: 'ctrl-show',
          action: expect.objectContaining({ targetAction: 'highlight', refTarget: '#panel-add' }),
        })
      )
    );
  });

  it('does not post-verify a successful remote Show me preview', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep
        targetAction="highlight"
        refTarget="#panel"
        stepId="preview"
        showMe
        doIt={false}
        postVerify="exists-selector(#created)"
      >
        Step
      </InteractiveStep>
    );
    const button = await screen.findByRole('button', { name: /show me/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(transport.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'step-command' })));
    const command = transport.post.mock.calls
      .map(([message]) => message)
      .find((message) => message.kind === 'step-command');
    const checksBefore = countRequirementChecks(transport);
    await act(async () => {
      transport.emit({
        source: 'pathfinder',
        senderId: 'live',
        timestamp: 0,
        kind: 'step-complete',
        stepId: command.stepId,
        runId: command.runId,
        ok: true,
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId(testIds.interactive.step('preview'))).toHaveAttribute(
        'data-test-step-state',
        'completed'
      )
    );
    expect(countRequirementChecks(transport)).toBe(checksBefore);
    expect(screen.queryByText('Verification failed in the live tab.')).not.toBeInTheDocument();
  });

  it('emits a "do" step-command when Do it is clicked', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep
        targetAction="navigate"
        refTarget="/dashboards"
        openGuide="bundled:destination-guide"
        stepId="ctrl-do"
      >
        Step
      </InteractiveStep>
    );

    const button = await screen.findByRole('button', { name: /go there/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);

    await waitFor(() =>
      expect(transport.post).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'step-command',
          phase: 'do',
          stepId: 'ctrl-do',
          action: expect.objectContaining({ openGuide: 'bundled:destination-guide' }),
        })
      )
    );
  });

  it('round-trips tab-local requirements to the live tab instead of stripping them', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep
        targetAction="button"
        refTarget="#not-on-this-tab"
        requirements="exists-reftarget"
        stepId="ctrl-req"
      >
        Step
      </InteractiveStep>
    );

    await waitFor(() =>
      expect(transport.post).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'check-requirements', stepId: 'ctrl-req', requirements: 'exists-reftarget' })
      )
    );
  });

  it('enables a step once the live tab reports its requirements pass', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep targetAction="button" refTarget="#ok" requirements="exists-reftarget" stepId="ctrl-pass">
        Step
      </InteractiveStep>
    );

    await waitFor(() => expect(replyToRequirementCheck(transport, true)).toBe(true));

    const button = await screen.findByRole('button', { name: /do it/i });
    await waitFor(() => expect(button).not.toBeDisabled());

    // Clicking re-verifies against the live tab before acting; answer that
    // second round-trip with a pass so the command is emitted.
    const before = countRequirementChecks(transport);
    fireEvent.click(button);
    await waitFor(() => expect(countRequirementChecks(transport)).toBeGreaterThan(before));
    replyToRequirementCheck(transport, true);

    await waitFor(() =>
      expect(transport.post).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'step-command', phase: 'do', stepId: 'ctrl-pass' })
      )
    );
  });

  it('gates the action when a re-check at click time reports the requirement failed', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep targetAction="button" refTarget="#ok" requirements="navmenu-open" stepId="ctrl-regress">
        Step
      </InteractiveStep>
    );

    // Step starts satisfied, so it enables and Do it is clickable.
    await waitFor(() => expect(replyToRequirementCheck(transport, true)).toBe(true));
    const button = await screen.findByRole('button', { name: /do it/i });
    await waitFor(() => expect(button).not.toBeDisabled());

    // The prerequisite regressed by click time: the re-check fails, so no
    // command is emitted and the fix affordance surfaces instead.
    const before = countRequirementChecks(transport);
    fireEvent.click(button);
    await waitFor(() => expect(countRequirementChecks(transport)).toBeGreaterThan(before));
    replyToRequirementCheck(transport, false, { canFix: true, fixType: 'navigation' });

    expect(await screen.findByRole('button', { name: /fix this/i })).toBeInTheDocument();
    expect(transport.post).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'step-command' }));
  });

  it('surfaces a failing requirement and a fix affordance reported by the live tab', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep targetAction="button" refTarget="#nav" requirements="navmenu-open" stepId="ctrl-fail">
        Step
      </InteractiveStep>
    );

    await waitFor(() =>
      expect(replyToRequirementCheck(transport, false, { canFix: true, fixType: 'navigation' })).toBe(true)
    );

    expect(await screen.findByRole('button', { name: /fix this/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /do it/i })).not.toBeInTheDocument();
  });

  it('reports a negative remote acknowledgement as an action failure', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep targetAction="button" refTarget="#ok" stepId="remote-failed">
        Step
      </InteractiveStep>
    );
    const button = await screen.findByRole('button', { name: /do it/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(transport.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'step-command' })));
    const command = transport.post.mock.calls
      .map(([message]) => message)
      .find((message) => message.kind === 'step-command');
    await act(async () => {
      transport.emit({
        source: 'pathfinder',
        senderId: 'live',
        timestamp: 0,
        kind: 'step-complete',
        stepId: command.stepId,
        runId: command.runId,
        ok: false,
      });
    });
    expect(
      screen.getByText('The action did not complete in the live tab. Restore the required state and try again.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Refresh both tabs/)).not.toBeInTheDocument();
    expect(screen.getByTestId(testIds.interactive.step('remote-failed'))).not.toHaveAttribute(
      'data-test-step-state',
      'completed'
    );
  });

  it('shows refresh guidance when the live tab disconnects during an action', async () => {
    const intervalSpy = jest.spyOn(global, 'setInterval');
    const transport = makeTransport();
    try {
      await renderPairedController(
        transport,
        <InteractiveStep targetAction="button" refTarget="#ok" stepId="remote-disconnected">
          Step
        </InteractiveStep>
      );
      act(() => {
        transport.emit({
          source: 'pathfinder',
          senderId: 'live',
          timestamp: Date.now(),
          kind: 'heartbeat',
          role: 'live',
        });
      });
      const heartbeatTick = intervalSpy.mock.calls.find(([, delay]) => delay === 2000)![0] as () => void;
      const button = await screen.findByRole('button', { name: /do it/i });
      await waitFor(() => expect(button).not.toBeDisabled());
      fireEvent.click(button);
      await waitFor(() =>
        expect(transport.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'step-command' }))
      );
      jest.useFakeTimers();
      await act(async () => {
        jest.setSystemTime(Date.now() + 6000);
        heartbeatTick();
      });
      expect(
        screen.getByText('The live tab did not confirm completion. Refresh both tabs and try again.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/Restore the required state/)).not.toBeInTheDocument();
      expect(screen.getByTestId(testIds.interactive.step('remote-disconnected'))).not.toHaveAttribute(
        'data-test-step-state',
        'completed'
      );
    } finally {
      jest.useRealTimers();
      intervalSpy.mockRestore();
    }
  });

  it('does not cancel or fail a credited completeEarly remote action when no acknowledgement arrives', async () => {
    const transport = makeTransport();
    const onComplete = jest.fn();
    await renderPairedController(
      transport,
      <InteractiveStep
        targetAction="button"
        refTarget="#ok"
        stepId="early-remote"
        completeEarly
        onComplete={onComplete}
      >
        Step
      </InteractiveStep>
    );
    const button = await screen.findByRole('button', { name: /do it/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    jest.useFakeTimers();
    try {
      fireEvent.click(button);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId(testIds.interactive.step('early-remote'))).toHaveAttribute(
        'data-test-step-state',
        'completed'
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(31000);
      });
      expect(screen.getByTestId(testIds.interactive.step('early-remote'))).toHaveAttribute(
        'data-test-step-state',
        'completed'
      );
      expect(transport.post).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'step-cancel' }));
      expect(screen.queryByText(/Refresh both tabs/)).not.toBeInTheDocument();
      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops a simple remote step after 30 seconds when an older live tab never acknowledges it', async () => {
    const transport = makeTransport();
    await renderPairedController(
      transport,
      <InteractiveStep targetAction="button" refTarget="#ok" stepId="old-peer">
        Step
      </InteractiveStep>
    );
    const button = await screen.findByRole('button', { name: /do it/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    jest.useFakeTimers();
    try {
      fireEvent.click(button);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      expect(screen.getByTestId(testIds.interactive.step('old-peer'))).toHaveAttribute(
        'data-test-step-state',
        'executing'
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });
      expect(screen.getByTestId(testIds.interactive.step('old-peer'))).not.toHaveAttribute(
        'data-test-step-state',
        'executing'
      );
      expect(
        screen.getByText('The live tab did not confirm completion. Refresh both tabs and try again.')
      ).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails open to a stripped local check when the live tab never answers (§6.5)', async () => {
    const transport = makeTransport();
    // Pair under real timers first: it round-trips through actual WebCrypto
    // verify/sign calls, whose completion is wall-clock-bound rather than
    // timer-bound. Enabling fake timers before pairing completes races
    // `waitFor`'s fake-timer polling loop against real crypto latency on
    // slower runners. Only mount the step (which schedules the round-trip
    // timeout) after switching to fake timers, so that timer is fake too.
    const view = render(
      <InteractiveModeContext.Provider value="controller">
        <ControllerChannelProvider transport={transport} pairing={TEST_PAIRING}>
          {null}
        </ControllerChannelProvider>
      </InteractiveModeContext.Provider>
    );
    await pairWithLive(transport);

    jest.useFakeTimers();
    try {
      view.rerender(
        <InteractiveModeContext.Provider value="controller">
          <ControllerChannelProvider transport={transport} pairing={TEST_PAIRING}>
            <InteractiveStep
              targetAction="button"
              refTarget="#ok"
              requirements="exists-reftarget"
              stepId="ctrl-timeout"
            >
              Step
            </InteractiveStep>
          </ControllerChannelProvider>
        </InteractiveModeContext.Provider>
      );

      // The controller posts the check, but no live tab ever replies. After the
      // round-trip timeout the step must fail OPEN: strip the tab-local
      // `exists-reftarget` token and evaluate the (now empty) remainder locally,
      // which passes — so a disconnected driver stays usable instead of blocked
      // forever on a silent live tab.
      await waitFor(() =>
        expect(transport.post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'check-requirements' }))
      );

      await act(async () => {
        jest.advanceTimersByTime(5000);
      });

      const button = await screen.findByRole('button', { name: /do it/i });
      await waitFor(() => expect(button).not.toBeDisabled());
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails loud instead of dispatching a controller step with no stepId (F-1063-3)', async () => {
    const transport = makeTransport();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await renderPairedController(
      transport,
      <InteractiveStep targetAction="highlight" refTarget="#panel-add" showMe doIt={false}>
        Step
      </InteractiveStep>
    );

    const button = await screen.findByRole('button', { name: /show me/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);

    await waitFor(() => expect(warn).toHaveBeenCalled());
    // The provider still posts heartbeats; assert no step-command was dispatched.
    expect(transport.post).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'step-command' }));
    warn.mockRestore();
  });

  it.each([false, true])(
    'completes a popout step on the controller without posting it (completeEarly %s)',
    async (completeEarly) => {
      const transport = makeTransport();
      const stepId = `ctrl-popout-${completeEarly}`;
      await renderPairedController(
        transport,
        <InteractiveStep
          targetAction="popout"
          refTarget=""
          targetValue="floating"
          stepId={stepId}
          completeEarly={completeEarly}
        >
          Step
        </InteractiveStep>
      );

      const button = await screen.findByRole('button', { name: /undock/i });
      await waitFor(() => expect(button).not.toBeDisabled());
      fireEvent.click(button);

      await waitFor(() =>
        expect(screen.getByTestId(testIds.interactive.step(stepId))).toHaveAttribute(
          'data-test-step-state',
          'completed'
        )
      );
      expect(transport.post).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'step-command' }));
    }
  );
});

it('gates successful assistance and completeEarly through the observed objective', async () => {
  const { CompletionCoordinator } = await import('../../global-state/observation/coordinator');
  const { CompletionObservationContext } = await import('../../global-state/observation/context');
  let satisfied = false;
  const coordinator = new CompletionCoordinator(async () => satisfied);
  const saved = jest.fn();
  const completed = jest.fn();
  render(
    <>
      <button id="observed-save" onClick={saved}>
        Save example
      </button>
      <CompletionObservationContext.Provider value={coordinator}>
        <InteractiveStep
          stepId="assisted-objective-gate"
          targetAction="button"
          refTarget="#observed-save"
          objectives={['has-dashboard-named:Example']}
          completeEarly
          onComplete={completed}
        >
          Save the example
        </InteractiveStep>
      </CompletionObservationContext.Provider>
    </>
  );
  document.querySelector<HTMLButtonElement>('#observed-save')!.scrollIntoView = jest.fn();
  await act(async () => {
    coordinator.start();
  });
  const assist = await screen.findByRole('button', { name: /do it/i });
  await waitFor(() => expect(assist).toBeEnabled());
  fireEvent.click(assist);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(await screen.findByTestId('interactive-completion-waiting-assisted-objective-gate')).toHaveTextContent(
    'Waiting for completion'
  );
  expect(completed).not.toHaveBeenCalled();
  await act(async () => {
    satisfied = true;
    coordinator.recheck();
  });
  await waitFor(() => expect(completed).toHaveBeenCalledTimes(1));
  expect(saved).toHaveBeenCalledTimes(1);
  coordinator.stop();
});

it('completes a section noop step under the coordinator once it is eligible', async () => {
  const { CompletionCoordinator } = await import('../../global-state/observation/coordinator');
  const { CompletionObservationContext } = await import('../../global-state/observation/context');
  const coordinator = new CompletionCoordinator(async () => false);
  const onStepComplete = jest.fn();
  render(
    <CompletionObservationContext.Provider value={coordinator}>
      <InteractiveStep
        stepId="section-info-step-1"
        sectionId="section-info"
        targetAction="noop"
        refTarget=""
        isEligibleForChecking
        onStepComplete={onStepComplete}
      >
        Read this first
      </InteractiveStep>
    </CompletionObservationContext.Provider>
  );
  await waitFor(() => expect(onStepComplete).toHaveBeenCalledWith('section-info-step-1'));
});

afterEach(() => {
  clearHeldCompletionRequests();
});

describe('InteractiveStep: step_skipped', () => {
  beforeEach(() => {
    jest.mocked(reportStepSkipped).mockClear();
  });

  afterEach(() => {
    resetCompletionStoreForTests();
  });

  it('reports one user skip however often Skip is clicked, then stops offering it', async () => {
    render(
      <InteractiveStep stepId="user-skip" targetAction="highlight" refTarget="#anything" skippable>
        Example
      </InteractiveStep>
    );

    expect(screen.getByTestId('interactive-step-user-skip')).toHaveAttribute('data-test-skippable', 'true');
    const skip = screen.getByTestId(testIds.interactive.skipButton('user-skip'));
    await waitFor(() => expect(skip).toBeEnabled());
    fireEvent.click(skip);
    fireEvent.click(skip);

    await waitFor(() =>
      expect(screen.getByTestId(testIds.interactive.step('user-skip'))).toHaveAttribute(
        'data-test-step-state',
        'completed'
      )
    );
    expect(screen.queryByTestId(testIds.interactive.skipButton('user-skip'))).not.toBeInTheDocument();
    expect(reportStepSkipped).toHaveBeenCalledTimes(1);
    expect(reportStepSkipped).toHaveBeenCalledWith(
      { targetAction: 'highlight', interactionLocation: 'interactive_step', skipReason: 'user' },
      expect.objectContaining({ stepId: 'user-skip' })
    );
  });

  it('reports a skip past failed requirements as requirements_unmet', async () => {
    render(
      <InteractiveStep
        stepId="requirements-skip"
        targetAction="highlight"
        refTarget="#anything"
        requirements="on-page:/pathfinder-step-skipped-never-here"
        skippable
      >
        Example
      </InteractiveStep>
    );

    const skip = await screen.findByTestId(testIds.interactive.requirementSkipButton('requirements-skip'));
    fireEvent.click(skip);

    await waitFor(() => expect(reportStepSkipped).toHaveBeenCalledTimes(1));
    expect(reportStepSkipped).toHaveBeenCalledWith(
      { targetAction: 'highlight', interactionLocation: 'interactive_step', skipReason: 'requirements_unmet' },
      expect.objectContaining({ stepId: 'requirements-skip' })
    );
  });

  it('reports nothing on render or re-render', async () => {
    const step = () => (
      <InteractiveStep stepId="render-only" targetAction="highlight" refTarget="#anything" skippable>
        Example
      </InteractiveStep>
    );
    const { rerender } = render(step());
    rerender(step());

    await waitFor(() => expect(screen.getByTestId(testIds.interactive.skipButton('render-only'))).toBeEnabled());
    expect(reportStepSkipped).not.toHaveBeenCalled();
  });
});

describe('InteractiveStep: recovery hint', () => {
  const UNSATISFIABLE_REQUIREMENT = 'on-page:/pathfinder-recovery-hint-never-here';

  afterEach(() => {
    document.querySelector('[data-step-id="setup-step"]')?.remove();
    resetCompletionStoreForTests();
  });

  function renderBlocked(recoveryHint: { stepId: string; stepNumber?: number }) {
    const onStepComplete = jest.fn();
    const onStepReset = jest.fn();
    render(
      <InteractiveStep
        stepId="hinted"
        sectionId="section-1"
        targetAction="highlight"
        refTarget="#missing-panel"
        requirements={UNSATISFIABLE_REQUIREMENT}
        isEligibleForChecking
        onStepComplete={onStepComplete}
        onStepReset={onStepReset}
        recoveryHint={recoveryHint}
      >
        Look at the panel.
      </InteractiveStep>
    );
    return { onStepComplete, onStepReset };
  }

  it('links the blocked step to the step that set it up, revealing it without touching progress', async () => {
    const setup = document.createElement('div');
    setup.dataset.stepId = 'setup-step';
    setup.scrollIntoView = jest.fn();
    document.body.appendChild(setup);
    const { onStepComplete, onStepReset } = renderBlocked({ stepId: 'setup-step', stepNumber: 2 });

    const explanation = await screen.findByTestId(testIds.interactive.requirementCheck('hinted'));
    const hint = screen.getByTestId(testIds.interactive.recoveryHint('hinted'));
    expect(explanation).toContainElement(hint);
    expect(hint).toHaveTextContent('Set up in step 2');

    fireEvent.click(hint);
    expect(setup.scrollIntoView).toHaveBeenCalled();
    expect(setup).toHaveClass('interactive-step-revealed');
    expect(onStepReset).not.toHaveBeenCalled();
    expect(onStepComplete).not.toHaveBeenCalled();
  });

  it('falls back to an unnumbered pointer', async () => {
    renderBlocked({ stepId: 'setup-step' });
    expect(await screen.findByTestId(testIds.interactive.recoveryHint('hinted'))).toHaveTextContent(
      'Set up in an earlier step'
    );
  });
});
