import { InteractiveModeContext } from '../../global-state/interactive-mode-context';
import { useControllerChannel, useControllerConnected } from '../../global-state/controller-channel';

const mockCompletedStepIds: string[] = [];
jest.mock('../../global-state/completion-store', () => {
  const actual = jest.requireActual('../../global-state/completion-store');
  return {
    ...actual,
    collectGuideCompletionEvidence: (contentKey: string) => [
      ...actual.collectGuideCompletionEvidence(contentKey),
      ...mockCompletedStepIds.map((blockId) => ({ kind: 'do-it', blockId })),
    ],
  };
});

jest.mock('../../global-state/controller-channel', () => ({
  ...jest.requireActual('../../global-state/controller-channel'),
  useControllerChannel: jest.fn(() => null),
  useControllerConnected: jest.fn(() => false),
}));

import React from 'react';
import { createTheme } from '@grafana/data';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { locationService } from '@grafana/runtime';
import { testIds } from '../../constants/testIds';
import { ImageRenderer } from '../../docs-retrieval';
import { getInteractiveStyles } from '../../styles/interactive.styles';
import { InteractiveConditional } from './interactive-conditional';
import { wrapSectionChildrenForNumbering } from './section-numbering';

const checkRequirementsFromData = jest.fn();
const ConditionalStepCard = () => <div className="interactive-step">Interactive branch</div>;

function NestedPassiveConditional({ depth, keyPrefix }: { depth: number; keyPrefix: string }) {
  return (
    <InteractiveConditional
      conditions={['nested']}
      whenTrueChildren={[]}
      whenFalseChildren={[{ type: depth === 1 ? 'p' : 'interactive-conditional', props: {}, children: [] }]}
      renderElement={(_element, childKey) =>
        depth === 1 ? (
          <p key={childKey}>Nested passive branch</p>
        ) : (
          <NestedPassiveConditional key={childKey} depth={depth - 1} keyPrefix={`${keyPrefix}-nested`} />
        )
      }
      keyPrefix={keyPrefix}
    />
  );
}

function NestedEmptyConditional({ depth, keyPrefix }: { depth: number; keyPrefix: string }) {
  const childType = depth > 0 ? 'interactive-conditional' : 'p';
  return (
    <InteractiveConditional
      conditions={[]}
      whenTrueChildren={[]}
      whenFalseChildren={[{ type: childType, props: {}, children: [] }]}
      renderElement={(_element, childKey) =>
        depth > 0 ? <NestedEmptyConditional key={childKey} depth={depth - 1} keyPrefix={`${keyPrefix}-nested`} /> : null
      }
      keyPrefix={keyPrefix}
    />
  );
}

jest.mock('../../interactive-engine', () => ({
  useInteractiveElements: () => ({
    checkRequirementsFromData,
  }),
  outcomeFromLoopExit: jest.fn(),
}));

jest.mock('../../requirements-manager', () => ({
  splitGuideScopedRequirements: jest.requireActual('../../requirements-manager/controller-requirements')
    .splitGuideScopedRequirements,
  SequentialRequirementsManager: {
    getInstance: () => ({ triggerReactiveCheck: jest.fn(), watchNextStep: jest.fn() }),
  },
  useGuideRequirements: () => ({ checkPostconditions: jest.fn() }),
  useStepChecker: () => ({ completionReason: undefined }),
  stripTabLocalRequirements: (requirements: string | undefined) => requirements,
}));

jest.mock('../../constants', () => ({
  ...jest.requireActual('../../constants'),
  getConfigWithDefaults: () => ({ disableAutoCollapse: false }),
}));

