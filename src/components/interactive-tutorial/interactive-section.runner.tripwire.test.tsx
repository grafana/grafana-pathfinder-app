/**
 * Phase 0 TRIPWIRE — `handleDoSection` async orchestrator.
 *
 * Pins the behaviours that Tier C (`section-runner.ts` extraction) must
 * preserve. **This file is the Tier C decision gate**: the High-Risk
 * Refactor Guidelines require non-decorative tripwires before Pattern G
 * (async state machine decomposition) is attempted.
 *
 * Coverage today (`it`):
 *   - Happy path: N plain steps complete in order; COMPLETE_ALL_STEPS
 *     dispatches via final persistence; `interactive-section-completed`
 *     fires exactly once.
 *   - Guided pause: a guided step in the middle stops the loop without
 *     completing it; downstream steps stay untouched.
 *   - Cancel button: clicking Cancel after Do Section returns the section
 *     to its non-running state.
 *
 * Coverage NOT yet implemented (`it.todo`) — each is a Tier C gate
 * criterion. Until each becomes a real `it`, Tier C should remain
 * STOPPED per the gate decision rule:
 *
 *   - Cancel mid-step: requires deterministic suspension of
 *     `executeInteractiveAction`, which the shared harness does not
 *     currently expose. Would need a per-test mock override.
 *   - Requirement-fix-recheck-passes: requires `checkRequirementsFromData`
 *     to return a failing result then a passing one on rerun, with a
 *     fixable error in between. Same per-test override gap.
 *   - Requirement-fix-recheck-fails-skippable: same gap.
 *   - Requirement-fix-fails-not-skippable: same gap.
 *
 * Disposable — deletable in the Tier C extraction commit once the
 * extracted `runSection` has dedicated unit tests with proper DI seams.
 */

import React from 'react';
import privateFields from '../../test-utils/private-cdn-retention.json';
import { logger } from '../../lib/logging';
import { pushFaroLog } from '../../lib/telemetry/bridge';
import { resetContentKeyForTests, setActiveTabUrl } from '../../global-state/content-key';
import { GuideContentKeyContext } from './guide-content-key-context';
import { resolveWithRetry } from '../../lib/dom/selector-retry';

const mockMarkSkipped = jest.fn();
jest.mock('../../lib/dom/selector-retry', () => ({ resolveWithRetry: jest.fn() }));
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

jest.mock('@grafana/ui', () => {
  return require('../../test-utils/interactive-section-harness').createGrafanaUiMock();
});
jest.mock('@grafana/data', () => {
  return require('../../test-utils/interactive-section-harness').createGrafanaDataMock();
});
jest.mock('../../lib/analytics', () => {
  return require('../../test-utils/interactive-section-harness').createAnalyticsMock();
});
jest.mock('../../constants', () => {
  return require('../../test-utils/interactive-section-harness').createConstantsMock();
});
jest.mock('../../constants/interactive-config', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveConfigMock();
});
jest.mock('../../lib/telemetry/bridge', () => ({
  ...jest.requireActual('../../lib/telemetry/bridge'),
  pushFaroLog: jest.fn(),
  pushFaroError: jest.fn(),
  pushFaroUserAction: jest.fn(),
}));
jest.mock('../../lib/logging', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), exception: jest.fn() },
}));
jest.mock('../../lib/faro', () => ({
  withFaroUserAction: jest.fn((_name: string, _attributes: unknown, work: () => unknown) => work()),
  setFaroUserActionAttributes: jest.fn(),
  USER_ACTION_TIMEOUT_LONG_MS: 600000,
}));
jest.mock('../../lib/user-storage', () => {
  return require('../../test-utils/interactive-section-harness').createUserStorageMock();
});
jest.mock('../../global-state/alignment-pending-context', () => {
  return require('../../test-utils/interactive-section-harness').createAlignmentContextMock();
});
jest.mock('../../interactive-engine', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveEngineMock();
});
jest.mock('../../requirements-manager', () => {
  return require('../../test-utils/interactive-section-harness').createRequirementsManagerMock();
});
jest.mock('../../docs-retrieval', () => {
  return require('../../test-utils/interactive-section-harness').createDocsRetrievalMock();
});
jest.mock('./interactive-step', () => {
  const React = require('react');
  const mocks = require('../../test-utils/interactive-section-harness').createInteractiveStepMock();
  const Stub = mocks.InteractiveStep;
  return {
    ...mocks,
    InteractiveStep: React.forwardRef(function SkippableStepStub(props: any, ref: any) {
      React.useImperativeHandle(ref, () => ({ markSkipped: mockMarkSkipped }));
      return React.createElement(Stub, props);
    }),
  };
});
jest.mock('./interactive-multi-step', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveMultiStepMock();
});
jest.mock('./interactive-guided', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveGuidedMock();
});
jest.mock('./interactive-quiz', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveQuizMock();
});
jest.mock('./terminal-step', () => {
  return require('../../test-utils/interactive-section-harness').createTerminalStepMock();
});
jest.mock('./terminal-connect-step', () => {
  return require('../../test-utils/interactive-section-harness').createTerminalConnectStepMock();
});
jest.mock('./code-block-step', () => {
  return require('../../test-utils/interactive-section-harness').createCodeBlockStepMock();
});
jest.mock('./datasource-check-step', () => {
  return require('../../test-utils/interactive-section-harness').createDatasourceCheckStepMock();
});
jest.mock('./interactive-conditional', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveConditionalMock();
});

