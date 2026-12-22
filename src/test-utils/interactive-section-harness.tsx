/**
 * Shared test harness for InteractiveSection state machine tests.
 *
 * The section pulls in `@grafana/ui`, `@grafana/data`, the interactive engine,
 * the requirements manager, the docs-retrieval barrel, the user-storage layer,
 * and seven step component modules. None of those are part of the section's
 * reducer-shaped behaviour. This harness centralises the minimal mock surface
 * so each test file can focus on transitions, not plumbing.
 *
 * Usage pattern (jest.mock factories must be at the top of the test file —
 * they're hoisted, so they can't close over imports; they `require` the
 * harness lazily):
 *
 * ```ts
 * jest.mock('../../lib/user-storage', () => {
 *   // eslint-disable-next-line @typescript-eslint/no-require-imports
 *   return require('../../test-utils/interactive-section-harness').createUserStorageMock();
 * });
 * jest.mock('../interactive-tutorial/interactive-step', () => {
 *   // eslint-disable-next-line @typescript-eslint/no-require-imports
 *   return require('../../test-utils/interactive-section-harness').createInteractiveStepMock();
 * });
 * ```
 *
 * `memoryStore` is the single in-memory backing store shared between all
 * storage namespaces. Reset it in `beforeEach` via `resetSectionHarness()`.
 */

import React from 'react';

export const memoryStore = new Map<string, unknown>();

/** Configurable return value for `checkRequirementsFromData`. Override per-test
 *  via `setCheckRequirementsResult()`; reset in `resetSectionHarness()`. */
let _checkRequirementsResult: {
  pass: boolean;
  error?: Array<{ requirement?: string; error?: string; canFix?: boolean; fixType?: string; targetHref?: string }>;
} = {
  pass: true,
  error: [],
};

export function setCheckRequirementsResult(result: typeof _checkRequirementsResult) {
  _checkRequirementsResult = result;
}

/** Configurable resolved outcome for `executeInteractiveAction`. Override
 *  per-test via `setExecuteInteractiveActionOutcome()`; reset in `resetSectionHarness()`. */
let _executeInteractiveActionOutcome: 'ok' | 'error' = 'ok';

/** Completion reason the mocked `useStepChecker` reports. `'objectives'` makes a
 *  section complete through its objectives; reset in `resetSectionHarness()`. */
let _stepCheckerCompletionReason: 'none' | 'objectives' = 'none';

let _stepCheckerObjectivesOrigin: 'change' | 'load' = 'change';

export function setStepCheckerCompletionReason(
  reason: typeof _stepCheckerCompletionReason,
  objectivesOrigin: typeof _stepCheckerObjectivesOrigin = 'change'
) {
  _stepCheckerCompletionReason = reason;
  _stepCheckerObjectivesOrigin = objectivesOrigin;
}

export function setExecuteInteractiveActionOutcome(outcome: 'ok' | 'error') {
  _executeInteractiveActionOutcome = outcome;
}

/**
 * `useInteractiveElements()` returns a fresh `executeInteractiveAction`
 * `jest.fn()` on every call (matching production's per-render hook shape),
 * so no single mock instance is stable enough to assert `.mock.calls` on
 * directly. This module-level array captures every call's request object
 * across all instances instead. Reset it in `resetSectionHarness()`.
 */
export const executeInteractiveActionCalls: unknown[] = [];

// Module-level reference so resetSectionHarness can clear call history between
// tests (the factory is only called once by jest.mock, so the fn is shared).
let _stableCheckRequirementsFromData: jest.Mock | null = null;

const stepsKey = (contentKey: string, sectionId: string) => `section-steps::${contentKey}::${sectionId}`;
const collapseKey = (contentKey: string, sectionId: string) => `section-collapse::${contentKey}::${sectionId}`;
const ackKey = (contentKey: string, sectionId: string) => `section-ack::${contentKey}::${sectionId}`;
const doneKey = (contentKey: string, sectionId: string) => `section-done::${contentKey}::${sectionId}`;
const completionKey = (contentKey: string) => `interactive-completion::${contentKey}`;
const markKey = (contentKey: string) => `guide-complete-mark::${contentKey}`;

/** Sweep all harness keys for a content key (matches the real
 *  `clearAllForContent` contract — sweeps steps + collapse + ack + done). */