describe('InteractiveConditional', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(useControllerChannel).mockReturnValue(null);
    jest.mocked(useControllerConnected).mockReturnValue(false);
    checkRequirementsFromData.mockReset();
    checkRequirementsFromData.mockResolvedValue({ pass: false, requirements: '', error: [] });
    mockCompletedStepIds.length = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const renderConditional = (pass: boolean) => {
    checkRequirementsFromData.mockResolvedValue({ pass, requirements: '', error: [] });
    return render(
      <InteractiveConditional
        conditions={['exists-reftarget']}
        refTarget={'button[data-testid="data-testid Tab Visualizations"]'}
        whenTrueChildren={[
          {
            type: 'interactive-step',
            props: { targetAction: 'highlight', refTarget: '.when-true-step' },
            children: [],
          },
        ]}
        whenFalseChildren={[]}
        renderElement={(element, childKey) => (
          <div data-testid={`rendered-${childKey}`} key={childKey}>
            {element.type}
          </div>
        )}
        keyPrefix="test"
      />
    );
  };

  it.each(['interactive', 'controller'] as const)(
    'rejects an invalid local verdict in %s mode even when pre-checks fail open',
    async (mode) => {
      const requestRequirementCheck = jest.fn().mockResolvedValue({ pass: true, verdict: 'satisfied' });
      jest.mocked(useControllerChannel).mockReturnValue({ requestRequirementCheck } as never);
      jest.mocked(useControllerConnected).mockReturnValue(true);
      checkRequirementsFromData.mockResolvedValue({ pass: true, verdict: 'invalid', error: [] });
      render(
        <InteractiveModeContext.Provider value={mode}>
          <InteractiveConditional
            conditions={['!var-ready:']}
            whenTrueChildren={[{ type: 'p', props: {}, children: ['Accepted'] }]}
            whenFalseChildren={[]}
            renderElement={(element, key) => <p key={key}>{element.children as string[]}</p>}
            keyPrefix="invalid-local"
          />
        </InteractiveModeContext.Provider>
      );
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(screen.queryByText('Accepted')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Unable to check');
      expect(requestRequirementCheck).not.toHaveBeenCalled();
    }
  );

  it('checks guide state locally and DOM state on the live tab, retaining the branch on disconnect', async () => {
    const requestRequirementCheck = jest.fn().mockResolvedValue({ pass: true, verdict: 'satisfied' });
    jest.mocked(useControllerChannel).mockReturnValue({ requestRequirementCheck } as never);
    jest.mocked(useControllerConnected).mockReturnValue(true);
    checkRequirementsFromData.mockResolvedValue({ pass: true, verdict: 'satisfied', error: [] });
    render(
      <InteractiveModeContext.Provider value="controller">
        <InteractiveConditional
          id="remote-service"
          conditions={['var-ready:true', 'exists-reftarget']}
          refTarget="#live-service"
          whenTrueChildren={[{ type: 'p', props: {}, children: ['Save remote service'] }]}
          whenFalseChildren={[{ type: 'p', props: {}, children: ['Create remote service'] }]}
          renderElement={(element, key) => <p key={key}>{element.children as string[]}</p>}
          keyPrefix="remote"
        />
      </InteractiveModeContext.Provider>
    );
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(checkRequirementsFromData).toHaveBeenCalledWith(
      expect.objectContaining({ requirements: ['var-ready:true'] })
    );
    expect(requestRequirementCheck).toHaveBeenCalledWith('conditional-remote-service', ['exists-reftarget'], {
      targetAction: 'conditional',
      refTarget: '#live-service',
      passive: true,
    });
    expect(screen.getByText('Save remote service')).toBeInTheDocument();
    requestRequirementCheck.mockResolvedValue(null);
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByText('Save remote service')).toBeInTheDocument();
    expect(screen.queryByText('Create remote service')).not.toBeInTheDocument();
  });

  it.each(['unavailable', 'invalid'])('does not select the false branch for an %s check', async (verdict) => {
    checkRequirementsFromData.mockResolvedValue({ pass: false, verdict, requirements: '', error: [] });
    render(
      <InteractiveConditional
        conditions={['has-datasources']}
        whenTrueChildren={[{ type: 'p', props: {}, children: ['Existing resource'] }]}
        whenFalseChildren={[{ type: 'p', props: {}, children: ['Create resource'] }]}
        renderElement={(element, key) => <p key={key}>{element.children as string[]}</p>}
        keyPrefix="unavailable"
      />
    );
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    expect(screen.queryByText('Create resource')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Unable to check');
    checkRequirementsFromData.mockResolvedValue({ pass: true, verdict: 'satisfied', requirements: '', error: [] });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(screen.getByText('Existing resource')).toBeInTheDocument();
    checkRequirementsFromData.mockRejectedValue(new Error('Temporary failure'));
    await act(async () => {
      window.dispatchEvent(new Event('guide-response-changed'));
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText('Existing resource')).toBeInTheDocument();
    expect(screen.queryByText('Create resource')).not.toBeInTheDocument();
  });

  it('re-evaluates after a response change without an unrelated action', async () => {
    renderConditional(false);
    await act(async () => {
      jest.runAllTimers();
    });
    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('guide-response-changed', { detail: { variableName: 'signals' } }));
      jest.runAllTimers();
    });
    expect(screen.getByTestId('rendered-test-true-0')).toBeInTheDocument();
  });

  it('re-evaluates when Grafana navigates without a popstate event', async () => {
    render(
      <InteractiveConditional
        conditions={['on-page:/a/some-app/another-page']}
        whenTrueChildren={[{ type: 'p', props: {}, children: ['On the page'] }]}
        whenFalseChildren={[{ type: 'p', props: {}, children: ['Elsewhere'] }]}
        renderElement={(element, key) => <p key={key}>{element.children as string[]}</p>}
        keyPrefix="page-only"
      />
    );
    await act(async () => {
      jest.runAllTimers();
    });
    expect(screen.getByText('Elsewhere')).toBeInTheDocument();
    const checksBeforeNavigation = checkRequirementsFromData.mock.calls.length;

    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });
    await act(async () => {
      locationService.push('/a/some-app/another-page');
      jest.runAllTimers();
    });

    expect(checkRequirementsFromData.mock.calls.length).toBeGreaterThan(checksBeforeNavigation);
    expect(screen.getByText('On the page')).toBeInTheDocument();
  });

  const twoStepBranch = () =>
    render(
      <InteractiveConditional
        id="two-steps"
        conditions={['exists-reftarget']}
        refTarget=".check-row"
        whenTrueChildren={[
          { type: 'interactive-step', props: { stepId: 'open-check' }, children: [] },
          { type: 'interactive-step', props: { stepId: 'open-labels' }, children: [] },
        ]}
        whenFalseChildren={[{ type: 'p', props: {}, children: ['No checks'] }]}
        renderElement={(element, key) => <div key={key}>{String(element.props.stepId ?? 'No checks')}</div>}
        keyPrefix="two-steps"
      />
    );
  const settleAs = async (pass: boolean) => {
    checkRequirementsFromData.mockResolvedValue({ pass, requirements: '', error: [] });
    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.runAllTimers();
    });
  };

  it('keeps a started branch when its own step makes the condition fail', async () => {
    twoStepBranch();
    await settleAs(true);
    expect(screen.getByText('open-labels')).toBeInTheDocument();

    mockCompletedStepIds.push('open-check');
    await settleAs(false);

    expect(screen.getByText('open-labels')).toBeInTheDocument();
    expect(screen.queryByText('No checks')).not.toBeInTheDocument();
  });

  it('restores the started branch when navigation settles before progress arrives', async () => {
    twoStepBranch();
    await settleAs(true);
    await settleAs(false);
    expect(screen.getByText('No checks')).toBeInTheDocument();

    mockCompletedStepIds.push('open-check');
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('pathfinder:progress', {
          detail: { kind: 'step', stepId: 'open-check', completed: true, reason: 'manual' },
        })
      );
      jest.runAllTimers();
    });
    expect(screen.getByText('open-labels')).toBeInTheDocument();
    expect(screen.queryByText('No checks')).not.toBeInTheDocument();
  });

  it('still switches a branch nobody has started', async () => {
    twoStepBranch();
    await settleAs(true);
    await settleAs(false);

    expect(screen.getByText('No checks')).toBeInTheDocument();
    expect(screen.queryByText('open-labels')).not.toBeInTheDocument();
  });

  it('hides a section whose items all render nothing, and shows it again when one appears', async () => {
    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <div className="interactive-section">
          <div className="interactive-section-body">
            <ol className="interactive-section-content">
              {wrapSectionChildrenForNumbering(
                <InteractiveConditional
                  conditions={['exists-reftarget']}
                  refTarget=".check-row"
                  whenTrueChildren={[{ type: 'p', props: {}, children: ['Steps'] }]}
                  whenFalseChildren={[]}
                  renderElement={(element, key) => <p key={key}>{element.children as string[]}</p>}
                  keyPrefix="gate"
                />
              )}
            </ol>
          </div>
        </div>
      </div>
    );
    const section = container.querySelector('.interactive-section') as HTMLElement;
    await settleAs(false);
    expect(getComputedStyle(section).display).toBe('none');

    await settleAs(true);
    expect(screen.getByText('Steps')).toBeInTheDocument();
    expect(getComputedStyle(section).display).not.toBe('none');
  });

  it('shows whenTrue branch after interactive-action-completed without remounting', async () => {
    renderConditional(false);

    await act(async () => {
      jest.runAllTimers();
    });

    expect(screen.queryByTestId('rendered-test-true-0')).not.toBeInTheDocument();

    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });

    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => {
      expect(screen.getByTestId('rendered-test-true-0')).toBeInTheDocument();
    });
  });

  it('re-evaluates on pathfinder:progress (kind: step, completed) for exists-reftarget conditions', async () => {
    renderConditional(false);

    await act(async () => {
      jest.runAllTimers();
    });

    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('pathfinder:progress', {
          detail: { kind: 'step', stepId: 'prior-step', completed: true, reason: 'manual' },
        })
      );
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => {
      expect(screen.getByTestId('rendered-test-true-0')).toBeInTheDocument();
    });
  });

  it('does not show loading spinner on re-evaluation when branch was already resolved', async () => {
    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });

    render(
      <InteractiveConditional
        conditions={['exists-reftarget']}
        refTarget="button.tab"
        whenTrueChildren={[
          {
            type: 'interactive-step',
            props: { targetAction: 'highlight', refTarget: '.step' },
            children: [],
          },
        ]}
        whenFalseChildren={[]}
        renderElement={() => <div>child</div>}
        keyPrefix="k"
      />
    );

    await act(async () => {
      jest.runAllTimers();
    });

    expect(screen.getByText('child')).toBeInTheDocument();
    expect(screen.queryByText('Checking conditions...')).not.toBeInTheDocument();

    checkRequirementsFromData.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ pass: false, requirements: '', error: [] }), 500);
        })
    );

    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.advanceTimersByTime(300);
    });

    // Branch stays visible while re-check is in flight (no loading takeover)
    expect(screen.getByText('child')).toBeInTheDocument();
    expect(screen.queryByText('Checking conditions...')).not.toBeInTheDocument();
  });

  it('exposes conditional test id after evaluation', async () => {
    renderConditional(true);

    await act(async () => {
      jest.runAllTimers();
    });

    await waitFor(() => {
      expect(screen.getByTestId(testIds.interactive.conditional('exists-reftarget'))).toHaveAttribute(
        'data-passed',
        'true'
      );
    });
  });

  it('hides the numbered item when the selected branch is empty', async () => {
    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={[]}
              whenTrueChildren={[]}
              whenFalseChildren={[{ type: 'p', props: {}, children: [] }]}
              renderElement={() => null}
              keyPrefix="empty"
            />
          )}
        </ol>
      </div>
    );
    const item = container.querySelector('ol > li') as HTMLLIElement;

    expect(item).toHaveAttribute('data-numbered', 'true');
    expect(item).not.toBeEmptyDOMElement();
    expect(getComputedStyle(item).display).not.toBe('none');

    await act(async () => {
      jest.runAllTimers();
    });

    expect(item).toBeEmptyDOMElement();
    expect(getComputedStyle(item).display).toBe('none');
  });

  it('hides a numbered item when a nested conditional renders no output', async () => {
    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(<NestedEmptyConditional depth={3} keyPrefix="nested-empty" />)}
        </ol>
      </div>
    );
    const item = container.querySelector('ol > li') as HTMLLIElement;

    for (let depth = 0; depth < 6; depth += 1) {
      await act(async () => {
        jest.runAllTimers();
      });
    }

    expect(item.firstElementChild).toHaveAttribute('data-section-numbering-empty', 'true');
    expect(item.querySelectorAll('.interactive-conditional').length).toBeGreaterThan(1);
    expect(getComputedStyle(item).display).toBe('none');

    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.advanceTimersByTime(300);
      jest.runAllTimers();
    });

    expect(item.firstElementChild).toHaveAttribute('data-section-numbering-empty', 'true');
    expect(getComputedStyle(item).display).toBe('none');
  });

  it('keeps an empty nested conditional mounted so its DOM watch can recover', async () => {
    checkRequirementsFromData.mockImplementation(({ refTarget }: { refTarget?: string }) =>
      Promise.resolve({
        pass: refTarget === 'outer' || (refTarget ? document.querySelector(refTarget) != null : false),
        requirements: '',
        error: [],
      })
    );

    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={['outer']}
              refTarget="outer"
              whenTrueChildren={[{ type: 'interactive-conditional', props: {}, children: [] }]}
              whenFalseChildren={[]}
              renderElement={(_element, childKey) => (
                <InteractiveConditional
                  key={childKey}
                  conditions={['exists-reftarget']}
                  refTarget=".late-target"
                  whenTrueChildren={[{ type: 'p', props: {}, children: ['Recovered nested content'] }]}
                  whenFalseChildren={[]}
                  renderElement={(_nestedElement, nestedKey) => <p key={nestedKey}>Recovered nested content</p>}
                  keyPrefix="recovering-inner"
                />
              )}
              keyPrefix="recovering-outer"
            />
          )}
        </ol>
      </div>
    );
    const item = container.querySelector('ol > li') as HTMLLIElement;

    for (let run = 0; run < 4; run += 1) {
      await act(async () => {
        jest.runAllTimers();
      });
    }
    expect(item.firstElementChild).toHaveAttribute('data-section-numbering-empty', 'true');
    expect(screen.queryByText('Recovered nested content')).not.toBeInTheDocument();

    const target = document.createElement('div');
    target.className = 'late-target';
    document.body.appendChild(target);
    try {
      await act(async () => {
        jest.advanceTimersByTime(500);
        jest.runAllTimers();
      });

      await waitFor(() => {
        expect(screen.getByText('Recovered nested content')).toBeInTheDocument();
      });
      expect(item.firstElementChild).not.toHaveAttribute('data-section-numbering-empty');
      expect(getComputedStyle(item).display).not.toBe('none');
    } finally {
      target.remove();
    }
  });

  it('keeps visible siblings when a nested conditional is empty', async () => {
    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={[]}
              whenTrueChildren={[]}
              whenFalseChildren={[
                { type: 'interactive-conditional', props: {}, children: [] },
                { type: 'p', props: {}, children: ['Visible sibling'] },
              ]}
              renderElement={(element, childKey) =>
                element.type === 'p' ? (
                  <p key={childKey}>Visible sibling</p>
                ) : (
                  <InteractiveConditional
                    key={childKey}
                    conditions={[]}
                    whenTrueChildren={[]}
                    whenFalseChildren={[]}
                    renderElement={() => null}
                    keyPrefix={childKey}
                  />
                )
              }
              keyPrefix="nested-empty-sibling"
            />
          )}
        </ol>
      </div>
    );
    const item = container.querySelector('ol > li') as HTMLLIElement;

    await act(async () => {
      jest.runAllTimers();
    });

    await act(async () => {
      jest.runAllTimers();
    });

    expect(screen.getByText('Visible sibling')).toBeInTheDocument();
    expect(getComputedStyle(item).display).not.toBe('none');
  });

  it('retains the outer slot when a populated nested conditional collapses', async () => {
    let nestedPass = true;
    checkRequirementsFromData.mockImplementation(({ refTarget }: { refTarget?: string }) =>
      Promise.resolve({ pass: refTarget === 'outer' || nestedPass, requirements: '', error: [] })
    );

    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={['outer']}
              refTarget="outer"
              whenTrueChildren={[{ type: 'interactive-conditional', props: {}, children: [] }]}
              whenFalseChildren={[]}
              renderElement={(_element, childKey) => (
                <InteractiveConditional
                  key={childKey}
                  conditions={['inner']}
                  refTarget="inner"
                  whenTrueChildren={[{ type: 'p', props: {}, children: ['Nested content'] }]}
                  whenFalseChildren={[]}
                  renderElement={(_nestedElement, nestedKey) => <p key={nestedKey}>Nested content</p>}
                  keyPrefix="inner"
                />
              )}
              keyPrefix="outer"
            />
          )}
        </ol>
      </div>
    );
    const item = container.querySelector('ol > li') as HTMLLIElement;

    for (let run = 0; run < 4; run += 1) {
      await act(async () => {
        jest.runAllTimers();
      });
    }
    expect(screen.getByText('Nested content')).toBeInTheDocument();

    nestedPass = false;
    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.advanceTimersByTime(300);
      jest.runAllTimers();
    });

    await waitFor(() => {
      expect(item.firstElementChild).toHaveAttribute('data-section-numbering-retained', 'true');
    });
    expect(item.firstElementChild).toHaveClass('interactive-conditional');
    expect(item.childElementCount).toBe(1);
    expect(item).toHaveAttribute('data-numbered', 'true');
    expect(getComputedStyle(item).height).toBe('0px');
    expect(getComputedStyle(item).overflow).toBe('hidden');

    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.advanceTimersByTime(300);
      jest.runAllTimers();
    });

    expect(item.firstElementChild).toHaveAttribute('data-section-numbering-retained', 'true');
    expect(getComputedStyle(item).height).toBe('0px');
  });

  it('retains an occupied numbering slot when re-evaluation empties the branch', async () => {
    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });
    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={['live-collapse']}
              whenTrueChildren={[{ type: 'p', props: {}, children: ['Visible branch'] }]}
              whenFalseChildren={[]}
              renderElement={(_element, childKey) => <p key={childKey}>Visible branch</p>}
              keyPrefix="live-collapse"
            />
          )}
        </ol>
      </div>
    );
    const item = container.querySelector('ol > li') as HTMLLIElement;

    await act(async () => {
      jest.runAllTimers();
    });

    expect(item).toHaveTextContent('Visible branch');

    checkRequirementsFromData.mockResolvedValue({ pass: false, requirements: '', error: [] });
    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => {
      expect(screen.queryByText('Visible branch')).not.toBeInTheDocument();
    });

    expect(item.querySelector('[data-section-numbering-retained="true"]')).toHaveAttribute('hidden');
    expect(item).toHaveAttribute('data-numbered', 'true');
    const retainedStyle = getComputedStyle(item);
    expect(retainedStyle.display).not.toBe('none');
    expect(retainedStyle.height).toBe('0px');
    expect(retainedStyle.overflow).toBe('hidden');
    expect(retainedStyle.padding).toBe('0px');
    expect(retainedStyle.counterIncrement).toBe('step-counter');
  });

  it('keeps passive and interactive branches aligned under one number', async () => {
    render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={['exists-reftarget']}
              whenTrueChildren={[{ type: 'interactive-step', props: {}, children: [] }]}
              whenFalseChildren={[{ type: 'p', props: {}, children: ['Passive branch'] }]}
              renderElement={(element, childKey) =>
                element.type === 'p' ? <p key={childKey}>Passive branch</p> : <ConditionalStepCard key={childKey} />
              }
              keyPrefix="mixed"
            />
          )}
        </ol>
      </div>
    );

    await act(async () => {
      jest.runAllTimers();
    });

    const passive = screen.getByText('Passive branch');
    expect(getComputedStyle(passive.closest('li')!).paddingInlineStart).toBe('40px');
    expect(getComputedStyle(passive).paddingInlineStart).toBe('');

    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });
    await act(async () => {
      document.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => {
      expect(screen.getByText('Interactive branch')).toBeInTheDocument();
    });
    const interactive = screen.getByText('Interactive branch');
    expect(getComputedStyle(interactive.closest('li')!).paddingInlineStart).toBe('40px');
  });

  it('aligns media branch children as passive content', async () => {
    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={['media-branch']}
              whenTrueChildren={[]}
              whenFalseChildren={[{ type: 'img', props: {}, children: [] }]}
              renderElement={(_element, childKey) => (
                <ImageRenderer key={childKey} src="/branch.png" alt="Branch media" baseUrl="" />
              )}
              keyPrefix="media-branch"
            />
          )}
        </ol>
      </div>
    );

    await act(async () => {
      jest.runAllTimers();
    });

    const image = screen.getByRole('img', { name: 'Branch media' });
    expect(getComputedStyle(image.closest('li')!).paddingInlineStart).toBe('40px');
    expect(container.querySelectorAll('ol > li[data-numbered="true"]')).toHaveLength(1);
  });

  it.each([
    ['passive before interactive', ['p', 'interactive-step']],
    ['interactive before passive', ['interactive-step', 'p']],
  ] as const)('aligns every child in a mixed branch: %s', async (_name, types) => {
    render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(
            <InteractiveConditional
              conditions={['mixed-list']}
              whenTrueChildren={[]}
              whenFalseChildren={types.map((type) => ({ type, props: {}, children: [] }))}
              renderElement={(element, childKey) =>
                element.type === 'p' ? (
                  <p className="existing-class" key={childKey}>
                    Mixed passive child
                  </p>
                ) : (
                  <ConditionalStepCard key={childKey} />
                )
              }
              keyPrefix="mixed-list"
            />
          )}
        </ol>
      </div>
    );

    await act(async () => {
      jest.runAllTimers();
    });

    const passive = screen.getByText('Mixed passive child');
    const interactive = screen.getByText('Interactive branch');
    expect(passive).toHaveClass('existing-class');
    expect(passive.closest('li')).toBe(interactive.closest('li'));
    expect(getComputedStyle(passive).paddingInlineStart).toBe('');
    expect(getComputedStyle(interactive.closest('li')!).paddingInlineStart).toBe('40px');
  });

  it('aligns a passive leaf through nested conditionals without compounding the offset', async () => {
    const { container } = render(
      <div className={getInteractiveStyles(createTheme())}>
        <ol className="interactive-section-content">
          {wrapSectionChildrenForNumbering(<NestedPassiveConditional depth={3} keyPrefix="nested-root" />)}
        </ol>
      </div>
    );

    for (let depth = 0; depth < 3; depth += 1) {
      await act(async () => {
        jest.runAllTimers();
      });
    }

    const passive = screen.getByText('Nested passive branch');
    expect(container.querySelectorAll('.interactive-conditional')).toHaveLength(3);
    expect(getComputedStyle(passive.closest('li')!).paddingInlineStart).toBe('40px');
    expect(getComputedStyle(passive).paddingInlineStart).toBe('');
  });

  it('isolates section identity and acknowledgement across branches with identical conditions', async () => {
    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });
    const { container } = render(
      <>
        {['first', 'second'].map((id) => (
          <InteractiveConditional
            key={id}
            id={id}
            conditions={['exists-reftarget']}
            display="section"
            whenTrueChildren={[{ type: 'p', props: {}, children: [] }]}
            whenFalseChildren={[{ type: 'p', props: {}, children: [] }]}
            renderElement={(_element, key) => <p key={key}>Branch content</p>}
            keyPrefix={id}
          />
        ))}
      </>
    );
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    const first = container.querySelector('#section-conditional-first-true');
    const second = container.querySelector('#section-conditional-second-true');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark section as complete' })[0]!);
    expect(first).toHaveClass('completed');
    expect(second).not.toHaveClass('completed');
    checkRequirementsFromData.mockResolvedValue({ pass: false, requirements: '', error: [] });
    await act(async () => {
      window.dispatchEvent(new Event('guide-response-changed'));
      jest.advanceTimersByTime(300);
    });
    expect(container.querySelector('#section-conditional-first-true')).toHaveClass('completed');
    expect(container.querySelector('#section-conditional-first-false')).toBeNull();
    expect(container.querySelector('#section-conditional-second-false')).not.toHaveClass('completed');
    expect(screen.getAllByRole('button', { name: 'Mark section as complete' })).toHaveLength(1);
  });

  it('keeps section-display numbering separate from its outer position', async () => {
    checkRequirementsFromData.mockResolvedValue({ pass: true, requirements: '', error: [] });
    const { container } = render(
      <ol data-testid="outer-section" className="interactive-section-content">
        {wrapSectionChildrenForNumbering(
          <InteractiveConditional
            conditions={['section-display']}
            display="section"
            whenTrueChildren={[{ type: 'p', props: {}, children: ['Inner content'] }]}
            whenFalseChildren={[]}
            renderElement={(_element, childKey) => <p key={childKey}>Inner content</p>}
            keyPrefix="section-display"
          />
        )}
      </ol>
    );

    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    const outerList = screen.getByTestId('outer-section');
    const outerItems = outerList.querySelectorAll(':scope > li[data-numbered="true"]');
    expect(outerItems).toHaveLength(1);

    const innerList = outerItems[0]?.querySelector('ol.interactive-section-content');
    expect(innerList).not.toBeNull();
    const innerItems = innerList?.querySelectorAll(':scope > li[data-numbered="true"]');
    expect(innerItems).toHaveLength(1);
    expect(innerItems?.[0]).toHaveTextContent('Inner content');
    expect(container.querySelectorAll('ol.interactive-section-content')).toHaveLength(2);
  });
});