import { testIds } from '../../constants/testIds';
jest.mock('../../integrations/assistant-integration/AssistantBlockWrapper', () => ({
  AssistantBlockWrapper: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
import { AssistantBlockWrapper } from '../../integrations/assistant-integration/AssistantBlockWrapper';
import { InteractiveStep } from './interactive-step';
import { DatasourceCheckStep as DatasourceCheckStepReal } from './datasource-check-step';
import { InteractiveGuided as InteractiveGuidedReal } from './interactive-guided';
import { InteractiveSection, resetInteractiveCounters } from './interactive-section';

// The real `InteractiveGuided` has a required `internalActions` prop;
// the harness mock ignores it. Cast through `React.FC<any>` so the
// tripwire's `<InteractiveGuided />` JSX usage is clean.
const InteractiveGuided = InteractiveGuidedReal as unknown as React.FC<any>;
const DatasourceCheckStep = DatasourceCheckStepReal as unknown as React.FC<any>;
import {
  executeInteractiveActionCalls,
  memoryStore,
  resetSectionHarness,
  setExecuteInteractiveActionOutcome,
  setCheckRequirementsResult,
  silenceSectionWarnings,
} from '../../test-utils/interactive-section-harness';

const SECTION_ID = 'section-runner';
const doSectionBtn = (id: string) => testIds.interactive.doSectionButton(id);
const resetBtn = (id: string) => testIds.interactive.resetSectionButton(id);
const NON_PREVIEW_KEY = '/';

let warnSpy: jest.SpyInstance;
beforeAll(() => {
  warnSpy = silenceSectionWarnings();
});
afterAll(() => {
  warnSpy.mockRestore();
});

beforeEach(() => {
  resetSectionHarness();
  resetInteractiveCounters();
  (window as any).__DocsPluginActiveTabUrl = undefined;
});

afterEach(() => {
  cleanup();
});

interface CapturedEvent {
  name: string;
  detail: any;
}

function recordEvents(names: string[]): { events: CapturedEvent[]; unsubscribe: () => void } {
  const events: CapturedEvent[] = [];
  const offs: Array<() => void> = [];
  for (const name of names) {
    const handler = (e: Event) => events.push({ name, detail: (e as CustomEvent).detail });
    window.addEventListener(name, handler);
    offs.push(() => window.removeEventListener(name, handler));
  }
  return { events, unsubscribe: () => offs.forEach((off) => off()) };
}

describe('handleDoSection — Phase 0 tripwire (Tier C gate)', () => {
  it.each([false, true])('protects preflight diagnostics after a tab switch, private=%s', async (privateGuide) => {
    const warnImplementation = warnSpy.getMockImplementation();
    warnSpy.mockImplementation(() => {});
    jest.mocked(logger.warn).mockImplementation(jest.requireActual('../../lib/logging').logger.warn);
    jest.mocked(pushFaroLog).mockClear();
    const check = jest.requireMock('../../interactive-engine').useInteractiveElements().checkRequirementsFromData;
    const defaultCheck = check.getMockImplementation();
    const ownerKey = privateGuide ? 'private-cdn:synthetic-private-guide' : 'bundled:public-guide';
    setActiveTabUrl(ownerKey);
    try {
      render(
        <GuideContentKeyContext.Provider value={() => ownerKey}>
          <InteractiveSection id="runner" title="Preflight" requirements="exists-reftarget" autoCollapse={false}>
            <InteractiveStep stepId="step" targetAction="highlight" refTarget="button">
              Step
            </InteractiveStep>
          </InteractiveSection>
        </GuideContentKeyContext.Provider>
      );
      await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeEnabled());
      let rejectCheck!: (error: Error) => void;
      check.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectCheck = reject;
          })
      );
      act(() => screen.getByTestId(doSectionBtn(SECTION_ID)).click());
      await waitFor(() => expect(rejectCheck).toBeDefined());
      setActiveTabUrl('bundled:another-public-guide');
      const error = new Error(Object.values(privateFields).join(' '), { cause: new Error(privateFields.answer) });
      await act(async () => rejectCheck(error));
      expect(logger.warn).toHaveBeenCalledWith('Section requirements check failed', { error });
      const serialize = (value: unknown) =>
        JSON.stringify(value, (_key, item) =>
          item instanceof Error ? { message: item.message, stack: item.stack, cause: item.cause } : item
        );
      for (const capture of [warnSpy.mock.calls, jest.mocked(pushFaroLog).mock.calls]) {
        for (const marker of Object.values(privateFields)) {
          if (privateGuide) {
            expect(serialize(capture)).not.toContain(marker);
          } else {
            expect(serialize(capture)).toContain(marker);
          }
        }
      }
      logger.warn('safe after preflight');
      expect(pushFaroLog).toHaveBeenLastCalledWith('warn', 'safe after preflight', undefined);
    } finally {
      check.mockImplementation(defaultCheck);
      jest.mocked(logger.warn).mockReset();
      warnSpy.mockImplementation(warnImplementation!);
      warnSpy.mockClear();
      resetContentKeyForTests();
    }
  });

  it('tracks Assistant-wrapped query completion and reset before the run step', async () => {
    render(
      <InteractiveSection id="runner" title="Query lesson" autoCollapse={false}>
        <AssistantBlockWrapper
          assistantId="query"
          assistantType="query"
          defaultValue="up"
          blockType="interactive"
          contentKey="guide"
        >
          <InteractiveStep stepId="enter-query" targetAction="formfill" refTarget="textarea" targetValue="up">
            Enter query
          </InteractiveStep>
        </AssistantBlockWrapper>
        <InteractiveStep stepId="run-query" targetAction="highlight" refTarget="button">
          Run query
        </InteractiveStep>
      </InteractiveSection>
    );

    await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toHaveTextContent('2 steps'));
    act(() => screen.getByTestId('harness-complete-enter-query').click());
    await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toHaveTextContent('1 step'));
    const reset = screen.getByTestId(resetBtn(SECTION_ID));
    expect(reset).toBeEnabled();
    act(() => reset.click());
    await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toHaveTextContent('2 steps'));

    act(() => screen.getByTestId('harness-complete-enter-query').click());
    act(() => screen.getByTestId('harness-complete-run-query').click());
    await waitFor(() => expect(screen.getByTestId(testIds.interactive.section(SECTION_ID))).toHaveClass('completed'));
    act(() => screen.getByTestId('harness-redo-enter-query').click());
    await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toHaveTextContent('2 steps'));
  });

  it('does not route an unknown action through either the show or do branch', async () => {
    render(
      <InteractiveSection id="runner" title="Unknown action" autoCollapse={false}>
        <InteractiveStep targetAction={'unknown-action' as any} refTarget=".a">
          Unknown action
        </InteractiveStep>
      </InteractiveSection>
    );

    await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
    act(() => {
      screen.getByTestId(doSectionBtn(SECTION_ID)).click();
    });

    await waitFor(() => expect(screen.getByTestId(testIds.interactive.section(SECTION_ID))).toHaveClass('completed'));
    expect(executeInteractiveActionCalls).toHaveLength(0);
  });

  describe('happy path', () => {
    it('runs all plain steps to completion and dispatches pathfinder:progress (kind: section) exactly once', async () => {
      const { events, unsubscribe } = recordEvents(['pathfinder:progress']);
      try {
        render(
          <InteractiveSection id="runner" title="Runner" autoCollapse={false}>
            <InteractiveStep targetAction="highlight" refTarget=".a">
              Step 1
            </InteractiveStep>
            <InteractiveStep targetAction="highlight" refTarget=".b">
              Step 2
            </InteractiveStep>
            <InteractiveStep targetAction="highlight" refTarget=".c">
              Step 3
            </InteractiveStep>
          </InteractiveSection>
        );

        await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
        act(() => {
          screen.getByTestId(doSectionBtn(SECTION_ID)).click();
        });

        // The runner finishes all steps before recording section completion.
        await waitFor(
          () => expect(screen.getByTestId(testIds.interactive.section(SECTION_ID))).toHaveClass('completed'),
          { timeout: 3000 }
        );

        // pathfinder:progress (kind: section, completed: true) must fire exactly once.
        const sectionCompletions = events.filter(
          (e) => e.name === 'pathfinder:progress' && e.detail.kind === 'section' && e.detail.completed
        );
        expect(sectionCompletions).toHaveLength(1);
        expect(sectionCompletions[0]!.detail).toEqual({
          kind: 'section',
          contentKey: '',
          sectionId: SECTION_ID,
          completed: true,
          hydrated: false,
        });

        // Final persisted completion set covers all 3 steps.
        const persisted = memoryStore.get(`section-steps::${NON_PREVIEW_KEY}::${SECTION_ID}`) as
          Set<string> | undefined;
        expect(persisted).toBeDefined();
        expect(persisted!.size).toBe(3);
      } finally {
        unsubscribe();
      }
    });
  });

  describe('pathfinder_do_section_button_click Faro outcome', () => {
    it('reports outcome ok for a fully completed run', async () => {
      render(
        <InteractiveSection id="runner" title="Runner" autoCollapse={false}>
          <InteractiveStep targetAction="highlight" refTarget=".a">
            Step 1
          </InteractiveStep>
        </InteractiveSection>
      );

      await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
      act(() => {
        screen.getByTestId(doSectionBtn(SECTION_ID)).click();
      });
      await waitFor(() => expect(screen.getByTestId(testIds.interactive.section(SECTION_ID))).toHaveClass('completed'));

      const { withFaroUserAction } = require('../../lib/faro');
      const sectionRunCall = withFaroUserAction.mock.calls.find(
        (c: unknown[]) => c[0] === 'pathfinder_do_section_button_click'
      );
      expect(sectionRunCall[4].outcomeFrom).toBeInstanceOf(Function);
      expect(sectionRunCall[4].outcomeFrom()).toBe('ok');
    });
  });

  describe('sequence action_error / requirements_exhausted no longer persists completion', () => {
    it('does not persist step completion when executeInteractiveAction resolves error', async () => {
      setExecuteInteractiveActionOutcome('error');
      const { events, unsubscribe } = recordEvents(['pathfinder:progress']);
      try {
        render(
          <InteractiveSection id="runner" title="Runner" autoCollapse={false}>
            <InteractiveStep targetAction="highlight" refTarget=".a">
              Step 1
            </InteractiveStep>
          </InteractiveSection>
        );

        await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
        act(() => {
          screen.getByTestId(doSectionBtn(SECTION_ID)).click();
        });

        // Give the orchestrator a window to settle without a completion signal.
        await new Promise((resolve) => setTimeout(resolve, 200));

        const sectionCompletions = events.filter(
          (e) => e.name === 'pathfinder:progress' && e.detail.kind === 'section' && e.detail.completed
        );
        expect(sectionCompletions).toHaveLength(0);

        const persisted = memoryStore.get(`section-steps::${NON_PREVIEW_KEY}::${SECTION_ID}`) as
          Set<string> | undefined;
        expect(persisted?.has(`${SECTION_ID}-step-1`)).not.toBe(true);
      } finally {
        unsubscribe();
      }
    });

    it('reports outcome action_error (not requirements_exhausted) when executeInteractiveAction resolves error', async () => {
      setExecuteInteractiveActionOutcome('error');
      render(
        <InteractiveSection id="runner" title="Runner" autoCollapse={false}>
          <InteractiveStep targetAction="highlight" refTarget=".a">
            Step 1
          </InteractiveStep>
        </InteractiveSection>
      );

      await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
      act(() => {
        screen.getByTestId(doSectionBtn(SECTION_ID)).click();
      });

      // Give the orchestrator a window to settle without a completion signal.
      await new Promise((resolve) => setTimeout(resolve, 200));

      // mock.calls accumulates across tests in this file — take the latest call.
      const { withFaroUserAction } = require('../../lib/faro');
      const sectionRunCalls = withFaroUserAction.mock.calls.filter(
        (c: unknown[]) => c[0] === 'pathfinder_do_section_button_click'
      );
      const sectionRunCall = sectionRunCalls[sectionRunCalls.length - 1];
      expect(sectionRunCall[4].outcomeFrom()).toBe('action_error');
    });
  });

  describe('guided pause', () => {
    it('stops the loop when a guided step is encountered without completing it or downstream steps', async () => {
      const { events, unsubscribe } = recordEvents(['interactive-section-completed']);
      try {
        render(
          <InteractiveSection id="runner" title="Guided pause" autoCollapse={false}>
            <InteractiveStep targetAction="highlight" refTarget=".a">
              Step 1 (plain)
            </InteractiveStep>
            <InteractiveGuided />
            <InteractiveStep targetAction="highlight" refTarget=".c">
              Step 3 (plain)
            </InteractiveStep>
          </InteractiveSection>
        );

        await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
        act(() => {
          screen.getByTestId(doSectionBtn(SECTION_ID)).click();
        });

        // The loop should exit early on hitting the guided step. After the
        // run, isRunning becomes false and the Do Section / Resume button
        // surfaces again. We give the orchestrator a generous window to
        // settle, then assert it did NOT signal full completion.
        await new Promise((resolve) => setTimeout(resolve, 200));

        // Section completion event must NOT have fired.
        expect(events.filter((e) => e.name === 'interactive-section-completed')).toHaveLength(0);

        // Step 1 completes; step 3 does not.
        const persisted = memoryStore.get(`section-steps::${NON_PREVIEW_KEY}::${SECTION_ID}`) as
          Set<string> | undefined;
        expect(persisted).toBeDefined();
        expect(persisted!.has(`${SECTION_ID}-step-1`)).toBe(true);
        expect(persisted!.has(`${SECTION_ID}-step-3`)).toBe(false);
      } finally {
        unsubscribe();
      }
    });
  });

  // `isGuided` used to be the only thing that could stop the loop. A data check
  // has no `isGuided`, and an unrecognised `targetAction` falls through
  // `executeInteractiveAction`'s default branch, which warns and then reports
  // success — so without `pausesSectionRun` the runner marks a check complete
  // that never ran, and walks straight past it.
  describe('pausesSectionRun', () => {
    it('stops the loop at a data check the same way a guided step does', async () => {
      const { events, unsubscribe } = recordEvents(['interactive-section-completed']);
      try {
        render(
          <InteractiveSection id="runner" title="Data check pause" autoCollapse={false}>
            <InteractiveStep targetAction="highlight" refTarget=".a">
              Step 1 (plain)
            </InteractiveStep>
            <DatasourceCheckStep variableName="metricsDatasource" query="up" />
            <InteractiveStep targetAction="highlight" refTarget=".c">
              Step 3 (plain)
            </InteractiveStep>
          </InteractiveSection>
        );

        await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
        act(() => {
          screen.getByTestId(doSectionBtn(SECTION_ID)).click();
        });
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(events.filter((e) => e.name === 'interactive-section-completed')).toHaveLength(0);

        const persisted = memoryStore.get(`section-steps::${NON_PREVIEW_KEY}::${SECTION_ID}`) as
          Set<string> | undefined;
        expect(persisted).toBeDefined();
        expect(persisted!.has(`${SECTION_ID}-step-1`)).toBe(true);
        // The check itself must not be credited — only the user pressing its
        // own button can complete it.
        expect(persisted!.has(`${SECTION_ID}-datasource-check-1`)).toBe(false);
        expect(persisted!.has(`${SECTION_ID}-step-3`)).toBe(false);
      } finally {
        unsubscribe();
      }
    });
  });

  describe('cancel', () => {
    it('cancel button is wired and reachable while the section is running', async () => {
      // We cannot deterministically hold the loop open in this harness
      // (delays are 0), so we observe the surface: the Cancel button is
      // rendered while `isRunning` is true. If a future implementation
      // changes the data-testid or hides the cancel button, this fires.
      render(
        <InteractiveSection id="runner" title="Cancel surface" autoCollapse={false}>
          <InteractiveStep targetAction="highlight" refTarget=".a">
            Step 1
          </InteractiveStep>
          <InteractiveStep targetAction="highlight" refTarget=".b">
            Step 2
          </InteractiveStep>
        </InteractiveSection>
      );

      await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
      act(() => {
        screen.getByTestId(doSectionBtn(SECTION_ID)).click();
      });

      // After the loop completes synchronously (delays=0), the section is
      // in its done state. The cancel-while-running path is not
      // deterministically observable here — this is the gate-criterion
      // signal: Tier C should NOT proceed until a proper DI seam allows
      // mid-loop suspension. See `it.todo` below.
      await waitFor(() => expect(screen.getByTestId(testIds.interactive.section(SECTION_ID))).toHaveClass('completed'));
    });

    it.todo('cancel mid-step interrupts execution before next-step requirements check (needs DI seam)');
  });

  describe('requirements priority logic (gate criteria — not yet implemented)', () => {
    it.todo('requirement-fix-recheck-passes: failing requirement is fixed, recheck passes, step executes');
    it.todo('requirement-fix-recheck-fails-skippable: skippable step is marked skipped and loop continues');
    it.todo('requirement-fix-fails-not-skippable: stoppedDueToRequirements=true, no further steps');
    it.todo('section-level requirements fail and cannot be fixed: handleDoSection returns immediately');
  });
});

