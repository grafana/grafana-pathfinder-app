import type { ConditionInput } from './requirements.types';
import type { InternalAction } from './interactive-actions.types';
import { INTERACTIVE_CONFIG } from '../constants/interactive-config';

export const CROSS_TAB_CHANNEL = 'pathfinder-cross-tab';

export type CrossTabRole = 'controller' | 'live';

// Derive by exclusion so new engine fields cannot silently disappear from the wire.
export type CrossTabInternalAction = Omit<InternalAction, 'requirements'>;

export function toCrossTabInternalAction(action: InternalAction): CrossTabInternalAction {
  const { requirements, ...wire } = action;
  return wire;
}

// The receive gate refuses these verbs, so the controller completes them itself.
const CONTROLLER_LOCAL_ACTIONS: ReadonlySet<string> = new Set(['noop', 'popout']);

export function isControllerLocalAction(targetAction: string): boolean {
  return CONTROLLER_LOCAL_ACTIONS.has(targetAction);
}

// The gate accepts noop inside guided (#2253), so the live tab can show its comment box.
export function isGuidedLocalAction(targetAction: string): boolean {
  return targetAction === 'popout';
}

export interface LiveTabSubsteps {
  actions: CrossTabInternalAction[];
  // authoredIndex[i] is the authored position of actions[i]; live-tab progress indexes actions.
  authoredIndex: number[];
}

export function toLiveTabSubsteps(
  actions: readonly InternalAction[],
  isLocal: (targetAction: string) => boolean = isControllerLocalAction
): LiveTabSubsteps {
  const kept = actions.flatMap((action, index) => (isLocal(action.targetAction) ? [] : [{ action, index }]));
  return {
    actions: kept.map(({ action }) => toCrossTabInternalAction(action)),
    authoredIndex: kept.map(({ index }) => index),
  };
}

// How long the controller waits for a step-complete before it gives up on a run.
export const DEFAULT_STEP_WAIT_MS = 15 * 60_000;

// The live tab gives each guided substep INTERACTIVE_CONFIG.guided.stepTimeout
// (live-tab-executor runGuided); the extra 10s per substep is controller-side
// slack. The live tab runs commands one at a time, so a guided command can wait
// behind another run before its budget starts: DEFAULT_STEP_WAIT_MS stays the
// floor, and blocks whose budget is longer than that get the longer wait.
export function guidedStepWaitMs(remainingSubsteps: number): number {
  return Math.max(
    DEFAULT_STEP_WAIT_MS,
    Math.max(1, remainingSubsteps) * (INTERACTIVE_CONFIG.guided.stepTimeout + 10_000)
  );
}

export interface CrossTabAction extends CrossTabInternalAction {
  refTarget: string;
  internalActions?: CrossTabInternalAction[];
}

interface CrossTabEnvelope {
  source: 'pathfinder';
  senderId: string;
  timestamp: number;
}

type SetsEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

type RequiredKeysOf<T> = { [K in keyof T]-?: Record<never, never> extends Pick<T, K> ? never : K }[keyof T];

/**
 * Both directions of assignability, plus equality of the key set and of the
 * required-key set.
 *
 * Mutual assignability alone is blind to an optional-only difference: a type
 * carrying an extra `foo?` stays mutually assignable with one that lacks it, so
 * an optional wire field could be added on one side only and still compile.
 * Comparing `keyof` catches the added key; comparing the required-key set
 * catches a field that merely changed between required and optional.
 */
export type WireMirrors<A, B> = SetsEqual<A, B> &
  SetsEqual<keyof A, keyof B> &
  SetsEqual<RequiredKeysOf<A>, RequiredKeysOf<B>>;

// Deliberate re-statement (not an alias) of CheckResultError /
// RequirementsCheckResult: this is a wire contract, so the internal type must
// not be able to reshape the wire silently. Both tabs run the same build (see
// the same-build note below), so this guards against drift, not a peer on
// another version. A compile-time guard in
// cross-tab.types.test.ts forces a conscious update here when they diverge.
export interface RemoteRequirementError {
  verdict?: 'satisfied' | 'unsatisfied' | 'unavailable' | 'invalid';
  requirement: string;
  pass: boolean;
  error?: string;
  context?: Record<string, unknown> | null;
  canFix?: boolean;
  fixType?: string;
  targetHref?: string;
  scrollContainer?: string;
}

