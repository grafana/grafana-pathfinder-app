# Feature flags in grafana-pathfinder-app

This document explains how feature flags are implemented in the grafana-pathfinder-app plugin using the OpenFeature SDK and Grafana's Multi-Tenant Feature Flag Service (MTFF).

## Optional cohort targeting for experiments

Every experiment supports `cohorts?: string[]` in its OpenFeature object payload, for example
`{ "variant": "treatment", "cohorts": ["billing", "new-users"] }`. A user must belong to at least
one listed cohort. Omission and `[]` both mean no cohort restriction. Invalid arrays, non-string
entries and blank names reject the payload. The retired top-level button `cohort` field also rejects
the payload; migrate it to `cohorts: ["name"]` so its restriction cannot be silently lost. Unknown membership and failed lookups exclude the
user until a successful retry; existing page, consent and visibility requirements still apply.

Use `createPathfinderExperiments` from `utils/experiments/create-experiments`, never the telemetry
constructor directly. It validates targeting before SDK activation, including saved assignments,
and pins the configuration used for eligibility and activation. Consumers subscribe to
`experiment.subscribeToEligibility` and call `refreshEligibility` at their enrollment seam.
Unrestricted experiments make no cohort request. Restricted experiments share the identity-scoped
membership reader; requests use the existing consent and URL checks and hashed email endpoint.
Cohort names and membership results are not recorded in exposure payloads.

In deployment tools, experiment flag definitions accept an optional `cohorts` argument:
`cohortHelpButton.Flag(wave, cohorts=['billing', 'new-users'])`. The shared
`experiment-targeting.libsonnet` helper adds the same array to each active variation. Leaving the
argument out leaves the payload unchanged. Individual auto-open experiences may still declare
`cohort` to select the appropriate guide; that is separate from experiment-wide eligibility.

Configuration changes take effect on the next page load; membership is cached in memory while
subscribed experiments use it. Deploy frontend support before adding restrictions to existing
flags: older clients ignore `cohorts`. Where older versions remain, use a new flag key and leave
the old flag excluded. The new button flag remains disabled until its audience and allocation are
reviewed separately. No source-code cohort allowlist or fallback is used.

Flag evaluation alone never records exposure. SDK experiments report on activation; the legacy
banner explicitly reports only after its panel-open and cohort checks pass. Cached analytics
readers and debug inspections do not enroll users.

## Overview