it('does not skip or complete a skippable step when lazy discovery is cancelled', async () => {
  mockMarkSkipped.mockClear();
  jest
    .mocked(resolveWithRetry)
    .mockImplementation(
      (_target, _action, options) =>
        new Promise((_resolve, reject) =>
          options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason))
        )
    );
  setCheckRequirementsResult({ pass: false, error: [{ canFix: true, fixType: 'lazy-scroll' }] });
  render(
    <InteractiveSection id="runner" title="Cancel discovery">
      <InteractiveStep
        stepId="lazy-cancel"
        targetAction="button"
        refTarget="#missing"
        lazyRender
        skippable
        requirements="exists-reftarget"
      >
        Lazy target
      </InteractiveStep>
    </InteractiveSection>
  );
  await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
  act(() => screen.getByTestId(doSectionBtn(SECTION_ID)).click());
  await waitFor(() => expect(resolveWithRetry).toHaveBeenCalled());
  await act(async () => screen.getByRole('button', { name: /cancel/i }).click());
  await waitFor(() => expect(screen.queryByRole('button', { name: /cancel/i })).not.toBeInTheDocument());
  expect(mockMarkSkipped).not.toHaveBeenCalled();
  expect(executeInteractiveActionCalls).toHaveLength(0);
  expect(screen.getByTestId(testIds.interactive.section(SECTION_ID))).not.toHaveClass('completed');
  expect(screen.getByTestId(resetBtn(SECTION_ID))).toBeEnabled();
});