export interface RemoteRequirementResult {
  verdict?: 'satisfied' | 'unsatisfied' | 'unavailable' | 'invalid';
  requirements: string;
  pass: boolean;
  error: RemoteRequirementError[];
}

// Auth fields carried on controller→live side-effecting messages.
// Absent on live→controller replies. The executor auth gate validates their
// presence and checks the ECDSA signature before dispatching.
export interface ControllerAuthFields {
  sig: string;
  sessionId: string;
  liveTabId: string;
  sigTs: number;
  sigNonce: string;
}

export interface StepCommandMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  kind: 'step-command';
  startIndex?: number;
  phase: 'show' | 'do';
  stepId: string;
  runId: string;
  action: CrossTabAction;
}

export interface StepCancelMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  kind: 'step-cancel';
  stepId: string;
  runId: string;
}

// Controller announces its session public key so the live tab can show a
// pairing prompt. Not side-effecting; unsigned.
export interface PairingChallengeMessage extends CrossTabEnvelope {
  kind: 'pairing-challenge';
  sessionId: string;
  publicKeyB64: string;
  pairingId: string;
  pairingProof: string;
}

// Live tab confirms pairing after user accepts. The senderId in the envelope
// IS the liveTabId the controller will use when signing subsequent commands.
export interface PairingAcceptMessage extends CrossTabEnvelope {
  kind: 'pairing-accept';
  sessionId: string;
  pairingId: string;
  acceptProof: string;
}

export interface HeartbeatMessage extends CrossTabEnvelope {
  kind: 'heartbeat';
  role: CrossTabRole;
}

export interface ReaderPosition {
  doc: string;
  milestoneUrl: string;
  trackId?: string;
}

export interface NavigateLinkMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  kind: 'navigate-link';
  url: string;
}

export interface SidebarHandoffMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  kind: 'sidebar-handoff';
  action: 'close' | 'reopen';
  position?: ReaderPosition;
}

// Requirement round-trip (controller → live → controller); requestId correlates
// each reply to its request since several steps may be in flight.
export interface CheckRequirementsMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  /** Use postcondition probes without scrolling or retries. */
  passive?: boolean;
  /** Explicit user-requested command evaluation; defaults to false. */
  allowCodaExecution?: boolean;
  kind: 'check-requirements';
  requestId: string;
  stepId: string;
  requirements: ConditionInput;
  targetAction?: string;
  refTarget?: string;
  targetValue?: string;
}

export interface RequirementResultMessage extends CrossTabEnvelope {
  kind: 'requirement-result';
  requestId: string;
  stepId: string;
  result: RemoteRequirementResult;
}

export interface FixRequirementMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  kind: 'fix-requirement';
  requestId: string;
  stepId: string;
  requirements: ConditionInput;
  fixType?: string;
  targetHref?: string;
  scrollContainer?: string;
}

export interface FixResultMessage extends CrossTabEnvelope {
  kind: 'fix-result';
  requestId: string;
  stepId: string;
  ok: boolean;
  error?: string;
}

// Live → controller: a composite finished; the controller marks completion only then.
export interface StepCompleteMessage extends CrossTabEnvelope {
  kind: 'step-complete';
  stepId: string;
  runId: string;
  ok: boolean;
}

// Live → controller: which internal action a composite is on, so the controller
// can animate per-step progress while the replay runs on the live tab.
export interface StepProgressMessage extends CrossTabEnvelope {
  kind: 'step-progress';
  stepId: string;
  runId: string;
  index: number;
  total: number;
}