function sweepContent(contentKey: string) {
  for (const k of Array.from(memoryStore.keys())) {
    if (typeof k !== 'string') {
      continue;
    }
    if (
      k.startsWith(`section-steps::${contentKey}::`) ||
      k.startsWith(`section-collapse::${contentKey}::`) ||
      k.startsWith(`section-ack::${contentKey}::`) ||
      k.startsWith(`section-done::${contentKey}::`)
    ) {
      memoryStore.delete(k);
    }
  }
}

/** Factory for `jest.mock('../../lib/user-storage', ...)`. */
export function createUserStorageMock() {
  return {
    interactiveStepStorage: {
      getSkipped: jest.fn(() => new Set<string>()),
      getCompleted: jest.fn(async (contentKey: string, sectionId: string) => {
        const v = memoryStore.get(stepsKey(contentKey, sectionId));
        return v ? new Set(v as Set<string>) : new Set<string>();
      }),
      setCompleted: jest.fn(async (contentKey: string, sectionId: string, ids: Set<string>) => {
        memoryStore.set(stepsKey(contentKey, sectionId), new Set(ids));
      }),
      clear: jest.fn(async (contentKey: string, sectionId: string) => {
        memoryStore.delete(stepsKey(contentKey, sectionId));
      }),
      countAllCompleted: jest.fn(() => 0),
      listAllCompleted: jest.fn((contentKey: string) => {
        const ids: string[] = [];
        const prefix = `section-steps::${contentKey}::`;
        memoryStore.forEach((value, key) => {
          if (typeof key === 'string' && key.startsWith(prefix)) {
            (value as Set<string>).forEach((id) => ids.push(id));
          }
        });
        return ids;
      }),
      hasProgress: jest.fn(async (contentKey: string) => {
        for (const k of memoryStore.keys()) {
          if (typeof k === 'string' && k.startsWith(`section-steps::${contentKey}::`)) {
            const v = memoryStore.get(k) as Set<string> | undefined;
            if (v && v.size > 0) {
              return true;
            }
          }
        }
        return false;
      }),
      clearAllForContent: jest.fn(async (contentKey: string) => {
        sweepContent(contentKey);
      }),
      clearAll: jest.fn(async () => {
        memoryStore.clear();
      }),
    },
    sectionCollapseStorage: {
      get: jest.fn(async (contentKey: string, sectionId: string) => {
        return (memoryStore.get(collapseKey(contentKey, sectionId)) as boolean) ?? false;
      }),
      set: jest.fn(async (contentKey: string, sectionId: string, value: boolean) => {
        memoryStore.set(collapseKey(contentKey, sectionId), value);
      }),
      clear: jest.fn(async (contentKey: string, sectionId: string) => {
        memoryStore.delete(collapseKey(contentKey, sectionId));
      }),
    },
    /** Pre-wired for the post-#842 storage namespace. The real export lands in
     *  Phase 2; including it in the harness from day one means test files don't
     *  need to change between phases. */
    sectionAcknowledgementStorage: {
      get: jest.fn(async (contentKey: string, sectionId: string) => {
        const v = memoryStore.get(ackKey(contentKey, sectionId));
        return v === undefined ? null : (v as boolean);
      }),
      set: jest.fn(async (contentKey: string, sectionId: string, value: boolean) => {
        memoryStore.set(ackKey(contentKey, sectionId), value);
      }),
      clear: jest.fn(async (contentKey: string, sectionId: string) => {
        memoryStore.delete(ackKey(contentKey, sectionId));
      }),
      countAllAcknowledged: jest.fn((contentKey: string) => {
        let count = 0;
        const prefix = ackKey(contentKey, '');
        memoryStore.forEach((value, key) => {
          if (key.startsWith(prefix) && value === true) {
            count++;
          }
        });
        return count;
      }),
      listAllAcknowledged: jest.fn((contentKey: string) => {
        const sectionIds: string[] = [];
        const prefix = ackKey(contentKey, '');
        memoryStore.forEach((value, key) => {
          if (key.startsWith(prefix) && value === true) {
            sectionIds.push(key.slice(prefix.length));
          }
        });
        return sectionIds;
      }),
    },
    /** Mount-free `section-completed:` requirement storage (Phase 2 follow-up
     *  for issue #13). Mirrors the two-state shape of
     *  `sectionAcknowledgementStorage`: `true` or absent (`null`). */
    sectionDoneStorage: {
      get: jest.fn(async (contentKey: string, sectionId: string) => {
        const v = memoryStore.get(doneKey(contentKey, sectionId));
        return v === undefined ? null : (v as true);
      }),
      set: jest.fn(async (contentKey: string, sectionId: string, value: true) => {
        memoryStore.set(doneKey(contentKey, sectionId), value);
      }),
      clear: jest.fn(async (contentKey: string, sectionId: string) => {
        memoryStore.delete(doneKey(contentKey, sectionId));
      }),
    },
    interactiveCompletionStorage: {
      set: jest.fn(async (contentKey: string, value: number) => {
        memoryStore.set(completionKey(contentKey), value);
      }),
      clear: jest.fn(async (contentKey: string) => {
        memoryStore.delete(completionKey(contentKey));
      }),
      peekAll: jest.fn(() => {
        const prefix = completionKey('');
        const record: Record<string, number> = {};
        memoryStore.forEach((value, key) => {
          if (key.startsWith(prefix) && typeof value === 'number') {
            record[key.slice(prefix.length)] = value;
          }
        });
        return record;
      }),
    },
    /** The `mark-guide-complete` namespace the completion store consults
     *  synchronously when it derives a guide's percentage. */
    guideCompletionMarkStorage: {
      isMarked: jest.fn((contentKey: string) => memoryStore.get(markKey(contentKey)) === true),
      get: jest.fn(async (contentKey: string) => (memoryStore.get(markKey(contentKey)) === true ? true : null)),
      set: jest.fn(async (contentKey: string, value: true) => {
        memoryStore.set(markKey(contentKey), value);
      }),
      clear: jest.fn(async (contentKey: string) => {
        memoryStore.delete(markKey(contentKey));
      }),
    },
  };
}

