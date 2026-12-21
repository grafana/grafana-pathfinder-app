import {
  guidedStepWaitMs,
  isControllerLocalAction,
  isGuidedLocalAction,
  SIGNED_MESSAGE_KINDS,
  toLiveTabSubsteps,
  validateCrossTabMessage,
  type RemoteRequirementError,
  type WireMirrors,
} from './cross-tab.types';
import type { CheckResultError } from './requirements.types';
import { JsonInteractiveActionSchema } from './json-guide.schema';

function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { source: 'pathfinder', senderId: 'sender-1', timestamp: 1, ...overrides };
}

describe('validateCrossTabMessage', () => {
  it('requires signed ordinary link navigation with a bounded URL', () => {
    expect(SIGNED_MESSAGE_KINDS.has('navigate-link')).toBe(true);
    const message = envelope({ kind: 'navigate-link', url: 'https://grafana.example/explore' });
    expect(validateCrossTabMessage(message)).toBe(message);
    for (const url of ['', undefined, 42, 'a'.repeat(8193)]) {
      expect(validateCrossTabMessage(envelope({ kind: 'navigate-link', url }))).toBeNull();
    }
  });

  it('accepts a well-formed step-command', () => {
    const message = envelope({
      kind: 'step-command',
      phase: 'do',
      stepId: 's1',
      runId: 'run-1',
      action: { targetAction: 'navigate', refTarget: '/dashboards', openGuide: 'bundled:guide' },
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it('rejects a step-command with a non-string openGuide', () => {
    const message = envelope({
      kind: 'step-command',
      phase: 'do',
      stepId: 's1',
      runId: 'run-1',
      action: { targetAction: 'navigate', refTarget: '/dashboards', openGuide: 42 },
    });

    expect(validateCrossTabMessage(message)).toBeNull();
  });

  it.each([0, 1])('accepts composite retry index %s', (startIndex) => {
    const message = envelope({
      kind: 'step-command',
      phase: 'do',
      stepId: 's1',
      runId: 'r1',
      startIndex,
      action: {
        targetAction: 'guided',
        refTarget: '',
        internalActions: [
          { targetAction: 'button', refTarget: '#one' },
          { targetAction: 'button', refTarget: '#two' },
        ],
      },
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it.each([-1, 0.5, 2, '1', null, NaN, Infinity])('rejects invalid composite retry index %s', (startIndex) => {
    expect(
      validateCrossTabMessage(
        envelope({
          kind: 'step-command',
          phase: 'do',
          stepId: 's1',
          runId: 'r1',
          startIndex,
          action: {
            targetAction: 'guided',
            refTarget: '',
            internalActions: [
              { targetAction: 'button', refTarget: '#one' },
              { targetAction: 'button', refTarget: '#two' },
            ],
          },
        })
      )
    ).toBeNull();
  });

  it.each([undefined, []])('rejects a retry index without any composite substeps (%s)', (internalActions) => {
    expect(
      validateCrossTabMessage(
        envelope({
          kind: 'step-command',
          phase: 'do',
          stepId: 's1',
          runId: 'r1',
          startIndex: 0,
          action: { targetAction: 'button', refTarget: '#one', internalActions },
        })
      )
    ).toBeNull();
  });

  it('accepts a step-cancel with both run identifiers', () => {
    const message = envelope({ kind: 'step-cancel', stepId: 's1', runId: 'r1' });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it.each([{ stepId: undefined }, { stepId: 1 }, { runId: undefined }, { runId: 1 }])(
    'rejects malformed step-cancel identifiers %j',
    (invalid) => {
      expect(
        validateCrossTabMessage(envelope({ kind: 'step-cancel', stepId: 's1', runId: 'r1', ...invalid }))
      ).toBeNull();
    }
  );

  it('accepts a well-formed heartbeat', () => {
    const message = envelope({ kind: 'heartbeat', role: 'live' });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it('accepts a launch-bound pairing challenge', () => {
    const message = envelope({
      kind: 'pairing-challenge',
      sessionId: 'session-1',
      publicKeyB64: 'public-key',
      pairingId: 'pairing-1',
      pairingProof: 'proof',
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it.each([
    ['non-object', 42],
    ['null', null],
    ['foreign source', { source: 'evil', senderId: 'x', timestamp: 1, kind: 'heartbeat', role: 'live' }],
    ['missing senderId', envelope({ senderId: undefined, kind: 'heartbeat', role: 'live' })],
    ['missing timestamp', { source: 'pathfinder', senderId: 'x', kind: 'heartbeat', role: 'live' }],
    ['unknown kind', envelope({ kind: 'exec-arbitrary' })],
    ['envelope only, no kind', envelope()],
  ])('rejects %s', (_label, message) => {
    expect(validateCrossTabMessage(message)).toBeNull();
  });

  it('rejects a step-command with an unrecognized targetAction', () => {
    const message = envelope({
      kind: 'step-command',
      phase: 'do',
      stepId: 's1',
      runId: 'run-1',
      action: { targetAction: 'exec', refTarget: '#x' },
    });
    expect(validateCrossTabMessage(message)).toBeNull();
  });

  it.each([
    [
      'bad phase',
      {
        kind: 'step-command',
        phase: 'destroy',
        stepId: 's1',
        runId: 'r1',
        action: { targetAction: 'button', refTarget: 'x' },
      },
    ],
    [
      'missing stepId',
      { kind: 'step-command', phase: 'do', runId: 'r1', action: { targetAction: 'button', refTarget: 'x' } },
    ],
    [
      'missing runId',
      { kind: 'step-command', phase: 'do', stepId: 's1', action: { targetAction: 'button', refTarget: 'x' } },
    ],
    ['non-object action', { kind: 'step-command', phase: 'do', stepId: 's1', runId: 'r1', action: 'button' }],
    [
      'missing refTarget',
      { kind: 'step-command', phase: 'do', stepId: 's1', runId: 'r1', action: { targetAction: 'button' } },
    ],
  ])('rejects a malformed step-command (%s)', (_label, partial) => {
    expect(validateCrossTabMessage(envelope(partial))).toBeNull();
  });

  it('accepts a composite step-command whose internalActions are all recognized', () => {
    const message = envelope({
      kind: 'step-command',
      phase: 'do',
      stepId: 's1',
      runId: 'run-1',
      action: {
        targetAction: 'guided',
        refTarget: '',
        internalActions: [
          { targetAction: 'highlight', refTarget: '#a' },
          { targetAction: 'button', refTarget: 'Save' },
        ],
      },
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it.each([
    [
      'an internal action with an unrecognized verb',
      {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [
          { targetAction: 'highlight', refTarget: '#a' },
          { targetAction: 'exec', refTarget: '#x' },
        ],
      },
    ],
    ['a non-array internalActions', { targetAction: 'guided', refTarget: '', internalActions: 'highlight' }],
    ['a non-object internal action', { targetAction: 'guided', refTarget: '', internalActions: ['highlight'] }],
    [
      'an internal action with a non-string refTarget',
      { targetAction: 'guided', refTarget: '', internalActions: [{ targetAction: 'highlight', refTarget: 123 }] },
    ],
    [
      'an internal action with a non-string targetValue',
      {
        targetAction: 'multistep',
        refTarget: '',
        internalActions: [{ targetAction: 'formfill', refTarget: '#a', targetValue: 5 }],
      },
    ],
  ])('rejects a composite step-command with %s', (_label, action) => {
    expect(
      validateCrossTabMessage(envelope({ kind: 'step-command', phase: 'do', stepId: 's1', runId: 'run-1', action }))
    ).toBeNull();
  });

  it('rejects a heartbeat with an invalid role', () => {
    expect(validateCrossTabMessage(envelope({ kind: 'heartbeat', role: 'admin' }))).toBeNull();
  });

  it('rejects a pairing challenge without a launch proof', () => {
    expect(
      validateCrossTabMessage(envelope({ kind: 'pairing-challenge', sessionId: 'session-1', publicKeyB64: 'public' }))
    ).toBeNull();
  });

  it('accepts a sidebar-handoff with a known action and rejects others', () => {
    expect(validateCrossTabMessage(envelope({ kind: 'sidebar-handoff', action: 'close' }))).not.toBeNull();
    expect(validateCrossTabMessage(envelope({ kind: 'sidebar-handoff', action: 'reopen' }))).not.toBeNull();
    expect(validateCrossTabMessage(envelope({ kind: 'sidebar-handoff', action: 'detonate' }))).toBeNull();
    expect(validateCrossTabMessage(envelope({ kind: 'sidebar-handoff' }))).toBeNull();
  });

  it.each([
    null,
    [],
    {},
    { doc: 7, milestoneUrl: 'backend-guide:one' },
    { doc: 'backend-guide:path', milestoneUrl: 'backend-guide:one', trackId: false },
  ])('rejects malformed reader positions (%j)', (position) => {
    expect(validateCrossTabMessage(envelope({ kind: 'sidebar-handoff', action: 'reopen', position }))).toBeNull();
  });

  it('accepts a well-formed step-complete', () => {
    const message = envelope({ kind: 'step-complete', stepId: 's1', runId: 'run-1', ok: true });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it('rejects a step-complete missing runId', () => {
    expect(validateCrossTabMessage(envelope({ kind: 'step-complete', stepId: 's1', ok: true }))).toBeNull();
  });

  it('accepts a well-formed step-progress', () => {
    const message = envelope({ kind: 'step-progress', stepId: 's1', runId: 'run-1', index: 0, total: 3 });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it('rejects a step-progress missing runId', () => {
    expect(validateCrossTabMessage(envelope({ kind: 'step-progress', stepId: 's1', index: 0, total: 3 }))).toBeNull();
  });

  it.each([
    ['index below zero', { index: -1, total: 3 }],
    ['total below one', { index: 0, total: 0 }],
    ['index past total', { index: 4, total: 3 }],
  ])('rejects a step-progress with %s', (_label, bounds) => {
    expect(
      validateCrossTabMessage(envelope({ kind: 'step-progress', stepId: 's1', runId: 'run-1', ...bounds }))
    ).toBeNull();
  });

  it('accepts a well-formed requirement-result', () => {
    const message = envelope({
      kind: 'requirement-result',
      requestId: 'req-1',
      stepId: 's1',
      result: { requirements: 'navmenu-open', pass: false, error: [{ requirement: 'navmenu-open', pass: false }] },
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it.each([
    ['a non-object error element', { requirements: 'x', pass: false, error: ['boom'] }],
    ['an error element missing pass', { requirements: 'x', pass: false, error: [{ requirement: 'x' }] }],
    [
      'an error element with a non-string fixType',
      { requirements: 'x', pass: false, error: [{ requirement: 'x', pass: false, fixType: 7 }] },
    ],
  ])('rejects a requirement-result with %s', (_label, result) => {
    expect(
      validateCrossTabMessage(envelope({ kind: 'requirement-result', requestId: 'req-1', stepId: 's1', result }))
    ).toBeNull();
  });
});

describe('RemoteRequirementError wire mirror', () => {
  // Compile-time guard for the deliberate re-statement in cross-tab.types.ts:
  // if CheckResultError and the wire type diverge by a field, a key, or the
  // required/optional-ness of a key, this stops compiling and forces a
  // conscious decision about the wire contract. `WireMirrors` is stricter than
  // plain mutual assignability, which cannot see an optional-only difference.
  it('mirrors CheckResultError exactly, optional fields included', () => {
    const errorMirrorIsExact: WireMirrors<RemoteRequirementError, CheckResultError> = true;
    const local: CheckResultError = { requirement: 'r', pass: true };
    const wire: RemoteRequirementError = local;
    const back: CheckResultError = wire;
    expect(errorMirrorIsExact).toBe(true);
    expect(back).toBe(local);
  });
});

describe('condition array transport', () => {
  it('accepts intact condition arrays', () => {
    const message = envelope({
      kind: 'check-requirements',
      requestId: 'r',
      stepId: 's',
      requirements: ['has-dashboard-named:CPU, memory'],
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });
  it('rejects non-string condition entries', () => {
    expect(
      validateCrossTabMessage(
        envelope({ kind: 'check-requirements', requestId: 'r', stepId: 's', requirements: ['is-admin', {}] })
      )
    ).toBeNull();
  });

  // The walk runs before the executor's signature gate, so a forged message
  // must not be able to make it iterate an unbounded payload.
  it.each(['check-requirements', 'fix-requirement'] as const)('bounds condition arity on %s', (kind) => {
    expect(
      validateCrossTabMessage(
        envelope({ kind, requestId: 'r', stepId: 's', requirements: new Array(32).fill('is-admin') })
      )
    ).not.toBeNull();
    expect(
      validateCrossTabMessage(
        envelope({ kind, requestId: 'r', stepId: 's', requirements: new Array(33).fill('is-admin') })
      )
    ).toBeNull();
  });

  it.each(['check-requirements', 'fix-requirement'] as const)('bounds each condition token on %s', (kind) => {
    expect(
      validateCrossTabMessage(envelope({ kind, requestId: 'r', stepId: 's', requirements: ['a'.repeat(512)] }))
    ).not.toBeNull();
    expect(
      validateCrossTabMessage(envelope({ kind, requestId: 'r', stepId: 's', requirements: ['a'.repeat(513)] }))
    ).toBeNull();
  });

  it('bounds the legacy comma-separated string form too', () => {
    const kind = 'check-requirements';
    expect(
      validateCrossTabMessage(envelope({ kind, requestId: 'r', stepId: 's', requirements: 'a'.repeat(16384) }))
    ).not.toBeNull();
    expect(
      validateCrossTabMessage(envelope({ kind, requestId: 'r', stepId: 's', requirements: 'a'.repeat(16385) }))
    ).toBeNull();
  });
});

describe('observation message validation', () => {
  const subscription = (steps: unknown) =>
    envelope({
      kind: 'observation-subscribe',
      generation: 1,
      subscriptionId: 'sub-1',
      guideKey: 'bundled:guide',
      revision: 0,
      steps,
    });

  it('accepts only boolean workflow observation flags, with omission supported for older peers', () => {
    for (const observeWorkflows of [undefined, false, true]) {
      expect(validateCrossTabMessage({ ...subscription([]), observeWorkflows })).not.toBeNull();
    }
    for (const observeWorkflows of ['true', 1, null, []]) {
      expect(validateCrossTabMessage({ ...subscription([]), observeWorkflows })).toBeNull();
    }
  });

  it('accepts pending steps that still contain inert noop and popout actions', () => {
    const message = subscription([
      { id: 'info', cursor: 0, actions: [{ targetAction: 'noop' }] },
      { id: 'dock', cursor: 0, actions: [{ targetAction: 'popout', targetValue: 'floating' }] },
      { id: 'save', cursor: 0, actions: [{ targetAction: 'button', refTarget: 'Save' }] },
    ]);
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it('accepts a non-negative integer reset epoch on a step', () => {
    const message = subscription([{ id: 's', cursor: 0, epoch: 7, actions: [{ targetAction: 'noop' }] }]);
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it.each([
    ['an unknown action verb', [{ id: 's', cursor: 0, actions: [{ targetAction: 'execute' }] }]],
    ['a cursor past the last action', [{ id: 's', cursor: 2, actions: [{ targetAction: 'button', refTarget: 'a' }] }]],
    ['a negative cursor', [{ id: 's', cursor: -1, actions: [{ targetAction: 'button', refTarget: 'a' }] }]],
    ['a fractional epoch', [{ id: 's', cursor: 0, epoch: 1.5, actions: [{ targetAction: 'noop' }] }]],
    ['a negative epoch', [{ id: 's', cursor: 0, epoch: -1, actions: [{ targetAction: 'noop' }] }]],
    ['too many steps', Array.from({ length: 257 }, (_, i) => ({ id: `s${i}`, cursor: 0, actions: [] }))],
  ])('rejects a subscription with %s', (_name, steps) => {
    expect(validateCrossTabMessage(subscription(steps))).toBeNull();
  });

  it('bounds cancel, change and evidence identifiers', () => {
    expect(validateCrossTabMessage(envelope({ kind: 'observation-cancel', subscriptionId: 'sub-1' }))).not.toBeNull();
    expect(
      validateCrossTabMessage(envelope({ kind: 'observation-cancel', subscriptionId: 'x'.repeat(129) }))
    ).toBeNull();
    expect(
      validateCrossTabMessage(envelope({ kind: 'observation-change', subscriptionId: 'sub-1', guideKey: 'g' }))
    ).not.toBeNull();
    const evidence = { kind: 'observation-evidence', subscriptionId: 'sub-1', guideKey: 'g', id: 'step' };
    expect(validateCrossTabMessage(envelope({ ...evidence, index: 0 }))).not.toBeNull();
    expect(validateCrossTabMessage(envelope({ ...evidence, index: 256 }))).toBeNull();
    expect(validateCrossTabMessage(envelope({ ...evidence, index: 1.5 }))).toBeNull();
  });

  it('accepts only a boolean command execution opt-in', () => {
    const check = { kind: 'check-requirements', requestId: 'r1', stepId: 's1', requirements: ['coda-exit-zero:true'] };
    expect(validateCrossTabMessage(envelope({ ...check, allowCodaExecution: true }))).not.toBeNull();
    expect(validateCrossTabMessage(envelope({ ...check, allowCodaExecution: false }))).not.toBeNull();
    expect(validateCrossTabMessage(envelope({ ...check, allowCodaExecution: 'true' }))).toBeNull();
  });

  it('accepts only a boolean passive flag on check-requirements', () => {
    const check = { kind: 'check-requirements', requestId: 'r1', stepId: 's1', requirements: ['exists-reftarget'] };
    expect(validateCrossTabMessage(envelope({ ...check, passive: true }))).not.toBeNull();
    expect(validateCrossTabMessage(envelope({ ...check, passive: 'yes' }))).toBeNull();
  });
});

describe('guidedStepWaitMs', () => {
  it('never waits less than the default step wait', () => {
    expect(guidedStepWaitMs(0)).toBe(15 * 60_000);
    expect(guidedStepWaitMs(2)).toBe(15 * 60_000);
  });

  it('covers the live tab budget plus slack for each substep left', () => {
    expect(guidedStepWaitMs(8)).toBe(8 * 130_000);
    expect(guidedStepWaitMs(20)).toBe(20 * 130_000);
  });
});

describe('controller-local actions', () => {
  const verbs = JsonInteractiveActionSchema.options;
  const liveVerbs = verbs.filter((verb) => !isControllerLocalAction(verb));

  it('keeps exactly noop and popout on the controller', () => {
    expect(verbs.filter(isControllerLocalAction)).toEqual(['noop', 'popout']);
  });

  it('drops controller-local substeps, strips requirements and keeps the authored index of the rest', () => {
    const posted = toLiveTabSubsteps([
      { targetAction: 'noop', targetComment: 'Intro' },
      { targetAction: 'button', refTarget: '#a', requirements: 'exists-reftarget' },
      { targetAction: 'popout', targetValue: 'floating' },
      { targetAction: 'highlight', refTarget: '#b' },
    ]);
    expect(posted.actions).toEqual([
      { targetAction: 'button', refTarget: '#a' },
      { targetAction: 'highlight', refTarget: '#b' },
    ]);
    expect(posted.authoredIndex).toEqual([1, 3]);
  });

  it('takes the local rule from the caller so guided can keep noop', () => {
    const posted = toLiveTabSubsteps(
      [
        { targetAction: 'noop', targetComment: 'Intro' },
        { targetAction: 'popout', targetValue: 'floating' },
        { targetAction: 'button', refTarget: '#a' },
      ],
      isGuidedLocalAction
    );
    expect(posted.actions.map((action) => action.targetAction)).toEqual(['noop', 'button']);
    expect(posted.authoredIndex).toEqual([0, 2]);
  });

  it.each([
    ['multistep', isControllerLocalAction, liveVerbs],
    ['guided', isGuidedLocalAction, verbs.filter((verb) => !isGuidedLocalAction(verb))],
  ])('the receive gate accepts every schema verb a %s posts', (composite, isLocal, expected) => {
    const posted = toLiveTabSubsteps(
      verbs.map((verb) => ({ targetAction: verb, refTarget: '#x' })),
      isLocal
    );
    expect(posted.actions.map((action) => action.targetAction)).toEqual(expected);
    const message = envelope({
      kind: 'step-command',
      phase: 'do',
      stepId: 's1',
      runId: 'run-1',
      action: { targetAction: composite, refTarget: '', internalActions: posted.actions },
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });

  it.each(liveVerbs)('the receive gate accepts a top-level %s step', (verb) => {
    const message = envelope({
      kind: 'step-command',
      phase: 'do',
      stepId: 's1',
      runId: 'run-1',
      action: { targetAction: verb, refTarget: '#x' },
    });
    expect(validateCrossTabMessage(message)).toBe(message);
  });
});
