# Panel-mode persistence

> Canonical rationale for `src/global-state/panel-mode.ts`. The persistence
> contract is enforced in code by three mode mutators, a non-persisting
> transient-session closer (`endTransientSession`), and the transient predicate
> (`isTransient`), pinned behaviourally by `panel-mode.test.ts` and by the source
> tripwire `components/full-screen/panel-mode-surface-toggles.contract.test.ts`.

## Purpose

Pathfinder renders guides on one of three **surfaces**: the Grafana extension
sidebar, a free-floating draggable panel, or a full-screen page. `panelMode` is
the user's surface choice. Two things must be tracked separately, and conflating
them is the source of every bug this document exists to prevent:

- the **current surface** — what the user sees right now, and
- the **persisted preference** — the value in `localStorage` that a fresh page
  load restores.

They diverge because automatic launches can select a surface without changing
the user's durable preference.

## Guide launches

Every launch the learner starts follows one rule, whichever surface it starts
from: a guide that drives Grafana opens beside it, and any other guide opens
full screen. Learn Home, My Learning, full-page Explore, the sidebar guide
browser, recommendations, completion suggestions, and badge links all call
`prepareGuideLaunch`, which classifies the content with `requiresGrafanaUi()`,
and then `openPreparedGuide`, which picks the surface.

"Beside Grafana" means the sidebar. It means the floating panel when the learner
is already using it, or when another app owns the sidebar. A launch from full screen
also leaves that page, because it has no Grafana UI for the guide to use.

During a live session every guide opens in the sidebar. Full screen closes the
sidebar, and the session ends with it.

The launch uses `setModeTransient`, so it preserves the stored surface
preference. Readers can still move the guide to another surface after opening it.

A full-screen launch records the page it started from. It also records the reader
surface that was open there, if any, so leaving full screen can restore it. A launch
from inside full screen keeps the first record, because the full-screen route is not
a page to go back to.

The course overview's **Back to learning** button returns to Learn or Explore
when opened from that catalog. A direct full-screen link returns to Learn.
These exits use conditional `setMode('sidebar')` and clear the reader-mounted
flag before navigation, so later links can open a fresh reader.

If the reader opened or expanded a course from the sidebar or popout on another
Grafana page, **Back to learning** returns to that page and restores the course in the
original reader surface. If another app owns the sidebar, the course reopens
in the popout. These exits use conditional `setMode` with the restored surface.
Both kinds of return preserve the stored preference during an automatic launch
session and persist the return mode outside one.

## Companion guide for authoring

**Create your first guide** is a dedicated authoring action, not a general reader option. It opens only the bundled `create-your-first-guide` lesson beside the editor. It keeps the primary surface in sidebar mode and uses the existing floating panel shell. It does not change panel mode or subscribe to general guide-launch or keyboard-shortcut channels.

`global-state/companion-guide.ts` creates the lesson tab from bundled content and holds it in memory. Its `openAuthoringGuide()` entry point accepts no tab, URL, or content argument. `FloatingPanelManager` mounts a `CompanionGuidePanel` alongside the sidebar. Its panel model uses `persistTabs: false`, so navigation and reset operations cannot overwrite the editor's shared tab workspace. Completion tracking still uses the guide's normal identity. The companion waits for the editor to mount before rendering instructional steps, so their requirements can find its controls.

Closing the companion clears only that reader. Refreshing clears its in-memory state. A normal switch to floating or full-screen mode closes the companion and follows the existing handoff rules. Dock and full-screen controls are omitted from the companion shell to avoid replacing the editor unexpectedly.

## Drawer pop-out

When a Grafana drawer opens over the docked reader, `useDrawerDodge` moves the
guide to the floating panel with `setModeTransient('floating')`, and
`useDrawerDodgeReturn` docks it again with the conditional `setMode('sidebar')`
once that drawer closes. A drawer is a visible overlay anchored to the
viewport's right edge; centered dialogs and full-width masks do not start a
pop-out. While a pop-out is waiting to return, a right-anchored overlay that
reaches the left edge still counts as covering the dock.