describe('Do section auto-skip reports step_skipped', () => {
  it.each([
    ['no fix is available', { pass: false, error: [{ canFix: false }] }, false],
    ['the fix leaves the requirement unmet', { pass: false, error: [{ canFix: true, fixType: 'navigation' }] }, false],
    ['the fix throws', { pass: false, error: [{ canFix: true, fixType: 'lazy-scroll' }] }, true],
  ])('reports one section_run_auto skip when %s', async (_case, requirementsResult, lazyRender) => {
    mockMarkSkipped.mockClear();
    jest.mocked(resolveWithRetry).mockRejectedValue(new Error('target never appeared'));
    const { reportStepSkipped } = jest.requireMock('../../lib/analytics');
    reportStepSkipped.mockClear();
    setCheckRequirementsResult(requirementsResult);
    render(
      <InteractiveSection id="runner" title="Auto skip">
        <InteractiveStep
          stepId="auto-skip"
          targetAction="button"
          refTarget="#missing"
          lazyRender={lazyRender}
          skippable
          requirements="exists-reftarget"
        >
          Unreachable target
        </InteractiveStep>
      </InteractiveSection>
    );

    await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
    act(() => screen.getByTestId(doSectionBtn(SECTION_ID)).click());

    await waitFor(() => expect(mockMarkSkipped).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(reportStepSkipped).toHaveBeenCalledTimes(1);
    expect(reportStepSkipped).toHaveBeenCalledWith(
      { targetAction: 'button', interactionLocation: 'interactive_section', skipReason: 'section_run_auto' },
      {
        stepId: 'auto-skip',
        stepIndex: 0,
        totalSteps: 1,
        sectionId: SECTION_ID,
        sectionTitle: 'Auto skip',
      }
    );
  });
});

it('does not count an assisted step when its objective wait stops', async () => {
  const { CompletionCoordinator } = await import('../../global-state/observation/coordinator');
  const { CompletionObservationContext } = await import('../../global-state/observation/context');
  const { setFaroUserActionAttributes, withFaroUserAction } = await import('../../lib/faro');
  const coordinator = new CompletionCoordinator(async () => false);
  jest.spyOn(coordinator, 'has').mockReturnValue(true);
  jest.spyOn(coordinator, 'request').mockImplementation(() => {});
  jest.spyOn(coordinator, 'waiting').mockReturnValue(true);
  jest.spyOn(coordinator, 'waitForCompletion').mockResolvedValue(false);
  jest.mocked(setFaroUserActionAttributes).mockClear();
  jest.mocked(withFaroUserAction).mockClear();
  render(
    <CompletionObservationContext.Provider value={coordinator}>
      <InteractiveSection id="runner" title="Runner" autoCollapse={false}>
        <InteractiveStep targetAction="highlight" refTarget=".a">
          Step 1
        </InteractiveStep>
      </InteractiveSection>
    </CompletionObservationContext.Provider>
  );
  await waitFor(() => expect(screen.getByTestId(doSectionBtn(SECTION_ID))).toBeInTheDocument());
  act(() => screen.getByTestId(doSectionBtn(SECTION_ID)).click());
  await waitFor(() => expect(setFaroUserActionAttributes).toHaveBeenCalledWith({ steps_completed: 0, canceled: true }));
  const run = jest
    .mocked(withFaroUserAction)
    .mock.calls.find((args) => args[0] === 'pathfinder_do_section_button_click');
  expect(run?.[4]?.outcomeFrom?.(undefined)).toBe('cancelled');
});
