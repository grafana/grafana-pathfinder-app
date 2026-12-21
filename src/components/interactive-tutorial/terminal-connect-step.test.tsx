import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

import { TerminalConnectStep, resetTerminalConnectStepCounter } from './terminal-connect-step';
import { parseJsonGuide } from '../../docs-retrieval/json-parser';
import { testIds } from '../../constants/testIds';

jest.mock('@grafana/ui', () => ({
  Button: ({ children, onClick, disabled, tooltip, ...rest }: any) => (
    <button onClick={onClick} disabled={disabled} title={tooltip} {...rest}>
      {children}
    </button>
  ),
  Icon: ({ name }: any) => <span data-testid={`icon-${name}`} />,
  Input: ({ onChange, value, ...rest }: any) => <input onChange={onChange} value={value} {...rest} />,
  useStyles2: () => new Proxy({}, { get: () => '' }),
}));

// parseJsonGuide reaches @grafana/runtime, which the partial ui mock cannot satisfy.
jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: null }, buildInfo: { version: '10.0.0' } },
}));

jest.mock('../../lib/logging', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), exception: jest.fn() },
}));

// Mirrors `createBlockedState` / `createEnabledState`: an ineligible step is
// blocked with the sequential explanation, an eligible one is enabled. The
// override stands in for the `idle` state the real FSM starts in, before its
// post-mount effect resolves a verdict.
const mockCheckerResetStep = jest.fn();
let mockCheckerStatusOverride: string | null = null;
jest.mock('../../requirements-manager', () => ({
  useStepChecker: ({ isEligibleForChecking }: { isEligibleForChecking: boolean }) => {
    const status = mockCheckerStatusOverride ?? (isEligibleForChecking === false ? 'blocked' : 'enabled');
    return {
      status,
      isEnabled: status === 'enabled',
      isChecking: status === 'checking',
      explanation: status === 'blocked' ? 'Complete previous step' : undefined,
      resetStep: (...args: unknown[]) => mockCheckerResetStep(...args),
    };
  },
}));

const mockMarkStepCompleted = jest.fn();
const mockResetStep = jest.fn();
jest.mock('../../global-state/completion-store', () => ({
  useStepCompletion: jest.fn(() => ({ completed: false, reason: null })),
  markStepCompleted: (...args: unknown[]) => mockMarkStepCompleted(...args),
  resetStep: (...args: unknown[]) => mockResetStep(...args),
  STANDALONE_SECTION_ID: '__standalone__',
}));

const mockOpenTerminal = jest.fn();
let mockTerminalStatus = 'disconnected';
let mockSessionId: string | null = null;
let mockIsTerminalRegistered = true;
let mockScenario: unknown = undefined;

jest.mock('../../integrations/coda/TerminalContext', () => ({
  useTerminalContext: () => ({
    scenario: mockScenario,
    status: mockTerminalStatus,
    sessionId: mockSessionId,
    openTerminal: mockOpenTerminal,
    isTerminalRegistered: mockIsTerminalRegistered,
  }),
}));

let mockSandboxUnavailable: string | null = null;
jest.mock('../../integrations/coda/useCodaAvailability.hook', () => ({
  useCodaTerminalGate: () => 'configured',
  useCodaSessionEligibility: () => ({ state: 'eligible' }),
  codaUnavailableMessage: () => mockSandboxUnavailable,
  useReportSandboxUnavailable: jest.fn(),
}));

const STEP_ID = 'step-1';

/** Connect resolves a session id and the context reports connected, as it does live. */
function connectResolves(sessionId: string | null = 's_abc') {
  mockOpenTerminal.mockImplementation(async () => {
    mockTerminalStatus = sessionId ? 'connected' : 'error';
    mockSessionId = sessionId;
    return sessionId;
  });
}

function renderStep(props: Record<string, unknown> = {}) {
  return render(<TerminalConnectStep stepId={STEP_ID} {...props} />);
}

