import { SectionBranchContext } from './section-branch-context';
import { useCompletionCoordinator } from '../../global-state/observation/context';
import { resolveWithRetry } from '../../lib/dom/selector-retry';
import { usePathfinderPluginConfig } from '../../hooks';
import React, {
  useState,
  useId,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useContext,
  useSyncExternalStore,
} from 'react';
import { Button, Icon } from '@grafana/ui';

import { useInteractiveElements, outcomeFromLoopExit, type LoopExitReason } from '../../interactive-engine';
import { useStepChecker, stripTabLocalRequirements } from '../../requirements-manager';
import { useIsAlignmentPaused, useAlignmentStartingLocation } from '../../global-state/alignment-pending-context';
import { useInteractiveMode } from '../../global-state/interactive-mode-context';
import { evaluateChoiceConditions } from '../../lib/choice-response';
import { useGuideResponsesOptional } from '../../docs-retrieval';
import { setGuideSectionVisibility, forgetGuideSectionVisibility } from '../../global-state/active-guide-index';
import { logger } from '../../lib/logging';
import { setFaroUserActionAttributes, USER_ACTION_TIMEOUT_LONG_MS, withFaroUserAction } from '../../lib/faro';
import { CompletionWaitingStatus } from './completion-waiting-status';
import { InteractiveStep, resetStepCounter } from './interactive-step';
import { InteractiveMultiStep, resetMultiStepCounter } from './interactive-multi-step';
import { InteractiveGuided, resetGuidedCounter } from './interactive-guided';
import { InteractiveQuiz, resetQuizCounter } from './interactive-quiz';
import { TerminalStep, resetTerminalStepCounter } from './terminal-step';
import { TerminalConnectStep, resetTerminalConnectStepCounter } from './terminal-connect-step';
import { CodeBlockStep, resetCodeBlockStepCounter } from './code-block-step';
import { ChallengeBlock, resetChallengeCounter } from './challenge-block';
import { DatasourceCheckStep, resetDatasourceCheckStepCounter } from './datasource-check-step';
import {
  CHALLENGE_BLOCK_SCHEMA,
  CODE_BLOCK_STEP_SCHEMA,
  DATASOURCE_CHECK_STEP_SCHEMA,
  type EnhanceContext,
  INTERACTIVE_GUIDED_SCHEMA,
  INTERACTIVE_MULTISTEP_SCHEMA,
  INTERACTIVE_QUIZ_SCHEMA,
  INTERACTIVE_STEP_SCHEMA,
  type StepTypeSchema,
  TERMINAL_CONNECT_STEP_SCHEMA,
  TERMINAL_STEP_SCHEMA,
} from './step-type-registry';
import { shouldNumberSectionChild, wrapSectionChildrenForNumbering } from './section-numbering';
// Re-exports preserved for back-compat with `section-numbering.test.tsx`,
// which imports both helpers from this module. New code should import
// directly from `./section-numbering`.
export { shouldNumberSectionChild, wrapSectionChildrenForNumbering } from './section-numbering';

// ⚠ TRACKED STEP TYPE REGISTRY — orchestration site. Zips each React
// component identity to its schema from `step-type-registry.ts` (site 1
// of 2). The other site that must be edited when adding a step type is
// `section-child-classifier.ts` `INTERACTIVE_STEP_COMPONENT_TYPES`.
// See .cursor/rules/tracked-step-types.mdc for the full checklist.
export const STEP_TYPE_LOOKUP: ReadonlyMap<React.ComponentType<any>, StepTypeSchema> = new Map<
  React.ComponentType<any>,
  StepTypeSchema
>([
  [InteractiveStep, INTERACTIVE_STEP_SCHEMA],
  [InteractiveMultiStep, INTERACTIVE_MULTISTEP_SCHEMA],
  [InteractiveGuided, INTERACTIVE_GUIDED_SCHEMA],
  [InteractiveQuiz, INTERACTIVE_QUIZ_SCHEMA],
  [TerminalStep, TERMINAL_STEP_SCHEMA],
  [TerminalConnectStep, TERMINAL_CONNECT_STEP_SCHEMA],
  [CodeBlockStep, CODE_BLOCK_STEP_SCHEMA],
  [ChallengeBlock, CHALLENGE_BLOCK_SCHEMA],
  [DatasourceCheckStep, DATASOURCE_CHECK_STEP_SCHEMA],
]);

/** True when a progress-cleared event covers the whole guide at `ownKey` (not one section). */
function isGuideWideClear(event: Event, ownKey: string): boolean {
  const { contentKey, sectionId } = (event as CustomEvent<{ contentKey?: string; sectionId?: string }>).detail ?? {};
  return sectionId === undefined && (!contentKey || contentKey === '*' || contentKey.replace(/\/+$/, '') === ownKey);
}

/** Resolve the schema for a child element, or `undefined` if the child
 *  is not a tracked step type (markdown / media / wrapper). */
function isInlineConditional(child: React.ReactNode): boolean {
  return (
    React.isValidElement<{ display?: string }>(child) &&
    child.props.display !== 'section' &&
    typeof child.type !== 'string' &&
    (child.type as { displayName?: string }).displayName === 'InteractiveConditional'
  );
}

function lookupStepSchema(child: React.ReactNode): StepTypeSchema | undefined {
  if (!React.isValidElement(child)) {
    return undefined;
  }
  return STEP_TYPE_LOOKUP.get(child.type as React.ComponentType<any>);
}
import {
  reportAppInteraction,
  reportStepSkipped,
  UserInteraction,
  getSourceDocument,
  calculateStepCompletion,
  AnalyticsContentType,
  createInteractionName,
  getStepBlockPositionProperties,
  STEP_PERCENTAGE_RULE_VERSION,
} from '../../lib/analytics';
import { StorageEvents } from '../../lib/event-names';
import { sectionDoneStorage } from '../../lib/user-storage';
import { INTERACTIVE_CONFIG } from '../../constants/interactive-config';
import type { InteractiveSectionProps, RecoveryHint, StepInfo } from '../../types/component-props.types';
import type { InteractiveElementData } from '../../types/interactive.types';
import { isInteractiveActionType } from '../../lib/interactive-action';
import { testIds } from '../../constants/testIds';
import { useGuideContentKeyResolver } from '../../global-state/guide-content-key-context';
import { GuideContentKeyContext } from './guide-content-key-context';
import { GuideAnalyticsIdentityContext } from './guide-analytics-identity-context';
import { reportSectionRecoveryEvent } from './hooks/section-recovery-analytics';
import {
  analyzeAcknowledgement,
  getResumeInfo as computeResumeInfo,
  computeStepEligibility,
  type AcknowledgementAnalysis,
} from './step-section-utils';
import { classifySectionChild, mapSectionChild, unwrapSectionChild } from './section-child-classifier';
import { useDocumentStepProgress } from './hooks/use-document-step-progress';
import { useSectionAutoCollapse } from './hooks/use-section-auto-collapse';
import { useSectionPersistence } from './hooks/use-section-persistence';
import { useStoredSectionCompletion } from './hooks/use-stored-section-completion';
import { useSectionRequirements } from './hooks/use-section-requirements';
import { useSectionRecovery, type SectionRecoveryEvent } from './hooks/use-section-recovery';
import { deriveSectionRecoveryPlan, type SectionRecoveryPlan } from '../../recovery/section-recovery-plan';
import { isSectionRecoveryEnabled } from '../../utils/section-recovery-enablement';
import { useSectionScroll } from './hooks/use-section-scroll';
import { useScopedCompletionStore } from '../../global-state/use-scoped-completion-store';
import {
  refreshAndNotifyGuideProgress,
  refreshGuidePercentageOnLoad,
  sectionHasChangeCompletion,
  useSectionCompletion,
} from '../../global-state/completion-store';
import { dispatchProgress, type ProgressOrigin } from '../../global-state/progress-events';
import { computeCursor, deriveSectionState, initialSectionState, sectionReducer } from './section-state';
import { DEFAULT_INTERACTIVE_SECTION_TITLE, PASSIVE_SECTION_TITLE } from './section-titles';
import {
  arePreviousSectionsDone,
  clearSectionDone,
  getDocumentStepPosition,
  nextSectionCounter,
  registerSectionSteps,
  resetRegistry,
  setSectionDone,
  subscribeSectionDone,
} from '../../global-state/section-registry';
// Re-exports preserved for back-compat with `content-renderer.tsx`. New code
// should import directly from `./section-registry`.
export {
  registerSectionSteps,
  getTotalDocumentSteps,
  getDocumentStepPosition,
} from '../../global-state/section-registry';

// Reset every counter (registry + offsets + per-step-type anonymous-ID
// counters). Called when new content loads. The registry's own state
// lives in `./section-registry`; this function adds the step-module
// resets that depend on imports a pure registry module shouldn't carry.
export function resetInteractiveCounters() {
  resetRegistry();
  // Reset anonymous step ID counters across all step types
  resetStepCounter();
  resetMultiStepCounter();
  resetGuidedCounter();
  resetQuizCounter();
  resetTerminalStepCounter();
  resetTerminalConnectStepCounter();
  resetCodeBlockStepCounter();
  resetChallengeCounter();
  resetDatasourceCheckStepCounter();
}