export interface ObservationSubscriptionMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  kind: 'observation-subscribe';
  observeWorkflows?: boolean;
  generation: number;
  subscriptionId: string;
  guideKey: string;
  revision: number;
  steps: Array<{
    id: string;
    cursor: number;
    epoch?: number;
    actions: Array<{ targetAction: string; refTarget?: string; targetValue?: string }>;
  }>;
}
export interface ObservationCancelMessage extends CrossTabEnvelope, Partial<ControllerAuthFields> {
  kind: 'observation-cancel';
  subscriptionId: string;
}
export interface ObservationEvidenceMessage extends CrossTabEnvelope {
  kind: 'observation-evidence';
  subscriptionId: string;
  guideKey: string;
  id: string;
  index: number;
}

export interface ObservationChangeMessage extends CrossTabEnvelope {
  kind: 'observation-change';
  subscriptionId: string;
  guideKey: string;
}

export type CrossTabMessage =
  | ObservationChangeMessage
  | ObservationSubscriptionMessage
  | ObservationCancelMessage
  | ObservationEvidenceMessage
  | StepCommandMessage
  | StepCancelMessage
  | HeartbeatMessage
  | SidebarHandoffMessage
  | NavigateLinkMessage
  | CheckRequirementsMessage
  | RequirementResultMessage
  | FixRequirementMessage
  | FixResultMessage
  | StepCompleteMessage
  | StepProgressMessage
  | PairingChallengeMessage
  | PairingAcceptMessage;

// Distributively strip the envelope from every message kind, so the
// post() payload type stays derived from CrossTabMessage instead of a
// hand-maintained third union that drifts as kinds are added.
export type CrossTabPayload = CrossTabMessage extends infer M
  ? M extends CrossTabEnvelope
    ? Omit<M, keyof CrossTabEnvelope>
    : never
  : never;

// The controller→live message kinds that carry an ECDSA signature. The
// controller signs exactly these before posting and the live-tab executor
// requires a verified signature for exactly these before dispatch, so both
// sides MUST agree — this is the single source of truth they share.
export const SIGNED_MESSAGE_KINDS: ReadonlySet<CrossTabMessage['kind']> = new Set([
  'step-command',
  'step-cancel',
  'observation-subscribe',
  'observation-cancel',
  'check-requirements',
  'fix-requirement',
  'sidebar-handoff',
  'navigate-link',
]);

// Same-build assumption: the controller and live tabs are the same plugin
// build in the same browser/origin/session, so there is no protocol-version
// negotiation. Cross-version compatibility is not a goal; a mismatched build
// is out of scope. Requirement traffic is one concrete case: check-requirements
// can carry array-shaped guide requirements, and fix-requirement carries the
// same ConditionInput shape. Guide objectives stay local to the controller and
// never cross this wire. A dropped check falls back locally after 4s with
// tab-local tokens stripped; a dropped fix returns "No live tab responded", is
// not retried locally, and leaves the step blocked. See
// docs/developer/CROSS_TAB_CONTROLLER.md.