beforeEach(() => {
  jest.clearAllMocks();
  resetTerminalConnectStepCounter();
  mockTerminalStatus = 'disconnected';
  mockSessionId = null;
  mockIsTerminalRegistered = true;
  mockScenario = undefined;
  mockSandboxUnavailable = null;
  mockCheckerStatusOverride = null;
});

describe('connecting a terminal', () => {
  it('exposes the connection contract and custom button control', () => {
    renderStep({ buttonText: 'Start nginx', vmTemplate: 'vm-aws-sample-app', vmApp: 'nginx' });
    const root = screen.getByTestId(testIds.interactive.terminalConnectStep(STEP_ID));
    expect(root).toHaveAttribute('data-test-terminal-status', 'disconnected');
    expect(root).toHaveAttribute('data-test-terminal-vm-requested', 'true');
    expect(screen.getByTestId(testIds.interactive.terminalConnectButton(STEP_ID))).toHaveTextContent('Start nginx');
  });

  it('exposes a failed connection without marking completion', () => {
    mockTerminalStatus = 'error';
    renderStep();
    expect(screen.getByTestId(testIds.interactive.terminalConnectStep(STEP_ID))).toHaveAttribute(
      'data-test-step-state',
      'error'
    );
    expect(screen.getByTestId(testIds.interactive.errorMessage(STEP_ID))).toHaveTextContent(
      'Terminal connection failed'
    );
    expect(mockMarkStepCompleted).not.toHaveBeenCalled();
  });

  it('keeps shared connection errors off blocked steps and leaves announcements to the panel', () => {
    mockTerminalStatus = 'error';
    render(
      <>
        <TerminalConnectStep stepId="current" />
        <TerminalConnectStep stepId="blocked" isEligibleForChecking={false} />
      </>
    );
    expect(screen.getByTestId(testIds.interactive.terminalConnectStep('current'))).toHaveAttribute(
      'data-test-step-state',
      'error'
    );
    expect(screen.getByTestId(testIds.interactive.terminalConnectStep('blocked'))).toHaveAttribute(
      'data-test-step-state',
      'requirements-unmet'
    );
    expect(screen.queryByTestId(testIds.interactive.errorMessage('blocked'))).not.toBeInTheDocument();
    expect(screen.getByTestId(testIds.interactive.errorMessage('current'))).toBeVisible();
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
  });

  it('preserves checking state during a shared connection error', () => {
    mockTerminalStatus = 'error';
    mockCheckerStatusOverride = 'checking';
    renderStep();
    expect(screen.getByTestId(testIds.interactive.terminalConnectStep(STEP_ID))).toHaveAttribute(
      'data-test-step-state',
      'checking'
    );
    expect(screen.queryByTestId(testIds.interactive.errorMessage(STEP_ID))).not.toBeInTheDocument();
  });

  it('exposes an unavailable sandbox as prerequisite evidence', () => {
    mockSandboxUnavailable = 'This account cannot create sessions.';
    renderStep();
    expect(screen.getByTestId(testIds.interactive.terminalConnectStep(STEP_ID))).toHaveAttribute(
      'data-test-terminal-unavailable',
      'true'
    );
    expect(screen.getByTestId(testIds.interactive.requirementCheck(STEP_ID))).toHaveTextContent(mockSandboxUnavailable);
    expect(screen.queryByTestId(testIds.interactive.terminalConnectButton(STEP_ID))).not.toBeInTheDocument();
  });

  it('connects and completes, never asking for a credential', async () => {
    connectResolves();
    const onComplete = jest.fn();
    renderStep({ onComplete });

    fireEvent.click(screen.getByText('Try in terminal'));

    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('passes the VM options through to openTerminal', async () => {
    connectResolves();
    renderStep({ vmTemplate: 'vm-aws-sample-app', vmApp: 'nginx' });

    fireEvent.click(screen.getByText('Try in terminal'));

    await waitFor(() =>
      expect(mockOpenTerminal).toHaveBeenCalledWith({
        template: 'vm-aws-sample-app',
        app: 'nginx',
        scenario: undefined,
      })
    );
  });
});

it('renders a published guide step with gcx credentials as a plain connect step that completes on connect', async () => {
  const parsed = parseJsonGuide(
    JSON.stringify({
      id: 'legacy-gcx',
      title: 'Legacy gcx',
      blocks: [{ type: 'terminal-connect', id: STEP_ID, content: 'Connect', credentials: [{ tool: 'gcx' }] }],
    })
  );
  expect(parsed.isValid).toBe(true);
  const element = parsed.data!.elements.find((el) => el.type === 'terminal-connect-step')!;
  connectResolves();
  const onComplete = jest.fn();
  render(<TerminalConnectStep {...element.props} onComplete={onComplete} />);

  expect(screen.getByTestId(testIds.interactive.terminalConnectStep(STEP_ID))).not.toHaveAttribute(
    'data-test-terminal-gcx'
  );
  fireEvent.click(screen.getByText('Try in terminal'));
  await waitFor(() => expect(onComplete).toHaveBeenCalled());
  expect(mockMarkStepCompleted).toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

describe('the executeStep handle', () => {
  it('reports success for a connected terminal', async () => {
    mockTerminalStatus = 'connected';
    mockSessionId = 's_abc';
    const ref = React.createRef<{ executeStep: () => Promise<boolean> }>();
    render(<TerminalConnectStep stepId={STEP_ID} ref={ref} />);

    await expect(ref.current!.executeStep()).resolves.toBe(true);
  });
});

describe('sequential gating', () => {
  it('explains why a blocked step offers nothing instead of dead-ending silently', () => {
    renderStep({ isEligibleForChecking: false });

    expect(screen.getByText('Complete previous step')).toBeInTheDocument();
    expect(screen.queryByText('Try in terminal')).not.toBeInTheDocument();
  });

  it('offers the connect button once the prerequisite clears', () => {
    renderStep({ isEligibleForChecking: true });

    expect(screen.queryByText('Complete previous step')).not.toBeInTheDocument();
    expect(screen.getByText('Try in terminal')).toBeInTheDocument();
  });

  it('offers the connect button before the checker reports a verdict', () => {
    mockCheckerStatusOverride = 'idle';
    renderStep({ isEligibleForChecking: true });

    expect(screen.getByText('Try in terminal')).toBeInTheDocument();
  });

  it('withholds the connect button before the verdict when the prerequisite is unmet', () => {
    mockCheckerStatusOverride = 'idle';
    renderStep({ isEligibleForChecking: false });

    expect(screen.queryByText('Try in terminal')).not.toBeInTheDocument();
  });
});

describe('a section reset', () => {
  it('suppresses its own store write, since the section already wrote one', () => {
    const { rerender } = render(<TerminalConnectStep stepId={STEP_ID} onStepComplete={jest.fn()} resetTrigger={0} />);

    act(() => {
      rerender(<TerminalConnectStep stepId={STEP_ID} onStepComplete={jest.fn()} resetTrigger={1} />);
    });

    expect(mockResetStep).not.toHaveBeenCalled();
    expect(mockCheckerResetStep).toHaveBeenCalledWith({ skipStoreWrite: true });
  });

  it('writes the store itself when there is no section to own it', () => {
    const { rerender } = render(<TerminalConnectStep stepId={STEP_ID} resetTrigger={0} />);

    act(() => {
      rerender(<TerminalConnectStep stepId={STEP_ID} resetTrigger={1} />);
    });

    expect(mockResetStep).toHaveBeenCalledWith(STEP_ID, undefined);
  });
});

describe('a pinned scenario', () => {
  const pinned = `grafana/alloy-scenarios@${'0123456789abcdef'.repeat(2)}01234567:mysql-monitoring`;
  const preparing = { state: 'preparing', step: 'pull', index: 2, total: 4 };
  const ready = { state: 'ready', step: 'ready', index: 4, total: 4 };

  it('is passed to the sandbox without a template', async () => {
    connectResolves();
    renderStep({ vmScenario: pinned });
    fireEvent.click(screen.getByText('Try in terminal'));
    await waitFor(() =>
      expect(mockOpenTerminal).toHaveBeenCalledWith({ template: undefined, app: undefined, scenario: pinned })
    );
  });

  it('completes the step when the workload is ready, not when the terminal connects', async () => {
    const onStepComplete = jest.fn();
    connectResolves();
    const { rerender } = render(
      <TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />
    );
    fireEvent.click(screen.getByText('Try in terminal'));
    await waitFor(() => expect(mockOpenTerminal).toHaveBeenCalled());

    // Connected, and the sandbox has not been looked up yet.
    rerender(<TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />);
    mockScenario = preparing;
    rerender(<TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />);
    expect(onStepComplete).not.toHaveBeenCalled();

    mockScenario = ready;
    rerender(<TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />);
    await waitFor(() => expect(onStepComplete).toHaveBeenCalledWith(STEP_ID));
  });

  it('does not complete the step when the scenario fails', async () => {
    const onStepComplete = jest.fn();
    connectResolves();
    const { rerender } = render(
      <TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />
    );
    fireEvent.click(screen.getByText('Try in terminal'));
    await waitFor(() => expect(mockOpenTerminal).toHaveBeenCalled());
    mockScenario = { state: 'failed', step: 'pull', index: 2, total: 4, code: 'pull_failed' };
    rerender(<TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />);
    await act(async () => {});
    expect(onStepComplete).not.toHaveBeenCalled();
  });

  it('does not wait on a sandbox that has no scenario', async () => {
    const onStepComplete = jest.fn();
    connectResolves();
    mockScenario = null;
    render(<TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />);
    fireEvent.click(screen.getByText('Try in terminal'));
    await waitFor(() => expect(onStepComplete).toHaveBeenCalledWith(STEP_ID));
  });

  it('acts only on the session it asked for, not on one the context still describes', async () => {
    const onStepComplete = jest.fn();
    let resolveOpen: (sessionId: string) => void = () => {};
    mockOpenTerminal.mockImplementation(() => new Promise<string>((resolve) => (resolveOpen = resolve)));
    // A new element each time: React skips a rerender of the same one.
    const step = () => <TerminalConnectStep stepId={STEP_ID} vmScenario={pinned} onStepComplete={onStepComplete} />;
    const { rerender } = render(step());
    fireEvent.click(screen.getByText('Try in terminal'));
    await waitFor(() => expect(mockOpenTerminal).toHaveBeenCalled());

    // Another step's sandbox, with no scenario, is what the context reports
    // while this step's request is still in flight.
    mockTerminalStatus = 'connected';
    mockSessionId = 's_other';
    mockScenario = null;
    rerender(step());
    await act(async () => {});
    expect(onStepComplete).not.toHaveBeenCalled();

    // Switching sandboxes disconnects that one first. The step keeps waiting.
    mockTerminalStatus = 'disconnected';
    mockSessionId = null;
    mockScenario = undefined;
    rerender(step());
    await act(async () => {});

    mockTerminalStatus = 'connected';
    mockSessionId = 's_new';
    mockScenario = preparing;
    await act(async () => resolveOpen('s_new'));
    rerender(step());
    expect(onStepComplete).not.toHaveBeenCalled();

    mockScenario = ready;
    rerender(step());
    await waitFor(() => expect(onStepComplete).toHaveBeenCalledWith(STEP_ID));
  });

  it('leaves a legacy scenario name completing on connect', async () => {
    const onStepComplete = jest.fn();
    connectResolves();
    render(
      <TerminalConnectStep
        stepId={STEP_ID}
        vmTemplate="vm-aws-alloy-scenario"
        vmScenario="mysql-monitoring"
        onStepComplete={onStepComplete}
      />
    );
    fireEvent.click(screen.getByText('Try in terminal'));
    await waitFor(() => expect(onStepComplete).toHaveBeenCalledWith(STEP_ID));
  });
});