export function InteractiveSection({
  title,
  description,
  children,
  requirements,
  objectives,
  hints,
  onComplete,
  disabled = false,
  className,
  id, // HTML id attribute from parsed content
  sectionId: derivedSectionId, // `sectionRuntimeId`, stamped on by the JSON parser
  autoCollapse,
  whenRequirementsUnmet = 'disable',
}: InteractiveSectionProps) {
  const sectionId = useMemo(() => {
    // The parser's derivation wins: it is the same function the block index
    // keys container positions under, so an acknowledgement stored under it
    // resolves to a position. The two fallbacks are for HTML-parsed content,
    // which carries no block path — the counter is a last resort and cannot
    // carry evidence, being unstable across renders.
    if (derivedSectionId) {
      return derivedSectionId;
    }
    if (id) {
      return `section-${id}`;
    }
    return `section-${nextSectionCounter()}`;
  }, [derivedSectionId, id]);

  // Sequential state management.
  //
  // Post-C2 the reducer owns one bit: `acknowledged`. Step completion
  // lives in the canonical `completion-store` (read via
  // `useSectionCompletion`); the cursor is a pure derivation of the
  // step roster + the completed set.
  const [sectionState, dispatch] = useReducer(sectionReducer, initialSectionState);
  const mode = useInteractiveMode();
  // In controller mode, drop requirements that probe this tab (nav menu, current
  // page, ...) — the live tab enforces them; session requirements still gate.
  // Deliberately strip-only, NOT round-tripped (NEW-1068-1): this is the coarse
  // section-level "can this section run" gate, and each step still round-trips
  // its own tab-local requirements to the live tab when it executes
  // (see `attemptCheck` in step-checker.hook.ts). Round-tripping the whole
  // section here would add per-section latency for a gate the per-step checks
  // already enforce precisely.
  const controllerRequirements = useMemo(
    () => (mode === 'controller' ? stripTabLocalRequirements(requirements) : requirements),
    [mode, requirements]
  );
  const [currentlyExecutingStep, setCurrentlyExecutingStep] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [executingSteps, setExecutingSteps] = useState<ReadonlySet<string>>(() => new Set());
  const setStepExecuting = useCallback((stepId: string, executing: boolean) => {
    setExecutingSteps((current) => {
      if (current.has(stepId) === executing) {
        return current;
      }
      const next = new Set(current);
      if (executing) {
        next.add(stepId);
      } else {
        next.delete(stepId);
      }
      return next;
    });
  }, []);
  const [executingStepNumber, setExecutingStepNumber] = useState(0); // Track which step is being executed (1-indexed for display)
  const [resetTrigger, setResetTrigger] = useState(0); // Trigger to reset child steps

  // Scroll-tracking state + auto-scroll behaviour are owned by
  // `useSectionScroll`. Returns three callbacks the runner uses to
  // gate its programmatic scroll window. (Pattern F.)
  const { scrollToStep, beginProgrammaticScroll, endProgrammaticScroll } = useSectionScroll({ isRunning });

  // --- Persistence helpers (restore across refresh) ---
  // Content key resolved via shared utility to ensure persist/restore consistency

  const resolveOwnerContentKey = useContext(GuideContentKeyContext);
  const getContentKey = useGuideContentKeyResolver();

  // Detect if we're in preview mode (block editor preview)
  // Preview mode uses a special URL pattern: block-editor://preview/{guide-id}
  const isPreviewMode = useMemo(() => {
    const contentKey = resolveOwnerContentKey?.() ?? getContentKey();
    return contentKey.indexOf('devtools') > -1 || contentKey.startsWith('block-editor://preview/');
  }, [getContentKey, resolveOwnerContentKey]);

  // Use ref for cancellation to avoid closure issues
  const isCancelledRef = useRef(false);
  const executionControllerRef = useRef<AbortController | null>(null);

  // Store refs to multistep components for section-level execution
  const multiStepRefs = useRef<Map<string, { executeStep: (signal?: AbortSignal) => Promise<boolean> }>>(new Map());

  // Store refs to regular step components for skip functionality
  const stepRefs = useRef<Map<string, { executeStep: () => Promise<boolean>; markSkipped?: () => void }>>(new Map());

  // Get the interactive functions from the hook
  const {
    executeInteractiveAction,
    startSectionBlocking,
    stopSectionBlocking,
    verifyStepResult,
    checkRequirementsFromData,
  } = useInteractiveElements();

  // Section-level requirements polling (initial check, 4 event listeners,
  // 5-second setInterval) is owned by `useSectionRequirements`. Pattern F
  // timing contract — the 5s cadence is load-bearing for "auto-pickup of
  // out-of-band state changes that don't fire one of the 4 events".
  const { status: sectionRequirementsStatus, fix: fixSectionRequirements } = useSectionRequirements({
    requirements: controllerRequirements,
    sectionId,
    title,
    hints,
    checkRequirementsFromData,
  });

  const focusReturnRoot = useRef<Element | null>(null);
  const hadContentFocus = useRef(false);
  const guideResponses = useGuideResponsesOptional();
  const choiceVisibility = evaluateChoiceConditions(requirements, guideResponses?.responses ?? {});
  const visibilityPassed = choiceVisibility ?? sectionRequirementsStatus.passed;
  const requirementsHideContent = whenRequirementsUnmet !== 'disable' && !visibilityPassed;
  const progressVisibility =
    guideResponses?.isLoading || (choiceVisibility === undefined && sectionRequirementsStatus.checking)
      ? undefined
      : visibilityPassed;
  useEffect(() => {
    if (whenRequirementsUnmet === 'disable') {
      return;
    }
    const contentKey = resolveOwnerContentKey?.() ?? getContentKey();
    if (setGuideSectionVisibility(contentKey, sectionId, progressVisibility)) {
      refreshAndNotifyGuideProgress(contentKey);
    }
  }, [resolveOwnerContentKey, sectionId, whenRequirementsUnmet, progressVisibility, getContentKey]);
  useEffect(() => {
    const contentKey = resolveOwnerContentKey?.() ?? getContentKey();
    return () => forgetGuideSectionVisibility(contentKey, sectionId);
  }, [getContentKey, resolveOwnerContentKey, sectionId]);

  // Create cancellation handler
  const handleSectionCancel = useCallback(() => {
    isCancelledRef.current = true;
    executionControllerRef.current?.abort();
    // The running loop will detect this and break
  }, []);
  useEffect(
    () => () => {
      if (executionControllerRef.current) {
        handleSectionCancel();
      }
    },
    [handleSectionCancel, sectionId]
  );

  // Use executeInteractiveAction directly (no wrapper needed)
  // Section-level blocking is managed separately at the section level

  const [branches, setBranches] = useState<ReadonlyMap<string, readonly React.ReactNode[]>>(new Map());
  const registerBranch = useCallback((id: string, nodes: readonly React.ReactNode[] | undefined) => {
    setBranches((previous) => {
      if (previous.get(id) === nodes) {
        return previous;
      }
      const next = new Map(previous);
      if (nodes === undefined) {
        next.delete(id);
      } else {
        next.set(id, nodes);
      }
      return next;
    });
  }, []);
  const activeChildren = useMemo(() => {
    let pending = false;
    let conditional = false;
    const flatten = (nodes: React.ReactNode): React.ReactNode[] => {
      const result: React.ReactNode[] = [];
      React.Children.forEach(nodes, (wrapped) => {
        const child = unwrapSectionChild(wrapped);
        if (isInlineConditional(child) && React.isValidElement<{ id?: string; keyPrefix: string }>(child)) {
          conditional = true;
          result.push(wrapped);
          const selected = branches.get(child.props.id ?? child.props.keyPrefix);
          if (selected === undefined) {
            pending = true;
          } else {
            result.push(...flatten(selected));
          }
        } else {
          result.push(wrapped);
        }
      });
      return result;
    };
    const nodes = flatten(children);
    return { nodes, pending, conditional };
  }, [children, branches]);

  const stepComponents = useMemo((): StepInfo[] => {
    const steps: StepInfo[] = [];
    let stepIndex = 0;

    let opaqueBefore = false;
    let displayNumber = 0;
    let numberingKnown = true;
    React.Children.forEach(activeChildren.nodes, (wrappedChild) => {
      const child = unwrapSectionChild(wrappedChild);
      const schema = lookupStepSchema(child);
      if (shouldNumberSectionChild(wrappedChild)) {
        displayNumber++;
      }
      if (!schema) {
        // An inline conditional that resolves empty gives up its number.
        numberingKnown &&= !isInlineConditional(child);
        opaqueBefore ||= isInlineConditional(child);
        return;
      }
      const childProps = (child as React.ReactElement<any>).props;
      const stepId: string =
        typeof childProps?.stepId === 'string' && childProps.stepId.length > 0
          ? childProps.stepId
          : `${sectionId}-${schema.idPrefix}-${stepIndex + 1}`;
      const extension = schema.toStepInfoExtension(childProps);
      steps.push({
        stepId,
        element: child as React.ReactElement<any>,
        index: stepIndex,
        ...extension,
        stepKind: schema.kind,
        ...(opaqueBefore ? { opaqueBefore } : {}),
        ...(numberingKnown ? { displayNumber } : {}),
      });
      opaqueBefore = false;
      stepIndex++;
    });

    return steps;
  }, [activeChildren.nodes, sectionId]);

  const activeRosterKey = JSON.stringify([activeChildren.pending, stepComponents.map((step) => step.stepId)]);
  useEffect(
    () => () => {
      if (executionControllerRef.current) {
        handleSectionCancel();
      }
    },
    [activeRosterKey, handleSectionCancel]
  );

  // Acknowledgement-gate analysis (issue #842). Classifies each direct
  // child by document-order kind and decides whether the section needs
  // an explicit "Mark section as complete" click before completing.
  //
  // - Trailing passive content after the last interactive step → gate
  //   fires (`needsAcknowledgement: true`).
  // - 100% passive section → gate fires + `isAllPassive: true`; the
  //   only available action is Mark.
  // - Mid-section passive sandwiched between interactives → no gate.
  // - All interactive (or empty) → no gate.
  //
  // Recomputes only on child-tree changes. The classification of each
  // child is stable across renders if the React element identity is.
  const gateAnalysis: AcknowledgementAnalysis = useMemo(() => {
    const kinds = React.Children.toArray(activeChildren.nodes)
      .filter((child) => !isInlineConditional(unwrapSectionChild(child)))
      .map(classifySectionChild);
    return analyzeAcknowledgement(kinds);
  }, [activeChildren.nodes]);

  // Ack + collapse storage IO + the mount-only RESTORE effect are owned
  // by `useSectionPersistence`. Step-completion storage is owned by the
  // completion store directly; this section no longer writes through a
  // local persist callback.
  const { clearStepAcknowledgement, setAcknowledgement, clearAckAndCollapseStorage } = useSectionPersistence({
    sectionId,
    isPreviewMode,
    stepComponents,
    gateAnalysis,
    dispatch,
  });

  // Authoritative completion set for this section — live snapshot from
  // the canonical store. `currentStepIndex` is the cursor derivation
  // (first non-completed step in `stepComponents` order).
  const {
    evictSectionCache,
    markStepCompleted,
    markStepsCompleted,
    reconcileSection,
    resetSection: resetSectionStore,
    getSectionSkippedSteps,
    resetSteps,
  } = useScopedCompletionStore();
  const completedSteps = useSectionCompletion(sectionId);

  // Roster reconciliation (MF-2): drop any stored step IDs that no
  // longer appear in the section's current roster. Self-heals storage
  // after author edits (rename / delete / re-order under stable IDs)
  // so the completion percentage can't run > 100%. Runs
  // once per roster change; idempotent when storage is already aligned.
  // Skipped in preview mode where storage writes are sandboxed.
  useEffect(() => {
    if (isPreviewMode || activeChildren.conditional) {
      return;
    }
    const roster = stepComponents.map((s) => s.stepId);
    if (roster.length === 0) {
      return;
    }
    reconcileSection(sectionId, roster);
  }, [isPreviewMode, sectionId, stepComponents, activeChildren.conditional, reconcileSection]);

  // Preview-mode sandbox (#842 Bug 3): the store's in-memory cache is
  // module-scope and would otherwise survive an unmount/remount cycle
  // under the same preview content key, leaking the prior session's
  // completion into the next render. Evict the cache on unmount so
  // each preview mount starts fresh — storage is already preview-gated
  // by `persistSection`.
  useEffect(() => {
    if (!isPreviewMode) {
      return;
    }
    return () => {
      evictSectionCache(sectionId);
    };
  }, [evictSectionCache, isPreviewMode, sectionId]);
  const currentStepIndex = useMemo(
    () =>
      computeCursor(
        stepComponents.map((s) => s.stepId),
        completedSteps
      ),
    [stepComponents, completedSteps]
  );

  // Objectives checking is handled by the step checker hook

  // Calculate base completion (steps completed) - needed for completion logic
  // Noop steps are always considered complete (they're informational only)
  const nonNoopSteps = stepComponents.filter((s) => s.targetAction !== 'noop');

  const sectionBodyId = useId();
  const sectionTitleId = useId();

  // Swap "Interactive section" → "Steps" when the title is the default
  // fallback and no child step is interactive. Author-set titles pass through.
  const displayTitle =
    title === DEFAULT_INTERACTIVE_SECTION_TITLE && nonNoopSteps.length === 0 ? PASSIVE_SECTION_TITLE : title;
  const allInteractiveStepsCompleted =
    stepComponents.length > 0 && (nonNoopSteps.length === 0 || nonNoopSteps.every((s) => completedSteps.has(s.stepId)));

  const completionCoordinator = useCompletionCoordinator();
  useSyncExternalStore(
    completionCoordinator?.subscribe ?? (() => () => {}),
    completionCoordinator?.snapshot ?? (() => 0)
  );
  const hasSectionObjectives = Array.isArray(objectives) ? objectives.length > 0 : !!objectives;
  const [observedObjectives, setObservedObjectives] = useState<ProgressOrigin | false>(false);
  const [restoredObjectives, setRestoredObjectives] = useState<boolean | undefined>(
    isPreviewMode || !hasSectionObjectives ? false : undefined
  );
  useEffect(() => {
    if (!hasSectionObjectives || isPreviewMode || resetTrigger > 0) {
      return;
    }
    let active = true;
    void sectionDoneStorage.get(getContentKey(), sectionId).then((done) => {
      if (active) {
        setRestoredObjectives(done === true);
      }
    });
    return () => {
      active = false;
    };
  }, [sectionId, hasSectionObjectives, isPreviewMode, resetTrigger, getContentKey]);
  useEffect(() => {
    const handleCleared = (event: Event) => {
      if (isGuideWideClear(event, (resolveOwnerContentKey?.() ?? getContentKey()).replace(/\/+$/, ''))) {
        setObservedObjectives(false);
        setRestoredObjectives(false);
      }
    };
    window.addEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
    return () => window.removeEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
  }, [getContentKey, resolveOwnerContentKey]);
  const objectiveId = JSON.stringify([getContentKey(), sectionId, 'section-objectives']);
  const objectiveRegistration = {
    id: objectiveId,
    stepId: sectionId,
    sectionId,
    actions: [],
    objectives,
    eligible: true,
    executing: isRunning,
    completed: observedObjectives !== false,
    commit: (_reason: unknown, origin: ProgressOrigin) => setObservedObjectives(origin),
  };
  const objectiveRegistrationRef = useRef(objectiveRegistration);
  useLayoutEffect(() => {
    objectiveRegistrationRef.current = objectiveRegistration;
  });
  useLayoutEffect(() => {
    if (!completionCoordinator || !hasSectionObjectives) {
      return;
    }
    return completionCoordinator.register(objectiveRegistrationRef.current);
  }, [completionCoordinator, objectiveId, hasSectionObjectives]);
  useLayoutEffect(() => {
    if (completionCoordinator && hasSectionObjectives) {
      completionCoordinator.update(objectiveId, objectiveRegistrationRef.current);
    }
  });
  const handledObjectiveReset = useRef(resetTrigger);
  useLayoutEffect(() => {
    if (resetTrigger !== handledObjectiveReset.current) {
      handledObjectiveReset.current = resetTrigger;
      completionCoordinator?.reset(objectiveId);
    }
  }, [completionCoordinator, objectiveId, resetTrigger]);

  // Add objectives checking for section - disable once interactive steps are done.
  // Note: objectives are *separate* from acknowledgement — when objectives fire
  // the section is done regardless of the gate (`doneVia: 'objectives'`).
  const objectivesChecker = useStepChecker({
    objectives: completionCoordinator ? undefined : objectives,
    stepId: sectionId,
    isEligibleForChecking: !allInteractiveStepsCompleted,
    // `null` ⇒ the section's own self-check is not a real step; suppress
    // the checker's store-write side effects. The section handles its
    // own completion via `markStepsCompleted` on the child step IDs when
    // objectives fire.
    sectionId: null,
  });

  const isCompletedByObjectives =
    observedObjectives !== false || restoredObjectives === true || objectivesChecker.completionReason === 'objectives';
  const objectivesOrigin: ProgressOrigin =
    observedObjectives !== false
      ? observedObjectives
      : restoredObjectives === true
        ? 'load'
        : objectivesChecker.objectivesOrigin;
  const gatesOnObjectives = completionCoordinator !== null && hasSectionObjectives;

  // Derive the high-level state kind from the reducer's ack bit + the
  // gate analysis + objectives + the live completion set.
  const derived = useMemo(() => {
    const result = deriveSectionState(
      sectionState,
      stepComponents,
      gateAnalysis,
      isCompletedByObjectives,
      completedSteps
    );
    if (activeChildren.pending || (gatesOnObjectives && !isCompletedByObjectives && result.isCompleted)) {
      return { ...result, kind: 'partial' as const, isCompleted: false, doneVia: null };
    }
    return result;
  }, [
    sectionState,
    stepComponents,
    gateAnalysis,
    isCompletedByObjectives,
    completedSteps,
    gatesOnObjectives,
    activeChildren.pending,
  ]);
  const sectionKind = derived.kind;
  const isCompleted = derived.isCompleted;
  const doneVia = derived.doneVia;
  // Unknown initial visibility must gate progress, but a recheck must preserve
  // the last settled participation until it has a new answer.
  const participation = useRef({ sectionId, included: true });
  useLayoutEffect(() => {
    if (participation.current.sectionId !== sectionId) {
      participation.current = { sectionId, included: true };
    }
    if (whenRequirementsUnmet === 'disable') {
      participation.current.included = true;
    } else if (progressVisibility !== undefined) {
      participation.current.included = progressVisibility;
    }
    if (participation.current.included) {
      setSectionDone(sectionId, isCompleted);
    } else {
      clearSectionDone(sectionId);
    }
  }, [sectionId, isCompleted, whenRequirementsUnmet, progressVisibility]);
  useLayoutEffect(() => () => clearSectionDone(sectionId), [sectionId]);
  const previousSectionsDone = useSyncExternalStore(subscribeSectionDone, () => arePreviousSectionsDone(sectionId));
  // `stepsCompleted` preserves the historical meaning ("all interactive
  // steps are done") so existing call sites that care about that
  // specific question keep working. Note that this no longer implies
  // the section is *complete* — a trailing-gate section can have
  // stepsCompleted=true while still sitting in `awaiting-ack`.
  const stepsCompleted = derived.allInteractiveStepsCompleted;

  // Implied-0th-step alignment: when paused, show an inline hint so the user
  // understands why steps appear inactive — useful when they've scrolled past
  // the top alignment banner.
  const isAlignmentPaused = useIsAlignmentPaused();
  const skippedSteps = useMemo(
    () => getSectionSkippedSteps(sectionId, completedSteps),
    [getSectionSkippedSteps, sectionId, completedSteps]
  );
  const reached = previousSectionsDone || isRunning || [...completedSteps].some((stepId) => !skippedSteps.has(stepId));
  const recoveryPlan = useMemo(
    () =>
      isSectionRecoveryEnabled() && !requirementsHideContent && !isCompleted && reached && !isAlignmentPaused
        ? deriveSectionRecoveryPlan(
            stepComponents.map((step) => ({
              stepId: step.stepId,
              kind: step.stepKind ?? 'opaque',
              targetAction: step.targetAction,
              refTarget: step.refTarget,
              targetState: step.targetState,
              requirements: step.requirements,
              lazyRender: step.lazyRender,
              opaqueBefore: step.opaqueBefore,
            })),
            currentStepIndex,
            skippedSteps
          )
        : undefined,
    [isCompleted, reached, isAlignmentPaused, stepComponents, currentStepIndex, skippedSteps, requirementsHideContent]
  );
  const analyticsIdentity = useContext(GuideAnalyticsIdentityContext);
  const onRecoveryEvent = useCallback(
    (event: SectionRecoveryEvent, plan: SectionRecoveryPlan | undefined) =>
      reportSectionRecoveryEvent(event, plan, sectionId, analyticsIdentity),
    [sectionId, analyticsIdentity]
  );
  const recovery = useSectionRecovery(
    recoveryPlan,
    sectionId,
    sectionRequirementsStatus.passed,
    mode === 'controller',
    { onEvent: onRecoveryEvent, suspended: isRunning || executingSteps.size > 0 }
  );
  const hasRecoveryPlan = !!recoveryPlan;
  const sectionReady = sectionRequirementsStatus.passed && !recovery.paused && !activeChildren.pending;
  const checkRecovery = recovery.recheck;
  const setupStepId = recovery.unrestorable ? recoveryPlan?.setupStepId : undefined;
  const recoveryHint = useMemo((): RecoveryHint | undefined => {
    const setupStep = stepComponents.find((step) => step.stepId === setupStepId);
    return setupStep && { stepId: setupStep.stepId, stepNumber: setupStep.displayNumber };
  }, [stepComponents, setupStepId]);
  const recoveryHintStepId = recoveryHint && recoveryPlan?.cursorStepId;
  const alignmentStartingLocation = useAlignmentStartingLocation();

  // Section completion status tracking (debug logging removed)

  // When section objectives are met, mark all child steps as complete (clarification 2, 16)
  useEffect(() => {
    if (isCompletedByObjectives && stepComponents.length > 0) {
      const allStepIds = stepComponents.map((step) => step.stepId);
      if (completedSteps.size !== allStepIds.length) {
        // Single bulk write — the store persists + notifies once.
        markStepsCompleted(allStepIds, sectionId, 'objectives', objectivesOrigin);
      }
    }
  }, [isCompletedByObjectives, stepComponents, sectionId, completedSteps, objectivesOrigin, markStepsCompleted]);

  const { config: pluginConfig } = usePathfinderPluginConfig();

  // Collapse state + auto-collapse-on-completion + restore-from-storage
  // are owned by `useSectionAutoCollapse`. The hook call sits here
  // (rather than at the top of the component) because it depends on
  // `isCompleted` (derived state above) and `pluginConfig.disableAutoCollapse`.
  const { isCollapsed, toggleCollapse, resetCollapse } = useSectionAutoCollapse({
    sectionId,
    isCompleted,
    isPreviewMode,
    autoCollapse,
    disableAutoCollapse: pluginConfig.disableAutoCollapse,
  });

  // A guide reset leaves this section mounted, so drop the ack and collapse state held in memory.
  useEffect(() => {
    const handleCleared = (event: Event) => {
      if (isGuideWideClear(event, (resolveOwnerContentKey?.() ?? getContentKey()).replace(/\/+$/, ''))) {
        dispatch({ type: 'CLEAR_ACK' });
        resetCollapse();
      }
    };
    window.addEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
    return () => window.removeEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
  }, [getContentKey, resolveOwnerContentKey, resetCollapse]);

  // Track if we've emitted the guide-level completion event for this section
  const hasEmittedGuideCompletionRef = useRef(false);
  const hydrationSpentRef = useRef(false);
  const storedCompletion = useStoredSectionCompletion({ sectionId, isPreviewMode, stepComponents, gateAnalysis });

  // Reset the emission flag when section becomes incomplete (e.g., after reset).
  // Also clear the persisted done bit so `section-completed:` checks on
  // dependent steps re-block until the user re-completes the section.
  useEffect(() => {
    if (!isCompleted && restoredObjectives !== undefined) {
      if (hasEmittedGuideCompletionRef.current) {
        hydrationSpentRef.current = true;
      }
      hasEmittedGuideCompletionRef.current = false;
      if (!isPreviewMode) {
        sectionDoneStorage.clear(getContentKey(), sectionId);
      }
    }
  }, [isCompleted, isPreviewMode, sectionId, restoredObjectives, getContentKey]);

  // Trigger reactive checks when section completion status changes.
  // The `gateAnalysis.isAllPassive` branch lets sections with zero
  // interactive steps reach this at all (F-1, #909 follow-up).
  useEffect(() => {
    if (isCompleted && storedCompletion !== 'pending' && (stepComponents.length > 0 || gateAnalysis.isAllPassive)) {
      // Single unified event — replaces the two legacy CustomEvents
      // (`section-completed` on document + `interactive-section-completed`
      // on window). The `!hasEmittedGuideCompletionRef.current` guard
      // becomes redundant for the section dispatch because `isCompleted`
      // only flips true once per completion, but keep it as a cheap
      // belt-and-braces against future re-dispatch effects.
      if (!hasEmittedGuideCompletionRef.current) {
        hasEmittedGuideCompletionRef.current = true;
        const hydrated =
          (isCompletedByObjectives && objectivesOrigin === 'load') ||
          (storedCompletion === 'complete' && !hydrationSpentRef.current && doneVia !== 'objectives') ||
          (!hasSectionObjectives &&
            doneVia === 'no-gate-needed' &&
            !sectionHasChangeCompletion(getContentKey(), sectionId));
        dispatchProgress({
          kind: 'section',
          contentKey: resolveOwnerContentKey?.() ?? '',
          sectionId,
          completed: true,
          hydrated,
        });
        // Persist the section's done state so `section-completed:`
        // requirement checks work without the section being mounted
        // (other milestones, virtualized regions, conditional branches).
        // Preview mode is sandboxed — keep the ephemeral check DOM-only.
        if (!isPreviewMode) {
          sectionDoneStorage.set(getContentKey(), sectionId, true);
          // An acknowledgement is percentage-bearing evidence for every
          // section shape — it credits the section's last block — and no
          // ack write goes through `persistSection`, so refresh here for
          // all of them, not only the all-passive ones.
          if (hydrated) {
            refreshGuidePercentageOnLoad(getContentKey());
          } else {
            refreshAndNotifyGuideProgress(getContentKey(), 'change');
          }
        }
      }

      // Trigger global reactive check to enable next eligible steps
      // Also trigger watchNextStep to help the next step unlock if it has requirements
      import('../../requirements-manager').then(({ SequentialRequirementsManager }) => {
        SequentialRequirementsManager.getInstance().triggerReactiveCheck();
        SequentialRequirementsManager.getInstance().watchNextStep(3000); // Watch for 3 seconds
      });
    }
  }, [
    isCompleted,
    doneVia,
    isCompletedByObjectives,
    objectivesOrigin,
    storedCompletion,
    sectionId,
    stepComponents.length,
    isPreviewMode,
    gateAnalysis.isAllPassive,
    resolveOwnerContentKey,
    hasSectionObjectives,
    getContentKey,
  ]);

  // PRE-COMPUTE eligibility for ALL steps once (React best practice)
  // This prevents expensive recalculation on every render
  const stepEligibility = useMemo(
    () => computeStepEligibility(stepComponents, completedSteps),
    [completedSteps, stepComponents]
  );

  // Calculate resume information for button display
  const getResumeInfo = useCallback(
    () => computeResumeInfo(stepComponents, currentStepIndex),
    [stepComponents, currentStepIndex]
  );

  // Handle individual step completion. The completion write itself goes
  // through `markStepCompleted` (idempotent — re-firing is a no-op once
  // the store has the entry). This callback handles the section's own
  // side effects: clearing the executing-step pointer, firing the legacy
  // event that other listeners still depend on, and surfacing
  // `onComplete` when the section is finished.
  const handleStepComplete = useCallback(
    (stepId: string, skipStateUpdate = false) => {
      // GUARD: short-circuit if already complete. The store is idempotent
      // but cheap callers (auto-detection, multi-firing useEffects) can
      // still benefit from skipping the bookkeeping below.
      if (completedSteps.has(stepId)) {
        return;
      }

      if (!skipStateUpdate) {
        // `markStepCompleted` writes to the store and itself dispatches
        // `pathfinder:progress` (kind === 'step'), so no manual event
        // is needed here — every listener observes the change via the
        // store's notify path.
        markStepCompleted(stepId, sectionId, 'manual');
        setCurrentlyExecutingStep(null);

        // `completedSteps` is the render-snapshot from the most recent
        // commit, so it doesn't yet contain `stepId`. Build the
        // post-write set explicitly and check every step in the roster
        // against it. This is robust to any future change in store
        // sync semantics (e.g. async store) — unlike a `size + 1`
        // arithmetic check, which would lie if the write became
        // asynchronous.
        const postWriteCompleted = new Set(completedSteps);
        postWriteCompleted.add(stepId);
        const allStepsCompleted = stepComponents.every((s) => postWriteCompleted.has(s.stepId));
        if (allStepsCompleted) {
          onComplete?.();
        }
      } else {
        setCurrentlyExecutingStep(null);
      }
    },
    [completedSteps, markStepCompleted, onComplete, sectionId, stepComponents]
  );

  /**
   * Handle individual step reset (redo functionality)
   * Removes the target step and all subsequent steps from completion state.
   * Any reset path clears the acknowledgement bit so re-completing always
   * re-triggers the #842 gate.
   */
  const handleStepReset = useCallback(
    (stepId: string) => {
      const resetIndex = stepComponents.findIndex((step) => step.stepId === stepId);
      if (resetIndex < 0) {
        return;
      }

      const tailStepIds: string[] = [];
      for (let i = resetIndex; i < stepComponents.length; i++) {
        tailStepIds.push(stepComponents[i]!.stepId);
      }

      // Single bulk write to the store; one notify pass instead of one per step.
      resetSteps(tailStepIds, sectionId);

      // Acknowledgement must clear alongside completion (#842, Bug 1).
      dispatch({ type: 'CLEAR_ACK' });
      clearStepAcknowledgement();

      if (currentlyExecutingStep === stepId) {
        setCurrentlyExecutingStep(null);
      }

      // Notify child steps to clear their local UI state (e.g. quiz selection,
      // guided executor's transient state).
      setObservedObjectives(false);
      setRestoredObjectives(false);
      setResetTrigger((prev) => prev + 1);
    },
    [clearStepAcknowledgement, currentlyExecutingStep, resetSteps, sectionId, stepComponents]
  );

  // Execute a single step (shared between individual and sequence execution)
  const executeStep = useCallback(
    async (stepInfo: StepInfo): Promise<boolean> => {
      // For multi-step components, call their executeStep method via stored ref
      if (stepInfo.isMultiStep) {
        const multiStepRef = multiStepRefs.current.get(stepInfo.stepId);

        if (multiStepRef?.executeStep) {
          try {
            return await multiStepRef.executeStep(executionControllerRef.current?.signal);
          } catch (error) {
            logger.error(`Multi-step execution failed: ${stepInfo.stepId}`, { error });
            return false;
          }
        } else {
          logger.error(`Multi-step ref not found for: ${stepInfo.stepId}`);
          return false;
        }
      }

      try {
        const { targetAction } = stepInfo;
        if (targetAction !== undefined && isInteractiveActionType(targetAction)) {
          const actionOutcome = await executeInteractiveAction({
            ...stepInfo,
            signal: executionControllerRef.current?.signal,
            targetAction,
            buttonType: 'do',
          });
          if (actionOutcome === 'error') {
            logger.warn(`Sequence action did not complete for ${stepInfo.stepId}`);
            return false;
          }
        } else {
          // Preserve the legacy section-runner behavior for component-owned
          // steps while their pause semantics are handled separately.
          logger.warn(`Unknown interactive action: ${targetAction}`);
        }

        // Only run post-verification if explicitly specified
        // Don't use requirements as post-verification fallback since many actions
        // (like clicking navigation buttons) are expected to make the original element disappear
        if (stepInfo.postVerify && stepInfo.postVerify.trim() !== '') {
          const result = await verifyStepResult(
            stepInfo.postVerify,
            stepInfo.targetAction || 'button',
            stepInfo.refTarget || '',
            stepInfo.targetValue,
            stepInfo.stepId
          );
          if (!result.pass) {
            logger.warn(`Post-verify failed for ${stepInfo.stepId}`, { error: result.error });
            return false;
          }
        }

        return true;
      } catch (error) {
        logger.error(`Step execution failed: ${stepInfo.stepId}`, { error });
        return false;
      }
    },
    [executeInteractiveAction, verifyStepResult]
  );

  // Handle sequence execution (do section)
  const handleDoSection = useCallback(async () => {
    if (disabled || isRunning || executionControllerRef.current || stepComponents.length === 0) {
      return;
    }

    const controller = new AbortController();
    executionControllerRef.current = controller;
    isCancelledRef.current = false;
    try {
      setIsRunning(true);
      setExecutingStepNumber(0); // Reset step counter
      // Reset user scroll tracking + set isProgrammaticScroll=true for
      // the entire section run. The hook keeps both flags consistent.
      beginProgrammaticScroll();
      logger.warn(
        '[Section] Starting section run, reset userScrolled=false, isProgrammatic=TRUE (will stay true during execution)'
      );

      // Clear any existing highlights before starting section execution
      const { NavigationManager } = await import('../../interactive-engine');
      const navigationManager = new NavigationManager();
      navigationManager.clearAllHighlights();

      // Use currentStepIndex as the starting point - much more efficient!
      let startIndex = currentStepIndex;

      // If currentStepIndex is beyond the end, it means all steps are completed - reset for full re-run
      if (startIndex >= stepComponents.length) {
        // Single atomic store reset; reducer clears the ack bit too.
        resetSectionStore(sectionId);
        dispatch({ type: 'CLEAR_ACK' });
        startIndex = 0;
      }

      // Check section-level requirements first and apply same priority logic
      if (controllerRequirements) {
        const sectionRequirementsData = {
          requirements: controllerRequirements,
          targetAction: 'section',
          refTarget: `section-${sectionId}`,
          targetValue: undefined,
          textContent: title || DEFAULT_INTERACTIVE_SECTION_TITLE,
          tagName: 'section',
        };

        try {
          const sectionRequirementsResult = await checkRequirementsFromData(sectionRequirementsData);
          if (!sectionRequirementsResult.pass) {
            // Section requirements not met - try to fix
            if (sectionRequirementsResult.error?.some((e: any) => e.canFix)) {
              const fixableError = sectionRequirementsResult.error.find((e: any) => e.canFix);

              try {
                // Try to fix the section requirement automatically
                const { NavigationManager } = await import('../../interactive-engine');
                const navigationManager = new NavigationManager();

                if (fixableError?.fixType === 'expand-parent-navigation' && fixableError.targetHref) {
                  await navigationManager.expandParentNavigationSection(fixableError.targetHref);
                } else if (fixableError?.fixType === 'location' && fixableError.targetHref) {
                  await navigationManager.fixLocationRequirement(fixableError.targetHref);
                } else if (controllerRequirements.includes('navmenu-open')) {
                  await navigationManager.fixNavigationRequirements();
                }

                // Recheck section requirements after fix attempt
                await new Promise((resolve) => setTimeout(resolve, 200));
                const sectionRecheckResult = await checkRequirementsFromData(sectionRequirementsData);

                if (!sectionRecheckResult.pass) {
                  // Section requirements still not met after fix attempt
                  logger.warn('Section requirements could not be fixed, stopping execution');
                  setIsRunning(false);
                  return;
                }
              } catch (fixError) {
                logger.warn('Failed to fix section requirements', { error: fixError });
                setIsRunning(false);
                return;
              }
            } else {
              // No fix available for section requirements
              logger.warn('Section requirements not met and no fix available, stopping execution');
              setIsRunning(false);
              return;
            }
          }
        } catch (error) {
          logger.warn('Section requirements check failed', { error });
          setIsRunning(false);
          return;
        }
      }

      if (hasRecoveryPlan && !(await checkRecovery())) {
        setIsRunning(false);
        return;
      }

      // Start section-level blocking (persists for entire section)
      const dummyData: InteractiveElementData = {
        refTarget: `section-${sectionId}`,
        targetAction: 'noop',
        targetValue: undefined,
        requirements: undefined,
        tagName: 'section',
        textContent: title || DEFAULT_INTERACTIVE_SECTION_TITLE,
        timestamp: Date.now(),
      };
      startSectionBlocking(sectionId, dummyData, handleSectionCancel);

      const autoSkipStep = (stepInfo: StepInfo): void => {
        const stepRef = stepRefs.current.get(stepInfo.stepId);
        if (!stepRef?.markSkipped) {
          return;
        }
        stepRef.markSkipped();
        handleStepComplete(stepInfo.stepId, true);
        reportStepSkipped(
          {
            targetAction: stepInfo.targetAction ?? 'unknown',
            interactionLocation: 'interactive_section',
            skipReason: 'section_run_auto',
          },
          {
            stepId: stepInfo.stepId,
            ...getDocumentStepPosition(sectionId, stepInfo.index),
            sectionId,
            sectionTitle: title,
          }
        );
      };

      const awaitStepOutcome = async (observationId: string, index: number) => {
        stopSectionBlocking(sectionId);
        if (!(await completionCoordinator!.waitForCompletion(observationId, controller.signal))) {
          return false;
        }
        if (index < stepComponents.length - 1 && !controller.signal.aborted) {
          startSectionBlocking(sectionId, dummyData, handleSectionCancel);
        }
        return true;
      };

      let loopExitReason: LoopExitReason = 'ok';
      let completedStepsCount = startIndex; // Track number of completed steps for analytics (starts at startIndex since those are already done)
      // The completion store handles per-step persistence synchronously via
      // `markStepCompleted` — every write hits the store + storage immediately,
      // independent of whether the component is still mounted. This is the
      // mid-section unmount fix (auto-dock from fullscreen): the prior
      // implementation tracked an accumulator + called `persistCompletedSteps`
      // wrapped in a functional setState updater, which React skipped on
      // unmount and silently lost the per-step writes.

      await withFaroUserAction(
        createInteractionName(UserInteraction.DoSectionButtonClick),
        {
          section_id: sectionId,
          section_title: title || DEFAULT_INTERACTIVE_SECTION_TITLE,
          total_steps: stepComponents.length,
          start_index: startIndex,
          resumed: startIndex > 0,
        },
        async () => {
          try {
            for (let i = startIndex; i < stepComponents.length; i++) {
              // Check for cancellation before each step
              if (isCancelledRef.current) {
                break;
              }

              const stepInfo = stepComponents[i]!;

              // PAUSE: this step is one only the user can perform, so stop
              // automated execution. They click its own button, then "Resume".
              if (stepInfo.isGuided || stepInfo.pausesSectionRun) {
                // (cursor is already at `i` via the prior COMPLETE_STEP dispatches)
                setIsRunning(false); // Stop the automated loop
                stopSectionBlocking(sectionId); // Remove blocking overlay

                // Don't set currentlyExecutingStep - let the guided step handle its own execution
                return; // Exit the section execution loop
              }

              setCurrentlyExecutingStep(stepInfo.stepId);
              setExecutingStepNumber(i + 1); // 1-indexed for display
              scrollToStep(stepInfo.stepId); // Auto-scroll to the step

              const observationId = JSON.stringify([getContentKey(), sectionId, stepInfo.stepId]);
              if (completionCoordinator?.waiting(observationId)) {
                setCurrentlyExecutingStep(null);
                if (!(await awaitStepOutcome(observationId, i))) {
                  loopExitReason = 'cancelled';
                  break;
                }
                completedStepsCount = i + 1;
                handleStepComplete(stepInfo.stepId, true);
                continue;
              }

              // Check step requirements before attempting execution
              if (stepInfo.requirements) {
                const stepRequirementsData = {
                  requirements: stepInfo.requirements,
                  targetAction: stepInfo.targetAction || 'button',
                  refTarget: stepInfo.refTarget || '',
                  targetValue: stepInfo.targetValue,
                  lazyRender: stepInfo.lazyRender,
                  scrollContainer: stepInfo.scrollContainer,
                  textContent: stepInfo.stepId,
                  tagName: 'div',
                };

                try {
                  const requirementsResult = await checkRequirementsFromData(stepRequirementsData);
                  if (controller.signal.aborted) {
                    break;
                  }
                  if (!requirementsResult.pass) {
                    // Requirements not met - apply priority logic

                    // Priority 2: Try to fix the requirement if possible
                    if (requirementsResult.error?.some((e: any) => e.canFix)) {
                      const fixableError = requirementsResult.error.find((e: any) => e.canFix);

                      try {
                        // Try to fix the requirement automatically
                        const { NavigationManager } = await import('../../interactive-engine');
                        const navigationManager = new NavigationManager();

                        if (fixableError?.fixType === 'lazy-scroll' && stepInfo.lazyRender) {
                          await resolveWithRetry(stepInfo.refTarget ?? '', stepInfo.targetAction, {
                            delays: [],
                            lazyRender: true,
                            scrollContainer: stepInfo.scrollContainer,
                            signal: controller.signal,
                          });
                        } else if (fixableError?.fixType === 'expand-parent-navigation' && fixableError.targetHref) {
                          await navigationManager.expandParentNavigationSection(fixableError.targetHref);
                        } else if (fixableError?.fixType === 'location' && fixableError.targetHref) {
                          await navigationManager.fixLocationRequirement(fixableError.targetHref);
                        } else if (fixableError?.fixType === 'navigation') {
                          await navigationManager.fixNavigationRequirements();
                        } else if (stepInfo.requirements?.includes('navmenu-open')) {
                          // Only fix navigation requirements if no other specific fix type is available
                          await navigationManager.fixNavigationRequirements();
                        }

                        // Recheck requirements after fix attempt
                        await new Promise((resolve) => setTimeout(resolve, 200)); // Wait for UI to settle
                        const recheckResult = await checkRequirementsFromData(stepRequirementsData);

                        if (controller.signal.aborted) {
                          break;
                        }
                        if (!recheckResult.pass) {
                          // Fix didn't work - check if step is skippable
                          // Priority 3: Skip if possible
                          if (stepInfo.skippable) {
                            autoSkipStep(stepInfo);
                            continue;
                          } else {
                            loopExitReason = 'requirements_exhausted';
                            break;
                          }
                        }
                        // If recheck passed, continue with normal execution below
                      } catch (fixError) {
                        if (controller.signal.aborted) {
                          break;
                        }
                        logger.warn(`Failed to fix requirements for step ${i + 1}`, { error: fixError });

                        // Fix failed - check if step is skippable
                        if (stepInfo.skippable) {
                          autoSkipStep(stepInfo);
                          continue;
                        } else {
                          loopExitReason = 'requirements_exhausted';
                          break;
                        }
                      }
                    } else {
                      // No fix available - check if step is skippable
                      // Priority 3: Skip if possible
                      if (stepInfo.skippable) {
                        autoSkipStep(stepInfo);
                        continue;
                      } else {
                        loopExitReason = 'requirements_exhausted';
                        break;
                      }
                    }
                  }
                } catch (error) {
                  logger.warn(`Step ${i + 1} requirements check failed, stopping section execution`, { error });
                  loopExitReason = 'requirements_exhausted';
                  break;
                }
              }

              // First, show the step (highlight it) - skip for multi-step components OR if showMe is false
              if (!stepInfo.isMultiStep && stepInfo.showMe !== false) {
                const targetAction = stepInfo.targetAction;
                if (targetAction !== undefined && isInteractiveActionType(targetAction)) {
                  const shown = await executeInteractiveAction({
                    ...stepInfo,
                    signal: executionControllerRef.current?.signal,
                    targetAction,
                    buttonType: 'show',
                  });
                  if (shown === 'error') {
                    loopExitReason = 'action_error';
                    break;
                  }
                }

                // Wait for highlight to be visible and animation to complete
                // Check cancellation during wait
                for (let j = 0; j < INTERACTIVE_CONFIG.delays.section.showPhaseIterations; j++) {
                  if (isCancelledRef.current) {
                    break;
                  }
                  await new Promise((resolve) => setTimeout(resolve, INTERACTIVE_CONFIG.delays.section.baseInterval));
                }
                if (isCancelledRef.current) {
                  continue;
                } // Skip to cancellation check at loop start
              }

              // Then, execute the step (verifyStepResult already has retry logic)
              const success = await executeStep(stepInfo);

              if (success) {
                if (completionCoordinator?.has(observationId)) {
                  completionCoordinator.request(observationId);
                  setCurrentlyExecutingStep(null);
                  if (completionCoordinator.waiting(observationId) && !(await awaitStepOutcome(observationId, i))) {
                    loopExitReason = 'cancelled';
                    break;
                  }
                } else {
                  markStepCompleted(stepInfo.stepId, sectionId, 'manual');
                }

                completedStepsCount = i + 1;
                handleStepComplete(stepInfo.stepId, true);

                // Wait between steps for both visual feedback AND DOM settling
                // This ensures the next step's requirements are ready before checking
                if (i < stepComponents.length - 1) {
                  // First: Wait for React updates to propagate
                  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

                  // Then: Wait for visual feedback with cancellation checks
                  for (let j = 0; j < INTERACTIVE_CONFIG.delays.section.betweenStepsIterations; j++) {
                    if (isCancelledRef.current) {
                      break;
                    }
                    await new Promise((resolve) => setTimeout(resolve, INTERACTIVE_CONFIG.delays.section.baseInterval));
                  }
                }
              } else {
                // Step execution failed after retries - stop and don't auto-complete remaining steps
                loopExitReason = 'action_error';

                // Wait for state to settle, then trigger reactive check
                // This ensures remaining steps update their eligibility based on completed steps
                setTimeout(() => {
                  import('../../requirements-manager').then(({ SequentialRequirementsManager }) => {
                    const manager = SequentialRequirementsManager.getInstance();
                    manager.triggerReactiveCheck();
                  });
                }, 200);

                break;
              }
            }
          } catch (error) {
            logger.error('Error running section sequence', { error });
          } finally {
            // Stop section-level blocking
            stopSectionBlocking(sectionId);
            setIsRunning(false);
            setCurrentlyExecutingStep(null);
            setExecutingStepNumber(0);
            // Reset programmatic scroll flag now that section is done.
            endProgrammaticScroll();
            // Keep isCancelled state for UI feedback, will be reset on next run

            // Track "Do Section" analytics after completion (success or cancel)
            const wasCanceled = isCancelledRef.current || loopExitReason !== 'ok';
            setFaroUserActionAttributes({ steps_completed: completedStepsCount, canceled: wasCanceled });
            const docInfo = getSourceDocument(sectionId);

            // Section-scoped metrics (completedStepsCount is the count of steps completed in this section)
            const currentSectionStep = completedStepsCount;
            const currentSectionPercentage = Math.round((completedStepsCount / stepComponents.length) * 100);

            // Document-scoped metrics (use last completed step's index for position)
            // If no steps completed, use 0 as the index; otherwise use completedStepsCount - 1
            const lastCompletedStepIndex = completedStepsCount > 0 ? completedStepsCount - 1 : 0;
            const { stepIndex: documentStepIndex, totalSteps: documentTotalSteps } = getDocumentStepPosition(
              sectionId,
              lastCompletedStepIndex
            );
            const documentCompletionPercentage = calculateStepCompletion(documentStepIndex, documentTotalSteps);

            reportAppInteraction(UserInteraction.DoSectionButtonClick, {
              ...docInfo,
              content_type: AnalyticsContentType.InteractiveGuide,
              section_title: title,
              ...getStepBlockPositionProperties(id),
              // Section-scoped
              total_steps: stepComponents.length,
              current_section_step: currentSectionStep,
              current_section_percentage: currentSectionPercentage,
              // Document-scoped
              total_document_steps: documentTotalSteps,
              current_step: documentStepIndex + 1, // 1-indexed for analytics
              ...(documentCompletionPercentage !== undefined && {
                completion_percentage: documentCompletionPercentage,
                percentage_rule_version: STEP_PERCENTAGE_RULE_VERSION,
              }),
              // Completion status
              canceled: wasCanceled,
              resumed: startIndex > 0, // true if user resumed from a previous position
              interaction_location: 'interactive_section',
            });
          }
        },
        USER_ACTION_TIMEOUT_LONG_MS,
        {
          critical: true,
          // The work callback swallows errors and always resolves — cancellation
          // and the loop exit reason must be read from the refs/flags it sets,
          // not inferred from settlement. Cancellation wins over the loop reason.
          outcomeFrom: () => outcomeFromLoopExit(isCancelledRef.current ? 'cancelled' : loopExitReason),
        }
      );
    } finally {
      if (executionControllerRef.current === controller) {
        executionControllerRef.current = null;
      }
    }
  }, [
    disabled,
    isRunning,
    stepComponents,
    beginProgrammaticScroll,
    id,
    currentStepIndex,
    controllerRequirements,
    hasRecoveryPlan,
    checkRecovery,
    sectionId,
    title,
    startSectionBlocking,
    handleSectionCancel,
    resetSectionStore,
    checkRequirementsFromData,
    handleStepComplete,
    stopSectionBlocking,
    completionCoordinator,
    scrollToStep,
    getContentKey,
    executeStep,
    executeInteractiveAction,
    markStepCompleted,
    endProgrammaticScroll,
  ]);

  /**
   * Handle complete section reset
   * Clears all completion state and resets all steps to initial state
   */
  const resetDisabled =
    disabled || isRunning || currentlyExecutingStep !== null || recovery.restoring || isCompletedByObjectives;
  const handleResetSection = useCallback(() => {
    if (resetDisabled) {
      return;
    }

    // Clear step completion via the store, ack via the reducer, ack +
    // collapse storage via the persistence hook. Three writers, one
    // call site — invariants now live with their respective owners.
    resetSectionStore(sectionId);
    dispatch({ type: 'CLEAR_ACK' });
    setCurrentlyExecutingStep(null);

    // Expand the section and clear the auto-collapse-once guard so a
    // future completion re-fires the auto-collapse.
    resetCollapse();

    // Signal all child steps to reset their local state
    setObservedObjectives(false);
    setRestoredObjectives(false);
    setResetTrigger((prev) => prev + 1);

    // Clear ack + collapse storage. Hook gates on preview mode internally.
    clearAckAndCollapseStorage();

    // Notify listeners that progress for this content was cleared (#842, Bug 2).
    // Mirrors the dispatch in BlockPreview's reset() so any consumer driving
    // ephemeral UI off `interactive-progress-cleared` — most importantly
    // `useGuidePreviewProgress`, which controls the "Reset guide" button
    // visibility — sees the section-level reset path too. Without this the
    // block-editor preview's Reset guide button stays visible after a
    // per-section reset, even when no progress is left.
    if (typeof window !== 'undefined') {
      const contentKey = getContentKey();
      window.dispatchEvent(
        new CustomEvent(StorageEvents.InteractiveProgressCleared, {
          detail: { contentKey, sectionId },
        })
      );
      // All-passive sections bypass `persistSection` on reset too;
      // recompute so the persisted percentage drops in lockstep.
      if (!isPreviewMode) {
        refreshAndNotifyGuideProgress(contentKey);
      }
    }

    // Reset all step states in the global manager
    import('../../requirements-manager').then(({ SequentialRequirementsManager }) => {
      const manager = SequentialRequirementsManager.getInstance();

      // Temporarily stop DOM monitoring during reset
      manager.stopDOMMonitoring();

      // Reset all step states including completion and skipped status
      stepComponents.forEach((step) => {
        manager.updateStep(step.stepId, {
          isEnabled: false,
          isCompleted: false,
          isChecking: false,
          isSkipped: false, // Clear skipped state on reset
          completionReason: 'none',
          explanation: undefined,
          error: undefined,
        });
      });

      // Re-enable monitoring and trigger check for first step after reset
      setTimeout(() => {
        manager.triggerReactiveCheck();
        setTimeout(() => {
          manager.startDOMMonitoring();
        }, 100);
      }, 200);
    });
  }, [
    resetDisabled,
    stepComponents,
    resetCollapse,
    clearAckAndCollapseStorage,
    sectionId,
    isPreviewMode,
    resetSectionStore,
    getContentKey,
  ]);

  /**
   * Mark the section as acknowledged (issue #842).
   *
   * Available only when the gate is active and pending — i.e. the
   * derived state is 'awaiting-ack'. For all-passive sections there
   * are no real steps to count, so we pass `completedCount: 1` to
   * satisfy the reducer's "ack requires completion" invariant
   * without writing a synthetic step into the store.
   */
  const handleMarkSectionComplete = useCallback(() => {
    if (disabled || isRunning || sectionKind !== 'awaiting-ack') {
      return;
    }
    const completedCount = gateAnalysis.isAllPassive ? 1 : completedSteps.size;
    dispatch({ type: 'ACKNOWLEDGE', completedCount });
    setAcknowledgement();
  }, [disabled, isRunning, sectionKind, gateAnalysis.isAllPassive, completedSteps, setAcknowledgement]);

  // Register this section's steps in the global registry BEFORE rendering children
  // This must happen in useMemo (not useEffect) to ensure totalDocumentSteps is correct
  // when getDocumentStepPosition is called during the enhancedChildren memo
  useMemo(() => {
    registerSectionSteps(sectionId, stepComponents.length);
  }, [sectionId, stepComponents.length]);

  // Document-wide step progress (window globals + `pathfinder-step-progress`
  // CustomEvent) is owned by `useDocumentStepProgress`. Pattern J:
  // contract-surface ownership move; the contracts tripwire pins the
  // payload shape across the seam.
  useDocumentStepProgress({
    sectionId,
    currentlyExecutingStep,
    stepComponents,
    completedSteps,
  });

  const enhancedByChild = useMemo(() => {
    const enhanced = new Map<unknown, React.ReactNode>();
    let stepIndex = 0;

    const makeRefCallback =
      (target: 'stepRefs' | 'multiStepRefs', stepId: string) =>
      (ref: { executeStep: () => Promise<boolean>; markSkipped?: () => void } | null) => {
        const map = target === 'stepRefs' ? stepRefs.current : multiStepRefs.current;
        if (ref) {
          map.set(stepId, ref);
        } else {
          map.delete(stepId);
        }
      };

    // eslint-disable-next-line react-hooks/refs -- the stepRefs/multiStepRefs Maps are read inside the ref callback, which runs at commit time, not during render
    React.Children.forEach(activeChildren.nodes, (wrappedChild) =>
      mapSectionChild(wrappedChild, (child) => {
        const schema = lookupStepSchema(child);
        if (!schema) {
          return child;
        }
        const stepInfo = stepComponents[stepIndex];
        if (!stepInfo) {
          return child;
        }

        const isEligibleForChecking = (stepEligibility[stepIndex] ?? false) && !recovery.paused;
        const isCurrentlyExecuting = currentlyExecutingStep === stepInfo.stepId;
        const { stepIndex: documentStepIndex, totalSteps: documentTotalSteps } = getDocumentStepPosition(
          sectionId,
          stepIndex
        );

        const enhanceCtx: EnhanceContext = {
          stepInfo,
          isEligibleForChecking,
          isCurrentlyExecuting,
          documentStepIndex,
          documentTotalSteps,
          sectionId,
          sectionTitle: title,
          baseDisabled: disabled,
          isRunning,
          sectionRequirementsPassed: sectionReady,
          resetTrigger,
          onStepComplete: handleStepComplete,
          onStepReset: handleStepReset,
          ...(stepInfo.stepId === recoveryHintStepId ? { recoveryHint } : {}),
        };

        const enhancedProps = schema.toEnhancedProps(enhanceCtx);

        const refCallback =
          schema.refTarget === 'none' ? undefined : makeRefCallback(schema.refTarget, stepInfo.stepId);

        stepIndex++;

        const node = React.cloneElement(child as React.ReactElement<any>, {
          ...(child as React.ReactElement<any>).props,
          ...enhancedProps,
          ...(schema.kind === 'plain' || schema.kind === 'multistep' || schema.kind === 'guided'
            ? { onExecutingChange: (executing: boolean) => setStepExecuting(stepInfo.stepId, executing) }
            : {}),
          key: stepInfo.stepId,
          ...(refCallback ? { ref: refCallback } : {}),
        });
        enhanced.set(stepInfo.stepId, node);
        enhanced.set((child as React.ReactElement).props, node);
        return node;
      })
    );
    return enhanced;
  }, [
    activeChildren.nodes,
    stepComponents,
    stepEligibility,
    currentlyExecutingStep,
    handleStepComplete,
    handleStepReset,
    disabled,
    isRunning,
    resetTrigger,
    sectionId,
    title,
    sectionReady,
    recovery.paused,
    setStepExecuting,
    recoveryHint,
    recoveryHintStepId,
  ]);

  const enhanceBranchChild = (child: React.ReactNode) =>
    mapSectionChild(
      child,
      (inner) =>
        (React.isValidElement<{ stepId?: string }>(inner)
          ? (enhancedByChild.get(inner.props) ?? enhancedByChild.get(inner.props.stepId))
          : undefined) ?? (lookupStepSchema(inner) ? null : inner)
    );
  const branchContext = { register: registerBranch, enhance: enhanceBranchChild };
  const enhancedChildren = React.Children.map(children, enhanceBranchChild);

  // Computed once per render so the catch-all action button's `title`
  // and label IIFEs share a single result instead of recomputing.
  const resumeInfo = getResumeInfo();
  const waitingForSectionObjectives = stepsCompleted && gatesOnObjectives && !isCompletedByObjectives;

  useEffect(() => {
    if (!requirementsHideContent) {
      return;
    }
    handleSectionCancel();
    if (hadContentFocus.current) {
      const checkbox = focusReturnRoot.current?.querySelector<HTMLInputElement>('[data-choice-question] input');
      checkbox?.focus();
      hadContentFocus.current = false;
    }
  }, [requirementsHideContent, handleSectionCancel]);

  if (requirementsHideContent && whenRequirementsUnmet === 'hide') {
    return null;
  }

  const canToggleSection = !requirementsHideContent && (isCollapsed || isCompleted || isPreviewMode);
  const SectionHeader = canToggleSection ? 'button' : 'div';
  const headerToggleProps = canToggleSection
    ? {
        type: 'button' as const,
        onClick: toggleCollapse,
        ...(displayTitle.trim()
          ? { 'aria-labelledby': sectionTitleId }
          : { 'aria-label': isCollapsed ? 'Expand section' : 'Collapse section' }),
        'aria-expanded': !isCollapsed,
        'aria-controls': sectionBodyId,
        'data-testid': testIds.interactive.sectionToggle(sectionId),
      }
    : undefined;

  return (
    <div
      id={sectionId}
      className={`interactive-section${className ? ` ${className}` : ''}${isCompleted ? ' completed' : ''}${
        isCollapsed ? ' collapsed' : ''
      }${recovery.paused ? ' recovery-paused' : ''}`}
      data-testid={testIds.interactive.section(sectionId)}
      data-interactive-section="true"
      onFocusCapture={(event) => {
        hadContentFocus.current = true;
        focusReturnRoot.current = event.currentTarget.closest('[data-guide-content-root]');
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          hadContentFocus.current = false;
        }
      }}
    >
      <SectionHeader
        className={
          canToggleSection ? 'interactive-section-header journey-collapse-trigger' : 'interactive-section-header'
        }
        {...headerToggleProps}
      >
        <span className="interactive-section-title-container">
          <span id={sectionTitleId} className="interactive-section-title">
            {displayTitle}
          </span>
          {!requirementsHideContent && !isCollapsed && description && (
            <span className="interactive-section-description">{description}</span>
          )}
        </span>
        {isCompleted && <Icon name="check" className="interactive-section-checkmark" aria-hidden />}
        {hints && (
          <span className="interactive-section-hint" title={hints}>
            <Icon name="info-circle" aria-hidden />
          </span>
        )}
        {canToggleSection && (
          <Icon name={isCollapsed ? 'angle-down' : 'angle-up'} className="journey-collapse-icon" aria-hidden />
        )}
      </SectionHeader>

      {!requirementsHideContent && (
        <div className="interactive-section-body" id={sectionBodyId} hidden={isCollapsed}>
          {/* Section requirements status banner */}
          {!isCollapsed && requirements && !sectionRequirementsStatus.passed && (
            <div
              className="interactive-section-requirements-banner"
              data-testid={testIds.interactive.sectionRequirementsBanner(sectionId)}
            >
              <div className="interactive-section-requirements-content">
                <span className="interactive-notice-icon" aria-hidden="true">
                  <Icon name="lock" size="md" />
                </span>
                <span className="interactive-section-requirements-message">
                  {sectionRequirementsStatus.explanation || 'Requirements not yet met'}
                </span>
              </div>
              {sectionRequirementsStatus.canFix && (
                <div className="interactive-step-requirement-buttons">
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid={testIds.interactive.requirementFixButton(sectionId)}
                    onClick={fixSectionRequirements}
                  >
                    Fix this
                  </Button>
                </div>
              )}
            </div>
          )}

          {!isCollapsed && recovery.paused && (
            <div className="interactive-section-recovery">
              <span className="interactive-notice-icon" aria-hidden="true">
                <Icon name="info-circle" size="md" />
              </span>
              <span role="status" className="interactive-section-recovery-label">
                {recovery.restoring ? 'Restoring…' : 'Let’s get you back on track'}
              </span>
              {recovery.restoring ? (
                <Button size="sm" variant="secondary" onClick={recovery.cancel}>
                  Cancel
                </Button>
              ) : (
                <Button size="sm" variant="secondary" icon="history" onClick={recovery.restore}>
                  Restore
                </Button>
              )}
            </div>
          )}

          {/* Implied-0th-step alignment hint: surfaces in every section while a
          prompt is up, so users who scroll past the top banner still see why
          steps are inactive. */}
          {!isCollapsed && isAlignmentPaused && alignmentStartingLocation && (
            <div className="interactive-section-alignment-banner" data-testid={testIds.alignmentPrompt.sectionHint}>
              <span className="interactive-notice-icon" aria-hidden="true">
                <Icon name="info-circle" size="md" />
              </span>
              <span className="interactive-section-alignment-message">
                Steps are paused.{' '}
                <button
                  type="button"
                  className="interactive-section-alignment-link"
                  onClick={() => {
                    const target = document.querySelector(`[data-testid="${testIds.alignmentPrompt.container}"]`);
                    if (target) {
                      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                  }}
                >
                  Open the navigation prompt
                </button>{' '}
                to continue.
              </span>
            </div>
          )}

          <ol className="interactive-section-content">
            <SectionBranchContext.Provider value={branchContext}>
              {wrapSectionChildrenForNumbering(enhancedChildren)}
            </SectionBranchContext.Provider>
          </ol>

          <div className="interactive-section-actions">
            {isRunning ? (
              /* Running state - show progress bar and status */
              <div className="interactive-guided-executing">
                <div className="interactive-guided-step-indicator">
                  <span className="interactive-guided-step-badge">
                    Step {executingStepNumber || 1} of {stepComponents.length}
                  </span>
                </div>
                <div className="interactive-guided-instruction">
                  <span className="interactive-guided-instruction-icon">⚡</span>
                  <span className="interactive-guided-instruction-text">
                    Running step {executingStepNumber || 1}...
                  </span>
                </div>
                <div className="interactive-guided-progress">
                  <div
                    className="interactive-guided-progress-fill"
                    style={{ width: `${((executingStepNumber - 1) / stepComponents.length) * 100}%` }}
                  />
                  <div
                    className="interactive-guided-progress-active"
                    style={{
                      left: `${((executingStepNumber - 1) / stepComponents.length) * 100}%`,
                      width: `${(1 / stepComponents.length) * 100}%`,
                    }}
                  />
                </div>
                <Button
                  onClick={handleSectionCancel}
                  disabled={disabled}
                  size="sm"
                  variant="secondary"
                  className="interactive-guided-cancel-btn"
                  title="Cancel section execution"
                >
                  Cancel
                </Button>
              </div>
            ) : waitingForSectionObjectives ? (
              <CompletionWaitingStatus
                id={sectionId}
                unmet={completionCoordinator?.unmet(objectiveId)}
                onCheck={() => completionCoordinator?.retry(objectiveId)}
              />
            ) : null}
            <div className="interactive-section-buttons">
              <Button
                onClick={handleResetSection}
                disabled={resetDisabled}
                size="md"
                variant="secondary"
                className="interactive-section-reset-button"
                data-testid={testIds.interactive.resetSectionButton(sectionId)}
                title="Reset section and clear all step completion"
              >
                Reset section
              </Button>
              {!isRunning &&
                !waitingForSectionObjectives &&
                (sectionKind === 'awaiting-ack' ? (
                  <Button
                    onClick={handleMarkSectionComplete}
                    disabled={disabled}
                    size="md"
                    variant="primary"
                    className="interactive-section-do-button"
                    data-testid={testIds.interactive.markSectionCompleteButton(sectionId)}
                    title="Mark section as complete and continue"
                  >
                    Mark section as complete
                  </Button>
                ) : !stepsCompleted || isCompletedByObjectives ? (
                  <Button
                    onClick={handleDoSection}
                    disabled={disabled || !sectionReady || isCompletedByObjectives || stepComponents.length === 0}
                    size="md"
                    variant={isCompleted ? 'secondary' : 'primary'}
                    className="interactive-section-do-button"
                    data-testid={testIds.interactive.doSectionButton(sectionId)}
                    title={(() => {
                      if (isCompletedByObjectives) {
                        return 'Already done!';
                      }
                      if (resumeInfo.isResume) {
                        const stepWord = resumeInfo.remainingSteps === 1 ? 'step' : 'steps';
                        return `Resume from step ${resumeInfo.nextStepIndex + 1}, ${resumeInfo.remainingSteps} ${stepWord} remaining`;
                      }
                      return (
                        hints ||
                        `Run through all ${nonNoopSteps.length} ${nonNoopSteps.length === 1 ? 'step' : 'steps'} in sequence`
                      );
                    })()}
                  >
                    {(() => {
                      if (isCompletedByObjectives) {
                        return 'Already done!';
                      }
                      if (resumeInfo.isResume) {
                        return `▶ Resume (${resumeInfo.remainingSteps} ${resumeInfo.remainingSteps === 1 ? 'step' : 'steps'})`;
                      }
                      return `▶ Do Section (${nonNoopSteps.length} ${nonNoopSteps.length === 1 ? 'step' : 'steps'})`;
                    })()}
                  </Button>
                ) : null)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