/**
 * Integration-style reproduction of the original first-dashboard failure mode.
 * Drives the real InteractiveConditional with a real DOM mutation - no synthetic
 * events. If the MutationObserver path is wired correctly, the whenTrue branch
 * renders within the debounce window after the target element is injected.
 */
describe('InteractiveConditional - DOM mutation reproduction', () => {
  beforeEach(() => {
    jest.useRealTimers();
    jest.mocked(useControllerChannel).mockReturnValue(null);
    jest.mocked(useControllerConnected).mockReturnValue(false);
    checkRequirementsFromData.mockReset();
    // Realistic check: actually query the DOM, mirroring reftargetExistsCheck.
    checkRequirementsFromData.mockImplementation(async (data: { refTarget?: string }) => {
      const refTarget = data.refTarget ?? '';
      const found = refTarget ? document.querySelector(refTarget) !== null : false;
      return { pass: found, requirements: 'exists-reftarget', error: [] };
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('reverses the selected branch when only a target attribute changes', async () => {
    const input = document.createElement('input');
    input.id = 'conditional-service';
    input.setAttribute('value', '');
    document.body.append(input);
    render(
      <InteractiveConditional
        conditions={['exists-reftarget']}
        refTarget="#conditional-service[value]:not([value=''])"
        whenTrueChildren={[{ type: 'p', props: {}, children: ['Save service'] }]}
        whenFalseChildren={[{ type: 'p', props: {}, children: ['Choose service'] }]}
        renderElement={(element, key) => <p key={key}>{element.children as string[]}</p>}
        keyPrefix="service-selection"
      />
    );
    await screen.findByText('Choose service');
    input.setAttribute('value', 'frontend');
    await screen.findByText('Save service');
    input.setAttribute('value', '');
    await screen.findByText('Choose service');
    expect(screen.queryByText('Save service')).not.toBeInTheDocument();
  });

  it('renders whenTrue branch when target element is injected post-mount', async () => {
    render(
      <InteractiveConditional
        conditions={['exists-reftarget']}
        refTarget={'button[data-testid="data-testid Tab Visualizations"]'}
        whenTrueChildren={[
          { type: 'interactive-step', props: { targetAction: 'highlight', refTarget: '.tab' }, children: [] },
        ]}
        whenFalseChildren={[]}
        renderElement={(_element, childKey) => <div data-testid={`branch-${childKey}`}>branch</div>}
        keyPrefix="repro"
      />
    );

    // Initial evaluation: target does not exist, whenTrue branch is hidden.
    await waitFor(() => {
      expect(screen.queryByTestId('branch-repro-true-0')).not.toBeInTheDocument();
    });

    // Simulate the picker animation completing and injecting the tab.
    const tab = document.createElement('button');
    tab.setAttribute('data-testid', 'data-testid Tab Visualizations');
    document.body.appendChild(tab);

    // MutationObserver fires synchronously, then a 200ms debounce, then evaluateConditions.
    // Plus the 250ms scheduleReevaluation delay - allow generous budget.
    await waitFor(
      () => {
        expect(screen.getByTestId('branch-repro-true-0')).toBeInTheDocument();
      },
      { timeout: 2000 }
    );

    // Conditional should expose data-passed="true" without any external action event firing.
    const wrapper = screen.getByTestId(testIds.interactive.conditional('exists-reftarget'));
    expect(wrapper).toHaveAttribute('data-passed', 'true');
  });

  it('does not re-subscribe MutationObserver when conditions array identity changes but contents are equal', async () => {
    // testing-library's waitFor uses MutationObserver internally, so spying on the
    // prototype catches both our observer and theirs. Track only observers that
    // observe `document.body` with our specific options.
    const observeCalls: MutationObserverInit[] = [];
    const disconnectCalls: unknown[] = [];

    const originalObserve = MutationObserver.prototype.observe;
    const originalDisconnect = MutationObserver.prototype.disconnect;

    MutationObserver.prototype.observe = function observe(
      this: MutationObserver,
      target: Node,
      options?: MutationObserverInit
    ) {
      // Component observer: targets document.body with childList + subtree.
      const isOurObserver =
        target === document.body &&
        options?.childList === true &&
        options?.subtree === true &&
        options?.attributes === true;
      if (isOurObserver && options) {
        observeCalls.push(options);
        // Tag so we can recognise disconnect from the same instance.
        (this as unknown as { __ourObserver?: boolean }).__ourObserver = true;
      }
      return originalObserve.call(this, target, options);
    } as typeof originalObserve;

    MutationObserver.prototype.disconnect = function disconnect(this: MutationObserver) {
      if ((this as unknown as { __ourObserver?: boolean }).__ourObserver) {
        disconnectCalls.push(this);
      }
      return originalDisconnect.call(this);
    } as typeof originalDisconnect;

    try {
      const Harness = ({ conds }: { conds: string[] }) => (
        <InteractiveConditional
          conditions={conds}
          refTarget={'button[data-testid="data-testid Tab Visualizations"]'}
          whenTrueChildren={[]}
          whenFalseChildren={[]}
          renderElement={(_e, k) => <div data-testid={`x-${k}`} />}
          keyPrefix="stable"
        />
      );

      const { rerender } = render(<Harness conds={['exists-reftarget']} />);

      // Wait for the initial effect to commit the observer subscription.
      await waitFor(() => {
        expect(observeCalls.length).toBe(1);
      });

      const initialObserveCount = observeCalls.length;
      const initialDisconnectCount = disconnectCalls.length;

      // Re-render with a new array reference but same contents. Without
      // conditionsKey memoization the observer would tear down and re-subscribe.
      rerender(<Harness conds={['exists-reftarget']} />);
      rerender(<Harness conds={['exists-reftarget']} />);
      rerender(<Harness conds={['exists-reftarget']} />);

      // Allow any pending effects to flush.
      await new Promise((r) => setTimeout(r, 50));

      expect(observeCalls.length).toBe(initialObserveCount);
      expect(disconnectCalls.length).toBe(initialDisconnectCount);
    } finally {
      MutationObserver.prototype.observe = originalObserve;
      MutationObserver.prototype.disconnect = originalDisconnect;
    }
  });

  it('discards stale evaluation results when a newer run supersedes them', async () => {
    // Pre-seed: no target element.
    let resolveFirst: ((value: { pass: boolean; requirements: string; error: never[] }) => void) | undefined;
    let resolveSecond: ((value: { pass: boolean; requirements: string; error: never[] }) => void) | undefined;
    let call = 0;

    checkRequirementsFromData.mockImplementation(
      () =>
        new Promise((resolve) => {
          call += 1;
          if (call === 1) {
            resolveFirst = resolve;
          } else if (call === 2) {
            resolveSecond = resolve;
          } else {
            resolve({ pass: true, requirements: '', error: [] });
          }
        })
    );

    render(
      <InteractiveConditional
        conditions={['exists-reftarget']}
        refTarget={'button.race'}
        whenTrueChildren={[
          { type: 'interactive-step', props: { targetAction: 'highlight', refTarget: '.race' }, children: [] },
        ]}
        whenFalseChildren={[]}
        renderElement={(_e, k) => <div data-testid={`race-${k}`}>race</div>}
        keyPrefix="race"
      />
    );

    // Wait until both runs have been started: the initial mount evaluation,
    // plus a re-evaluation triggered by an action event below.
    await waitFor(() => {
      expect(resolveFirst).toBeDefined();
    });

    // Trigger a second run.
    window.dispatchEvent(new CustomEvent('interactive-action-completed', { detail: {} }));

    await waitFor(() => {
      expect(resolveSecond).toBeDefined();
    });

    // Resolve the SECOND (newer) run first - the fresh result is "pass: true",
    // so the whenTrue branch should appear.
    resolveSecond!({ pass: true, requirements: '', error: [] });
    await waitFor(() => {
      expect(screen.getByTestId('race-race-true-0')).toBeInTheDocument();
    });

    // Now resolve the FIRST (stale) run with the OPPOSITE result. Without the
    // runId race guard this would flip the branch back off. With it, the stale
    // result is dropped.
    resolveFirst!({ pass: false, requirements: '', error: [] });

    // Give React a chance to flush.
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.getByTestId('race-race-true-0')).toBeInTheDocument();
  });

  it('unmounts whenTrue branch when the target element disappears', async () => {
    // Pre-seed the target so the conditional renders true on first evaluation.
    const tab = document.createElement('button');
    tab.setAttribute('data-testid', 'data-testid Tab Visualizations');
    document.body.appendChild(tab);

    render(
      <InteractiveConditional
        conditions={['exists-reftarget']}
        refTarget={'button[data-testid="data-testid Tab Visualizations"]'}
        whenTrueChildren={[
          { type: 'interactive-step', props: { targetAction: 'highlight', refTarget: '.tab' }, children: [] },
        ]}
        whenFalseChildren={[]}
        renderElement={(_element, childKey) => <div data-testid={`branch-${childKey}`}>branch</div>}
        keyPrefix="reverse"
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('branch-reverse-true-0')).toBeInTheDocument();
    });

    // Remove the element - MutationObserver should fire and the branch should disappear.
    tab.remove();

    await waitFor(
      () => {
        expect(screen.queryByTestId('branch-reverse-true-0')).not.toBeInTheDocument();
      },
      { timeout: 2000 }
    );
  });
});
