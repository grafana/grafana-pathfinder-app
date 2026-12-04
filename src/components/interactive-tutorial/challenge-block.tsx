/**
 * ChallengeBlock — CTF-style learning task rendered inside a Pathfinder guide.
 *
 * Lifecycle (see `ChallengeState`):
 *   idle → connecting → preparing → ready → checking → solved | failed-check | setup-failed
 *
 * The block runs `setupCommands` server-side in the sandbox VM after it
 * connects, then makes "Check my work" available. The ready file is written
 * as the last setup step, and the success criterion is evaluated with
 * `checkPostconditions` (the underlying `coda-exit-zero` check always gates on
 * that same file), so it cannot pass before setup completes — defense in depth
 * on top of the UI gating.
 */

import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { Button, Icon, useStyles2, Alert } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';

import { useTerminalContext } from '../../integrations/coda/TerminalContext';
import {
  codaConfigGateMessage,
  codaUnavailableMessage,
  useCodaSessionEligibility,
  useReportSandboxUnavailable,
  useCodaTerminalGate,
} from '../../integrations/coda/useCodaAvailability.hook';
import {
  codaRoleForbiddenMessage,
  execInSession,
  isRoleForbidden,
  isUnavailable,
  toCodaError,
  PATHFINDER_READY_FILE,
  type ExecResponse,
} from '../../integrations/coda/coda-api';
import type { ConditionInput } from '../../types/requirements.types';
import { useGuideRequirements, useStepChecker, validateInteractiveRequirements } from '../../requirements-manager';
import { useStepCompletion } from '../../global-state/completion-store';
import { useScopedCompletionStore } from '../../global-state/use-scoped-completion-store';
import { reportStepSkipped } from '../../lib/analytics';
import { assertExhaustive } from '../../lib/assert-exhaustive';
import { checkVerdict } from '../../lib/check-verdict';
import { conditionTokens } from '../../lib/condition-input';
import { testIds } from '../../constants/testIds';
import { getTrackedStepRootAttributes } from './tracked-step-root-attributes';

// The atomic temp+rename guarantees the gated coda-exit-zero check never
// sees a partially-written gate file. The path is shared with that check
// via PATHFINDER_READY_FILE — it used to be a hand-copy of a Go constant.
const SENTINEL_WRITE_COMMAND = `touch ${PATHFINDER_READY_FILE}.tmp && mv ${PATHFINDER_READY_FILE}.tmp ${PATHFINDER_READY_FILE}`;

// Module-level stable empty array used as the default for `setupCommands`.
// Defining the default inline (`setupCommands = []`) would mint a new array on
// every render, churning the `runSetup` callback and cascading remounts through
// the dependent useEffect. Frozen so an accidental mutation surfaces in dev.
const EMPTY_SETUP_COMMANDS = Object.freeze([]) as unknown as string[];

export type ChallengeState =
  'idle' | 'connecting' | 'preparing' | 'ready' | 'checking' | 'solved' | 'failed-check' | 'setup-failed';

const SANDBOX_SUBJECT = 'This challenge runs in a Coda sandbox VM';

export interface ChallengeHintProps {
  text: string;
}

export interface ChallengeBlockProps {
  title: string;
  brief: React.ReactNode;
  /**
   * Execution model. 'standard' runs against the user's Grafana (no VM, no
   * terminal, no setup phase — block renders with Check my work
   * immediately). 'coda' (default for back-compat) runs in a Coda VM with
   * the existing Start → connecting → preparing → ready flow.
   */
  mode?: 'coda' | 'standard';
  vmTemplate?: string;
  vmScenario?: string;
  vmApp?: string;
  /**
   * Deprecated. Use setupScript for new content. When both are present at
   * runtime, setupScript wins. Existing JSON guides with setupCommands still
   * work — the loop runs each command sequentially.
   */
  setupCommands?: string[];
  /** Bash script run as a single exec call on the remote shell. */
  setupScript?: string;
  successCriteria: string;
  hintLevels?: ChallengeHintProps[];
  failureMessage?: string;
  requirements?: ConditionInput;
  objectives?: ConditionInput;
  skippable?: boolean;

  stepId?: string;
  isEligibleForChecking?: boolean;
  onStepComplete?: (stepId: string) => void;
  stepIndex?: number;
  totalSteps?: number;
  sectionId?: string;
  sectionTitle?: string;
  disabled?: boolean;
  resetTrigger?: number;
}

let challengeCounter = 0;
let instanceCounter = 0;

const activeSessionHolders = new Map<string, Set<string>>();
const activeConnectingInstances = new Set<string>();