The plugin uses the [OpenFeature](https://openfeature.dev/) standard with the OFREP Web Provider to evaluate feature flags dynamically at runtime via Grafana Cloud's MTFF service. This approach:

- Leverages a vendor-neutral open standard (OpenFeature)
- Supports boolean, string, number, and object-valued flags
- Enables A/B experiments with variant assignment and targeting
- Provides domain-isolated evaluation (does not conflict with Grafana core or other plugins)
- Reports experiment exposure at successful enrollment, after cohort eligibility

## Current feature flags

### `pathfinder.authoring-guide`

**Type**: Boolean

**Default**: `false`

Controls only the bundled **Create your first guide** lesson. The flag gates the empty-editor button, home recommendation, Browse catalogue, direct links, content loading, and companion launch. Existing editor actions and other bundled guides remain available.

Disabling the flag removes cached lesson recommendations and hides lesson content that a reader already loaded. It closes an open companion lesson without closing the editor or deleting its draft. Existing author-role checks still apply. This flag controls the lesson UI, not access to bundled static files.

Production opt-in requires a public flag in both `flags/` and `flag-definitions.libsonnet` in `grafana/deployment_tools`. The remote default must also remain `false`. App-side registration does not create or enable that remote flag.

For local tests, set `grafana.openfeature.pathfinder.authoring-guide` to `true` in local storage before loading Grafana. Remove the override and reload to restore the default.

**Tracking key**: None. Authoring adoption analytics remain separate.

---

### `pathfinder.package-browser`

**Type**: Boolean

**Default**: `true`

Controls the sidebar Browse entry, Browse all links, and the content of the full-page `/browse` route. Set it to `false` to hide browsing and show an unavailable message on the route. Sidebar Browse offers starter content, topic shortcuts, and the full catalog. The `/browse` route renders Explore learning as a full page with search and filters. Reading-only content opens full screen. Content that needs the live Grafana UI opens beside Grafana in the sidebar or popout. Both views use existing package metadata and perform no prerequisite assessment.

**Tracking key**: `package_browser`

---

### `pathfinder.learning-insights`

**Type**: Boolean

**Default**: `false`

Controls the read-only Learning insights reporting UI. Both the flag and the current-organization Admin role are required to register the page and show its My learning link. The route renderer checks again before loading the page, and the page checks before mounting its reporting request hook. The static `src/plugin.json` include has `addToNav: false` so Grafana cannot expose an unconditional navigation item outside this gate; entry is through the flagged My learning link. When disabled, the UI makes no `/learning-insights` reporting requests; My learning and completion recording are unchanged.

This is a stack-targeted rollout control, not an authorization boundary or a backend API kill switch. The reporting resource remains protected by its trusted current-org Admin and verified caller identity and delegated-permission checks independently of this browser flag. Disabling it does not cancel in-flight reads or repair raw App Platform grants. Reload Grafana after a flag change; page registration is fixed at app mount.

Production opt-in requires registration in both `flags/` and `flag-definitions.libsonnet` in `grafana/deployment_tools`, marked `Public()`, with the remote default also `false`. Enable only the chosen test stack's namespace, leave other stacks disabled, and reload. Set that target back to `false` and reload to remove the UI again. App-side registration here does not create or enable the remote flag. Deploy both frontend and backend before testing the real resource; a frontend-only development loader is insufficient. See [Learning insights](LEARNING_INSIGHTS.md) for the live smoke procedure.

**Tracking key**: `learning_insights`

---

### `pathfinder.learn-journey-mode`

**Type**: Boolean

**Default**: `false`

**Purpose**: Release gate for Grafana Learn journeys (`docs/design/GRAFANA_LEARN.md`). While it is off, every Learn URL under `/docs/learning-hub/` opens as a flat document, exactly as before the flag existed.

**Behavior**:

- **`true`**: a Learn journey URL opens a cover with an ordered table of contents grouped under its section or module headings. A step URL opens at its milestone, and a section or module URL opens at its first step. Links to Learn pages inside guides open as journey tabs. The resolver fetches the journey's `index.json` and each section's `index.json`, re-checks every permalink against the Grafana docs trust predicate, and keeps the result in memory for ten minutes. A failure is kept for thirty seconds. If one section index fails, the journey sets `hasUnavailableMilestones` and no journey completion is granted from the partial tree. If the journey index fails, or the page is not in the index, the page opens as a single document.
- **`false`**: no Learn index is requested and the Learn home, journeys, sections and steps are single documents.

The Learn home and `/docs/learning-hub/search/` stay single documents in both states.

**Do not enable this flag in any environment until the manual launch pass ([#2598](https://github.com/grafana/grafana-pathfinder-app/issues/2598)) is done.**

The flag is read each time a Learn URL is routed or fetched, so a flip applies to the next open. Readers go through `src/utils/learn-journey-mode.ts`. `src/validation/learn-journey-gate-off.test.ts` pins the flag-off behavior of every Learn reader to the behavior before the flag existed. Registering it in MTFF needs both a `flags/` file and a `Public()` entry in `flag-definitions.libsonnet` in `grafana/deployment_tools`, with the default kept `false`.

**Tracking key**: `learn_journey_mode`

---

### `pathfinder.enabled`

**Type**: Boolean

**Purpose**: Global kill-switch for the Pathfinder plugin during cloud-wide rollout. This is separate from the A/B experiments — it controls whether Pathfinder is available at all for a given stack.

**Default**: `true` (Pathfinder loads normally if the flag is not set)

**Behavior**:

- **`true`**: Pathfinder loads normally — sidebar is available, experiments run as configured
- **`false`**: Plugin is dismounted, the native Grafana help menu takes over

**Important**: This is the only flag that gates whether Pathfinder mounts. It is evaluated independently of the experiments: setting `pathfinder.enabled` to `false` dismounts the plugin and starts none of them; when `true`, they apply as normal. A headless image-renderer session (the page's user has `authenticatedBy: 'render'`) is treated the same as `false` and never reads tenant settings. Detection uses the render key, not the `render=1` query parameter, so a person who opens a render URL in a normal browser still gets Pathfinder.

**Tracking key**: `pathfinder_enabled`

---

### `pathfinder.frontend-telemetry`

**Type**: Boolean

**Purpose**: Remote kill-switch for the Faro telemetry stream (errors, sessions, views, logs, and the analytics-event mirror). Independent of `pathfinder.enabled` — this stops the telemetry, not the plugin. Telemetry is already gated to Grafana Cloud; the flag exists so the stream can be cut fleet-wide without a release if the collector or the filtering misbehaves.

**Default**: `true` (telemetry runs if the flag is not set, and if MTFF is unreachable)

**Behavior**:

- **`true`**: `initFaro()` runs, subject to its own Grafana Cloud / analytics-enabled / hostname gates
- **`false`**: the Faro SDK chunk is never even imported

**Tracking key**: `frontend_telemetry`

---

### `pathfinder.session-replay`

**Type**: Boolean

**Purpose**: Records a masked rrweb session replay of the page, so a guide that goes wrong can be watched back rather than reconstructed from events. Requires `pathfinder.frontend-telemetry`, which owns the Faro instance the recording rides on.

**Default**: `true` (recording happens if the flag is not set, and if MTFF is unreachable)

**Behavior**:

- **`true`**: the recorder is registered the first time Pathfinder is opened in any surface, and runs for the rest of the page — including after Pathfinder is closed again
- **`false`**: neither the replay module nor the rrweb bundle is fetched

**This flag is read once, at plugin bootstrap.** Flipping it to `false` stops _new_ recordings; a tab that is already recording carries on until it is reloaded or closed, and recordings already ingested are unaffected. See [Stopping a recording](TELEMETRY.md#stopping-a-recording) for why, and for what the actual remediation path is.

**Important**: this is an off-switch, not an opt-in — recording is the default state on every Cloud stack where telemetry is enabled. Two consequences worth holding onto:

1. **Never let this run alongside Grafana core's own recorder.** Core ships one behind the `faroSessionReplay` toggle, which is `@default false` in `@grafana/data` — so there is no automatic default-state collision; it takes an operator deliberately enabling core's toggle on a stack that also has this flag on. The consequence if that happens is real: two rrweb instances on one page double DOM serialization per mutation, and rrweb's global proxy of `CSSStyleSheet.prototype.insertRule` is not idempotent-guarded, so they compound on Emotion's hot path. `resolveSessionReplayOptions` yields automatically when `config.featureToggles.faroSessionReplay === true`, but that toggle is private-preview and may not be surfaced to the frontend at all, so still set `pathfinder.session-replay` to `false` on any stack where core's goes true.
2. Recordings are only playable on a stack with Grafana's private-preview Session Replay enabled. That is already on for the ops stack Pathfinder reports to; elsewhere the events are ingested with no UI to view them.

See the privacy invariants in [`TELEMETRY.md`](TELEMETRY.md) for what masking does and does not cover.

**Tracking key**: `session_replay`

---

### `pathfinder.session-replay-sampling-rate`

**Type**: Number

**Purpose**: Volume dial on top of `pathfinder.session-replay` — the fraction of replay-eligible sessions that actually get recorded. Every rrweb event becomes a Faro event carrying a JSON DOM payload, and a Grafana dashboard mutates continuously, so this is the knob to reach for if collector volume becomes a problem before reaching for the switch.

**Default**: `1` (record every eligible session)

**Behavior**: the decision is a deterministic hash of the session id, so a session either has a recording for its whole life or never does — you never get half a replay. `0` records nobody, same net effect as setting `pathfinder.session-replay` to `false`, the difference being intent: the boolean says "off", the rate says "sampled out".

**Important**: this is a remote number, so it can arrive as anything. `resolveSamplingRate` in `src/lib/telemetry/replay.ts` range-checks it at the point of use and **falls back to `1`** for anything that isn't a finite number in `[0, 1]` — a `100` meant as a percentage, a string from a mistyped MTFF value, `NaN`. An earlier Faro sample-rate flag was deleted rather than clamped ([#1275](https://github.com/grafana/grafana-pathfinder-app/pull/1275)) precisely because a fat-fingered value was indistinguishable from a deliberate one; failing to the default rather than to zero is what earns this one its place.

**Tracking key**: `session_replay_sampling_rate`

---

### `pathfinder.auto-open-sidebar`

**Type**: Boolean

**Purpose**: Controls whether the sidebar automatically opens on first Grafana load per session. Users can always change this setting afterwards via plugin configuration.

**Default**: `false` (uses `DEFAULT_OPEN_PANEL_ON_LAUNCH` constant from `src/constants.ts`)

**Behavior**:

- **`true`**: Sidebar auto-opens on first page load per session
- **`false`**: Sidebar only opens when the user explicitly requests it

**Important**: the flag and the `openPanelOnLaunch` plugin setting are a plain OR — either one on is enough, and neither can veto the other (`setupConfigAutoOpen` in `src/utils/sidebar-auto-open.ts`). So on a stack where this flag is on, an admin who turns `openPanelOnLaunch` off does not stop the auto-open; only turning the flag off does. Nothing reads the flag into the setting's default, and `openPanelOnLaunch` falls back to `DEFAULT_OPEN_PANEL_ON_LAUNCH` on its own.

**Behavior on launch**: When enabled, the sidebar auto-opens on each Grafana load (deferred past the onboarding flow as described below). There is no persistent "already shown" suppression — the toggle simply reflects whether the panel opens on launch. This config-driven auto-open lives in `src/utils/sidebar-auto-open.ts`.

**Onboarding flow integration**: If a user first lands on the setup guide onboarding flow (`/a/grafana-setupguide-app/onboarding-flow`), the plugin defers auto-open. It listens for navigation events via `locationService.getHistory().listen()` (with a `popstate` fallback) and triggers auto-open when the user navigates away from onboarding to normal Grafana pages.

**Tracking key**: `auto_open_sidebar`

---

### `pathfinder.coda-terminal`

**Type**: Boolean

**Purpose**: Turns the Coda sandbox terminal on for a stack without either of the two manual steps it otherwise needs — adding a user to the dev-mode allowlist, and ticking `enableCodaTerminal` on the configuration page (a section that is itself hidden behind dev mode). Nothing provisions those fields, so before this flag there was no way to enable Coda except by hand.

**Default**: `false`

**Behavior**:

- **`true`**: `isCodaTerminalEnabled` returns true for every user on the stack, whatever dev mode and `enableCodaTerminal` say. The terminal panel mounts, sandbox-backed blocks (`terminal`, `terminal-connect`, `challenge`) offer their controls, and the block-editor palette lists the Coda block types.
- **`false`**: enablement falls back to dev mode **and** `enableCodaTerminal`, both required.

The effective gate is one accessor, `isCodaTerminalEnabled` in `src/utils/coda-enablement.ts`:

```
flag || (isDevModeEnabled(config, userId) && enableCodaTerminal)
```

**The default has to stay `false`.** The Coda app plugin is not a declared dependency, so enablement is what authorizes the runtime probe for it. On a stack without `grafana-coda-app`, that probe 404s on every page load — see the probe-discipline rule in [`CODA.md`](CODA.md#availability-gating).

**On the configuration page the flag is display-only.** The Coda section appears without dev mode, with its toggle on and disabled, labelled as flag-driven. A save still writes the stack's own `enableCodaTerminal`, so turning the flag back off restores whatever the admin had set rather than leaving the stack silently enabled. `ConfigurationForm.coda-flag.test.tsx` pins that.

**Tracking key**: `coda_terminal`

---

### `pathfinder.intercept-docs-links`

**Type**: Boolean

**Purpose**: Turns on global docs-link interception for a stack, so a grafana.com docs link clicked anywhere in Grafana opens in Pathfinder instead of a new tab. Before this flag the only switch was the experimental `interceptGlobalDocsLinks` tenant setting, which an admin had to find and enable by hand.

**Default**: `false`

**Behavior**:

- **`true`**: interception is on, whatever `interceptGlobalDocsLinks` says.
- **`false`**: interception follows `interceptGlobalDocsLinks`.

The flag and the setting are a plain OR, applied once settings resolve in `src/module.tsx` (`applySettings`). The flag can turn interception on but never off; an admin opt-in stays on regardless of the flag. OSS and self-managed stacks have no OFREP provider, so there only the setting applies.

**On the configuration page the flag is display-only.** The "Global link interception" toggle shows as on and disabled, labelled as flag-driven, and a save never writes the forced value. Turning the flag off restores whatever the stack had set. `ConfigurationForm.intercept-flag.test.tsx` pins that.

**What interception does with a click** (`src/global-state/link-interception.ts`):

- It ignores modified clicks, middle clicks, `#` and `download` links, links inside Pathfinder content, and Grafana `?kiosk` mode, so the browser handles those.
- It only takes plain docs pages: grafana.com `/docs/` and `/tutorials/` pages and interactive guides whose query string is empty or only `utm_*` tracking parameters. Filtered or searched listings such as `/docs/grafana-cloud/whats-new/?tags=IRM`, the `/docs/` home, and the What's new section (which now redirects to grafana.com/whats-new/) open in the browser.
- It hands the link to whichever surface accepts it: the sidebar, floating, or full-screen `useAutoOpenListener` cancels the event to accept.
- If no surface accepts the link in sidebar mode, it opens the sidebar and queues the link.
- In any other mode it lets the browser follow the link rather than swallow the click.

**Tracking key**: `intercept_docs_links`

---

### `pathfinder.section-recovery`

**Type**: Boolean

**Purpose**: Remote kill switch for implicit section recovery, which pauses a section the learner drifted out of and offers Restore (see `docs/design/AUTORECOVERY_DESIGN.md`).

**Default**: `true`. OSS stacks have no flag provider, so recovery is always on there.

**Behavior**:

- **`true`**: active sections derive a recovery plan from their steps and may pause with Restore.
- **`false`**: no plan is derived, nothing polls, and sections behave as before recovery existed.

The flag is read once per page load (`src/utils/section-recovery-enablement.ts`), so a flip takes effect on the next reload. Registering it in MTFF needs both `flags/` and `flag-definitions.libsonnet` in `grafana/deployment_tools`, marked `Public()`, with the default kept `true` to match the registry.

**Tracking key**: `section_recovery`

---

### `pathfinder.progress-analytics`

**Type**: Boolean

**Purpose**: Remote kill switch for `pathfinder_guide_progress` and attempt correlation on terminal completion events (RudderStack, mirrored to Faro).

**Default**: `false` (no progress analytics events when the flag is absent or MTFF is unreachable)

**Behavior**:

- **`true`**: `guide_progress` fires at first real progress and at 25%, 50%, and 75% crossings, at most four times per attempt. The existing `guide_completed` event also carries `attempt_id` for a bundled or standalone guide.
- **`false`**: progress events stop, and terminal events omit `attempt_id`. Guide attempts still persist on the device. Durable completion writes are unaffected.

Terminal completion analytics keep their separate guard and do not depend on this flag or durable write acceptance. Attempt tracking does not emit a second terminal event.

The flag is read each time an event would fire, so a flip takes effect without a reload once the provider has the new value. Implementation: `src/completion-records/progress-analytics.ts`.

**Tracking key**: `progress_analytics`

---

### `pathfinder.progress-records`

**Type**: Boolean

**Purpose**: Saves guide progress as it happens. With the flag on, a new guide attempt is minted in `records` mode, and its partial percentages are written to one durable CompletionRecord per attempt, raised in place until the guide is complete.

**Default**: `false`

**Behavior**:

- **`true`**: a new attempt uses `records` mode when the installed plugin backend also reports `progressRecords: true` on `/completion-records/capability`. Partial progress is queued (debounced 10 seconds), and the completion at 100% updates the same record.
- **`false`**: new attempts use `analytics` mode and send the original create-only completion body. Existing records-mode attempts keep their identity for the final 100% write. The observer stops new partials, and the queue removes unsent partials before transmission.

The flag does not cancel requests already in flight. Each tab uses its locally available flag value. Stale tabs can continue partial writes until they receive the disabled value or reload.

Capability discovery makes no requests while this flag is false. The controller checks the local flag every five seconds until enabled. Unknown capability retries with exponential backoff and jitter, capped at five minutes. Invalid capability responses remain unknown and do not remove queued partials.

Local attempts still persist under `grafana-pathfinder-app-guide-attempt-` when both progress flags are false. Each key includes the current user and organization, matching the write queue owner. Resets affect only that owner's attempts. These device-local keys do not use user-storage synchronization. Without a valid owner, attempts do not persist or use records mode.

Old unscoped attempt keys remain unused because their owner is unknown. The app neither adopts nor deletes them during an owner's reset. The separate analytics flag controls remote events. See [Telemetry](TELEMETRY.md#guide-progress-events).

**Before enabling the flag:**

1. Deploy the CompletionRecord schema with optional `completedAt`.
2. Deploy partial-aware collation and attempt upserts to every serving plugin replica.
3. Verify that partial progress followed by 100% produces one record and satisfies an assignment on the deployed stack.

Costa confirmed in Slack that Viewer OBO receives the required permissions through the RBAC permission set, as reported by Tom. This resolves the permission-model question. The live end-to-end check remains separate. A 403 still disarms the session's write queue and retains items until retry or the 30-day expiry. There is no create-only fallback for failed attempt updates.

Records-mode minting requires the browser Web Locks API. Minting, completion, and reset share one origin-wide lock. Browsers without this API create analytics-mode attempts and retain the legacy completion path. A lock-acquisition failure also disables new records-mode attempts for that session. Reset removes unsent partials for that guide. Send-time checks also reject partials whose attempt is no longer current.

**Do not roll back the plugin by disabling the flag alone.** Older readers count existing partials as completions. Follow the [rollback procedure](../design/BACKEND_PROXY_PATTERN.md#completion-writes), including writer quiescence and partial-record cleanup.

Implementation: `src/completion-records/guide-attempts.ts`, `progress-records-capability.ts`, and `completion-write-queue.ts`.

**Tracking key**: `progress_records`

---

### `pathfinder.passive-completion`

**Type**: Boolean

**Purpose**: Fleet kill switch for passive guide completion — the renderer-owned completion coordinator that observes objectives and the reader's own actions while a guide is open (`src/components/content-renderer/completion-observation-provider.tsx`).

**Default**: `true`

**Behavior**:

- **`true`**: passive completion runs unless the tenant stored `enableAutoDetection: false` (the **Automatic completion** setting), which is the per-tenant opt-out.
- **`false`**: no coordinator is provided. Steps complete only through their own objective checks, Show me, Do it, and Mark complete, as before passive completion; no passive polling, DOM observation or pop-out observation subscriptions run.

The provider reads the flag when it renders, so a flip applies to guides opened after the new value arrives. The flag only becomes operable once it is registered in deployment_tools; until then every stack gets the default.

**Tracking key**: `passive_completion`

---

### `pathfinder.recommend-completions`

**Type**: Boolean

**Purpose**: Gate for attaching the user's completion history to `POST /api/v1/recommend`. See [Completion history in recommend requests](engines/context-engine.md#completion-history-in-recommend-requests).

**Default**: `false`. The flag ships off until privacy and product sign-off and the terms notice cover completion history (tracked separately from this feature).

**Behavior**:

- **`true`**: each recommend request carries a `completions` object built from `GET /completion-records/my`, when that route reports the feature available.
- **`false`**: no `/completion-records/my` request is made for recommendations and the request body has no `completions` key.

The flag is read each time a recommend request is built, so a flip takes effect on the next request. Turning it on, or off again during an incident, reaches browsers only once a `flags/` file and a `Public()` entry in `flag-definitions.libsonnet` exist in deployment_tools.

Implementation: `src/context-engine/recommend-completions-attachment.ts`.

**Tracking key**: `recommend_completions`

---

### `pathfinder.achievements`

**Type**: Boolean

**Purpose**: Gates achievements in the browser: posting `guides.completed` events and Echo source events to `POST /api/v1/achievements/events`, the badge and progress toasts and the tier-up overlay, and the achievements shelf on the Learn home and list on the badges page, which replace the legacy badges once achievements are available.

**Default**: `false`

**Behavior**:

- **`true`**: guide completions the recorder emits are queued and posted as achievement events, and so are the Echo interactions `GET /api/v1/achievements/definitions` lists as sources, with only the properties each source lists. Awards in the response are announced, as is progress toward a next tier, and the Learn home and badges page read `GET /api/v1/achievements/my` and `GET /api/v1/achievements/definitions`. Where the routes answer unavailable, nothing is shown and the queue is held for a later load.
- **`false`**: no achievement requests are made and no achievements surface renders. Completions and Echo events seen before the flag resolved are discarded, the Echo subscriptions are dropped, and the cached source list is forgotten.

Echo subscriptions cannot wait for the flag: `module.tsx` installs them before any `await`, on Grafana 13.2 and later, from the source list the last `/definitions` answer cached for the signed-in user. Until the flag resolves, events wait in a ring buffer of 50 in memory and nothing is posted. A browser that never had the flag on has no cached list and subscribes to nothing.

The flag is read once per page load: posting arms at plugin init and waits for the flag to resolve, so open tabs do not change until they reload. Turning it on reaches browsers only once a `flags/` file and a `Public()` entry in `flag-definitions.libsonnet` exist in deployment_tools.

Implementation: `src/completion-records/achievements/`, `src/lib/achievement-echo.ts` and `src/components/Achievements/`.

**Tracking key**: `achievements`

---

### `pathfinder.auto-open-guide-experiment`

**Type**: Object (`AutoOpenGuideConfig`), run on `@grafana-experiments/sdk@0.3.0`

**Purpose**: A/B test whether opening Pathfinder with a relevant guide, on a page the operator chose, gets more people to start and finish that guide. Treatment pops the guide open; control keeps today's behaviour. It replaces the retired `pathfinder.highlighted-guide-experiment`, whose two arms both auto-opened and differed only by guide.

**Default**: `{ "variant": "excluded" }`

**Payload**:

```typescript
interface AutoOpenGuideConfig {
  variant: 'excluded' | 'control' | 'treatment';
  experiences: Array<{
    guide: string; // Anything `findDocPage` resolves: 'bundled:<id>', 'api:<id>', or an allowlisted docs / interactive-learning URL
    pages: string[]; // Path patterns for this guide, `matchPathPattern` syntax (trailing `*` matches on a segment boundary)
  }>; // 1 to 3 experiences
}
```

```json
{
  "variant": "treatment",
  "experiences": [
    { "guide": "https://grafana.com/docs/learning-journeys/drilldown-logs/", "pages": ["/explore*"] },
    { "guide": "bundled:first-dashboard", "pages": ["/dashboards", "/dashboard/new*"] }
  ]
}
```

| Variant     | On a matched page                                                                          |
| ----------- | ------------------------------------------------------------------------------------------ |
| `excluded`  | Nothing. Not enrolled, no exposure.                                                        |
| `control`   | Enrolled and counted; Pathfinder stays closed and the context panel is unchanged.          |
| `treatment` | Enrolled; Pathfinder opens with the guide as a tab, and the guide leads the Featured slot. |

**Validation is whole-payload.** An unknown variant, zero or more than three experiences, an experience with no pages, or a guide `findDocPage` cannot resolve rejects everything: nobody is enrolled, behaviour stays as today, and the plugin logs one `warn` per page load with a low-cardinality reason (`unknown_variant` or `invalid_shape`), never the payload. Because guides are resolved against the running build, a guide only newer builds ship is rejected by older ones — check for that `warn` after a rollout. An `unavailable` SDK result (for example no Faro session yet) also logs one `warn` per reason. The first unoffered experience in array order whose pages match wins.

**Enrollment seam.** The SDK's `activate()` is the exposure, and it runs only when every condition holds — the same conditions in both arms, so control is counted exactly when treatment would have popped out:

1. The path matches an experience whose guide this browser has not been offered yet.
2. Pathfinder is closed (`isPathfinderOpen()`), and no plugin has the extension sidebar docked.
3. There is no `?doc=`, `?controller=1`, or kiosk mode on the URL.
4. The tab is visible.
5. Frontend telemetry is on, the user is signed in, and analytics is enabled. Without Pathfinder's Faro instance the SDK cannot start, so a stack with `pathfinder.frontend-telemetry` off enrolls nobody.

It is checked at boot, on every SPA navigation, and when a hidden tab becomes visible. **One activation per visit**: a visit lasts while the set of experiences matching the path stays the same, so moving between sub-paths of one pattern (`/explore` → `/explore/metrics`) never offers an overlapping experience; leaving the matched pages starts a new visit, and the visit survives a reload of the tab (sessionStorage), so a refresh never offers a second overlapping guide. The activation counts toward the visit whatever it resolves to — except one cancelled because the tab went hidden, which retries when the tab is visible again — so a result that offers nothing cannot re-trigger itself. The payload is pre-read with a plain `getObjectValue` to test those conditions; that read is not an exposure because the flag has **no `trackingKey`** — the SDK owns the single `experiment_viewed` denominator, as with the Help button nudge. A call-site tripwire in `src/utils/experiments/enrollment-boundary.test.ts` pins where the experiment can be started and where its flag is read.

**Once per browser per guide.** On activation, both arms write a localStorage marker keyed `{hostname}:{guide}` (`StorageKeys.AUTO_OPEN_GUIDE_SHOWN_PREFIX`). Changing a guide in the flag re-arms that experience. A browser that already holds a marker for a configured guide restores its arm at boot from the flag, without activating — so its guide events keep carrying the arm after a reload, and **`experiment_viewed` fires only at an offer**. Exposure counts are per SDK session, so key per-offer analysis on `pathfinder_auto_open_guide_eligible`.

**Measurement.** Experiment ID `pathfinder-auto-open-guide-v1`, group `matched-page-closed-panel`. Each offer emits `pathfinder_auto_open_guide_eligible` in both arms, with `experiment_auto_open_guide`, `exposure_id`, `event_id`, `experience_index` (0–2), and `opened` (false for control, and for treatment when the panel could no longer pop out by the time activation resolved). The SDK owns that event's Faro mirror. Once activated, the arm also rides `getActiveExperiments` enrichment and the Faro session cohorts, so `docs_panel_interaction`, `guide_progress`, and `guide_completed` carry it — those are the outcome. Guide tabs opened by treatment use the `auto_open_guide_experiment` `LaunchSource` (aligned by construction, no alignment prompt). The closed-surface Faro gate admits this experiment's exposure and eligible event, because control users never open Pathfinder.

**Interaction with the Help button nudge.** Treatment opens Pathfinder, which makes that page load ineligible for `pathfinder.cohort-help-button-nudge-experiment` and dismisses its attention for that user. Don't target the same stacks with both.

**Code**: [`src/utils/experiments/auto-open-guide/`](../../src/utils/experiments/auto-open-guide/), with constants in `src/constants/auto-open-guide-experiment.ts`.

The legacy treatment also rechecks the matching page and panel availability at launch time; navigation away or an already-open panel cancels the pending open.

**Retirement:** the `auto-open-guide/` engine, bootstrap call, constants file, marker storage, launch source, Featured-slot injection and debug helpers are shared with `pathfinder.onboarding-exploring-auto-open-experiment` and `pathfinder.cohort-auto-open-experiment`; retain them while either child remains. Retiring all auto-open flags removes the registry entries, `auto-open-guide/` and its bootstrap call in `module.tsx`, the constants file, the `AUTO_OPEN_GUIDE_SHOWN_PREFIX` storage key, the `auto_open_guide_experiment` launch source, `UserInteraction.AutoOpenGuideEligible`, the Featured-slot injection in `context.service.ts`, the `active-experiments.ts` entry, the debug getters, the Faro gate entries, the tripwire block, these docs, and the remote flag.

### `pathfinder.cohort-auto-open-experiment`

**Draft; excluded in every deployment wave.** This child of the auto-open guide engine requires membership returned by the recommender's `POST /api/v1/cohorts`. It does not require an onboarding survey answer. Each experience names one exact, case-sensitive cohort; users can belong to several cohorts. The flag buckets by Grafana Cloud organization (`gcomOrgID`), while eligibility is checked per signed-in user. The default is `{ "variant": "excluded" }`.

```json
{
  "variant": "treatment",
  "experiences": [
    {
      "cohort": "billing",
      "guide": "https://interactive-learning.grafana.net/packages/cmab-understand-bill-set-spend-alert/content.json",
      "pages": ["/a/grafana-cmab-app*", "/a/grafana-costmanagementui-app*"]
    },
    {
      "cohort": "billing-spend-jump",
      "guide": "https://interactive-learning.grafana.net/packages/cmab-understand-bill-set-spend-alert/content.json",
      "pages": ["/"]
    }
  ]
}
```

The payload extends the existing auto-open experience with a required nonempty `cohort` string. Existing guide validation, page patterns and the limit of three experiences still apply. Any invalid experience rejects the whole payload. Control uses the same experiences with `variant: control`; excluded needs no experiences. The first unshown experience matching both page and membership wins. Analytics retains its original configuration index, even when earlier experiences target other cohorts. Treatment's Featured slot includes only membership-eligible experiences; control leaves it unchanged.

**Membership transport.** Resolve authoritative tenant settings and use the configured recommender URL, including dev/prod selection. Lookup requires Pathfinder enabled, accepted terms, a signed-in Cloud user with an email, analytics enabled and Pathfinder telemetry available. Production URLs must use HTTPS and an existing allowed recommender hostname; developer URLs require the existing two dev-mode gates. Requests omit credentials, prohibit redirects and browser caching, and send only `{ "email_hash": "<sha256>" }`. Hash the exact email without lowercasing or trimming. Responses must contain a `cohorts` array of strings. Email, its hash and returned memberships are never added to logs, experiment analytics or persistent storage.

Lookup starts on a configured page in a visible tab when the panel can offer an unshown guide or this child has a matching marker to restore. Concurrent requests are deduplicated; successful results, including an empty membership set, are cached only in memory for this experiment instance and identity. A five-second deadline bounds settings resolution, hashing and the request. Disabled endpoints, missing email, malformed responses, timeouts and failures do not enroll or consume an offer. A failed lookup may retry on a subsequent matching navigation or visibility event after 30 seconds; there is no polling. Reload/remount rechecks membership. Identity changes invalidate cached eligibility and late results.

**Activation and suppression.** Both arms use the onboarding child's 200ms delay and recheck membership, current identity, page, visibility, free panel and URL/kiosk exclusions before SDK exposure. Treatment requests the existing auto-open/guide launch; control records the same eligible opportunity without opening. Closing the guide does not re-arm it. Both arms write shown and consumed-visit markers under `{hostname}:pathfinder-cohort-auto-open-v1:{contextKey}` using the existing prefixes. Existing legacy and saved-intent markers also suppress guides, but only this child's own markers can restore its attribution, after fresh membership confirmation. Reloading within an overlapping visit must not offer the next guide. Debug/reset helpers include the new scope and omit other users' marker contents.

**Measurement.** ID `pathfinder-cohort-auto-open-v1`, group `cohort-matched-page-closed-panel`. The SDK owns `experiment_viewed` exposure and eligible-event mirroring; the flag deliberately has no legacy `trackingKey`. The eligible event is `pathfinder_cohort_auto_open_eligible`, with `experiment_cohort_auto_open`, `exposure_id`, `event_id`, `experience_index` and `opened`. `opened` records the open request, not successful rendering. These events pass the closed-panel telemetry gate so control remains measurable. Active-experiment enrichment reads the cached assignment only, carrying the new flag on downstream guide events without evaluating or requesting membership. Analyze assignment and outcomes by Grafana Cloud organization; use eligible events for individual offers and existing guide-start/completion events for outcomes.

**Rollout.** The deployment definition is public but has empty targeting and an excluded default in dev, staging, canary and prod. Before activation, release this client, verify cohort endpoint readiness and browser CORS, confirm known members receive the expected `billing` and `billing-spend-jump` memberships, confirm billing content publication, and complete live tests of both arms and failure paths. Do not overlap the legacy, saved-intent and cohort auto-open flags: multiple valid non-excluded configurations enroll nobody. Keep Help button nudges and config-driven auto-open off on targeted stacks. Roll back by excluding this flag; do not re-enable an older auto-open experiment to bypass its suppression scope. No live verification or deployment is claimed by the draft.

**Retirement.** Remove the cohort flag in deployment_tools and the frontend registry, cohort constants, membership reader and config validator, child-specific engine branches, event and closed-surface allowlist entries, associated tests and documentation. Keep the shared engine, launch source, enrollment cache and marker utilities while another auto-open child uses them. Preserve existing suppression markers until repeat-offer policy is explicitly changed.

### `pathfinder.onboarding-exploring-auto-open-experiment`

**POC; not enabled remotely.** Uses the auto-open guide engine and the same validated payload above, but requires the current user's saved setup-guide survey answer to be `targetSystem: exploring`. The default is `{ "variant": "excluded" }`. Both control and treatment wait for this eligibility before the SDK can activate. Control does not open anything; treatment opens the configured guide on the configured page.

**Why a separate experiment.** Adding an optional survey field to the existing flag would change its population mid-readout, while older clients would ignore the field and keep enrolling everyone. This flag has its own ID, `pathfinder-onboarding-exploring-auto-open-v1`, and group, `saved-exploring-matched-page-closed-panel`. Allocation remains per stack, with eligibility checked per signed-in user. Do not enable the legacy auto-open flag on the same stacks. If both flags carry valid non-excluded configurations, this implementation enrolls neither. Keep the Help button nudge and config-driven auto-open off for the cohort too.

**Pathfinder-only source.** The reader runs only while this flag is active, started and stopped by the experiment itself. (Grafana renders `grafana/app/chrome/v1` components only for `grafana-setupguide-app`, so a chrome extension would never mount.) It uses the signed-in user's existing Grafana user-storage HTTP API: `/apis/userstorage.grafana.app/v0alpha1/namespaces/{namespace}/user-storage/grafana-setupguide-app:{uid}`. Namespace and UID come from the current Grafana runtime context; numeric user ID is used only when Grafana has no UID. It reads the JSON string at `spec.data['onboarding-flow.survey-intent']` and validates the survey answer. There is no Setupguide release, component export, RudderStack interception or backend permission change required.

This is a narrow, reviewed direct-read exception to the App Platform proxy policy: user storage authorizes the signed-in caller's own record, and anonymous sessions never request it. The compatibility adapter owns the private storage-key/schema and alpha-API dependency. Never use a caller-supplied user/namespace, an internal storage constructor or a spoofed plugin context. A 401/403, missing resource, malformed answer or failed request must not enroll. The adapter does not copy the survey into analytics or logs. Its context key includes namespace, numeric user ID, organization ID, user UID and sign-in state.

Setupguide navigates before its asynchronous save finishes. Bounded retries and revalidation on navigation/visibility cover that race without a new producer event. Reads and retries run only on configured experiment pages; leaving those pages cancels pending work. Reads are canceled or ignored after teardown/context changes. A server-only read deliberately excludes a save that fell back to browser-local storage; the legacy key is not user-scoped and must not be used as an eligibility fallback. There is no continuous cross-tab subscription. The source is the latest completed server save; a newer selection whose save is still pending cannot be observed until it reaches the server.

**Attribution after exposure.** A failed or unavailable revalidation blocks new offers but preserves an already-enrolled arm for progress and completion telemetry. A successful non-exploring answer or an identity change clears that attribution.

**SDK activation, timing and replay.** Both arms wait through the 200ms auto-open trigger delay, then `@grafana-experiments/sdk` activates only if saved intent, current identity, matching page, visibility and a free panel still hold. The SDK's `isEnabled` callback rechecks those conditions before reporting exposure. Treatment then issues the sidebar-open request synchronously, with no second post-exposure timer. Control enters at that identical would-auto-open boundary and leaves the panel closed. Flag reads or a saved answer alone do not activate the experiment. Teardown and loss of eligibility cancel pending activation; neither arm consumes an offer while waiting for storage. The saved answer does not replay a submit event or force navigation.

SDK activation measures an eligible opportunity to show the treatment, not proof that the browser finished rendering the panel. Counting only successfully mounted treatment users while control never opens would bias the comparison. Actual panel mount and guide completion remain outcomes. A final open request can still fail, and eligibility is checked again before guide delivery.

Legacy per-browser guide markers still suppress offers, but do not establish membership in this new experiment. New shown and consumed-visit markers use the existing prefixes with scope `{hostname}:pathfinder-onboarding-exploring-auto-open-v1:{contextKey}`. Only those new markers restore this cohort's attribution after reload. Both arms write them, and consumed visits survive loading/remount, so a second overlapping guide is not offered on refresh. The current client also respects shown-guide markers from both the saved-exploring and cohort scopes when running the legacy experiment. Older clients cannot see this new scope, so do not re-enable the old flag as a rollback; exclude both flags instead.

**Measurement.** The new event is `pathfinder_onboarding_exploring_auto_open_eligible`, with the same offer fields as the existing event and `experiment_onboarding_exploring_auto_open` for the arm. `opened` means the treatment reached its auto-open request at activation; the actual sidebar mount remains observable through `docs_panel_interaction`. It is not a successful-render assertion. The new flag, rather than the legacy flag, appears in active-experiment enrichment. The SDK owns exposures and Faro event mirroring; the flag deliberately has no legacy tracking key. No survey answer or context key is added to the eligibility event.

**Deployment configuration and signup cohort.** Landing pages belong in the deployment-tools experiment flag payload (`experiences[].pages`), not hard-coded Pathfinder defaults. The current requested destinations are Dashboards (`/dashboards`), Profile (`/profile`), Starred (`/dashboards?starred`) and Playlists (`/playlists`); Connections is excluded. Matching uses the pathname, so Starred is already covered by `/dashboards`. The three-experience limit counts guides, not page patterns. This PR does not change deployment-tools or enable a flag. The deployment configuration also needs the approved guide references and intended newly signed-up audience: a saved exploring answer has no signup timestamp and does not prove a new signup.

**Guide references.** `bundled:` is an internal content-source URI, not a displayed guide name. The `bundled:test-*` values in unit tests are mocked fixtures, not rollout selections. The experiment also accepts supported hosted Interactive learning URLs and other references recognized by `findDocPage`. Choose the real guide or guides in the flag payload; the QA example below is not a content recommendation for every destination.

**Rollout prerequisites.** Validate the own-user API on the target stacks, and test both arms, delayed/missing/failed reads, reload, navigation, dismissal, and account/organization switching. A read-only test on `pathfinder.grafana-dev.net` (Grafana `13.4.0-42669893023`) returned the existing own-user record with a valid exploring answer without changing Setupguide. That proves the source works on that dev stack, not complete auto-open behavior or every supported version/role. No remote flag has been enabled.

**Retirement.** Remove this flag and its remote configuration, the new constants and event, saved-intent reader, bridge and state, transport exception, enrichment support, closed-surface allowlist entries, tests and this documentation. Keep the shared auto-open engine if the original or cohort experiment still uses it. The cohort experiment also uses the identity context helper in the saved-intent state module; retain that helper while it is referenced. Preserve suppression markers until repeat-offer policy is explicitly decided.

### `pathfinder.interactive-learning-banner-experiment`

**Purpose**: A/B test whether an explanatory banner increases engagement with interactive guides.

**Type**: `object` (experiment flag — object-valued so it emits exposure events)

**Default**: `{ variant: 'excluded' }`

**Shape**: variant-only. There is no page targeting — the banner explains Pathfinder itself, not the underlying Grafana page.

```typescript
interface InteractiveLearningBannerConfig {
  variant: 'excluded' | 'control' | 'treatment';
}
```

**Variant behavior**:

| Variant     | Banner | Notes                                                                       |
| ----------- | ------ | --------------------------------------------------------------------------- |
| `excluded`  | No     | Not in the experiment. Identical to pre-experiment behavior.                |
| `control`   | No     | In the experiment, no banner. Identical rendering to `excluded`.            |
| `treatment` | Yes    | Dismissible explanatory banner on the context page and above opened guides. |

A rejected payload (not an object, missing `variant`, or an unknown arm) falls back to `excluded`, so a fat-fingered MTFF value enrolls nobody.

**Exposure timing.** This flag is read lazily by `enrollInteractiveLearningBannerExperiment` when a Pathfinder surface first opens, because "entered the experiment" should mean "had the chance to see the banner". Successful enrollment emits the exposure after optional cohort checks, so the call site is the timing contract — `src/utils/experiments/enrollment-boundary.test.ts` pins the allowed call sites for that reason. `getActiveExperiments` reads the memoised arm rather than evaluating, so analytics enrichment can never enroll a user who has not opened Pathfinder.

**Two placements, three surfaces.** The banner renders in two places, and `surface-coverage.test.ts` pins both against the enrollment seams:

| Placement      | Where                                                                                 | Surfaces                                                     |
| -------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `context-page` | Above the profile bar on the recommendations list (`context-panel.tsx`)               | Sidebar only — floating and full-screen have no context page |
| `guide`        | Above rendered guide content (`DocsPanelContentArea.tsx`, `FloatingPanelContent.tsx`) | Sidebar, floating, and full-screen                           |

The `guide` placement is the one that matters for reach: a guide opened by `?doc=`, a deep link, or the auto-open guide experiment never passes through the context page, so without it the users least likely to know what "Show me" does are exactly the ones who never see the explanation. Copy is identical in both placements; only `interaction_location` differs (`interactive_learning_banner` vs `interactive_learning_banner_guide`), so the readout can tell where it was first seen.

The two placements are never mounted simultaneously — the sidebar's content area is an if/else on the recommendations tab, and the other surfaces have no context page — so the dismissal needs no cross-instance plumbing. It is one hostname-scoped localStorage key, re-read on every mount, which is what makes "dismissed above a guide" also mean "dismissed on the context page".

**Enrollment therefore has one seam per surface**, each in the mount effect that already announces surface ownership: `ContextSidebar` in `src/module.tsx`, `FloatingPanelManager`, and `FullScreenPanel`. `enrollment-boundary.test.ts` pins that set from the other direction — nothing else may enroll. Note the consequence for the readout: **"enrolled" means "opened any Pathfinder surface", not "opened the sidebar"**, because all three can now show the banner.

The banner component itself never enrolls. It reads the memoised arm through `subscribeToEnrollment` + `useSyncExternalStore`, because enrolling from render would let a render React replays or abandons emit the exposure and write its dedupe marker for a banner nobody saw. The subscription earns its keep on floating and full-screen: the manager owns the seam, and child effects run before the parent's, so the banner renders `null` and then re-renders when `notifyEnrollment()` fires.

Enrollment also re-stamps the Faro session `experiments` attribute, because `initFaro` stamped it at boot before any arm was known. The enroller is the only point ordered after the arm resolves, so it owns the re-stamp — but it calls `notifyEnrollment()` from `experiments/enrollment-notifier.ts` rather than importing the stamper. `lib/telemetry/session` pulls in the Faro adapter statically, so importing it from the enroller would download the telemetry chunk even on stacks where `pathfinder.frontend-telemetry` is off; `module.tsx` binds the stamper from inside its telemetry block instead, and with that block skipped the notification is a no-op. Expect the session attribute to gain this cohort mid-session, on first panel open.

**Dismissal**: persisted per browser under `grafana-pathfinder-interactive-learning-banner-dismissed-{hostname}`. Dismissing hides the banner permanently but does **not** un-enroll the user — they stay in the treatment arm for analysis.

**Behavior events** (in addition to the exposure): `pathfinder_interactive_learning_banner_shown` (once per page load) and `pathfinder_interactive_learning_banner_dismissed`. Both carry `interaction_location: interactive_learning_banner` (context page) or `interactive_learning_banner_guide` (above a guide). Control renders nothing, so these events are treatment-only by construction — engagement comparisons must use guide-interaction events that carry the experiments enrichment, not these. See [EXPERIMENT_TESTING.md](./EXPERIMENT_TESTING.md#verifying-banner-analytics) for the readout contract.

**Code**: everything except the registry entry, the three enrollment seams, and the two banner mount lines lives in [`src/utils/experiments/interactive-learning-banner.ts`](../../src/utils/experiments/interactive-learning-banner.ts) and [`src/components/InteractiveLearningBanner/`](../../src/components/InteractiveLearningBanner/), so retiring the experiment is a directory delete plus the registry entry. [`enrollment-notifier.ts`](../../src/utils/experiments/enrollment-notifier.ts) is shared machinery and stays.

**Tracking key**: `interactive_learning_banner_experiment`

---

### `pathfinder.cohort-help-button-nudge-experiment`

Object flag, default `{ "variant": "excluded" }`. Active payloads may restrict enrollment to recommender cohorts:
`{ "variant": "control", "cohorts": ["<cohort-name>"] }` or
`{ "variant": "treatment", "cohorts": ["<cohort-name>"] }`.
Keep the legacy `pathfinder.help-button-nudge-experiment` excluded: older plugins do not
understand cohort gating. The new flag and experiment ID prevent those clients from enrolling.

When cohorts are configured, both arms wait for confirmed membership through the shared cohort reader.
Unknown membership, errors, nonmembers, identity changes, disabled analytics, and unavailable
telemetry fail closed: no Learn button or exposure. Membership is page-local, never persisted;
previous enrollment and dismissal markers cannot bypass eligibility. The reader uses the configured
recommender's `/api/v1/cohorts` endpoint with a SHA-256 email hash and the existing consent,
Cloud, URL validation, timeout, and retry protections.

Control leaves the toolbar unchanged. Treatment inserts Learn immediately before Help after
membership is confirmed. Its first appearance expands the toolbar space and fades in over 400 ms;
reduced-motion users see it immediately. Toolbar remounts do not repeat the animation. The hint
waits until the entrance completes. The button uses Grafana orange (`#FF780A`); the hint has a
neutral background and orange icon. Neither sparkles nor pulses.

Attention ends on the first toolbar click or another route opening interactive learning. Hint
close/Escape dismisses only the hint; it also expires after ten seconds unless hovered/focused.
Dismissal and enrollment persist in localStorage by namespace and user, including across browser
restarts, but membership must be confirmed again on each load. Only the attention dismissal keeps
the legacy key (`pathfinder-help-button-nudge-v1:dismissed:<namespace>:<user>`), so a user who
already dismissed the nudge sees a neutral button without the hint after membership is confirmed. Enrollment, hint dismissal, and the
small-screen marker live under `pathfinder-cohort-help-button-nudge-v1:state:`; legacy enrollment
cannot relax this experiment's enrollment preconditions. A lookup that fails or times out is
retried on the next in-app navigation or tab re-show, at most once every 30 seconds.

Enrollment requires a unique visible desktop Help button. Opening learning before enrollment
suppresses attention and the hint, but treatment members still enroll and see the neutral button.
Mobile layouts, hidden tabs, anonymous users, and unsupported toolbar markup do not enroll.
The new experiment ID is `pathfinder-cohort-help-button-nudge-v1`, group `closed-help-toolbar`.
The SDK owns exposure reporting; there is no `trackingKey`. Exposure deduplication is per Faro
session/assignment, not per person. Existing click, hint-dismissal, and small-screen outcome names
and properties remain unchanged. Small-screen skips are reported only for confirmed members.

Remote rollout remains separate: configure the same cohort in both active arms, keep excluded
outside the chosen population, and verify org/stack bucketing and collector delivery before launch.
Do not enable the legacy flag. Preview mode bypasses membership for visual testing only and emits
no experiment telemetry.

Retirement removes `help-button-attention/`, its bootstrap, constants, registry entries, events,
closed-surface telemetry exceptions, and remote flags. Keep the shared cohort reader in `utils/experiments/`:
it is shared by both experiments. Remove the SDK only when no remaining experiment uses it.

### `pathfinder.guide-translations`

**Type**: Boolean

**Purpose**: Release gate for translated guides (see `docs/design/I18N.md`). Every part of the guide-language work that can change what a reader sees checks it, either through `useGuideLanguage()` (`enabled`) or `isGuideTranslationsEnabled()` in `src/utils/guide-translations-enablement.ts`.

**Default**: `false`. OSS and self-managed Grafana have no flag provider, so the gate stays off there. The pilot is Cloud only.

**Behavior**:

- **`true`**: the guide language is the reader's saved preference, otherwise Grafana's UI locale, and `applyOneShotOverride` applies a one-open language. A `?guideLang=` link hint applies a one-open language to the guide the link opens. The translation notice shows when the open guide's `translation` annotation lists stale or fallback blocks.
- **`false`**: `useGuideLanguage()` reports `enabled: false`, `effective` is always the guide's canonical language, `override` is `null`, `applyOneShotOverride` does nothing, a `?guideLang=` link hint is removed from the URL without effect, and the saved preference is never read from user storage. The language picker slot in the panel chrome renders nothing either way until a later change fills it. The translation notice renders nothing.

The flag is read once per page load, so a flip takes effect on the next reload.

**Rollout**: registering it in MTFF needs both `flags/` and `flag-definitions.libsonnet` in `grafana/deployment_tools`, marked `Public()`, with the remote default `false`. That registration is a separate change and must land before any gated translation change is turned on for a test stack. Enable it for one stack's namespace only, the way `pathfinder.learning-insights` is rolled out.

**Local testing**: Local OSS development cannot reach MTFF and sees the default. Grafana's runtime puts a local-storage provider ahead of MTFF where `createOpenFeatureLocalStorageProvider` exists. From its source (`@grafana/runtime` 13.3.0), it reads the key `grafana.openfeature.pathfinder.guide-translations` and JSON-parses the value, so `localStorage.setItem('grafana.openfeature.pathfinder.guide-translations', 'true')` followed by a reload should turn the gate on in that browser. This was read from the source and has not been exercised in a browser.

**Tracking key**: `guide_translations`

---

## SDK backend discovery

At startup, the plugin probes the namespaced SDK health route on Cloud stacks, including when the boot toggle map is empty. For other concrete namespaces, discovery requires both Grafana registration flags, `appplugins.loadAppManifest` and `appplugins.registerAPIServer`. OSS also requires the server-side `grafana.useRouterMiddleware` flag.

A successful probe enables SDK-backed features for the current namespace. Feature requests can still fail independently. Cloud and registered OSS installations keep tenant settings writes on the SDK store during an outage. Unregistered OSS installations can save plugin JSON settings.
See [SDK backend and resource access](../design/BACKEND_PROXY_PATTERN.md).

---

## How it works

### Architecture

The plugin connects to MTFF via the OFREP (OpenFeature Remote Evaluation Protocol) Web Provider:

```
Plugin (React)  -->  OpenFeature SDK  -->  OFREPWebProvider  -->  MTFF (/apis/features.grafana.app/...)
```

### Initialization

OpenFeature is initialized once at plugin load time in `src/module.tsx`:

```typescript
import { initializeOpenFeature } from './utils/openfeature';

await initializeOpenFeature();
```

This sets up the OFREP provider with the current namespace as targeting context:

```typescript
await OpenFeature.setProviderAndWait(
  OPENFEATURE_DOMAIN,
  new OFREPWebProvider({
    baseUrl: `/apis/features.grafana.app/v0alpha1/namespaces/${namespace}`,
    disableVisibilityRefresh: true, // Do not refresh
    cacheMode: 'disabled', // Do not write to localStorage
    timeoutMs: 10_000,
  }),
  {
    targetingKey: config.namespace,
    namespace: config.namespace,
    ...config.openFeatureContext,
  }
);
```

The domain `grafana-pathfinder-app` isolates this plugin's flags from Grafana core and other plugins.

### Evaluating flags

#### In React components (hooks)

Use the re-exported OpenFeature React hooks:

```typescript
import { useBooleanFlag } from '../../utils/openfeature';

const MyComponent = () => {
  const autoOpen = useBooleanFlag('pathfinder.auto-open-sidebar', false);
  // ...
};
```

Available hooks:

- `useBooleanFlag(flagName, defaultValue)` - For boolean flags
- `useStringFlag(flagName, defaultValue)` - For string flags
- `useNumberFlag(flagName, defaultValue)` - For number flags

These hooks must be used within an `OpenFeatureProvider` component tree.

#### In non-React code (synchronous)

Use `getFeatureFlagValue()` for boolean flags. Experiment flags are read through their own module under `src/utils/experiments/`, never directly, because the read is what enrolls a user.

```typescript
import { getFeatureFlagValue } from '../../utils/openfeature';

const shouldAutoOpen = getFeatureFlagValue('pathfinder.auto-open-sidebar', false);
```

#### Async evaluation with guaranteed readiness

Use `evaluateFeatureFlag()` when you need to wait for the provider to be ready:

```typescript
import { evaluateFeatureFlag } from '../../utils/openfeature';

const autoOpen = await evaluateFeatureFlag('pathfinder.auto-open-sidebar');
```

### Exposure dedup

`pathfinder_feature_flag_evaluated` fires **once per (hostname, flag, variant) combination per browser**, persisted in localStorage under `grafana-pathfinder-experiment-exposure-reported-{hostname}:{flagKey}:{variant}`. Subsequent page loads where the user is still in the same arm produce zero events; variant reassignment (e.g. control → treatment) yields a new key and re-fires, which is what downstream A/B tools expect for fresh-arm exposures.

The legacy exposure reporter keeps an in-memory `Set` as a fast path so the same flag never fires twice within a single page load, even when localStorage is unavailable.

### Analytics tracking

Raw flag evaluations do not emit experiment exposures. New experiments use the shared cohort-aware SDK factory. The legacy banner explicitly calls its exposure reporter after eligibility; its `trackingKey` identifies that event.

## Adding a new feature flag

### 1. Define the flag

Add the flag to `pathfinderFeatureFlags` in `src/utils/openfeature.ts`:

```typescript
const pathfinderFeatureFlags = {
  // Existing flags...

  'pathfinder.my-new-feature': {
    valueType: 'boolean',
    values: [true, false],
    defaultValue: false,
  },
} as const satisfies Record<`pathfinder.${string}`, FeatureFlag>;
```

**Naming convention**: Use kebab-case format `pathfinder.<feature-name>`.

### 2. Use the flag

```typescript
// React component
import { useBooleanFlag } from '../../utils/openfeature';

const MyComponent = () => {
  const isEnabled = useBooleanFlag('pathfinder.my-new-feature', false);
  if (!isEnabled) return null;
  return <div>My feature content</div>;
};

// Non-React code
import { getFeatureFlagValue } from '../../utils/openfeature';
const isEnabled = getFeatureFlagValue('pathfinder.my-new-feature', false);
```

### 3. Register the flag in MTFF

Register the flag in the Multi-Tenant Feature Flag Service so it can be evaluated at runtime. This is managed through Grafana's internal MTFF configuration.

### 4. Document the flag

- Add to the "Current feature flags" section in this document
- Include purpose, type, default, behavior, and tracking key

## Testing

### Grafana Cloud

Feature flags are evaluated via MTFF. To test:

1. Register the flag in MTFF with appropriate targeting
2. Deploy the plugin
3. Verify in browser console:

```javascript
// View experiment config
window.__pathfinderExperiment;
```

### Local development (Grafana OSS)

MTFF is not available in OSS. Flags will use their default values. To test non-default states, you can:

1. Use the experiment debug utilities exposed on `window.__pathfinderExperiment`
2. Mock the OpenFeature provider in tests

### Testing both states

- **Default behavior**: Ensure the flag's default value produces correct behavior
- **Enabled/disabled**: Verify both flag states work correctly
- **Error handling**: Verify graceful fallback when evaluation fails (should return default value)

## Best practices

### 1. Default values

Always provide sensible defaults that maintain existing behavior if flag evaluation fails:

```typescript
// Good: Feature hidden by default if flag fails
const showNewFeature = useBooleanFlag('pathfinder.new-feature', false);

// Good: Maintain existing behavior if flag fails
const showExistingFeature = useBooleanFlag('pathfinder.existing-feature', true);
```

### 2. Flag naming

- Use descriptive kebab-case names: `pathfinder.auto-open-sidebar` not `pathfinder.feature1`
- Always prefix with `pathfinder.` to identify plugin-specific flags
- Use consistent naming for tracking keys (snake_case): `auto_open_sidebar`

### 3. Flag lifecycle

1. **Introduction**: Define flag with safe default, register in MTFF
2. **Validation**: Enable for testing, gather feedback, adjust targeting
3. **Stabilization**: Enable for all users once stable
4. **Cleanup**: Remove flag from code once feature is permanent

## Common issues

### Issue: Flag always returns default value

**Causes**:

1. `config.namespace` not available (prevents OpenFeature initialization)
2. MTFF not reachable (network/auth issue)
3. Flag not registered in MTFF
4. Flag name mismatch (check for typos)

**Solution**:

- Check browser console for `[OpenFeature]` warnings
- Verify initialization succeeded (no errors in console)
- Verify flag name matches MTFF registration exactly

### Issue: Flag not available in OSS

**Cause**: MTFF is a Grafana Cloud service. OSS instances cannot reach it.

**Solution**: This is expected. Flags will use their default values in OSS. Design defaults accordingly.

## References

- [OpenFeature specification](https://openfeature.dev/specification)
- [OpenFeature React SDK](https://openfeature.dev/docs/reference/technologies/client/web/)
- [OFREP Web Provider](https://github.com/open-feature/js-sdk-contrib/tree/main/libs/providers/ofrep-web)
- Source: `src/utils/openfeature.ts`