/** Step-stub component. Surfaces `onStepComplete` / `onStepReset` as plain
 *  buttons so tests can drive the section's reducer directly, bypassing the
 *  real step component's action-execution pipeline. */
interface StepStubProps {
  stepId?: string;
  onStepComplete?: (stepId: string) => void;
  onStepReset?: (stepId: string) => void;
  targetAction?: string;
  refTarget?: string;
  children?: React.ReactNode;
}

const StepStub: React.FC<StepStubProps> = ({ stepId, onStepComplete, onStepReset, children }) =>
  React.createElement(
    'div',
    { 'data-testid': `step-stub-${stepId ?? 'anon'}` },
    React.createElement('span', null, children),
    React.createElement(
      'button',
      {
        'data-testid': `harness-complete-${stepId ?? 'anon'}`,
        onClick: () => stepId && onStepComplete?.(stepId),
      },
      'Harness: complete step'
    ),
    React.createElement(
      'button',
      {
        'data-testid': `harness-redo-${stepId ?? 'anon'}`,
        onClick: () => stepId && onStepReset?.(stepId),
      },
      'Harness: redo step'
    )
  );

/** Factory for `jest.mock('.../interactive-step', ...)`. */
export function createInteractiveStepMock() {
  return {
    InteractiveStep: StepStub,
    resetStepCounter: jest.fn(),
  };
}

/** Factory for the sibling step-component modules. The section's
 *  `stepComponents` `useMemo` does identity checks against each of these
 *  component types; mocking them as inert stand-ins keeps the section's
 *  classifier honest. */
export function createInteractiveMultiStepMock() {
  return { InteractiveMultiStep: () => null, resetMultiStepCounter: jest.fn() };
}
export function createInteractiveGuidedMock() {
  return { InteractiveGuided: () => null, resetGuidedCounter: jest.fn() };
}
export function createInteractiveQuizMock() {
  return { InteractiveQuiz: () => null, resetQuizCounter: jest.fn() };
}
export function createTerminalStepMock() {
  return { TerminalStep: () => null, resetTerminalStepCounter: jest.fn() };
}
export function createTerminalConnectStepMock() {
  return { TerminalConnectStep: () => null, resetTerminalConnectStepCounter: jest.fn() };
}
export function createCodeBlockStepMock() {
  return { CodeBlockStep: () => null, resetCodeBlockStepCounter: jest.fn() };
}
export function createDatasourceCheckStepMock() {
  return { DatasourceCheckStep: () => null, resetDatasourceCheckStepCounter: jest.fn() };
}
export function createInteractiveConditionalMock() {
  return { InteractiveConditional: () => null };
}

