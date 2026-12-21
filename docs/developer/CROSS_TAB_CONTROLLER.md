# Two-tab interactive controller

The interactive controller lets a guide popped out into its own browser tab
**drive interactivity in the original Grafana tab**. You read the guide on (say)
a second monitor and click "Show me" / "Do it" there; the highlight or action
runs against the live Grafana in the first tab.

It reuses the full-screen guide-reader overlay: same overlay, but in controller
mode the step controls stay visible and route their actions over a cross-tab
channel instead of executing locally. (The overlay defaults to a non-driving
`interactive` mode; controller mode is an explicit opt-in via `?controller=1`.)

## How a user reaches it

The docs content-meta toolbar shows an **Interactive** button for guides with no
public doc page (`backend-guide:` / `api:` / interactive-learning packages —
`pickControllerTabOpenAction`). It opens a same-origin tab at
`/?doc=<guide>&controller=1`. Being same-origin, the new tab inherits the Grafana
session via cookies.

## Data flow

```
Controller tab (?controller=1)                Live Grafana tab (normal load)
──────────────────────────────                ──────────────────────────────
GuideReaderOverlay mode="controller"          module.tsx normal path
  └ ControllerChannelProvider                   └ installLiveTabExecutor()
      step click → emit step-command ───►  BroadcastChannel  ───► run via interactive-engine
      heartbeat (controller)  ───────────► 'pathfinder-cross-tab' ──► ack heartbeat (live)
      connection badge  ◄──────────────────────────────────────────┘
```

- **Same browser, same profile only.** `BroadcastChannel` is scoped to one
  browser profile. A different browser, profile, or device would need the WebRTC
  transport used by Workshop / Live Sessions, not this one.
- The controller tab short-circuits in `module.tsx` and never installs the
  executor; only the normal (live) load does.

## Key files by layer

| Concern                        | File                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Deep-link param `controller=1` | `src/utils/pathfinder-search-params.ts`                                                                                           |
| Mount the controller overlay   | `src/module.tsx` (`?controller=1` short-circuit)                                                                                  |
| Overlay + status badge         | `src/components/guide-reader/GuideReaderOverlay.tsx`                                                                              |
| "Interactive" affordance       | `src/components/docs-panel/utils/controller-tab-open-action.ts` (`pickControllerTabOpenAction`), `DocsPanelContentArea.tsx`       |
| Interactive mode enum          | `src/global-state/interactive-mode-context.ts` (`InteractiveMode`, `useInteractiveMode`)                                          |
| Transport                      | `src/lib/cross-tab-transport.ts` (`CrossTabTransport`)                                                                            |
| Message protocol               | `src/types/cross-tab.types.ts`                                                                                                    |
| Controller emit + presence     | `src/global-state/controller-channel.tsx` (`ControllerChannelProvider`, `useControllerChannel`)                                   |
| Per-step emit                  | `interactive-step.tsx`, `interactive-multi-step.tsx`, `interactive-guided.tsx` (handlers branch on `useInteractiveMode()`)        |
| Requirement round-trip         | `src/requirements-manager/step-checker.hook.ts` (controller branch), `controller-requirements.ts` (tab-local + guide-scoped sets) |
| Live-tab executor              | `src/integrations/cross-tab/live-tab-executor.ts` (`installLiveTabExecutor`: replay, requirement eval, remote fix)                |

## Message protocol

`CrossTabMessage` (`types/cross-tab.types.ts`) is a discriminated union sent over
the `pathfinder-cross-tab` channel. Every message carries an envelope
(`source: 'pathfinder'`, a per-tab `senderId` used to drop self-echoes, and a
`timestamp`):

