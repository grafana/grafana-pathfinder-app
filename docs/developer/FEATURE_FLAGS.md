# Feature flags in grafana-pathfinder-app

This document explains how feature flags are implemented in the grafana-pathfinder-app plugin using the OpenFeature SDK and Grafana's Multi-Tenant Feature Flag Service (MTFF).

## Overview

The plugin uses the [OpenFeature](https://openfeature.dev/) standard with the OFREP Web Provider to evaluate feature flags dynamically at runtime via Grafana Cloud's MTFF service. This approach:

- Leverages a vendor-neutral open standard (OpenFeature)
- Supports boolean, string, number, and object-valued flags
- Enables A/B experiments with variant assignment and targeting
- Provides domain-isolated evaluation (does not conflict with Grafana core or other plugins)
- Uses explicit SDK activation for experiment exposures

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
- **`false`**: no coordinator is provided. Steps complete only through their own objective checks, Show me and Do it, as before passive completion; no passive polling, DOM observation or pop-out observation subscriptions run.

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

### Experiment payloads

Use the [create-experiment skill](../../.cursor/skills/create-experiment/SKILL.md) to add, review or retire experiments. Both current flags default to `{"variant":"excluded"}`. Only eligible control and treatment opportunities activate the SDK. Keep the deployed keys, groups, assignment scope and event names stable across releases.

New experiment definitions can opt into an optional `audience` on the flag and on each guide. Omission skips cohort filtering at that level. An experiment-wide rule and a guide rule must both pass. Use exactly one mode with a nonempty list of distinct cohort slugs.

```json
{
  "variant": "treatment",
  "audience": { "mode": "exclude-any", "cohorts": ["previous-participants"] },
  "experiences": [
    {
      "guide": "bundled:first-dashboard",
      "pages": ["/dashboards"],
      "audience": { "mode": "include-any", "cohorts": ["new-users"] }
    }
  ]
}
```

This example requires a successful response containing `new-users` and omitting `previous-participants`. A successful empty list satisfies exclusion only. Missing membership, malformed data and lookup failures block the targeted opportunity in both arms. Keep the existing Learn contract below. Use a new flag key before introducing restrictions that older clients could ignore.

Membership is shared in memory for one identity and Faro session. A changed session or 15-minute expiry invalidates the result before reuse. A visible tab can refresh immediately. Hidden tabs recheck when shown. The client hashes the exact signed-in email. Check publisher casing, snapshot time and known identities before activation. See [experiment testing](EXPERIMENT_TESTING.md).

### `pathfinder.onboarding-exploring-auto-open-experiment`

The saved-exploring experiment requires a confirmed exploring answer on a configured page. The current flag has no cohort rule. It targets free-trial stacks in canary and production with an even split using the default targeting key. The client validates one to three guides and their page patterns as a unit.

**Pathfinder-only source.** The reader runs only while this flag is active, started and stopped by the experiment itself. (Grafana renders `grafana/app/chrome/v1` components only for `grafana-setupguide-app`, so a chrome extension would never mount.) It uses the signed-in user's existing Grafana user-storage HTTP API: `/apis/userstorage.grafana.app/v0alpha1/namespaces/{namespace}/user-storage/grafana-setupguide-app:{uid}`. Namespace and UID come from the current Grafana runtime context; numeric user ID is used only when Grafana has no UID. It reads the JSON string at `spec.data['onboarding-flow.survey-intent']` and validates the survey answer. There is no Setupguide release, component export, RudderStack interception or backend permission change required.

This is a narrow, reviewed direct-read exception to the App Platform proxy policy: user storage authorizes the signed-in caller's own record, and anonymous sessions never request it. The compatibility adapter owns the private storage-key/schema and alpha-API dependency. Never use a caller-supplied user/namespace, an internal storage constructor or a spoofed plugin context. A 401/403, missing resource, malformed answer or failed request must not enroll. The adapter does not copy the survey into analytics or logs. Its context key includes namespace, numeric user ID, organization ID, user UID and sign-in state.

Setupguide navigates before its asynchronous save finishes. Bounded retries and revalidation on navigation/visibility cover that race without a new producer event. Reads and retries run only on configured experiment pages; leaving those pages cancels pending work. Reads are canceled or ignored after teardown/context changes. A server-only read deliberately excludes a save that fell back to browser-local storage; the legacy key is not user-scoped and must not be used as an eligibility fallback. There is no continuous cross-tab subscription. The source is the latest completed server save; a newer selection whose save is still pending cannot be observed until it reaches the server.

**Attribution after exposure.** A failed or unavailable revalidation blocks new offers but preserves an already-enrolled arm for progress and completion telemetry. A successful non-exploring answer or an identity change clears that attribution.

Both arms wait 200 ms, then recheck intent, identity, route, visibility and panel availability before activation. Control consumes the same opportunity without opening a panel. Treatment queues a request before publishing to Grafana. It retries missed opens for up to 30 seconds, then discards stale work. A matching mount hands the guide to the first accepting consumer. Only that acknowledgement commits the treatment marker. New markers use localStorage scoped by hostname, experiment, identity and guide. Older suppression keys remain readable. Session storage tracks the current visit and SDK assignment.

`pathfinder_onboarding_exploring_auto_open_eligible` retains its original `opened` field indicating a scheduled request. Measure accepted launches with `pathfinder_onboarding_exploring_auto_open_delivered`. Use the guide render event to check content loading.

### `pathfinder.cohort-help-button-nudge-experiment`

Object flag, default `{ "variant": "excluded" }`. Active payloads require a nonempty list of recommender cohorts to exclude:
`{ "variant": "control", "cohorts": ["<cohort-name>"] }` or
`{ "variant": "treatment", "cohorts": ["<cohort-name>"] }`.
Both arms wait for a successful membership lookup through the same cohort reader used by auto-open guides. Membership in any configured cohort excludes the user from both control and treatment. Users outside every listed cohort can enroll, including a valid empty membership response. For this experiment, `cohorts` is an exclusion list: `pathfinder-learn-button-treatment` identifies users previously shown treatment, who must not enter the relaunch. Missing, empty, malformed, and singular `cohort` targeting payloads are rejected; this experiment never defaults to an unrestricted audience.
Unknown membership, errors, excluded cohort members, identity changes, disabled analytics, and unavailable
telemetry fail closed: no Learn button or exposure. Membership is page-local, never persisted;
previous enrollment and dismissal markers cannot bypass eligibility. The reader uses the configured
recommender's `/api/v1/cohorts` endpoint with a SHA-256 email hash and the existing consent,
Cloud, URL validation, timeout, and retry protections.

Control leaves the toolbar unchanged. Treatment inserts Learn immediately before Help after
nonmembership in all excluded cohorts is confirmed. The first mounted nudge commits `:attention-shown` immediately, so leaving before timeout still suppresses repeat attention. The settled button remains available. `pathfinder_help_button_presented` records the initial presentation mode in `attention`. Its first appearance expands the toolbar space (400 ms), then draws the
border, fades the button in and glides a soft sheen across it (800 ms); reduced-motion users see it
immediately. Toolbar remounts do not repeat the animation. The hint fades in once the border is drawn.
The highlight uses the theme's `badge/orange/border` and `accent/subtleBackground` tokens; the hint has a
neutral background and orange icon. Neither sparkles nor pulses. After 6 s the hint and the highlight fade out together.

The first toolbar click or another route opening interactive learning ends attention and future click
attribution. Hint close/Escape dismisses only the hint. After six seconds, unless hovered/focused,
or on an outside pointer press, the hint and highlight fade without ending click attribution.
A Help pointer press can expire the hint before its click; that click is still attributed. Visual
expiry persists separately, so reloading keeps the neutral button while retaining the first-click outcome.
Dismissal and enrollment persist in localStorage by namespace and user, including across browser
restarts, but nonmembership must be confirmed again on each load. Only the attention dismissal keeps
the legacy key (`pathfinder-help-button-nudge-v1:dismissed:<namespace>:<user>`), so a user who
already dismissed the nudge sees a neutral button without the hint after eligibility is confirmed. Enrollment, hint dismissal, visual expiry (`:attention-expired`), and the
small-screen marker live under `pathfinder-cohort-help-button-nudge-v1:state:`; legacy enrollment
cannot relax this experiment's enrollment preconditions. A lookup that fails or times out is
retried on the next in-app navigation or tab re-show, at most once every 30 seconds.

Enrollment requires a unique visible desktop Help button. Opening learning before enrollment
suppresses attention and the hint, but eligible treatment users still enroll and see the neutral button.
Openings while membership is unresolved are remembered only in memory, then persisted after eligibility
is confirmed. Excluded cohort members and changed identities do not acquire new dismissal or enrollment state.
Mobile layouts, hidden tabs, anonymous users, and unsupported toolbar markup do not enroll.
The new experiment ID is `pathfinder-cohort-help-button-nudge-v1`, group `closed-help-toolbar`.
The SDK owns exposure reporting; there is no `trackingKey`. Exposure deduplication is per Faro
session/assignment, not per person. Existing click, hint-dismissal, and small-screen outcome names
and properties remain unchanged. Small-screen skips are reported only for confirmed eligible nonmembers.
Each new SDK exposure also emits `pathfinder_help_button_enrolled` to RudderStack with `experiment_id`,
`experiment_help_button_nudge`, `exposure_id`, and the boolean `attention_dismissed_at_enrollment`.
The same boolean enriches Faro's `experiment_viewed`. It identifies already-dismissed users even when
they never click; join by exposure ID and segment both arms consistently. SDK deduplication prevents
repeat enrollment events on reload within the same assignment/session. No cohort names are sent.

Both arms exclude `pathfinder-learn-button-treatment`. Allocation uses the Grafana Cloud organization. Verify publication and the served membership endpoint before enabling traffic. Preview mode uses isolated state and suppresses experiment reporting.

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

### Exposure and presentation

The experiment SDK owns `experiment_viewed` and session deduplication. Reading a flag or inspecting the enrollment cache emits no exposure. Use localStorage for display frequency, independently of SDK reporting.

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