The move waits while a section or multistep runs by itself, because it unmounts the
guide and would stop the run. A section that waits for the reader to finish a step is
still running. If the drawer is still open when the run ends, the guide pops out then.

Only a drawer that appears while the reader is docked starts the move, so a dock
the learner opens or re-docks under an open drawer stays put. The return runs
only while the transient session is still open: the dock pill, full screen and
other deliberate choices call `setModePersisted`, which ends the session, and
the panel then stays where the learner put it. That check is passed to
`dockFloatingPanel` by the drawer return alone and re-run after the tab save;
every other dock request (Return to My Learning, `pathfinder-request-dock`)
docks a floating panel unconditionally. Dodge moves of the floating panel
are temporary and never written to the stored geometry.

## The two axes and the three mutators

`localStorage[StorageKeys.PANEL_MODE]` holds the persisted preference.
`_transientMode` holds the in-memory current surface; when non-null it wins over
localStorage for `getMode()`, and its non-nullness **is** the flag "a transient
auto-launch session is active" (there is no separate boolean).

| Mutator            | Writes localStorage?           | Gesture it models                                                                                                           |
| ------------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `setModePersisted` | Always                         | Deliberate surface **adoption**: pop-out, switch-to-fullscreen, the floating dock-to-sidebar pill, deep links               |
| `setModeTransient` | Never                          | Automatic launch selection (a guide chooses its surface)                                                                    |
| `setMode`          | Only when no transient session | Everything else: automatic teardown / auto-dock / self-heal / cold-load sync, and the fullscreen **return**-to-sidebar exit |

`setMode` is **conditional** on purpose: while a transient session is active it
updates the current surface without touching the stored preference (so leaving
an auto-launched surface restores the real preference); outside a session it
persists (so returning from a surface the user chose themselves sticks).

## Decision records

### Decision 2 — an automatic launch never overwrites the stored preference