function registerSessionHolder(sessionId: string, instanceId: string): void {
  let holders = activeSessionHolders.get(sessionId);
  if (!holders) {
    holders = new Set();
    activeSessionHolders.set(sessionId, holders);
  }
  holders.add(instanceId);
}

function unregisterSessionHolder(sessionId: string, instanceId: string): void {
  const holders = activeSessionHolders.get(sessionId);
  if (holders) {
    holders.delete(instanceId);
    if (holders.size === 0) {
      activeSessionHolders.delete(sessionId);
    }
  }
}

function hasOtherSessionHolders(sessionId: string, instanceId: string): boolean {
  const holders = activeSessionHolders.get(sessionId);
  if (!holders) {
    return false;
  }
  for (const holder of holders) {
    if (holder !== instanceId) {
      return true;
    }
  }
  return false;
}

function registerConnectingInstance(instanceId: string): void {
  activeConnectingInstances.add(instanceId);
}

function unregisterConnectingInstance(instanceId: string): void {
  activeConnectingInstances.delete(instanceId);
}

function hasOtherConnectingInstances(instanceId: string): boolean {
  for (const id of activeConnectingInstances) {
    if (id !== instanceId) {
      return true;
    }
  }
  return false;
}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    padding: theme.spacing(2),
    marginBottom: theme.spacing(2),
    background: theme.colors.background.secondary,
  }),
  title: css({
    margin: 0,
    marginBottom: theme.spacing(1),
    fontSize: theme.typography.h4.fontSize,
    fontWeight: theme.typography.h4.fontWeight,
  }),
  brief: css({
    marginBottom: theme.spacing(2),
    '& p:last-child': { marginBottom: 0 },
  }),
  status: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    marginBottom: theme.spacing(1.5),
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
  }),
  failedCheck: css({
    display: 'flex',
    alignItems: 'flex-start',
    gap: theme.spacing(1),
    marginBottom: theme.spacing(1.5),
    padding: theme.spacing(1, 1.5),
    backgroundColor: theme.colors.warning.transparent,
    border: `1px solid ${theme.colors.warning.border}`,
    borderRadius: theme.shape.radius.default,
    color: theme.colors.text.primary,
    fontSize: theme.typography.bodySmall.fontSize,
    '& > svg': {
      flexShrink: 0,
      marginTop: '2px',
      color: theme.colors.warning.text,
    },
  }),
  requirementMessage: css({
    padding: theme.spacing(1),
    marginBottom: theme.spacing(1),
    backgroundColor: theme.colors.warning.transparent,
    borderRadius: theme.shape.radius.default,
    border: `1px solid ${theme.colors.warning.border}`,
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
  }),
  objectiveNote: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(1),
    marginBottom: theme.spacing(1),
    backgroundColor: theme.colors.info.transparent,
    borderRadius: theme.shape.radius.default,
    border: `1px solid ${theme.colors.info.border}`,
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
  }),
  actions: css({
    display: 'flex',
    gap: theme.spacing(1),
    alignItems: 'center',
    flexWrap: 'wrap',
  }),
  hints: css({
    marginTop: theme.spacing(2),
    paddingTop: theme.spacing(2),
    borderTop: `1px solid ${theme.colors.border.weak}`,
  }),
  hint: css({
    padding: theme.spacing(1, 1.5),
    marginBottom: theme.spacing(1),
    background: theme.colors.background.primary,
    borderLeft: `3px solid ${theme.colors.info.border}`,
    borderRadius: theme.shape.radius.default,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  hintIndex: css({
    fontWeight: theme.typography.fontWeightBold,
    color: theme.colors.info.text,
    marginRight: theme.spacing(0.5),
  }),
  solved: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    color: theme.colors.success.text,
    fontSize: theme.typography.body.fontSize,
    fontWeight: theme.typography.fontWeightMedium,
  }),
});