/** Factory for `jest.mock('../../interactive-engine', ...)`. */
export function createInteractiveEngineMock() {
  // checkRequirementsFromData must be a stable reference — if it changes identity
  // on every render (because useInteractiveElements returns a new jest.fn() each
  // call), the section's useCallback dependency changes and the requirements-check
  // effect re-fires indefinitely, causing OOM in tests with requirements set.
  _stableCheckRequirementsFromData = jest.fn(async () => _checkRequirementsResult);
  const stableCheckRequirementsFromData = _stableCheckRequirementsFromData;
  return {
    useInteractiveElements: () => ({
      executeInteractiveAction: jest.fn(async (request: unknown) => {
        executeInteractiveActionCalls.push(request);
        return _executeInteractiveActionOutcome;
      }),
      startSectionBlocking: jest.fn(),
      stopSectionBlocking: jest.fn(),
      verifyStepResult: jest.fn(async () => true),
      checkRequirementsFromData: stableCheckRequirementsFromData,
    }),
    NavigationManager: jest.fn().mockImplementation(() => ({
      clearAllHighlights: jest.fn(),
      fixNavigationRequirements: jest.fn().mockResolvedValue(undefined),
      fixLocationRequirement: jest.fn().mockResolvedValue(true),
      expandParentNavigationSection: jest.fn().mockResolvedValue(undefined),
    })),
    ...require('../interactive-engine/outcome-classifier'),
  };
}

/** Factory for `jest.mock('../../requirements-manager', ...)`. */
export function createRequirementsManagerMock() {
  return {
    useGuideRequirements: require('../requirements-manager/guide-requirements-context').useGuideRequirements,
    createRecoveryAdapter: require('../requirements-manager/section-recovery-adapter').createRecoveryAdapter,
    getPostVerifyExplanation: (token: string) => `Needs ${token}`,
    useStepChecker: () => ({
      isEnabled: true,
      isCompleted: false,
      explanation: null,
      completionReason: _stepCheckerCompletionReason,
      objectivesOrigin: _stepCheckerObjectivesOrigin,
      canSkip: false,
      markSkipped: jest.fn(),
      resetStep: jest.fn(),
    }),
    SequentialRequirementsManager: {
      getInstance: () => ({
        triggerReactiveCheck: jest.fn(),
        watchNextStep: jest.fn(),
        startDOMMonitoring: jest.fn(),
        stopDOMMonitoring: jest.fn(),
        updateStep: jest.fn(),
      }),
    },
    validateInteractiveRequirements: jest.fn(),
    // Use the real dispatchFix so handlers delegate to the mocked NavigationManager.
    // Lazy require — NOT a top-level import. A static import would pull in
    // fix-registry → expand-options-group → constants/interactive-config at
    // harness initialization time, which fires the jest.mock factory for
    // interactive-config before the harness finishes loading → TDZ crash.
    dispatchFix: require('../requirements-manager/fix-registry').dispatchFix,
    getRequirementExplanation: jest.fn((requirement?: string) => {
      if (requirement?.startsWith('on-page:')) {
        return 'Navigate to the correct page first.';
      }
      return 'Requirements not yet met.';
    }),
  };
}

/** Factory for `jest.mock('../../docs-retrieval', ...)`. */
export function createDocsRetrievalMock() {
  return {
    useGuideResponsesOptional: () => null,
    ImageRenderer: () => null,
    VideoRenderer: () => null,
    YouTubeVideoRenderer: () => null,
  };
}

/** Factory for `jest.mock('../../global-state/alignment-pending-context', ...)`. */
export function createAlignmentContextMock() {
  return {
    useIsAlignmentPaused: () => false,
    useAlignmentStartingLocation: () => null,
  };
}