A guide auto-launched through legacy path classification uses `setModeTransient`, which never
writes localStorage, and every automatic teardown/exit on the way back uses the
conditional `setMode`, which is suppressed while the session is open. So the
round-trip "launch → read → leave" leaves the stored preference exactly as it
was. This is the load-bearing invariant behind the whole launch-surface feature
(#1446); the transient machinery exists to guarantee it.

### Decision 3 (#1449) — the dock pill adopts; the fullscreen exit returns

**Problem.** The floating "dock to sidebar" pill used the conditional `setMode`.
So a floating-preference user who docked got different results depending on
invisible history: in a fresh session the dock persisted `sidebar`; but if they
had launched _any_ guide earlier in the session (leaving a transient session
open), the identical click silently did not persist, and floating came back on
reload. Same gesture, different outcome, no visible cause.

**Decision.** Classify the two sidebar transitions by intent, not by session
state:

- **Dock-to-sidebar pill → `setModePersisted('sidebar')`.** Docking is a
  deliberate "put my panel in the sidebar" **adoption**. It now persists
  consistently, whether or not a guide was auto-launched earlier. It is the
  durable inverse of pop-out-to-floating (which already persists), so the two
  buttons behave as symmetric toggles — the most predictable model for a user.
- **Fullscreen back-arrow / "return to sidebar" notice → conditional `setMode`
  (unchanged).** These are **returns**, not adoptions. Leaving a _transient_
  fullscreen (e.g. a prose guide auto-launched through legacy classification) must restore
  the user's real preference — persisting `sidebar` here would let an automatic
  launch overwrite the preference through the back door, violating decision 2.
  Leaving a fullscreen the user _chose_ themselves still persists, because no
  session is active.

**Why this asymmetry is not the bug we just fixed.** The dock inconsistency was
bad because the _same visible situation_ produced different outcomes from hidden
history. The dock/exit split is different: docking and exiting are different
gestures with different intent, and each lands on the outcome the user wants in
both the transient and durable cases.

### Rejected — make `setMode` never persist

#1449 originally proposed going further: let only `setModePersisted` ever write
localStorage, so `setMode` becomes purely in-memory. That would delete the
conditional, the `_transientMode !== null` persistence gate, and the source
tripwire — persistence would be "structural" and impossible to get wrong at a
call site.

We rejected it because it regresses a **common** flow. A user reaches durable
full screen via the sidebar's "full screen" button
(`setModePersisted('fullscreen')`). Today the back-arrow returns them to the
sidebar durably (conditional `setMode` persists because no session is active).
If `setMode` could never persist, the back-arrow could no longer record that
choice, and there is **no other** "adopt the sidebar" control on the full-screen
surface — so on reload they would snap back to full screen with no way out short
of clearing storage. That is the same no-revert trap we rejected when we chose
to make the dock persist (decision 3) rather than making it never persist.

The conditional `setMode` is intentional. Do **not** "simplify" it into an
unconditional in-memory write; doing so silently reintroduces this regression.

### Decision 4 (#1448) — browser Back out of a transient prose launch exits quietly

A prose guide launched from My Learning auto-picks full screen
(`setModeTransient('fullscreen')`), expressing no durable surface preference.
Browser **Back** out of that launch previously fell through to the auto-dock's
return-to-sidebar path, reopening a closed extension sidebar with the prose
squeezed in.

**Decision.** On a history **POP** while a transient session is active, the
auto-dock (`dockOnLeavingFullScreen`) ends the session via `endTransientSession`
— which drops the in-memory override so `getMode()` falls back to the stored
preference — and forces no surface open (outcome `'transient_back'`). The exit
is **always** quiet: the prior surface is deliberately never captured or
restored, so Back never reopens a surface the launch didn't durably choose.
A non-transient POP (a deliberately-adopted full screen) still docks. history
v4 cannot tell Back from Forward — both are POP — which is accepted for this
quiet exit. PUSH behavior is covered by decision 5.

`endTransientSession` neither persists (the launch never chose a preference —
decision 2) nor dispatches `PANEL_MODE_CHANGE_EVENT` (the surface is already
unmounted, so no live listener). Its call is deferred so `FullScreenPanel`'s
unmount cleanup runs first while `getMode()` is still `'fullscreen'`; see the
code comments for that hazard and the dead-state hazard it also avoids.

### Decision 5 (#1472) — ordinary navigation out of transient prose exits quietly

A Grafana nav or guide link click is a history **PUSH**, the same action emitted
by an interactive navigation. Treating every PUSH as interactive therefore
reopened the sidebar when a reader simply left a transient prose guide.

The click-time handoff introduced in #1670 is the discriminator. A real
Grafana-driving step calls `requestSidebarHandoffAndWait` before navigation;
`handleExitToSidebar` changes the mode before its PUSH reaches the auto-dock, so
Guard 1 ignores it. `NavigationManager.fixLocationRequirement` uses that same
facade rather than pushing directly, after validating the authored requirement
target; a refused target reports a failed fix and does not leave full screen. A
transient PUSH that still reaches the auto-dock has no interactive continuation and quietly calls
`endTransientSession` (`'transient_navigation'`) instead of opening a surface.
REPLACE retains the docking behavior.

## What is safe to change vs. load-bearing

- **Safe:** collapsing bookkeeping that is provably redundant. `_transientActive`
  was removed in #1449 because it equalled `_transientMode !== null` across every
  mutator — one bit, one field.
- **Load-bearing:** the persist-iff-no-session behaviour of `setMode`; the
  per-gesture classification in the tripwire; that `setModeTransient` opens the
  session even when the surface does not visibly change (so an auto-launch to the
  already-current surface is still protected).

## Related

- Return-path interaction with browser Back on a transient prose launch:
  **#1448** (resolved — see decision 4). Grafana nav clicks from the same
  transient prose state are covered by **#1472** (see decision 5).
- Auto-open listener ownership across surfaces: **#1450**.