- `step-command` — `{ phase: 'show' | 'do', stepId, runId, startIndex?, action: { targetAction, refTarget, targetValue?, targetState?, targetComment?, lazyRender?, scrollContainer?, openGuide?, internalActions? } }`.
  `targetState` carries an authored `targetstate` through to the live tab so
  toggle actions converge on the requested state instead of clicking blindly.
  Composite steps carry their ordered sub-actions in `internalActions`; the
  wire shape is derived from `InternalAction` and omits only `requirements`,
  which the controller gates separately. A
  `multistep` replays with staged pacing (see [Replay pacing](#replay-pacing));
  a `guided` step runs through the live tab's `GuidedHandler` instead — it
  highlights each target and waits for the user.
- `step-cancel` — `{ stepId, runId }`, a signed controller → live command that
  aborts the matching run without waiting behind the execution queue.
- `step-complete` — `{ stepId, runId, ok }`, live → controller, acknowledges
  simple and composite actions. The controller registers its waiter before
  sending and normally completes only after success and any post-verification.
  Simple actions wait up to 30 seconds; composite actions wait up to 15 minutes.
  A negative acknowledgement is an action failure, distinct from an acknowledgement
  timeout. Explicit `completeEarly` Do it actions complete on dispatch without an
  acknowledgement waiter, timeout cancellation, or post-verification gate;
  authored objectives still gate that completion.
- `step-progress` — `{ stepId, runId, index, total }`, live → controller, reports which
  internal action a composite is replaying so the controller can animate per-step
  progress while it runs on the live tab. `runId` prevents a late reply from a
  previous run of the same step from settling or updating the current run.
- `heartbeat` — `{ role: 'controller' | 'live' }`
- `pairing-challenge` / `pairing-accept` — the authenticated launch handshake
  that binds the controller session to one live tab.
- `navigate-link` — `{ url }`, a signed controller → live request for an ordinary guide hyperlink.
  Only same-origin HTTP(S) destinations passing the internal navigation policy are opened in the main tab.
  The link sends no explicit step-completion message. With passive completion enabled, its resulting navigation can complete an eligible pending navigate step whose destination matches. External links, fragment links, downloads, and modified clicks retain their normal behavior.
- `sidebar-handoff` — `{ action: 'close' | 'reopen', position?: { doc, milestoneUrl, trackId? } }`, transfers ownership of
  the sidebar while the controller is active.
- `check-requirements` / `requirement-result` — the requirement round-trip
  (controller → live → controller), correlated by `requestId`. `passive: true`
  marks a passive completion check: the live tab evaluates it as a postcondition
  with no retries and answers `unavailable` while it is hidden.
- `observation-subscribe` — `{ generation, subscriptionId, guideKey, revision, steps: [{ id, cursor, epoch?, actions }] }`,
  a signed controller → live command that installs passive matchers for the
  steps the controller is waiting on, in the order a shared action should
  credit them; the live tab reports a match for the first step only. Each
  action carries only `targetAction`, `refTarget` and `targetValue`. The controller batches
  coordinator changes over 50 milliseconds and re-sends every 2 seconds; the live tab drops a subscription
  it has not heard about for 6 seconds, ignores a lower `generation` for the
  same session, and accepts the inert `noop` and `popout` actions without
  widening `KNOWN_TARGET_ACTIONS`. Within one subscription the live tab may run
  ahead of the sent cursor for up to 3 seconds after reporting an action, while
  the controller applies it; after that it takes the sent cursor, so a report
  the controller dropped or rejected means repeating the action rather than a
  stalled step. A new `epoch` means that step was reset, so the live tab takes
  the sent cursor and ignores fields the reader touched before it.
- `observation-cancel` — `{ subscriptionId }`, signed controller → live; a
  guide reset, reconnect and unmount cancel the old subscription. A single
  step or section reset keeps it and changes only that step's `epoch`.
- `observation-evidence` — `{ subscriptionId, guideKey, id, index }`, live →
  controller, reports that the reader performed action `index` of step `id`.
  Only identifiers cross the channel; input values and DOM content stay in the
  live tab.
- `observation-change` — `{ subscriptionId, guideKey }`, live → controller,
  asks the controller to recheck objectives after a click, input, change or
  navigation in the live tab.

An intentional surface handoff also carries partial action cursors, and the ids
of steps the reader acted on (so shared-action priority survives), through the
`pathfinder-observation-handoff` localStorage key, a one-use record that expires
after 10 seconds.

- `fix-requirement` / `fix-result` — a "Fix this" routed to the live tab,
  correlated by `requestId`.

The transport degrades to a no-op where `BroadcastChannel` is unavailable. The
provider is inert until a tab actually drives one; the executor, however, is a
DOM sink and is **not** unconditionally safe to install — see the trust model.

## Entry gate and mount policy

Both the controller overlay (`?controller=1` path) and the live-tab executor install are gated on two conditions: the `enableTwoTabController` admin setting (plugin config → Interactive features, default **on**), and `pathfinderEnabled` (the `pathfinder.enabled` kill-switch) — the same policy that controls whether the main Pathfinder sidebar mounts. Admins can turn the feature off; an explicitly saved off preference overrides the default. The kill-switch keeps it aligned with the rest of the plugin. Because the executor drives the user's authenticated Grafana DOM, it must follow the same mount gate as the rest of the plugin.

## Security / trust model

> **Reviewing a change in this subsystem?** The `cross-tab-controller` concern in
> [`docs/design/CONCERN_DETAILS.md`](../design/CONCERN_DETAILS.md) is the canonical review checklist
> for these files. It fires on any single touch of the cross-tab files and enumerates
> the trust invariants below — signed commands, gesture-to-accept pairing, the per-kind
> validation gate, and the `enableTwoTabController` default-on one-way door — that a
> reviewer must confirm before merge.

`BroadcastChannel` is shared by every script running on the same origin, so a
message on `pathfinder-cross-tab` is **not** proof it came from a Pathfinder
controller — a compromised co-plugin, a panel/datasource XSS, or a browser
extension content script could forge one. The live-tab executor turns messages
into real actions (navigate, button clicks, form fills) against the user's
authenticated Grafana, so a forged message that reached the executor sink could
drive that Grafana. The controller→live command path is therefore
**authenticated**, not merely validated:

- **Launch binding.** The live tab mints a one-time launch
  (`pairingId` + HMAC secret + 6-digit code) and embeds it in the controller
  tab's URL fragment when it opens the tab (`createControllerPairingLaunch`,
  `buildControllerPairingHash`). The controller proves it holds that secret with
  an HMAC over the canonical challenge `{pairingId, publicKeyB64, sessionId}`.
  The live tab accepts a challenge only when it matches a registered, unexpired
  launch — a wrong secret, a mutated `sessionId`/`publicKeyB64`, or an unknown
  `pairingId` is dropped (`pairing-manager.ts`). The reverse `pairing-accept`
  carries an HMAC over `{pairingId, sessionId, liveTabId}` keyed by the same
  launch secret, so the controller binds its pairing slot only to an accept it
  can attribute to the launched tab — a forged accept (`sessionId` is readable
  off the wire) can't take the slot.
- **Per-session keypair.** The controller generates a **non-extractable** ECDSA
  P-256 keypair per session; only the public key crosses the wire
  (`cross-tab-crypto.ts`). Authority to drive the live tab _is_ possession of
  that private key, which lives only in the controller tab's memory and is
  unrecoverable once that tab closes.
- **Consent gesture.** Pairing is accepted only on a trusted user gesture on the
  live tab (`acceptSession(..., trustedGesture)`); a programmatic or untrusted
  accept does nothing. Competing valid challenges fail closed (the prompt is
  cleared and both launches revoked); a rejected session stays suppressed; an
  expired pending challenge can be retried.
- **Signed commands.** Every side-effecting message — `step-command`, `step-cancel`,
  `check-requirements`, `fix-requirement`, `sidebar-handoff`, `navigate-link`, `observation-subscribe`,
  `observation-cancel` — is ECDSA-signed
  and bound to `sessionId`, `liveTabId`, the command body, a fresh `sigNonce`,
  and a `sigTs`. The executor's auth gate (`verifySignedMessage`) checks the
  accepted session, the `sessionId`/`liveTabId` match, the timestamp window (up
  to 30s old, at most 1s future-dated since both tabs share a clock), the
  signature against the accepted public key, and a session-wide
  `(sessionId:sigNonce)` replay ledger before any action runs.

Defense in depth on top of authentication:

- **Per-kind validation.** Every inbound message is checked against
  `validateCrossTabMessage` (`types/cross-tab.types.ts`) — envelope plus the
  kind-specific shape, with `step-command` actions restricted to a known verb
  set — at the transport receive gate _and_ again at the executor sink. Malformed
  or unknown-kind messages are dropped before the auth gate is even consulted.
- **Install/entry gating.** The executor is installed, and the controller
  overlay mounted, only when the `enableTwoTabController` admin setting is on
  _and_ `pathfinderEnabled` is true — a disabled plugin, or an instance whose
  admin turned the setting off, exposes neither the sink nor the driver.
- **Same-build / same-origin / one-session assumption.** Controller and live
  tabs are the same plugin build in the same browser profile and session; there
  is no protocol-version negotiation and cross-version compatibility is not a
  goal. Requirement traffic is a concrete example: `check-requirements` can
  carry array-shaped guide `requirements`, and `fix-requirement` carries the
  same `ConditionInput` shape. Guide `objectives` are evaluated in the
  controller tab and never cross this wire. An older validator that accepts
  only strings can drop a command; the timeout behavior differs by message kind
  as described below.

### Known limitations / future work

**Replies are unauthenticated (by design).** Authentication covers the
controller→live **command** direction. The reverse direction — `requirement-result`,
`fix-result`, `step-progress`, `step-complete`, `observation-evidence`,
`observation-change`, and the `live` heartbeat — is **not** signed. The controller trusts replies whose `senderId` matches its paired
tab (see [Tab pairing](#tab-pairing)), but `senderId` is a forgeable plaintext
field, so a same-origin script can spoof reply _content_ — telling the controller
a requirement passed, a fix succeeded, or a step completed when it did not, or
faking presence. It **cannot** issue commands or cause any action on the live tab;
that still requires the controller private key. Replies are correlated by an
unguessable `requestId`, which raises the bar for blind forgery. A
`subscriptionId` is not a secret: a forged `observation-evidence` can advance a
step without objectives one action at a time and so complete it, but it cannot
satisfy an objective or drive the live tab. Signing replies
is deliberately out of scope: it would require the live tab to mint and the
controller to verify a second keypair, to defend against an attacker who — by
assumption — already has same-origin code execution and strictly more direct
targets (session cookies, the Grafana API).

**No post-accept revoke affordance.** There is no on-demand "disconnect" API for
an already-accepted controller. This is intentional: authority is the controller
private key, so closing the controller tab is the disconnect — the key becomes
unreachable and no further command can be signed. The accepted session lingering
in live-tab memory afterward is inert (no key exists to use it), and the ±30s
window plus the replay ledger kill any captured in-flight message.

**Out of scope: same-origin code execution.** XSS or a malicious script running
_inside_ the controller or live tab is out of scope — it already holds the
session (and, in the controller, the signing key), so the cross-tab boundary is
not the relevant control. This includes capturing the launch secret: it reaches
the controller through a `window.open` URL fragment, so a same-page script
(panel/datasource XSS) or an extension content script with page access can read
it and forge a valid challenge or accept proof. The authenticated pairing path
therefore defends specifically against a **separate same-origin tab that only
observes the channel** — it can post forged messages but cannot read the secret,
so it can neither pair as the controller nor claim the live tab's pairing slot.
Non-extractable keys and per-kind validation are hardening, not a defense
against an already-compromised origin.

## Tab pairing

A controller binds only after it verifies the first valid `pairing-accept` for
its launch and records that message's `senderId` as the `liveTabId`
(`controller-channel.tsx`). It then ignores heartbeats and replies —
`requirement-result`, `fix-result`, `step-progress`, `step-complete` — from any
other tab, so a second Grafana tab can't answer a requirement check with a
different DOM state. Commands are broadcast at the transport layer, but each is
signed for that `liveTabId`; the executor's authentication gate rejects it in
every other live tab. If the paired tab goes stale, the controller clears the
binding and fails pending requests and composite runs rather than continuing to
send commands to a stale target.

## Replay pacing

A `multistep` posts a single `step-command` (`phase: 'do'`) carrying its
`internalActions`. The live-tab executor replays each action the way a normal
multi-step paces itself — highlight (show) → pause → perform (do) → settle →
inter-step pause — so the user watches the same staged sequence in the live tab
rather than an instant burst. Pacing constants come from
`INTERACTIVE_CONFIG.delays.multiStep` and are injectable for tests. A `guided`
step is **not** auto-replayed: the executor runs each action through
`GuidedHandler` so the user performs it on the live tab. Either way the executor
posts `step-complete` when the sequence finishes, and the controller waits for
that before marking the step done (so a guided step isn't completed on click).
For both simple and composite commands, the executor copies `targetState` into
the interactive-engine request; guided actions can therefore skip an instruction
that is already satisfied, while automated actions click only when needed.

The controller never posts `popout`, and never posts `noop` outside a `guided`
block, because the receive gate refuses them. A top-level step with either verb
completes on the controller. A composite drops them from `internalActions`
before posting and maps each `step-progress` index back to the authored list.
A `guided` block still posts `noop` so the live tab shows its comment box. A
composite with nothing left to post completes on the controller.

## Requirement evaluation (round-trip)

A controller tab drives a _different_ Grafana tab, so requirements that probe
the live tab's DOM / URL (`exists-reftarget`, `navmenu-open`, `on-page:`,
`form-valid`) can't be evaluated locally. Rather than strip and ignore them, the
controller asks the live tab:

```
Controller (useStepChecker, controller mode)        Live tab (installLiveTabExecutor)
  requestRequirementCheck ─ check-requirements ─►  checkRequirements() against real DOM
  createRequirementsState ◄─ requirement-result ──  reply { pass, error[] (canFix/fixType) }
  "Fix this" → requestFix ─ fix-requirement ────►  dispatchFix() against real DOM
  recheck                 ◄─ fix-result ──────────  reply { ok, error? }
```

- Not every token crosses the wire. `splitGuideScopedRequirements`
  (`controller-requirements.ts`) holds back the guide-scoped set
  (`GUIDE_SCOPED_REQUIREMENT_PREFIXES`: `var-`, `section-completed:`), because the
  controller's renderer owns the step and the state those tokens read. The
  controller evaluates them itself, in parallel with the round-trip of the
  remaining tokens, and ANDs the two verdicts — see
  [Guide identity for `var-*` checks](engines/requirements-manager.md#guide-identity-for-var-checks).
- The reply is a plain `RequirementsCheckResult`; it flows through the **same**
  `createRequirementsState` path the in-tab checker uses, so the warning and
  "Fix this" affordance render identically — no controller-specific UI.
- Evaluation and fixes for the round-tripped tokens run on the **live** side
  (tier 3 → requirements-manager, a legal downward import).
  `controller-channel.tsx` (tier 1) only correlates replies by `requestId` and
  carries the result as a tier-0 type — it must not import requirements-manager
  (upward).
- A controller-mode heartbeat polls while a fragile step is **blocked** (the
  in-tab watchdog only polls while enabled), so the warning clears once the
  prerequisite is met on the live tab.
- The round-trip does not depend on the `connected` heartbeat badge:
  `requestRequirementCheck` posts regardless of connection state (the channel
  value omits `connected`), so the check fires the moment a step renders;
  `connected` only drives the presence badge.
- If no live tab answers within the 4-second request timeout, a
  `check-requirements` request falls back to stripping the tab-local tokens and
  evaluating the rest locally — session/permission requirements still gate, and
  a disconnected controller never hangs. A `fix-requirement` request instead
  returns `No live tab responded`, is not retried locally, and leaves the step
  blocked while logging a warning. The guide-scoped half is unaffected: it
  never depended on the live tab.

## Presence

The controller pings a `controller` heartbeat on an interval; the live executor
replies with a `live` heartbeat for each ping it receives. The controller marks
itself connected on the first reply and stale (back to "waiting") if none arrives
within the timeout — so closing or navigating away from the live tab flips the
badge.

## Scope and limitations

- **Routed:** `interactive-step` (Show me / Do it), multi-step (staged replay),
  and guided (runs through `GuidedHandler` on the live tab). Requirements —
  including tab-local ones, but excluding the guide-scoped set the controller
  keeps — are evaluated and fixed on the live tab, re-checked at click time so a
  regressed prerequisite gates, and composites complete only once the live tab
  reports `step-complete`.
- **Replies scoped to one live tab:** a controller trusts requirement/fix/
  completion replies from a single paired tab; see [Tab pairing](#tab-pairing).
  Commands are physically broadcast but authenticated for one `liveTabId`, so
  other live tabs reject them without executing.
- **Not yet routed:** a section's aggregate "Do section" runs its child steps
  directly rather than emitting one command; quiz grading is local (so it still
  works in the controller); terminal / challenge need a shared VM session and are
  out of scope.
- Completion sync rides the existing `completion-store` cross-tab storage event
  when the same guide is open in the live tab; otherwise it is not yet propagated.

## Extending to more step types

1. In the step component's click handler, branch on `useInteractiveMode() === 'controller'`
   and call `useControllerChannel()?.post(...)` with a `step-command` (mirror
   `interactive-step.tsx`) instead of executing locally.
2. If the action shape differs (e.g. `internalActions` for multi-step / guided),
   extend `CrossTabAction` / `CrossTabMessage` and handle the new shape in
   `live-tab-executor.ts`. Build nested wire actions with
   `toCrossTabInternalAction()`; it preserves fields such as `targetState` while
   removing the requirements already evaluated by the controller.