export const ChallengeBlock: React.FC<ChallengeBlockProps> = ({
  title,
  brief,
  mode = 'coda',
  vmTemplate,
  vmScenario,
  vmApp,
  setupCommands = EMPTY_SETUP_COMMANDS,
  setupScript,
  successCriteria,
  hintLevels = [],
  failureMessage,
  requirements,
  objectives,
  skippable = false,
  stepId: providedStepId,
  isEligibleForChecking = true,
  onStepComplete,
  stepIndex,
  totalSteps,
  sectionId,
  sectionTitle,
  disabled = false,
  resetTrigger,
}) => {
  const styles = useStyles2(getStyles);
  const terminalCtx = useTerminalContext();
  const terminalCtxRef = useRef(terminalCtx);
  useEffect(() => {
    terminalCtxRef.current = terminalCtx;
  }, [terminalCtx]);
  const codaGate = useCodaTerminalGate();
  const codaEligibility = useCodaSessionEligibility(codaGate !== 'disabled');
  useReportSandboxUnavailable(codaGate, codaEligibility, !!terminalCtx?.isTerminalRegistered, 'challenge');
  const { checkPostconditions, checkRequirements } = useGuideRequirements();

  const [generatedStepId] = useState(() => {
    challengeCounter += 1;
    return `challenge-${challengeCounter}`;
  });
  const stepId = providedStepId ?? generatedStepId;

  useMemo(() => {
    validateInteractiveRequirements({ requirements, stepId }, 'ChallengeBlock');
  }, [requirements, stepId]);

  const checker = useStepChecker({
    requirements,
    objectives: '',
    targetAction: 'noop',
    refTarget: '',
    stepId,
    isEligibleForChecking,
    skippable,
    sectionId,
  });
  const { resetStep: checkerResetStep } = checker;

  const isEnabled = checker.isEnabled && !disabled;

  // Standard-mode challenges have no provisioning step to opt into — the
  // brief and Check my work are visible immediately. Coda-mode challenges
  // start at idle so the learner clicks Start (which triggers terminal
  // open + setup script).
  const [state, setState] = useState<ChallengeState>(mode === 'standard' ? 'ready' : 'idle');
  const [errorDetail, setErrorDetail] = useState<string>('');
  const [hintsRevealed, setHintsRevealed] = useState(0);
  // Setup progress (current step / total) — surfaced in the status banner so
  // a slow setup (multiple commands, ~2-30s each) reads as progress rather
  // than a hang. Reset to null whenever runSetup re-enters.
  const [setupProgress, setSetupProgress] = useState<{ current: number; total: number } | null>(null);
  const setupStartedRef = useRef(false);
  // Cancellation flag checked by runSetup between commands. The in-flight
  // command still completes (we don't abort fetches mid-flight today) but no
  // subsequent commands run and the block returns to idle.
  const cancelRequestedRef = useRef(false);
  const setupRunIdRef = useRef(0);
  const checkRunIdRef = useRef(0);
  // Status the terminal had when the user clicked Start. We use this to
  // ignore a stale 'error' (or any other) status until the terminal has
  // observably transitioned in response to our openTerminal call — otherwise
  // clicking Try again after a credentials failure would immediately bail
  // back to setup-failed before the new connection attempt completes.
  const statusAtStartRef = useRef<string | undefined>(undefined);
  // The session that was live when Start was clicked. Setup must never run
  // against it: if this challenge asked for a different VM, openTerminal is
  // tearing it down and the SDK deletes it on the way out.
  const staleSessionIdRef = useRef<string | null>(null);
  const [instanceId] = useState(() => `ch-inst-${++instanceCounter}`);
  const provisionedSessionIdRef = useRef<string | null>(null);
  const setupSessionIdRef = useRef<string | null>(null);
  const heldSessionIdRef = useRef<string | null>(null);

  const claimSession = useCallback(
    (sessionId: string) => {
      if (heldSessionIdRef.current && heldSessionIdRef.current !== sessionId) {
        unregisterSessionHolder(heldSessionIdRef.current, instanceId);
      }
      heldSessionIdRef.current = sessionId;
      registerSessionHolder(sessionId, instanceId);
    },
    [instanceId]
  );

  const releaseSession = useCallback(() => {
    unregisterConnectingInstance(instanceId);
    if (heldSessionIdRef.current) {
      unregisterSessionHolder(heldSessionIdRef.current, instanceId);
      heldSessionIdRef.current = null;
    }
  }, [instanceId]);

  useEffect(() => {
    return () => {
      releaseSession();
    };
  }, [releaseSession]);

  // Liveness guard for handleStart's post-openTerminal continuation.
  // Unmounting does not cancel a pending `await terminalCtx.openTerminal(...)` —
  // the continuation resumes regardless of mount state — so this is the only
  // signal available to stop it from calling claimSession() and driving the
  // rest of the mounted lifecycle once the component is gone (#1896). Same
  // pattern as step-checker.hook.ts's isMountedRef: re-armed to true inside
  // the mount effect so a StrictMode double-invoke doesn't leave it stuck
  // false after the synthetic remount.
  // REACT: abort on unmount (R4)
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const { markStepCompleted } = useScopedCompletionStore();
  const { completed: storedCompleted, reason: storedReason } = useStepCompletion(stepId, sectionId);
  const isStandalone = !onStepComplete;
  const isCompleted = storedCompleted || state === 'solved';
  const isSkipped = storedReason === 'skipped';

  // Objectives are probed read-only here, never through the gating checker:
  // a satisfied objectives string on useStepChecker would SET_COMPLETED and
  // persist to this block's store key, solving the challenge without successCriteria.
  const [objectivesMet, setObjectivesMet] = useState(false);
  useEffect(() => {
    // coda-exit-zero: is excluded from the informational probe because
    // probing it would exec the author's command in the learner's VM outside
    // the Check my work flow — an informational check must never have side
    // effects. (See also B1/round-3 review: the same token is now rejected
    // outright in `requirements`, since only the challenge's own setup can
    // ever satisfy it there.)
    const safeObjectives = conditionTokens(objectives).filter((token) => !token.startsWith('coda-exit-zero:'));
    const isReadyForProbe =
      isEligibleForChecking &&
      isEnabled &&
      !isCompleted &&
      (mode === 'standard'
        ? state === 'ready' || state === 'failed-check'
        : (state === 'ready' || state === 'failed-check') &&
          terminalCtx?.status === 'connected' &&
          Boolean(terminalCtx?.sessionId) &&
          terminalCtx?.sessionId === setupSessionIdRef.current);

    if (!isReadyForProbe || safeObjectives.length === 0) {
      setObjectivesMet((prev) => (prev ? false : prev));
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const result = await checkRequirements({ requirements: safeObjectives, stepId, maxRetries: 0 });
        if (!cancelled) {
          setObjectivesMet(checkVerdict(result) === 'satisfied');
        }
      } catch {
        // Informational probe — a failed check leaves the normal flow untouched.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    objectives,
    stepId,
    checkRequirements,
    isEligibleForChecking,
    isEnabled,
    isCompleted,
    mode,
    state,
    terminalCtx?.status,
    terminalCtx?.sessionId,
  ]);

  const markComplete = useCallback(() => {
    if (storedCompleted) {
      return;
    }
    if (isStandalone) {
      markStepCompleted(stepId, sectionId, 'manual');
    }
    onStepComplete?.(stepId);
    // Dispatch the same completion event used by the rest of the engine so
    // sections, progress tracking, and analytics all see this as a normal
    // step completion.
    window.dispatchEvent(
      new CustomEvent('interactive-action-completed', {
        detail: { stepId, blockType: 'challenge', state: 'completed' },
      })
    );
  }, [storedCompleted, isStandalone, onStepComplete, stepId, markStepCompleted, sectionId]);

  const resetToIdle = useCallback(() => {
    setupRunIdRef.current++;
    checkRunIdRef.current++;
    setupStartedRef.current = false;
    provisionedSessionIdRef.current = null;
    setupSessionIdRef.current = null;
    releaseSession();
    setSetupProgress(null);
    setErrorDetail('');
    setState(mode === 'standard' ? 'ready' : 'idle');
  }, [mode, releaseSession]);

  // Handle reset trigger from parent section.
  /* eslint-disable react-hooks/set-state-in-effect -- Intentional: reset challenge state when parent section increments resetTrigger */
  useEffect(() => {
    if (resetTrigger && resetTrigger > 0) {
      cancelRequestedRef.current = false;
      setHintsRevealed(0);
      resetToIdle();
      if (checkerResetStep) {
        checkerResetStep({ skipStoreWrite: true });
      }
    }
  }, [resetTrigger]); // eslint-disable-line react-hooks/exhaustive-deps -- reset challenge state only when parent section increments resetTrigger
  /* eslint-enable react-hooks/set-state-in-effect */

  // Every exec is pinned to the session the caller resolved, never to whatever
  // the last render happened to hold: starting a challenge against a different
  // VM tears the live session down and provisions another, and the SDK deletes
  // the old one on the way out.
  const runExec = useCallback(async (sessionId: string, command: string, timeoutMs = 10000): Promise<ExecResponse> => {
    // Ungated: setup is what *writes* the gate, so it cannot wait on it.
    return execInSession(sessionId, { command, timeoutMs });
  }, []);

  const runSetup = useCallback(
    async (sessionId: string) => {
      if (setupStartedRef.current) {
        return;
      }
      setupStartedRef.current = true;
      cancelRequestedRef.current = false;
      unregisterConnectingInstance(instanceId);
      const runId = ++setupRunIdRef.current;
      setupSessionIdRef.current = sessionId;
      claimSession(sessionId);
      setState('preparing');

      const isAborted = () => runId !== setupRunIdRef.current || cancelRequestedRef.current;

      // Two paths: a single bash script (preferred, allows multi-line / heredocs
      // / control flow) or the legacy per-command array. setupScript wins when
      // both are set.
      const useScript = !!setupScript && setupScript.trim().length > 0;
      // +1 for the sentinel write that always follows successful setup.
      const totalStepsToRun = useScript ? 2 : setupCommands.length + 1;
      setSetupProgress({ current: 0, total: totalStepsToRun });
      try {
        if (useScript) {
          if (isAborted()) {
            return;
          }
          setSetupProgress({ current: 1, total: totalStepsToRun });
          // 120s timeout — apt-get / systemctl restart / service-startup waits
          // are realistic and need the headroom. Backend hard-caps at the same
          // value, so we just request it.
          const result = await runExec(sessionId, setupScript!, 120_000);
          if (isAborted()) {
            return;
          }
          if (result.exitCode !== 0) {
            setErrorDetail(`Setup script failed (exit ${result.exitCode}): ${result.stderr.trim().slice(0, 500)}`);
            setState('setup-failed');
            return;
          }
        } else {
          for (let i = 0; i < setupCommands.length; i++) {
            if (isAborted()) {
              return;
            }
            setSetupProgress({ current: i + 1, total: totalStepsToRun });
            const cmd = setupCommands[i]!;
            const result = await runExec(sessionId, cmd, 30000);
            if (isAborted()) {
              return;
            }
            if (result.exitCode !== 0) {
              setErrorDetail(
                `Setup command failed (exit ${result.exitCode}): ${cmd}\n${result.stderr.trim().slice(0, 500)}`
              );
              setState('setup-failed');
              return;
            }
          }
        }
        // Sentinel write — must be last. Once present, the gated coda-exit-zero
        // check is allowed to evaluate the author's success criterion.
        if (isAborted()) {
          return;
        }
        setSetupProgress({ current: totalStepsToRun, total: totalStepsToRun });
        const sentinel = await runExec(sessionId, SENTINEL_WRITE_COMMAND, 5000);
        if (isAborted()) {
          return;
        }
        if (sentinel.exitCode !== 0) {
          setErrorDetail(`Could not write readiness sentinel: ${sentinel.stderr.trim().slice(0, 500)}`);
          setState('setup-failed');
          return;
        }
        setSetupProgress(null);
        setState('ready');
      } catch (err) {
        if (isAborted()) {
          return;
        }
        // Branch on the backend's error code. The message is for display and
        // its wording is not a contract.
        const codaErr = toCodaError(err);
        let message: string;
        if (isRoleForbidden(codaErr)) {
          message = codaRoleForbiddenMessage();
        } else if (isUnavailable(codaErr)) {
          message = 'The sandbox service is unavailable. An administrator may need to finish setting it up.';
        } else if (codaErr.code === 'session_not_found') {
          message = 'The sandbox session is gone. Reconnect the terminal and try again.';
        } else {
          message = codaErr.message;
        }
        setErrorDetail(message);
        setState('setup-failed');
      }
    },
    [setupCommands, setupScript, runExec, claimSession, instanceId]
  );

  // Watch terminal status while we're trying to connect. When it goes live,
  // kick off setup. This effect reacts to an external system (the terminal
  // connection state owned by useTerminalLive), which is the legitimate use
  // of useEffect — setState here is the correct way to mirror that state
  // transition into the challenge's own lifecycle.
  /* eslint-disable react-hooks/set-state-in-effect -- Intentional: synchronize challenge state with external terminal connection lifecycle */
  useEffect(() => {
    if (state !== 'connecting') {
      return;
    }
    // Fail fast rather than wait on a connection that cannot arrive. Checked
    // here as well as on the click so that an availability probe still in
    // flight at click time resolves into an error, never a hang.
    const unavailable = codaUnavailableMessage(
      codaGate,
      codaEligibility,
      !!terminalCtx?.isTerminalRegistered,
      SANDBOX_SUBJECT
    );
    if (unavailable) {
      setErrorDetail(unavailable);
      setState('setup-failed');
      return;
    }
    // A connection that arrives without handleStart's await seeing it — the
    // panel registering late, an external reconnect — still has to start setup.
    if (terminalCtx?.status === 'connected') {
      if (!terminalCtx.sessionId) {
        setErrorDetail('No active sandbox session — the terminal is connected but reported no session id.');
        setState('setup-failed');
        return;
      }
      // Never against the session that was already live and connected at click time:
      // openTerminal may be replacing it, and the SDK deletes the one it replaces.
      if (statusAtStartRef.current === 'connected' && terminalCtx.sessionId === staleSessionIdRef.current) {
        return;
      }
      claimSession(terminalCtx.sessionId);
      if (terminalCtx.sessionId !== staleSessionIdRef.current) {
        provisionedSessionIdRef.current = terminalCtx.sessionId;
      }
      runSetup(terminalCtx.sessionId);
      return;
    }
    // Don't react to the status that was already current when the user
    // clicked Start/Try again — wait for it to change in response to our
    // openTerminal call. Otherwise a stale 'error' from a prior failed
    // attempt would cause Try again to immediately re-fail.
    if (terminalCtx?.status === statusAtStartRef.current) {
      return;
    }
    if (terminalCtx?.status === 'error') {
      // The terminal's own message names the actual cause — unregistered
      // backend, role floor, quota — so prefer it over a generic retry hint.
      setErrorDetail(terminalCtx.error || 'Could not start the challenge VM. Please try again.');
      setState('setup-failed');
    }
  }, [
    state,
    terminalCtx?.status,
    terminalCtx?.sessionId,
    terminalCtx?.error,
    terminalCtx?.isTerminalRegistered,
    codaGate,
    codaEligibility,
    runSetup,
    claimSession,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleStart = useCallback(async () => {
    if (disabled) {
      return;
    }
    if (!terminalCtx) {
      setErrorDetail('Terminal integration is not available.');
      setState('setup-failed');
      return;
    }
    const unavailable = codaUnavailableMessage(
      codaGate,
      codaEligibility,
      terminalCtx.isTerminalRegistered,
      SANDBOX_SUBJECT
    );
    if (unavailable) {
      setErrorDetail(unavailable);
      setState('setup-failed');
      return;
    }
    setErrorDetail('');
    setupStartedRef.current = false;
    cancelRequestedRef.current = false;
    statusAtStartRef.current = terminalCtx.status;
    const sessionIdBeforeStart = terminalCtx.sessionId;
    // The session the terminal holds right now is not ours to use: if this
    // challenge wants a different VM, openTerminal replaces it and the SDK
    // deletes it. The effect below must not start setup against it either.
    staleSessionIdRef.current = terminalCtx.sessionId;
    provisionedSessionIdRef.current = null;
    registerConnectingInstance(instanceId);
    setState('connecting');
    const vmOpts =
      vmTemplate || vmScenario || vmApp
        ? { template: vmTemplate || 'vm-aws', app: vmApp, scenario: vmScenario }
        : undefined;
    // Awaited rather than fire-and-forget: this resolves with the session that
    // actually ended up connected, which is the only id setup may run against.
    const nextSessionId = await terminalCtx.openTerminal(vmOpts);
    // Cancelled and unmounted are two different reasons to abandon this claim,
    // checked together: an explicit Cancel while still mounted, or having no
    // component left at all to claim on behalf of. Either way the ownership
    // and disconnect decision below is identical — only resetToIdle() (a UI
    // state update) depends on which one happened, since there is no mounted
    // component for it to update once isMountedRef.current is false.
    if (cancelRequestedRef.current || !isMountedRef.current) {
      const currentLiveSessionId = terminalCtxRef.current?.sessionId;
      const isProvisioner = Boolean(nextSessionId) && nextSessionId !== sessionIdBeforeStart;
      const isDifferentSession = Boolean(currentLiveSessionId) && currentLiveSessionId !== nextSessionId;
      const hasOther =
        (Boolean(nextSessionId) && hasOtherSessionHolders(nextSessionId!, instanceId)) ||
        hasOtherConnectingInstances(instanceId);
      if (isProvisioner && !isDifferentSession && !hasOther) {
        terminalCtxRef.current?.disconnect();
      }
      releaseSession();
      if (isMountedRef.current) {
        resetToIdle();
      }
      return;
    }
    if (nextSessionId) {
      claimSession(nextSessionId);
      if (nextSessionId !== sessionIdBeforeStart) {
        provisionedSessionIdRef.current = nextSessionId;
      }
      runSetup(nextSessionId);
    }
    // No session: the effect below reports the terminal's own reason, which
    // names the actual cause (unregistered backend, role floor, quota).
  }, [
    disabled,
    terminalCtx,
    codaGate,
    codaEligibility,
    vmTemplate,
    vmScenario,
    vmApp,
    runSetup,
    resetToIdle,
    claimSession,
    releaseSession,
    instanceId,
  ]);

  const handleCheckMyWork = useCallback(async () => {
    cancelRequestedRef.current = false;
    const runId = ++checkRunIdRef.current;
    setState('checking');
    setErrorDetail('');
    try {
      const result = await checkPostconditions({
        requirements: [successCriteria],
        allowCodaExecution: true,
        stepId,
        maxRetries: 0,
      });
      if (runId !== checkRunIdRef.current) {
        return;
      }
      if (result.pass) {
        setState('solved');
        markComplete();
      } else {
        const failure = result.error[0]?.error ?? 'Not solved yet.';
        setErrorDetail(failure);
        setState('failed-check');
      }
    } catch (err) {
      if (runId !== checkRunIdRef.current) {
        return;
      }
      // Unexpected pipeline failure (network blip, requirements bug). Surface it
      // as a failed check so the user can retry instead of being stuck on a
      // spinner with no action available.
      const message = err instanceof Error ? err.message : String(err);
      setErrorDetail(`Could not run the check: ${message}`);
      setState('failed-check');
    }
  }, [checkPostconditions, successCriteria, stepId, markComplete]);

  const handleRevealNextHint = useCallback(() => {
    setHintsRevealed((n) => Math.min(n + 1, hintLevels.length));
  }, [hintLevels.length]);

  const handleCancel = useCallback(() => {
    cancelRequestedRef.current = true;
    setupRunIdRef.current++;
    if (state === 'connecting' || state === 'preparing') {
      const liveSessionId = terminalCtxRef.current?.sessionId;
      const isOwner = Boolean(provisionedSessionIdRef.current) && provisionedSessionIdRef.current === liveSessionId;
      const hasOther =
        (Boolean(liveSessionId) && hasOtherSessionHolders(liveSessionId!, instanceId)) ||
        hasOtherConnectingInstances(instanceId);
      if (isOwner && !hasOther) {
        terminalCtxRef.current?.disconnect();
        provisionedSessionIdRef.current = null;
      }
    }
    resetToIdle();
  }, [state, resetToIdle, instanceId]);

  const markSkipped = checker.markSkipped;
  const handleSkip = useCallback(() => {
    if (isCompleted) {
      return;
    }
    const skipReason = state === 'failed-check' || state === 'setup-failed' ? 'after_failure' : 'user';
    handleCancel();
    markSkipped?.();
    reportStepSkipped(
      { targetAction: 'challenge', interactionLocation: 'challenge_block', skipReason },
      { stepId, stepIndex, totalSteps, sectionId, sectionTitle }
    );
    onStepComplete?.(stepId);
    window.dispatchEvent(
      new CustomEvent('interactive-action-completed', {
        detail: { stepId, blockType: 'challenge', state: 'completed' },
      })
    );
  }, [
    isCompleted,
    state,
    handleCancel,
    markSkipped,
    stepId,
    stepIndex,
    totalSteps,
    sectionId,
    sectionTitle,
    onStepComplete,
  ]);

  // Standard mode never touches Coda, so it must never see a Coda gate.
  const configGateMessage = mode === 'coda' ? codaConfigGateMessage(codaGate, codaEligibility, SANDBOX_SUBJECT) : null;

  // The spinner banner only renders for *in-progress* states. Terminal
  // states like failed-check get their own non-animated affordance — see
  // the failed-check render below.
  const statusBanner = (() => {
    switch (state) {
      case 'connecting':
        return 'Provisioning challenge VM…';
      case 'preparing':
        return setupProgress
          ? `Preparing your environment (step ${setupProgress.current} of ${setupProgress.total})…`
          : 'Preparing your environment…';
      case 'checking':
        return 'Checking your work…';
      case 'ready':
      case 'idle':
      case 'solved':
      case 'failed-check':
      case 'setup-failed':
        return null;
      default:
        assertExhaustive(state);
        return null;
    }
  })();

  if (isCompleted) {
    return (
      <div
        className={styles.container}
        {...getTrackedStepRootAttributes('challenge', stepId)}
        data-test-step-state="completed"
        data-testid={`challenge-block-${stepId}`}
      >
        <h4 className={styles.title}>{title}</h4>
        <div className={styles.brief}>{brief}</div>
        <div className={styles.solved}>
          <Icon name={isSkipped ? 'forward' : 'check-circle'} /> {isSkipped ? 'Challenge skipped' : 'Challenge solved'}
        </div>
      </div>
    );
  }

  return (
    <div
      className={styles.container}
      {...getTrackedStepRootAttributes('challenge', stepId)}
      data-test-step-state={state}
      data-testid={`challenge-block-${stepId}`}
    >
      <h4 className={styles.title}>{title}</h4>
      <div className={styles.brief}>{brief}</div>

      {objectivesMet && (
        <div className={styles.objectiveNote} data-testid={`challenge-objectives-note-${stepId}`}>
          <Icon name="info-circle" />
          <span>Objective already met — Check my work is still required to finish the challenge.</span>
        </div>
      )}

      {!checker.isEnabled && !isCompleted && checker.status !== 'idle' && (
        <div className={styles.requirementMessage} data-testid={`challenge-requirement-warning-${stepId}`}>
          {checker.explanation || 'Checking requirements…'}
        </div>
      )}

      {state === 'setup-failed' && (
        <Alert title="Could not start the challenge" severity="error">
          {errorDetail || 'Unknown setup failure.'}
        </Alert>
      )}

      {state === 'idle' && configGateMessage && (
        <Alert title="Sandbox not available" severity="warning">
          {configGateMessage}
        </Alert>
      )}

      {statusBanner && (
        <div className={styles.status}>
          <Icon name="fa fa-spinner" />
          <span>{statusBanner}</span>
        </div>
      )}

      {state === 'failed-check' && (
        <div className={styles.failedCheck} role="status" aria-live="polite">
          <Icon name="exclamation-triangle" />
          <div>{failureMessage || errorDetail || "The check didn't pass — adjust and try again."}</div>
        </div>
      )}

      {(setupScript || setupCommands.length > 0 || successCriteria.startsWith('coda-exit-zero:')) && (
        <details>
          <summary>Review challenge commands</summary>
          <p>
            Starting this challenge runs the setup commands. Check my work runs the verification command in your
            sandbox.
          </p>
          {(setupScript || setupCommands.length > 0) && (
            <>
              <strong>Setup</strong>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {setupScript?.trim() ? setupScript : setupCommands.join('\n')}
              </pre>
            </>
          )}
          {successCriteria.startsWith('coda-exit-zero:') && (
            <>
              <strong>Verification</strong>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {successCriteria.slice('coda-exit-zero:'.length)}
              </pre>
            </>
          )}
        </details>
      )}

      <div className={styles.actions}>
        {/* Start's job is to provision setup, which is what satisfies certain requirements (e.g. coda-exit-zero: depends on this block's own runSetup writing the ready file) — gating Start on isEnabled created a circular dependency for any requirement whose only path to true runs through Start itself. It still honors the parent-level disabled prop. */}
        {state === 'idle' && !configGateMessage && (
          <Button variant="primary" icon="play" onClick={handleStart} disabled={disabled}>
            Start challenge
          </Button>
        )}
        {state === 'ready' && (
          <Button variant="primary" icon="check" onClick={handleCheckMyWork} disabled={!isEnabled || disabled}>
            Check my work
          </Button>
        )}
        {state === 'failed-check' && (
          <Button variant="primary" icon="check" onClick={handleCheckMyWork} disabled={!isEnabled || disabled}>
            Check again
          </Button>
        )}
        {state === 'setup-failed' && (
          <Button variant="secondary" icon="sync" onClick={handleStart} disabled={!isEnabled || disabled}>
            Try again
          </Button>
        )}
        {mode === 'coda' &&
          (state === 'connecting' ||
            state === 'preparing' ||
            state === 'ready' ||
            state === 'checking' ||
            state === 'failed-check' ||
            state === 'setup-failed') && (
            <Button variant="secondary" icon="times" onClick={handleCancel}>
              Cancel
            </Button>
          )}
        {skippable &&
          !isCompleted &&
          checker.status !== 'idle' &&
          !checker.isSequentialBlock &&
          state !== 'connecting' &&
          state !== 'preparing' && (
            <Button
              size="sm"
              variant="secondary"
              fill="text"
              onClick={handleSkip}
              disabled={disabled}
              data-testid={testIds.interactive.skipButton(stepId)}
            >
              Skip
            </Button>
          )}
      </div>

      {hintLevels.length > 0 && (state === 'ready' || state === 'failed-check') && (
        <div className={styles.hints}>
          {hintLevels.slice(0, hintsRevealed).map((hint, idx) => (
            <div key={idx} className={styles.hint}>
              <span className={styles.hintIndex}>Hint {idx + 1}:</span>
              {hint.text}
            </div>
          ))}
          {hintsRevealed < hintLevels.length && (
            <Button size="sm" variant="secondary" icon="info-circle" onClick={handleRevealNextHint}>
              {hintsRevealed === 0 ? 'Show a hint' : 'Show next hint'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

ChallengeBlock.displayName = 'ChallengeBlock';

/** Reset the anonymous challenge counter (test/Storybook helper). */
export function resetChallengeCounter(): void {
  challengeCounter = 0;
  activeSessionHolders.clear();
  activeConnectingInstances.clear();
}

export function resetSessionHoldersForTest(): void {
  activeSessionHolders.clear();
  activeConnectingInstances.clear();
}