// Recognized interactive action verbs. Kept as a literal set (not derived
// from InteractiveAction) so the receive gate stays decoupled from the
// action type — #1063 swaps the wire action to a structural CrossTabAction.
const KNOWN_TARGET_ACTIONS: ReadonlySet<string> = new Set([
  'button',
  'highlight',
  'formfill',
  'navigate',
  'hover',
  'guided',
  'multistep',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasValidEnvelope(message: Record<string, unknown>): boolean {
  return (
    message.source === 'pathfinder' &&
    typeof message.senderId === 'string' &&
    typeof message.timestamp === 'number' &&
    typeof message.kind === 'string'
  );
}

function isValidStepCommand(message: Record<string, unknown>): boolean {
  if (message.phase !== 'show' && message.phase !== 'do') {
    return false;
  }
  if (typeof message.stepId !== 'string') {
    return false;
  }
  if (typeof message.runId !== 'string') {
    return false;
  }
  if (!isRecord(message.action)) {
    return false;
  }
  const action = message.action;
  if (
    message.startIndex !== undefined &&
    (!Number.isInteger(message.startIndex) ||
      (message.startIndex as number) < 0 ||
      !Array.isArray(action.internalActions) ||
      (message.startIndex as number) >= action.internalActions.length)
  ) {
    return false;
  }
  if (
    typeof action.refTarget !== 'string' ||
    typeof action.targetAction !== 'string' ||
    !KNOWN_TARGET_ACTIONS.has(action.targetAction) ||
    !isOptionalTargetState(action.targetState) ||
    (action.lazyRender !== undefined && typeof action.lazyRender !== 'boolean') ||
    !isOptionalString(action.scrollContainer) ||
    !isOptionalString(action.openGuide)
  ) {
    return false;
  }
  // Composite (guided/multistep) steps carry an ordered internalActions
  // sequence; every element is replayed as a DOM action on the live tab, so
  // each must itself carry a recognized verb — validate the whole array, not
  // just the composite envelope (T1 / #1068).
  if (action.internalActions !== undefined) {
    return (
      Array.isArray(action.internalActions) &&
      action.internalActions.every(
        (sub) =>
          isRecord(sub) &&
          typeof sub.targetAction === 'string' &&
          (KNOWN_TARGET_ACTIONS.has(sub.targetAction) ||
            (action.targetAction === 'guided' && sub.targetAction === 'noop')) &&
          isOptionalString(sub.refTarget) &&
          isOptionalString(sub.targetValue) &&
          isOptionalString(sub.targetComment) &&
          isOptionalTargetState(sub.targetState) &&
          (sub.lazyRender === undefined || typeof sub.lazyRender === 'boolean') &&
          isOptionalString(sub.scrollContainer) &&
          isOptionalString(sub.openGuide)
      )
    );
  }
  return true;
}

function isValidHeartbeat(message: Record<string, unknown>): boolean {
  return message.role === 'controller' || message.role === 'live';
}

function isValidSidebarHandoff(message: Record<string, unknown>): boolean {
  if (message.action !== 'close' && message.action !== 'reopen') {
    return false;
  }
  if (message.position === undefined) {
    return true;
  }
  if (!message.position || typeof message.position !== 'object' || Array.isArray(message.position)) {
    return false;
  }
  const position = message.position as Record<string, unknown>;
  return (
    typeof position.doc === 'string' &&
    position.doc.length > 0 &&
    position.doc.length <= 8192 &&
    typeof position.milestoneUrl === 'string' &&
    position.milestoneUrl.length > 0 &&
    position.milestoneUrl.length <= 8192 &&
    (position.trackId === undefined || (typeof position.trackId === 'string' && position.trackId.length <= 256))
  );
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isOptionalTargetState(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean' || typeof value === 'string';
}

const MAX_PAIRING_FIELD_LENGTH = 512;

// A real guide authors a handful of conditions, each a short token. The
// channel is same-origin and forgeable, and this walk runs before the
// signature gate, so bound both the arity and each element rather than
// iterating whatever a sender supplies.
const MAX_CONDITION_TOKENS = 32;
const MAX_CONDITION_TOKEN_LENGTH = 512;

function isBoundedString(value: unknown, maxLength: number): boolean {
  return typeof value === 'string' && value.length <= maxLength;
}

function isBoundedConditionInput(value: unknown): boolean {
  if (isBoundedString(value, MAX_CONDITION_TOKENS * MAX_CONDITION_TOKEN_LENGTH)) {
    return true;
  }
  return (
    Array.isArray(value) &&
    value.length <= MAX_CONDITION_TOKENS &&
    value.every((token) => isBoundedString(token, MAX_CONDITION_TOKEN_LENGTH))
  );
}

// check-requirements / fix-requirement are SIDE-EFFECTING on the live tab —
// the executor runs checkRequirements (DOM/URL probes) and dispatchFix
// (navigation / DOM mutation) against the authenticated document. They are the
// highest-risk surface in the protocol, so the controller-supplied fields that
// flow into those calls are validated field-by-field before dispatch.
function isValidCheckRequirements(message: Record<string, unknown>): boolean {
  return (
    typeof message.requestId === 'string' &&
    (message.passive === undefined || typeof message.passive === 'boolean') &&
    (message.allowCodaExecution === undefined || typeof message.allowCodaExecution === 'boolean') &&
    typeof message.stepId === 'string' &&
    isBoundedConditionInput(message.requirements) &&
    isOptionalString(message.targetAction) &&
    isOptionalString(message.refTarget) &&
    isOptionalString(message.targetValue)
  );
}

function isValidFixRequirement(message: Record<string, unknown>): boolean {
  return (
    typeof message.requestId === 'string' &&
    typeof message.stepId === 'string' &&
    isBoundedConditionInput(message.requirements) &&
    isOptionalString(message.fixType) &&
    isOptionalString(message.targetHref) &&
    isOptionalString(message.scrollContainer)
  );
}

// requirement-result / fix-result are replies the controller feeds into its
// requirements-state path; validate the reply shape so a malformed result can't
// resolve a pending request with garbage.
function isOptionalVerdict(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' && ['satisfied', 'unsatisfied', 'unavailable', 'invalid'].includes(value))
  );
}

function isValidRequirementResult(message: Record<string, unknown>): boolean {
  if (typeof message.requestId !== 'string' || typeof message.stepId !== 'string' || !isRecord(message.result)) {
    return false;
  }
  const result = message.result;
  return (
    typeof result.requirements === 'string' &&
    isOptionalVerdict(result.verdict) &&
    typeof result.pass === 'boolean' &&
    Array.isArray(result.error) &&
    result.error.every(
      (e) =>
        isRecord(e) &&
        typeof e.requirement === 'string' &&
        isOptionalVerdict(e.verdict) &&
        typeof e.pass === 'boolean' &&
        isOptionalString(e.error) &&
        isOptionalString(e.fixType) &&
        isOptionalString(e.targetHref) &&
        isOptionalString(e.scrollContainer) &&
        (e.canFix === undefined || typeof e.canFix === 'boolean')
    )
  );
}

function isValidFixResult(message: Record<string, unknown>): boolean {
  return typeof message.requestId === 'string' && typeof message.stepId === 'string' && typeof message.ok === 'boolean';
}

// step-complete is a live → controller reply: the live tab reports a composite
// finished so the controller can mark completion only when it actually ran. It
// triggers no DOM action, but it resolves a pending awaitStepComplete waiter, so
// validate the shape to keep a malformed reply from completing the wrong step.
function isValidStepComplete(message: Record<string, unknown>): boolean {
  return typeof message.stepId === 'string' && typeof message.runId === 'string' && typeof message.ok === 'boolean';
}

// step-progress is a live → controller reply: the live tab reports which internal
// action a composite is on so the controller can animate progress. It triggers no
// DOM action, but it drives a UI callback keyed by stepId, so validate the shape
// to keep a malformed reply from advancing the wrong step's progress.
function isValidStepProgress(message: Record<string, unknown>): boolean {
  return (
    typeof message.stepId === 'string' &&
    typeof message.runId === 'string' &&
    typeof message.index === 'number' &&
    typeof message.total === 'number' &&
    message.index >= 0 &&
    message.total >= 1 &&
    message.index <= message.total
  );
}

function isValidPairingChallenge(message: Record<string, unknown>): boolean {
  return (
    isBoundedString(message.sessionId, MAX_PAIRING_FIELD_LENGTH) &&
    isBoundedString(message.publicKeyB64, MAX_PAIRING_FIELD_LENGTH) &&
    isBoundedString(message.pairingId, MAX_PAIRING_FIELD_LENGTH) &&
    isBoundedString(message.pairingProof, MAX_PAIRING_FIELD_LENGTH)
  );
}

function isValidPairingAccept(message: Record<string, unknown>): boolean {
  return (
    isBoundedString(message.sessionId, MAX_PAIRING_FIELD_LENGTH) &&
    isBoundedString(message.pairingId, MAX_PAIRING_FIELD_LENGTH) &&
    isBoundedString(message.acceptProof, MAX_PAIRING_FIELD_LENGTH)
  );
}

// Per-kind validators — the single source of truth shared by the transport
// receive gate and the live-tab executor. Same-origin traffic is forgeable
// (the envelope alone proves nothing), so every side-effecting command is
// validated field-by-field against this table before dispatch. Each new
// message kind adds its case here on the branch that introduces it; the
// Record over CrossTabMessage['kind'] makes a missing case a compile error.
// The live tab only matches subscribed actions, so inert verbs that a step can
// still contain are accepted here without widening KNOWN_TARGET_ACTIONS.
const OBSERVABLE_TARGET_ACTIONS: ReadonlySet<string> = new Set([...KNOWN_TARGET_ACTIONS, 'noop', 'popout']);

function isValidObservationSubscription(message: Record<string, unknown>): boolean {
  return (
    (message.observeWorkflows === undefined || typeof message.observeWorkflows === 'boolean') &&
    isBoundedString(message.subscriptionId, 128) &&
    isBoundedString(message.guideKey, 4096) &&
    Number.isSafeInteger(message.generation) &&
    (message.generation as number) >= 0 &&
    Number.isSafeInteger(message.revision) &&
    (message.revision as number) >= 0 &&
    Array.isArray(message.steps) &&
    message.steps.length <= 256 &&
    message.steps.every(
      (step) =>
        isRecord(step) &&
        isBoundedString(step.id, 4096) &&
        Number.isSafeInteger(step.cursor) &&
        (step.epoch === undefined || (Number.isSafeInteger(step.epoch) && (step.epoch as number) >= 0)) &&
        Array.isArray(step.actions) &&
        step.actions.length <= 256 &&
        (step.cursor as number) >= 0 &&
        (step.cursor as number) <= step.actions.length &&
        step.actions.every(
          (action) =>
            isRecord(action) &&
            typeof action.targetAction === 'string' &&
            OBSERVABLE_TARGET_ACTIONS.has(action.targetAction) &&
            (action.refTarget === undefined || isBoundedString(action.refTarget, 4096)) &&
            (action.targetValue === undefined || isBoundedString(action.targetValue, 16384))
        )
    )
  );
}

const KIND_VALIDATORS: Record<CrossTabMessage['kind'], (message: Record<string, unknown>) => boolean> = {
  'step-command': isValidStepCommand,
  'step-cancel': (message) => typeof message.stepId === 'string' && typeof message.runId === 'string',
  'observation-subscribe': isValidObservationSubscription,
  'observation-cancel': (m) => isBoundedString(m.subscriptionId, 128),
  'observation-change': (m) => isBoundedString(m.subscriptionId, 128) && isBoundedString(m.guideKey, 4096),
  'observation-evidence': (m) =>
    isBoundedString(m.subscriptionId, 128) &&
    isBoundedString(m.guideKey, 4096) &&
    isBoundedString(m.id, 4096) &&
    Number.isSafeInteger(m.index) &&
    (m.index as number) >= 0 &&
    (m.index as number) < 256,
  heartbeat: isValidHeartbeat,
  'sidebar-handoff': isValidSidebarHandoff,
  'navigate-link': (message) => isBoundedString(message.url, 8192) && (message.url as string).length > 0,
  'check-requirements': isValidCheckRequirements,
  'requirement-result': isValidRequirementResult,
  'fix-requirement': isValidFixRequirement,
  'fix-result': isValidFixResult,
  'step-complete': isValidStepComplete,
  'step-progress': isValidStepProgress,
  'pairing-challenge': isValidPairingChallenge,
  'pairing-accept': isValidPairingAccept,
};

/**
 * Validate an inbound channel message against the per-kind table. Returns the
 * narrowed message when the envelope and the kind-specific shape are both
 * well-formed, or null otherwise. This is the authorization boundary for
 * cross-tab traffic — callers must not act on an unvalidated message.
 */
export function validateCrossTabMessage(message: unknown): CrossTabMessage | null {
  if (!isRecord(message) || !hasValidEnvelope(message)) {
    return null;
  }
  const validator = KIND_VALIDATORS[message.kind as CrossTabMessage['kind']];
  if (!validator || !validator(message)) {
    return null;
  }
  return message as unknown as CrossTabMessage;
}