/** Factory for `jest.mock('../../lib/analytics', ...)`. */
export function createAnalyticsMock() {
  return {
    reportAppInteraction: jest.fn(),
    reportStepSkipped: jest.fn(),
    createInteractionName: jest.fn((type: string) => `pathfinder_${type}`),
    UserInteraction: {
      DoSectionButtonClick: 'do_section_button_click',
      ShowMeButtonClick: 'show_me_button_click',
      DoItButtonClick: 'do_it_button_click',
      StepAutoCompleted: 'step_auto_completed',
      SectionRecoveryPaused: 'section_recovery_paused',
      SectionRecoveryRestore: 'section_recovery_restore',
      SectionRecoveryResolved: 'section_recovery_resolved',
    },
    AnalyticsContentType: {
      Docs: 'docs',
      LearningJourney: 'learning_journey',
      InteractiveGuide: 'interactive_guide',
      Editor: 'editor',
      Devtools: 'devtools',
      PackageNavLink: 'package_nav_link',
    },
    getSourceDocument: jest.fn(() => ({})),
    // Positions need a published guide index; these suites assert the properties they pass.
    getStepBlockPositionProperties: jest.fn(() => ({})),
    calculateStepCompletion: jest.fn(() => undefined),
  };
}

/**
 * Factory for `jest.mock('@grafana/data', ...)`.
 *
 * Spreads the real `@grafana/data` module so `@grafana/runtime` v13's eager
 * top-level imports keep working (`getThemeById`, `BusEventBase`,
 * `BusEventWithPayload`, ...) and only overrides `usePluginContext` so the
 * section's plugin-meta lookups return a stable empty fixture in tests.
 */
export function createGrafanaDataMock() {
  return {
    ...jest.requireActual('@grafana/data'),
    usePluginContext: () => ({ meta: { jsonData: {} } }),
  };
}

/**
 * Factory for `jest.mock('@grafana/ui', ...)`.
 *
 * Mirrors the section's actual surface (`Button`) and the eager hooks
 * `@grafana/runtime` v13's `LocationService` reaches for at module load
 * (`createLogger`, `attachDebugger`). Without these, runtime blows up the
 * moment any module under test transitively imports it.
 */
export function createGrafanaUiMock() {
  return {
    Button: ({ children, onClick, disabled, ...rest }: any) =>
      React.createElement('button', { onClick, disabled, ...rest }, children),
    Icon: () => null,
    createLogger: () => ({ logger: jest.fn() }),
    attachDebugger: jest.fn(),
  };
}

/** Factory for `jest.mock('../../constants', ...)`. */
export function createConstantsMock() {
  // Partial, not total: `src/constants` is a barrel, and replacing it wholesale
  // breaks any module the tree happens to reach that reads a different export
  // from it — telemetry's tracked-hostname sets, for one. Only the config read
  // needs stubbing.
  return {
    ...jest.requireActual('../constants'),
    getConfigWithDefaults: jest.fn(() => ({})),
  };
}

/** Factory for `jest.mock('../../constants/interactive-config', ...)`. */
export function createInteractiveConfigMock() {
  return {
    getInteractiveConfig: jest.fn(() => ({
      delays: { section: { baseInterval: 0, showPhaseIterations: 0, betweenStepsIterations: 0 } },
    })),
    INTERACTIVE_CONFIG: {
      delays: { section: { baseInterval: 0, showPhaseIterations: 0, betweenStepsIterations: 0 } },
    },
  };
}

/** Reset the in-memory store between tests. Call from `beforeEach`. */
export function resetSectionHarness() {
  memoryStore.clear();
  _checkRequirementsResult = { pass: true, error: [] };
  _executeInteractiveActionOutcome = 'ok';
  _stepCheckerCompletionReason = 'none';
  _stepCheckerObjectivesOrigin = 'change';
  executeInteractiveActionCalls.length = 0;
  _stableCheckRequirementsFromData?.mockClear();
  // The completion store keeps its own module-scope cache + hydration
  // tracking. Clear both so tests don't bleed state across runs.
  const store = require('../global-state/completion-store');
  store.resetCompletionStoreForTests();
  const contentKey = require('../global-state/content-key');
  contentKey.resetContentKeyForTests();
}

/**
 * Suppress noisy section-internal `console.warn` lines (the [Section] scroll
 * listener firehose, plus any `[SECTION-DEBUG]` instrumentation). Keep real
 * warnings visible.
 */
export function silenceSectionWarnings(): jest.SpyInstance {
  const real = console.warn.bind(console);
  return jest.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const first = args[0];
    if (typeof first === 'string' && (first.startsWith('[Section]') || first.startsWith('[SECTION-DEBUG]'))) {
      return;
    }
    real(...args);
  });
}
