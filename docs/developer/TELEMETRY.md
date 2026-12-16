# Telemetry: Faro and RudderStack

How Pathfinder ships frontend telemetry, what instrumentation a new feature gets for free, and when to add custom instrumentation. This doc backs the `/review` instrumentation coverage check and the `analytics-and-telemetry` concern in `docs/design/CONCERNS.md`.

## Two pipelines

| Pipeline                             | Purpose                                                  | Entry point                                       | Destination                                           |
| ------------------------------------ | -------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| **RudderStack** (product analytics)  | What users do — funnels, adoption, experiments           | `reportAppInteraction()` (`src/lib/analytics.ts`) | Grafana's analytics warehouse via `reportInteraction` |
| **Faro** (operational observability) | Whether the plugin works — errors, latency, degradations | `src/lib/telemetry/` facade + adapter             | Frontend Observability (ops collector)                |

Both are Grafana-internal signals; neither is customer-visible. Every RudderStack event is mirrored into Faro (see below), so the two pipelines can be cross-checked against each other.

## Architecture

`src/lib/telemetry/` is layered; `src/lib/faro.ts` is a compatibility barrel over it.

- **Adapter** (`faro-adapter.ts`) — owns the SDK. Runs an isolated Faro instance (separate from Grafana core's), Cloud-only, volatile sessions. Every primitive is wrapped in `guardTelemetry`: telemetry must never break the app it observes.
- **Filtering** (`filtering.ts`) — `beforeSend` pipeline. Attribution whitelist (only Pathfinder stack frames, `[pathfinder]`-prefixed logs, resource timings to docs/recommender hosts) plus an activity gate (nothing except errors and a few named experiment events is sent until Pathfinder is actually open).
- **Typed facade** (`facade.ts` + `types.ts`) — domain operations (`recordContentFetch`, `recordRecommenderFallback`, …) over the `TELEMETRY_EVENTS` / `TELEMETRY_MEASUREMENTS` name registry. The registry is the schema surface: one reviewable file.
- **Bridge** (`bridge.ts`) — entry-eager modules (`analytics.ts`, `logging.ts`) reach Faro through a late-bound bridge so the SDK stays out of `module.js` (enforced by `entry-bundle-boundary.test.ts`).
- **Session replay** (`replay.ts` + `replay-scrub.ts`) — a masked rrweb recorder behind `pathfinder.session-replay`. Not part of the `instrumentations` array: it is added via `faro.instrumentations.add()` the first time Pathfinder is opened, because starting at page load would put rrweb's opening full-DOM snapshot on the wrong side of the activity gate and leave a stream of mutations with nothing to apply them to. Both the module and the instrumentation package are dynamically imported, so nothing loads when the flag is off.

Browser errors use `error` and `unhandledrejection` event listeners without replacing or calling Grafana's global handlers. Ambient errors require an absolute HTTP(S) URL with a Pathfinder asset path or the named Pathfinder `webpack:` source namespace. Dashboard query parameters, origin-less asset paths, empty-hostname `webpack:` URLs, and `webpack-internal:` frames do not establish ownership. Faro SDK wrapper sources are excluded only in `webpack:` frames; bundled HTTP(S) frames cannot distinguish SDK wrappers from other code in a plugin asset. Explicitly reported errors remain visible, including ResizeObserver errors attributable to Pathfinder.

Telemetry and completion-hook chunk imports retry `ChunkLoadError` failures up to three times, after 1, 5, and 30 seconds. An `online` event advances a pending retry. Other failures are not retried. Telemetry loading runs independently of plugin registration. While the completion hook loads, the recorder buffers up to 100 completions in memory for the current user and organization, then replays them into the durable queue. This volatile startup buffer extends the completion-records contract before durable queue acceptance. At capacity it drops the newest fact and logs a warning, whereas the durable queue evicts the oldest eligible record and reports degradation. A replay rejected by every listener leaves the fact eligible for a later completion event but removes it from the startup buffer. Resets discard buffered facts in the resetting tab only; a reset in another tab cannot clear this buffer, so recovery may queue a pre-reset completion. A reload before the hook accepts the facts also loses this temporary buffer.

## What a new feature gets for free

Four channels; three cost nothing beyond conventions the repo already follows:

| Channel               | Fires when                                                                      | Cost to a new feature                                           |
| --------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Auto-instrumentations | Unhandled errors, sessions, views, fetch timings to tracked hosts               | Zero — SDK-level                                                |
| Analytics mirror      | Every `reportAppInteraction()` call is mirrored into Faro as a user action      | Zero, if the feature adds product analytics (convention)        |
| Logger bridge         | Every `logger.info/warn/error` becomes a Faro log; throwables become exceptions | Zero, if the feature logs via `src/lib/logging.ts` (convention) |
| Custom facade ops     | Hand-written per operational funnel                                             | Deliberate work — see the decision rule                         |

So: a feature that reports its user-facing actions via `reportAppInteraction` and logs ordinary failures via `logger` is already observable. It does **not** need bespoke Faro design unless one of the decision-rule conditions below applies.

## Decision rule: when to add custom instrumentation

Add a typed facade op when the feature has any of:

1. **A fallback or degradation ladder** — a path where the app silently falls back to a lesser tier (e.g. content-fetch tiers, recommender fallback). Emit a `pushFaroEvent`-backed facade op so degradations are countable and alertable.
2. **A latency budget** — an async operation whose duration matters operationally (e.g. recommender round-trip, panel time-to-ready). Emit a `pushFaroMeasurement`-backed facade op with a namespaced value name (`*_ms`), never Faro's default web-vitals names.
3. **A critical multi-step operation** whose outcome should be stamped (ok/error/timeout) — wrap it in `withFaroUserAction` (e.g. guide open, sequence run).
4. **A new panel surface** with no URL to derive a view from — call `setFaroViewName` so sessions remain attributable to a view.

If none apply, the free channels cover you. When in doubt, ask: _if this silently degraded in production, would we see it?_ An error, stable logger signal, or analytics outcome is sufficient for an ordinary failure. Fallback ladders, latency budgets, critical multi-step operations, and no-URL panels still require the structured signals above.

## How to add a custom facade op

1. Add the event/measurement name to `TELEMETRY_EVENTS` or `TELEMETRY_MEASUREMENTS` in `src/lib/telemetry/types.ts` (`pathfinder_*` prefix).
2. Add a typed operation to `src/lib/telemetry/facade.ts` that encodes the attribute shape.
3. Call the operation from the feature. Never call `pushFaroEvent` / `pushFaroMeasurement` directly from product code — they are not exported from the compatibility barrel, and `src/lib/telemetry/facade-boundary.test.ts` reserves both names outside `src/lib/telemetry/`. The same test also forbids importing `faro-adapter` directly from outside `src/lib/telemetry/` (only `src/lib/faro.ts` may), so product code reaches adapter helpers through the compatibility barrel, never the adapter module.

Span helpers (`withFaroUserAction`, `setFaroUserActionAttributes`), explicit error pushes (`pushFaroError` from error boundaries), and view setters (`setFaroView`/`setFaroViewName`) may be used directly from components.

## Cloud token workflow diagnostics

The completion observer logs `Cloud token workflow remains unavailable on its expected page` through the shared logger after repeated unavailable checks span at least 60 seconds while the objective's `on-page:` checks pass. The warning is emitted at most once per mounted guide observation session, including controller mode, where page and workflow checks run in the live tab. Leaving the expected page, a known workflow result, or a gap longer than 65 seconds resets the interval.

The log carries only the fixed `workflow: cloud_access_policy_token` and `reason: form_contract_unavailable` fields. It includes no guide identifiers, URLs, selectors, form content, or credentials. This is a possible contract-drift signal, not proof: leaving the token form closed on the expected page can also trigger it. An absent success marker in a recognized form remains an ordinary incomplete result and does not trigger this warning.

## Authoring lesson engagement

`pathfinder_authoring_guide_opened` reports an accepted launch of the bundled authoring lesson. It uses `reportAppInteraction` and the existing telemetry controls. It does not prove that the lesson finished rendering.

The event has three feature-specific properties:

- `guide_id`: `create-your-first-guide`.
- `guide_source`: `bundled`.
- `source`: `empty_editor`, `recommender`, or `direct_link`.

The companion reports once per open session. Repeated launch clicks while it remains open do not add events. URL-driven reader launches report through the shared auto-launch listener or the full-screen URL fallback, not both. Reader restoration, editor Preview, ordinary guides, and a disabled lesson do not add this event. The event does not include URL parameters, titles, guide content, selectors, or recorded values.

Lesson progress and completion use the existing `pathfinder_guide_progress` and `pathfinder_guide_completed` events. Filter those events by the same `guide_source` and `guide_id`. Progress milestones still require `pathfinder.progress-analytics`. The lesson does not enable that flag or add a second completion reporter.

Legacy step-event block metadata still uses the ambient guide index. For companion steps, `block_position` is not reliable and can be absent. Do not use this field to measure lesson progress. Use the guide progress and completion events instead.

Draft saves, publishing, and other authoring usage are reported by the [block editor events](#block-editor-events).

## Block editor events

The block editor reports what authors do, never what they write. Every event goes through `reportAppInteraction`, so the Faro mirror and the existing consent and environment gates apply. The reporters live in `src/components/block-editor/block-editor-analytics.ts`.

| Event                                  | Fires when                                                            | Properties                                                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `pathfinder_block_editor_opened`       | The editor mounts, once any stored draft has been restored            | `embedded`, `restored_draft` (a stored local draft was loaded; false when it failed to load)                                    |
| `pathfinder_block_editor_block_action` | An author acts on a block                                             | `action`, and where known `container`, `block_type`, `target_type`, `block_count`, `is_editing`                                 |
| `pathfinder_block_editor_guide_action` | An author acts on the guide or the editor chrome                      | `action`, and where known `view_mode`, `block_count`, `confirmed`                                                               |
| `pathfinder_block_editor_save`         | A draft save, publish or unpublish settles                            | `action`, `outcome`, `previous_status`, `block_count`, `overwrite_prompt`, `duration_ms`, and `http_status` on a failed request |
| `pathfinder_block_editor_recording`    | Recording into a section or conditional starts, stops or is discarded | `action` (`started`, `stopped`, `discarded`), `target` (`section`, `conditional`), `step_count` on stop and discard             |

Block `action` values: `add`, `edit`, `cancel_form`, `delete`, `bulk_delete`, `duplicate`, `move`, `nest`, `unnest`, `merge`, `split`, `switch_type`, `preview`, `set_author_note`. `container` is `root`, `section` or `conditional`. `block_type` and `target_type` are block types in snake_case (`code_block`). `merge` and `switch_type` carry the resulting type in `target_type`; `merge`, `split` and `bulk_delete` carry `block_count`. `add` and `edit` fire when the block form is submitted, and `cancel_form` when it is closed without submitting. Blocks created by a recording are not reported as `add` events. The recording's `step_count` is the number of steps recorded, before any the author drops in the poor selector review. Starting a recording while another is in progress throws the earlier one's steps away; that one reports `discarded` with its own `target`, and starting a new guide does the same. Every `started` is therefore followed by one `stopped` or `discarded` unless the editor closes mid-recording.

Guide `action` values: `new_guide` (`confirmed` is true when the discard prompt was accepted), `import`, `import_markdown` (`block_count` is the number of blocks appended), `load_template`, `copy_json`, `download_json`, `open_library`, `load_from_library`, `delete_from_library`, `open_github_pr`, `open_tour`, `open_details`, `save_details`, `undo`, `redo`, `toggle_selection_mode`, `reset_preview_progress` and `set_view_mode` (`view_mode` is `edit`, `preview` or `json`).

Save `action` is `save_draft`, `publish` or `unpublish`. `previous_status` is `not_saved`, `draft` or `published` at the click, so a `publish` with `previous_status = published` is an update. `outcome` values:

- `ok`: the write landed.
- `error`: the request failed; `http_status` is set when the failure carried one.
- `cancelled`: the author declined the overwrite prompt, or the tracked guide changed during the save.
- `rejected`: the editor refused before writing (no blocks, no usable name, or a draft save over a published guide).
- `guide_deleted`: the tracked guide no longer exists (404), including when the read that found it missing was shared with the editor's restore.
- `name_conflict`: a deleted guide's name was reclaimed (409).

`duration_ms` is time spent on backend work only. It excludes any wait on the overwrite prompt, and `overwrite_prompt` is true for a save that showed one, so latency queries can filter on it. A click ignored because another save is settling reports nothing.

Backend work also runs as critical Faro spans named `pathfinder_block_editor_save_request`, a different name from the event so its mirror is never mistaken for a span. Each carries `action`, a `phase` and an `outcome`:

- `phase: save`: the save up to its write. `outcome` is `ok`, `cancelled`, `error` or `timeout`, or `skipped` when it stopped to ask about an overwrite without writing. A `skipped` span ends there, before the author answers.
- `phase: overwrite`: the write after the author confirmed, with `ok`, `error` or `timeout`.

A span opens only when no other Faro action is active, and the tracker never changes an action it did not open. During a preview run, for example, the save has no spans and its mirror is attached to the running action as an event.

The wait on the prompt is inside no span, so a slow answer cannot time one out. The `pathfinder_block_editor_save` mirror is pushed after the spans have ended, once per save, and is the place to read the final outcome.

These events carry no guide ids, titles, resource names, author names, block content, selectors, recorded values or URLs. Counts are top-level block counts. Step events fired by the editor's preview are separate and are described under [Step events and percentages](#step-events-and-percentages).

## Spotlight pop-outs

A spotlight pop-out opens the sidebar without a click, so its events answer three questions: did it open, for which spotlight, and what did the user do next.

| Event                                 | Fires when                                                       | Properties                                                                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pathfinder_docs_panel_interaction`   | The sidebar mounts after a pop-out                               | `action: 'auto_open'`, `source: 'spotlight_pop_out'`, `spotlight_path` (the spotlight's primary page path)                                                 |
| `pathfinder_spotlight_pop_out_opened` | Straight after, once per pop-out, when the browser marks it seen | `spotlight_path` (the spotlight's primary page path), `pop_out_version` (its `popOutVersion`), `cohort_restricted` (true when the spotlight has `cohorts`) |
| `pathfinder_open_resource_click`      | The user starts a spotlight guide from the hub                   | `interaction_location: 'hub_featured_card'`, `spotlight_path` (the spotlight that placed the card; absent for featured cards from other sources)           |

All three carry the same `pathfinder_session_id`, so join on it to measure pop-out to guide start. Both `pathfinder_docs_panel_interaction` and `pathfinder_open_resource_click` carry `spotlight_path`, so opens and guide starts per spotlight need no join. A card's `spotlight_path` comes from the recommender, so it also attributes clicks by users who opened the sidebar themselves. `spotlight_path` is a Grafana page path from the published spotlight file, never a user's URL, query string or dashboard UID. Count unique browsers per `spotlight_path` and `pop_out_version` to see the reach of a re-open after the version was raised.

A pop-out that could not open reports nothing to analytics. Three logger warnings reach Faro instead: `Could not load spotlight pop-outs` when the index request fails, `Could not check the audience of a spotlight pop-out` when the recommender's check for a cohort spotlight fails, and `Spotlight pop-out did not open the sidebar` when the open was requested but the sidebar did not mount within 10 seconds. A user who is outside a spotlight's cohorts reports nothing. The plugin never learns cohort names or memberships, so none are sent to analytics. No event fires for users who were not eligible (sidebar already open, kiosk, hidden tab), so there is no impression count for "would have popped out".

The recommender counts index requests under `endpoint="spotlight_pop_outs"` in its request metrics.

## Guide progress events

`pathfinder.progress-analytics` defaults to false, including when MTFF is unreachable.
When enabled, `reportAppInteraction` sends `pathfinder_guide_progress` through the existing consent and environment gates.
It reports first real progress and subsequent 25%, 50%, or 75% crossings, at most four events per attempt.
Progress carries `guide_source`, `guide_id`, optional `path_id`, `percent`, `threshold`, and `attempt_id`.

The flag also adds `attempt_id` to the existing terminal `guide_completed` event for an attempt-eligible guide.
It does not send a second completion event or control terminal event emission.
The terminal event includes public and private identity alongside the `completion_percentage` and `completion_source` fields.
Its separate analytics guard reports once, without waiting for durable queue acceptance or backend success.
The recorder creates the attempt before this report, so startup buffering and retries keep the same correlation ID.

The random attempt ID correlates events within a device-local attempt. It is not a user ID, but it is a high-cardinality correlation field.
Progress events do not include guide titles, guide content, or credentials. Event enablement requires privacy review of the identity and correlation fields.
Sent events cannot be recalled by disabling the flag.

Device-local attempts persist under `grafana-pathfinder-app-guide-attempt-`, scoped to user and organization, even when both progress flags are false.
The value contains a random ID, start timestamp, completion state, highest percentage, and mode.
These keys do not use user-storage synchronization. Resetting guide progress removes the corresponding attempt.
The separate `pathfinder.progress-records` flag controls partial-record writes and capability discovery, not these analytics events.

## Value conventions

Event names, property names and property values are all `snake_case`. Never kebab-case: a column that mixes `auto-open` with `close_sidebar` forces every filter to normalize, and a value typed from memory silently matches nothing.

- **Provenance decides:** convert a kebab-case value only when this codebase originates it. A value obtained from outside (a `?source=` deep-link parameter, another plugin's event, a manifest repository, a Grafana datasource plugin type) is passed through verbatim or bucketed, never rewritten.
- **Analytics-only vocabularies** are declared in snake_case at the source (`AnalyticsContentType`, `OpenAction`, `private_guide`).
- **Domain vocabularies that are also a URL parameter, a persisted value or a routing key keep their own spelling** (`?source=learning-hub`, `?type=learning-journey`, the `guide-completed` and `path-completed` badge triggers, step-ID seeds such as `code-block`). Convert them where they cross into telemetry with `toAnalyticsValue` from `src/lib/analytics-values.ts`; never rename the domain value for analytics' sake. `src/utils/analytics-vocabulary-stability.test.ts` pins these spellings.
- **Launch sources** (`source` on `docs_panel_interaction`, `launch_source` on the alignment-prompt events) convert only our own kebab-case sources: `launch_source` goes through `toAnalyticsLaunchSource` (`src/recovery/launch-sources.ts`), which renames `learning-hub` and `navigate-action` to `learning_hub` and `navigate_action`, and `source` renames `learning-hub`, the only one that reaches it. Every other value, including the onboarding flow's `plg-survey-*` sources, is reported exactly as received, so `source` and `launch_source` are exempt from the casing check.
- **Guide source** on progress events uses the same bucket as completion events: a known source is converted (`interactive_tutorials`, `online_cdn`, `app_platform`) and any other manifest repository reports `other`.
- **Untouched:** `datasource_type` (a Grafana plugin type) and context values passed to `logger`.
- **Exempt by property name:** identifiers, titles, URLs, names, versions and requirement expressions (`*_id`, `*_title`, `*_url`, `*_name`, `ref_target`, `requirement`, and so on) carry author- or system-chosen text rather than a fixed vocabulary. The list is `isExemptAnalyticsProperty` in `src/lib/analytics-value-check.ts`; extend it deliberately. `datasource_type` is exempt too (Grafana plugin types pass through verbatim), and a `topic` is accepted when it is in the `publicCatalogTopics` set the catalog reporter last reported against (`setApprovedCatalogTopics`).
- **Enforcement:** `reportAppInteraction`, the Faro facade (`src/lib/telemetry/facade.ts`) and the Faro adapter check every string value. In tests a kebab-case value fails the test that emitted it (`jest-setup.js`); in development it logs a message; in production nothing changes, so a miss never drops or alters an event.
- **Migration:** values renamed in this convention change shipped series. Nothing in this repository rewrites historical rows, so rows written before this release keep the old kebab-case spellings in both RudderStack and Faro; filter on both spellings (or normalize in the warehouse) when comparing across the change. The renamed values are `content_type` (`learning_journey`, `interactive_guide`, `package_nav_link`), `action = auto_open`, `source` / `launch_source` (`learning_hub`, `navigate_action` only; external values such as `plg-survey-*` are unchanged), `guide_source` (`interactive_tutorials`, `online_cdn`, `app_platform`; progress events now report `other` for any other repository), `guide_category = learning_journey`, `trigger_type` (`guide_completed`, `path_completed`), `target_action` (for example `code_block`), `input_type = checkbox_group`, kiosk `component` (`launch_form`, `guide_links`), catalog `topic` and `search_topic` (for example `frontend_observability`), `gcx_setup_skipped` `state` (for example `needs_token`), assistant `block_type` (for example `code_block`), `page_type = learning_journey`, kiosk `guide_type = learning_journey`, `source = private_guide`, and the Faro facade's `source`, `stage`, `reason`, `outcome`, `role`, `tier`, `tier_used` (for example `backend_guide`), `error_type` (for example `rate_limit`), `blockType`, `item_bucket` (for example `1_10`) and `target_action` values.

## Privacy invariants

Privacy protection is split between enforced normalization and caller discipline:

- **URLs** in structured `*_url` attributes go through `normalizeTelemetryUrl` (query/fragment stripped). Free-text log and exception values have embedded URL substrings normalized in `beforeSend`; other free text is preserved. `meta.page.url` goes through `redactPageUrl` on every item — see the page-URL bullet below for what that keeps and why.
- **Errors** in typed facade events use low-cardinality classifications such as `recordSequenceActionError`. `logger.error`, `logger.exception`, and direct `pushFaroError` calls retain the exception message, so callers must not include selectors, echoed input, or user-derived text.
- **Attributes** passed through `stringifyAttributes`—including event, user-action, and session attributes—are stringified and truncated to 500 characters. Measurement and exception contexts must use small, typed values at the call site.
- The recommender receives completion history on `/api/v1/recommend`; the sent and not-sent field list is in [Completion history in recommend requests](engines/context-engine.md#completion-history-in-recommend-requests).
- Never add high-cardinality or user-derived free-text attributes; new user-derived fields need privacy review (`analytics-and-telemetry` concern).
  - `pathfinder_session_id` (private-guide Faro events included) is a join key to RudderStack rows. Privacy review: none recorded yet; reviewer and date to be added here. Rationale offered for review: the ID is opaque random 128-bit hex, held in memory per open, never stored, and carries no user or guide data.
- **DOM capture** is a different privacy surface from the attribute rules above, and session replay is the only thing that does it. rrweb records the whole page, Grafana core included; there is no subtree scoping, and no way to unmask a carve-out (`maskTextSelector` resolves through `closest()`, and this rrweb fork has no `unmaskTextSelector`). What that buys and what it does not:
  - **Covered by the SDK**: every text node is masked, every input type is masked, and canvas, fonts, inline images, inline stylesheets and cross-origin iframes are all off. The Coda terminal is blocked outright — it is the one surface that renders credentials verbatim.
  - **Not covered by the SDK**: rrweb never masks DOM attributes, and Grafana puts real content in them (`data-testid="Panel header <panel title>"`, `aria-label`, `title`, `alt`, `placeholder`). URLs, including dashboard `var-*` query parameters, are recorded whole. Neither does it mask CSS: `<style>` text, `_cssText`, inserted rules and CSSOM writes are all exempt, because masking them would strip the replay of styling.
  - **Closed by `replay-scrub.ts`**: an attribute allowlist — rendering-affecting and enumerated-value attributes survive, URL attributes go through `stripUrlSecrets`, and everything else is dropped. It is an allowlist rather than a denylist because with all text already masked, an unrecognized attribute is pure downside. Adding to `SAFE_ATTRIBUTES` means asserting the attribute cannot carry user-authored text.
  - **Also closed by `replay-scrub.ts`**: the CSS channel, on both counts. Resource references (`url()`, `@import`, `image-set()`) go through `stripUrlSecrets`; the two declarations that can put author text on screen — `content` and custom properties — have their string literals masked, escape sequences kept so icon glyphs still render. A value containing a resource function is left to the URL pass rather than masked twice. The residual is cosmetic: a stack whose theme puts a quoted string in a custom property (a font stack, say) plays back with that value asterisked.
- **Page URLs are deliberately kept, minus their query.** This is the one place the "all text is masked" line does not hold, so it is worth stating plainly rather than leaving as a gap:
  - The **path is recorded whole**, dashboard title slug included — `/d/<uid>/acme-q3-revenue`. That is a considered trade: it is what makes a replay navigable, and the board name is not a secret to anyone who can already read this telemetry. The masking guarantee covers rendered text and DOM attributes; page URLs are outside it.
  - The **query is stripped**, everywhere. On a Grafana URL the query is where the user's own choices live — `var-*` template values, Explore's serialized queries, `?doc=` deep links — which is a different class of data from a title.
  - This applies on **two independent channels**. `replay-scrub.ts` covers URLs inside the rrweb payload; `redactPageUrl` in `filtering.ts` covers `meta.page.url`, which Faro sets from `location.href` on every item regardless of payload. The second one matters more than it looks: Grafana Cloud's collector explodes that query into `page.attributes`, so an unscrubbed URL arrives as first-class searchable `page_attr_var_*` fields.

## Section recovery events

Implicit section recovery reports when a section pauses, how a Restore ends, and how each pause resolved. All three carry guide identity through `guideIdentityAnalyticsProperties` (a private guide's id included, per the [identity policy](#identity-policy)), the cursor step's `step_action`, and `section_id` only when `guide_visibility` is `public`, because a private guide's section ids are authored text. No selectors, requirement strings or URLs are sent.

| Event                       | Fires                                    | Properties                                                                                                  |
| --------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `section_recovery_paused`   | Once per pause, after drift is confirmed | `trigger` (`page`, `target`), `recipe_length` (toggles to replay), `location_restore`                       |
| `section_recovery_restore`  | When a Restore finishes or is cancelled  | `outcome` (`restored`, `failed`, `cancelled`), `duration_ms`, `failure_reason` (`repair_failed`, `drifted`) |
| `section_recovery_resolved` | Once when each pause ends                | `resolved_by` (see below)                                                                                   |

`resolved_by` values:

- `restore`: a Restore put the state back.
- `self`: the drift cleared without a Restore.
- `step_completed`: the cursor moved to another step while paused.
- `plan_changed`: the plan was dropped or replaced for the same step, for example by an alignment pause, the section becoming unreached or complete, or the kill switch.
- `unrestorable`: Restore could no longer act, or a Restore gave up.
- `requirements_failed`: the section's own requirements stopped passing.
- `controller_mode`: the tab became the two-tab controller.
- `unmount`: the guide or section closed.

`self` and `step_completed` are the false-pause signals to watch across the catalog. The kill switch is `pathfinder.section-recovery`.

## Completion events

`guide_completed` and `journey_completed` (`pathfinder_guide_completed` and `pathfinder_journey_completed` in the warehouse) are the Track 1 events of the [Completion Records RFC](https://github.com/grafana/pathfinder-rfcs/blob/main/rfc/COMPLETION_RECORDS.md#73-track-1-event-additions). The RFC keeps completion records on the customer's stack, so these events are how Grafana sees completions across stacks. They fire from `src/completion-records/completion-recorder.ts`, the same seam as the durable write, so every completion path reports both. The report has its own persisted guard (`completionReportedStorage`) and runs before the recorder's pre-arm startup buffer, so it never waits on the write hook arming or on the durable write being accepted, and never stands in for either.

| Property                      | Value                                                                                                                                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `guide_source`                | The resolving repository: `bundled`, `interactive_tutorials`, `online_cdn` or `app_platform`; anything else is `other`; `unresolved` when the source was only a default                                                                                |
| `guide_visibility`            | `public` for a confirmed `bundled`, `interactive_tutorials` or `online_cdn` source; `private` otherwise and for the local harness guides                                                                                                               |
| `guide_id`, `guide_title`     | `guide_completed`, all sources; a local harness guide sends `guide_id` alone                                                                                                                                                                           |
| `path_id`                     | Milestone `guide_completed`: the containing path, including private paths                                                                                                                                                                              |
| `journey_id`, `journey_title` | `journey_completed`, all sources                                                                                                                                                                                                                       |
| `guide_category`              | `learning_journey` for milestones and journeys, `interactive` for every other guide                                                                                                                                                                    |
| `completion_source`           | `manual` for a guide mark stored by an earlier version's Mark complete button (retired); `skipped` when credited steps include a skip; `objectives` for other automatic completion, including a bottom-visible completion (there is no `viewed` value) |
| `completion_percentage`       | Always `100`                                                                                                                                                                                                                                           |
| `duration_ms`                 | Milliseconds from the content becoming ready to the completion, on guide and milestone completions; omitted when the completion was already earned at load and on whole-journey events                                                                 |

Terminal percentages are always 100. `duration_ms` is measured from the content becoming ready to the completion, and is omitted when the completion was already earned when the guide opened (the load backfill) and on whole-journey facts. A completion from seeing the end of a guide with no completable block reports `objectives`, with `completable_block_count` 0 and `block_progress_rule_version: block-position-v2`; no new `completion_source` value exists, because the durable record schema allows only `objectives`, `manual` and `skipped`. The first terminal trigger owns `completion_source`: a stored guide mark from the retired Mark complete button is `manual`; otherwise, credited completed steps containing any skip produce `skipped`, and other automatic completions produce `objectives`. Skip annotations survive reloads and are cleared with the corresponding progress reset. Legacy completion arrays without annotations retain `objectives`; historical skip reasons cannot be reconstructed. This does not add a partial-percentage ‘skip remaining’ action. For a journey, the source describes the final milestone's completion, not every member. The property names follow this app's analytics conventions rather than the RFC draft (`completion_percentage`, `completion_source`). A milestone's `guide_completed` sends the containing path as `path_id` including when a private path contains a public guide; it equals that path's `journey_completed.journey_id`.

Guide completions also carry `total_block_count`, `completable_block_count`, `section_count`, `guide_stats_version` and `block_progress_rule_version: block-position-v2` (`block-position-v1` before 2026-10-29) when the completing surface has a frozen guide index. These are live counts, including zeros for prose-only guides, and contain no resource identity. They are omitted when the index is unavailable and on whole-journey events: the final milestone's block count is not the journey denominator. These properties enrich Track 1 only; the durable record schema is unchanged.

### Choice-driven guide progress

Guides with checkbox groups or section visibility controls use `block_progress_rule_version: choice-path-v2` (`choice-path-v1` before 2026-10-29). Their `active_block_count` is the current progress denominator. The existing block counts describe the full authored guide, and `block_position` remains its authored position.

A completed later section does not credit an unfinished earlier section. Hidden content does not count toward progress. Selection changes can lower the percentage without removing completed-step evidence.

Checkbox-group submission events reuse `InputBlockSubmit` with `input_type: checkbox_group`. They do not include question text, option labels, option IDs, or selected values.

### Identity policy

Completion and mark-complete events carry available canonical IDs and titles for public, private and unresolved sources. `guideIdentityAnalyticsProperties` and `pathAnalytics` in `completion-identity.ts` are the rule, so a new event that names a guide or path reuses them. `pathAnalytics` returns the `path_id` property together with the `privatePath` option for `reportAppInteraction`, so pass both from one call. A source is confirmed when the loader named its repository explicitly, the content was opened as `bundled:` and its source resolves to `bundled` (the bundled loader stamps that on the manifest), or it belongs to a curated path in `paths.json` / `paths-cloud.json`. A source that only fell back to a default (see [Source attribution](#source-attribution)), or came from a manifest's own `repository`, which the manifest schema itself defaults, reports `guide_source = 'unresolved'` and `guide_visibility = 'private'` while retaining available identifiers and titles. The title is whatever the completing surface shows, usually the panel tab's title.

RudderStack receives this identity for every source. The Faro mirror fully strips events that name an App Platform guide (`guide_source = 'app_platform'`, a `backend-guide:` key or an `/interactiveguides/` URL) down to `plugin_version`, `action`, `launch_source`, `content_type`, `variant`, `pathfinder_session_id`, `session_started_at` and anonymized URLs. Other events with `guide_visibility = 'private'` (unresolved, other and local harness sources) lose only `guide_id`, `guide_title`, `journey_id`, `journey_title` and `path_id` in Faro, so the operational completion signal (`guide_source`, `completion_source`, block counts) stays queryable there. A private containing path is also dropped from Faro on a public guide's completion. Security reviewed and approved sending private guide identity to RudderStack, provided it stays close to the existing convention for customer dashboard and panel titles ([#security thread](https://grafanalabs.enterprise.slack.com/archives/CHQDPC970/p1792422200525139), 2026-10-19). Existing consent and environment gates still apply. Interpret IDs within their source and stack context, not as globally unique customer resources. This policy change affects newly emitted events only: it does not replay completions, change duplicate suppression, or backfill historical rows.

- The local harness guides, `bundled:e2e-test` (the e2e runner) and `bundled:wysiwyg-preview` (a preview loader nothing writes to today), load their content from localStorage. They report `guide_visibility = 'private'` and their fixed harness id with no title (`src/constants/local-bundled-guides.ts`).

`mark_complete_clicked` is no longer emitted: the Mark complete button was removed, and its history stays in the warehouse. While it was emitted it carried the same `guide_source`, `guide_visibility`, `guide_id` and, on a milestone, `path_id`, from `resolveSurfaceCompletionIdentity` in `learning-journey-helpers.ts`. That function uses the same branch order and resolvers as the completion writer, so a click joins to its `guide_completed` on (`guide_source`, `guide_id`). It includes the displayed `guide_title`, and sends no identity where the writer records no guide completion, such as a path or journey manifest.

RudderStack properties are otherwise sent unredacted (only the Faro mirror redacts), and existing events already send raw identifiers and titles, App Platform ones included. These fields remain unchanged for warehouse continuity. The list is not exhaustive:

- Step events built by `buildInteractiveStepProperties` (`step_auto_completed`, `show_me_button_click`, `do_it_button_click` and others): `source_document` is the active tab URL, `backend-guide:` keys included.
- `learning_path_progress`: `path_id` and `path_title`.
- `alignment_prompt_shown`, `alignment_prompt_confirmed` and `alignment_prompt_dismissed`: `guide_url` and `guide_title`.
- `jump_into_milestone_click`: `content_url`, which is `backend-guide:<path id>` for an App Platform path, and the path and milestone titles. The hub's custom path milestone list (`interaction_location: hub_custom_milestone_list`) is the exception: it follows the resume card's rule for organization content and omits titles, URLs and ids, sending only `milestone_number`, `total_milestones` and `interaction_location`.
- `open_resource_click` from the custom guides section: `content_url` (`backend-guide:<guide id>`) and `content_title`.
- `close_tab_click`: `content_url` and `tab_title`.
- `milestone_arrow_interaction_click`: `content_url` and `content_title`.

### Mapping to warehouse concepts

- **Milestone completion** is `guide_completed` with `guide_category = 'learning_journey'`. `guide_id` is the bare milestone slug, not qualified by its path, so two journeys that share a slug under one source report it once; `path_id` tells them apart when the path is public. A Grafana Learn step is the exception: `guide_id` is its path below `/docs/learning-hub/`, reported with `guide_source = 'other'` and `guide_visibility = 'private'` (decision 11 of `docs/design/COMPLETION-MODEL.md`).
- **Path completion** is `journey_completed`; "journey" in code means a learning path. `journey_id` is the manifest id, else the curated path id. It fires when every milestone of a milestone-based path is complete, and is skipped when neither id exists, as for a docs-site journey that is not a curated path. A Grafana Learn journey is the exception: it fires once every step of a fully resolved tree is complete, with `journey_id` set to the journey slug and `guide_source = 'other'`.
- **Guide-list curated paths and Path Tracks** have no `journey_completed` trigger yet. Every curated guide-list path has a badge, and its completion shows up only as `badge_unlocked` with `trigger_type = 'path_completed'` (`src/learning-paths/badges.ts` maps `badge_id` to its path). Path completions are the union of `journey_completed` and those badge events. A milestone-based curated path can report both, so count each path once per reader.
- **Titles** on milestone and journey completions come from the completing surface: the tab's open-time title in the sidebar and floating panel, the content title in the guide reader. That is usually the journey's own title, so key them on the id.

### Source attribution

In the sidebar’s **Recommended** tab, `open_resource_click` uses `interaction_location=hub_featured_card` for every guide launched from a featured group. This includes **Recommended for you** groups created from untitled suggestions or multiple recommender picks. Before featured groups, only the first eligible item used that location. The next three rows used `hub_more_recommended`, and later rows used `hub_other_docs`. Compare location-level click trends by plugin version across the rollout, since the same guide can now count toward a different location.

Catalog Start and Resume report `open_resource_click` once per accepted click.
The locations are `package_browser`, `my_learning_discover_more`,
`my_learning_continue` and `content_completion_panel`. Confirmed official content retains its title and URL;
organization content omits titles, URLs and resource identifiers. Duplicate
clicks while a launch is pending do not emit another event.

`guide_launch_surface_chosen` uses the same reporting rules for sidebar card
launches and automatic surface selection. It reports the selected surface, launch
source and `requires_grafana_ui` when known. Confirmed public content retains its
URL without credentials, query or fragment; private content omits it. Sidebar
selection is intentional for discovery cards, including reading-only guides, and
does not change the stored surface preference.

Completed sidebar content replaces the `navigate_to_recommendations` event (`source: content_footer`) with `navigate_to_my_learning` (`source: content_completion_panel`). Non-completed content retains the quiet **Return to my learning** footer and its `navigate_to_recommendations` event (`source: content_footer`). The controller guide-reader overlay keeps the legacy footer.

Track-only members with an active milestone sequence reported `mark_complete_clicked` (retired with the button) with `completion_context: milestone`, `current_milestone` and `total_milestones`; previously they reported `completion_context: guide` without milestone counts. Warehouse queries grouped by completion context must account for this rollout shift. The controller overlay kept its previous payload.

`completion_panel_viewed` reports an actual viewport impression after confirmed completion, once per user/organization/content URL in the current page session. Its bounded in-memory deduplication stores no persistent state. The payload uses the existing completion identity helpers, including canonical private guide and path IDs under the identity policy above, without adding content titles or URLs. Both panel impressions and next-module clicks pass the containing path's privacy options to the reporter so private path IDs stay out of the Faro mirror. `completion_context` distinguishes guides from milestones.

Next-module clicks use `open_resource_click` with `interaction_location: content_completion_panel` and `completion_action: next_module`. Their completion identity describes the finished guide, not the destination. Catalog suggestion clicks retain the selected public content attribution. Existing guide-load render outcomes and progress events measure subsequent engagement; a prepared launch or a click alone does not prove that the next guide opened. Consent and environment gates still apply.

`guide_source` is the repository that resolved the guide, not its URL scheme: a `backend-guide:` guide reports `app_platform`, and a CDN package reports whatever its resolver returned. Learning journeys served from the Grafana docs site, other than Grafana Learn, resolve no repository, so their milestones fall back to `bundled` and the journey to `interactive_tutorials`; a standalone guide whose manifest names no repository also falls back to `interactive_tutorials`. Those fallbacks are used for the durable key, but analytics reports them as `unresolved` unless the journey is a curated path. The guard is per `(kind, guide_source, guide_id)`, so a guide reached through two repositories reports once under each.

### Delivery

- **Once per identity per browser profile** on each Grafana stack, whichever user or org is signed in, since the guard lives in plain localStorage. A reset that covers the identity (a per-guide reset, a path reset, or Reset all learning progress) re-arms it, so a reset and redo reports again.
- **No backfill.** An identity this browser profile durably recorded before the release that added these events is not reported. One it never recorded durably reports the next time it completes.
- **Grafana Cloud only.** Grafana registers its RudderStack backend only when a write key is configured, so OSS and self-hosted instances send nothing.
- **Fire and forget.** The guard is set before the event is sent, and Pathfinder never retries a dropped event, so one an ad blocker or network failure drops is lost. Counts are a floor.
- **Synthetic traffic.** The e2e runner opens its guide as `bundled:e2e-test`, so a completed run reports `guide_source = 'bundled'`, `guide_visibility = 'private'` and `guide_id = 'e2e-test'`. Those runs come mostly from Grafana's synthetic e2e stacks; filter that guide out.

## Gating and environments

Faro initializes only when `resolveFaroEnvironment()` resolves: Grafana Cloud with analytics enabled, on `.grafana.com` / `.grafana.net` / `.grafana-ops.net` / `.grafana-dev.net` hosts, and only when the default-on `pathfinder.frontend-telemetry` flag is set. Local development sends nothing unless `localStorage['pathfinder.faro.local'] = 'true'` in a dev build. The activity gate drops everything except errors until a Pathfinder surface reports itself on mount — a persisted panel mode alone no longer opens it — so collector sessions mean "used Pathfinder, Pathfinder errored, or was enrolled in a closed-surface experiment", not "loaded a Grafana page". Two experiments can activate while the panel is closed. Their allowed events pass the activity gate without enabling session replay or unrelated telemetry. Both use SDK-owned `experiment_viewed` with one assignment per Faro session. The Learn flag requires confirmed nonmembership in all configured cohorts. The saved-exploring flag requires the saved survey answer and a matching page.

| Signal                                                                               | Interpretation                                                                                                                                              |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pathfinder_help_button_enrolled`                                                    | RudderStack enrollment. Join by exposure ID. `attention_dismissed_at_enrollment` also appears on the Faro exposure and records prior interaction dismissal. |
| `pathfinder_help_button_presented`                                                   | Faro treatment button mounted. `attention` distinguishes initial attention from a settled presentation.                                                     |
| `pathfinder_help_button_clicked_toolbar` and `pathfinder_help_button_dismissed_hint` | Attributed click and hint dismissal.                                                                                                                        |
| `pathfinder_onboarding_exploring_auto_open_eligible`                                 | Opportunity in either arm. `opened` indicates scheduling.                                                                                                   |
| `pathfinder_onboarding_exploring_auto_open_delivered`                                | The receiving panel accepted the guide launch. Check guide render separately.                                                                               |

Keep IDs and variant properties stable. Deduplicate retried telemetry using event and exposure IDs. Check cohort publication time, session continuity and plugin version when investigating membership. Never add cohort lists, hashes, raw flag values or identity fields to custom events.

Session replay adds a second remote switch (`pathfinder.session-replay`, also default-on) plus a volume dial (`pathfinder.session-replay-sampling-rate`, default `1`, range-checked at the point of use), but no new environment gate: it is registered from inside `initFaro`, after the `resolveFaroEnvironment()` early return, so a self-hosted or OSS Grafana never reaches it — such an instance does not construct a Faro instance in the first place, and the rrweb chunk is never fetched. The first Pathfinder surface open latches the activity gate and starts recording; closing the panel pauses recording after five seconds, while reopening resumes it immediately.

Two consequences of it being default-on. Recordings are only viewable on a stack where Grafana has switched on the private-preview feature. And Grafana core ships its own replay recorder behind `FlagKeys.FaroSessionReplay`: two rrweb instances on one page double DOM serialization per mutation and compound rrweb's global `CSSStyleSheet.insertRule` proxy, which is Emotion's hot path. `resolveSessionReplayOptions` in `telemetry/faro-adapter.ts` yields automatically when `config.featureToggles.faroSessionReplay` reads `true`, so the safe state does not depend on anyone remembering — but that toggle is private-preview and may never be surfaced to the frontend, in which case the read is `undefined` and the automatic guard does nothing. Still set `pathfinder.session-replay` false wherever core's flag goes true.

### Stopping a recording

**Both replay flags are read once, during plugin bootstrap.** OFREP visibility refresh is off, and the recorder is never removed from the Faro instance, so flipping either flag — or reverting the plugin — reaches a tab only on its next page load. Deliberate: re-evaluating a flag mid-session would mean polling it, and neither flag is worth a poll.

The recorder does stop and start within a session, but on the surface lifecycle rather than on the flags. Closing the last Pathfinder surface pauses recording five seconds later, and reopening resumes it immediately. A pause stops rrweb outright and the resume emits a fresh full-DOM snapshot, so each open yields a playable clip rather than orphaned mutations. `inactivityThresholdMs` is deliberately `0`, which turns the SDK's own idle auto-pause off: its paired auto-resume rebinds document-wide interaction listeners and would restart recording on the first mouse move while Pathfinder was closed. Surface state is the sole pause authority — which also means an open panel on an idle tab keeps recording where the SDK default would have paused it after 60 seconds.

What that means operationally:

- **The kill switch is "no new recordings"**, not "recording stops now". Budget for the tail of long-lived tabs, now bounded by Pathfinder use rather than tab lifetime: a tab with no surface open stops five seconds after the last close, so the worst case is a docked sidebar left open on an auto-refreshing dashboard overnight.
- **Recordings already ingested are not undone by the flip.** Removing them is a collector-side deletion request against the Frontend Observability app, not something a flag or a release can do.
- If a recording must stop immediately on a known stack, the only in-band lever is a plugin release plus a forced reload; otherwise the flag flip plus natural page turnover is the mechanism.

## Investigating guide loading and rendering

A guide open carries an in-memory `load_id` from launch preparation through content fetching and the renderer. A successful `pathfinder_content_fetch` measurement means that content was fetched and shaped; it does not prove the guide appeared. Use `pathfinder_guide_render` for the final visible outcome. The mirrored `open_guide` action now finishes with this outcome on instrumented launches (`phase=render`); its `duration_ms` records active loading time.

| Signal                                          | What it explains                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pathfinder_guide_request`                      | Each HTTP attempt: source, file role, duration, HTTP status, and transport reason. Attempts in a fallback ladder share a load ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pathfinder_guide_render`                       | `rendered`, `error`, `timeout`, or `cancelled` terminal outcome. `awaiting_user` and `degraded` are intermediate states, not failed opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pathfinder_content_fetch`                      | Existing latency measurement, enriched with load ID and structured failure diagnostics.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pathfinder_content_fetch_fallback`             | Existing fallback event, correlated with the load ID when supplied.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pathfinder_package_index`                      | Index availability, backend cache disposition/age, manifest failure counts by HTTP/timeout/JSON/other reason, enrichment-budget exhaustion, and suppressed session retries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pathfinder_custom_guide_catalogue_unavailable` | Existing private-catalogue signal, now preserving bounded transient proxy reasons and upstream status.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pathfinder_assignments_unavailable`            | Assignment listing could not be read, with a bounded reason (server-reported capability reason, `malformed_response`, or a classified request failure such as `http_503` or `http_429`). The panel keeps the last good assignments.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pathfinder_assignment_target_unresolved`       | Count of assigned path targets found in neither the local catalogue nor the online catalogue. Target ids are not attributes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pathfinder_custom_guide_catalogue`             | Measurement `custom_guide_catalogue_ms` with an `outcome` attribute (`available`, `unavailable`, `malformed`, `request_failed`): the client round trip for one private-catalogue request, which includes the proxy's paginated drain and its 60-second budget. Cached and de-duplicated answers are not measured, and neither are requests that never reach the network (unsupported namespace, backend unavailable). `unavailable` and `malformed` answers are also reported by `pathfinder_custom_guide_catalogue_unavailable`, so the two signals overlap by design. The name is a prefix of that event, so anchor it in queries. Like other facade events it can be dropped before the panel is active. |
| `pathfinder_package_milestones_locked`          | One event per `resolveGuideIdsToMilestones` call that kept unresolvable members as locked placeholders, with `locked_count` and `total_count`. `total_count` is that call's size: a path's milestone sequence, one track, a Custom Guides hub batch of 8, or a single catalogue member lookup, so it is not a per-path ratio. Not emitted when nothing is locked. Guide ids are not attributes.                                                                                                                                                                                                                                                                                                             |
| `pathfinder_recommend_completions`              | Outcome of attaching completion history to a recommend request: `ok`, `disabled`, `unavailable`, `timeout` or `invalid`, with a bucketed item count and the `truncated` flag. No guide ids, titles or timestamps. Like other facade events it can be dropped before the panel is active. Both are emitted only when the recommend payload is built, so a request that fails before that (for example identity hashing throwing) emits neither.                                                                                                                                                                                                                                                              |
| `pathfinder_recommend_completions_wait`         | Measurement `recommend_completions_wait_ms` with an `outcome` attribute: how long the recommend request was blocked waiting for the completion history, at most 500 ms. Not emitted when the flag is off. `recommender_ms` on `pathfinder_recommender` excludes this wait, so it still measures only the recommender round-trip and the work before it. Both are emitted only when the recommend payload is built, so a request that fails before that (for example identity hashing throwing) emits neither.                                                                                                                                                                                               |

Failure diagnostics contain `source`, `stage`, `reason`, optional `http_status`, and `validation_count`. Stages distinguish resolution, fetching, JSON decoding, schema validation, launch preparation, and rendering. A browser network failure is classified as `network_error`, without guessing whether CORS caused it. When every package resolver fails, the first diagnostic other than a routine lookup miss takes precedence; if every attempt misses, the first lookup diagnostic is retained. Later fallback misses do not replace an earlier index, content, or permission failure. This diagnostic selection does not change resolver order, returned error codes, or cache behavior. Native guide JSON that cannot be parsed is rejected; deliberate HTML documents and supported missing/null JSON fallbacks remain supported.

A load has one terminal outcome. Closing or replacing its tab cancels it, hidden content pauses its budget, and alignment prompts pause the 60-second active-time budget until the learner responds. Render success is emitted from the committed valid content tree after snippet resolution, not from a readiness timer. Partial parser/snippet failures produce degradation signals; a later React crash after initial success is also a degradation rather than a second terminal outcome. Requests correlated to an explicitly initiated guide load, along with render errors and timeouts, pass the activity gate before a destination mounts. Uncorrelated requests and unrelated events remain gated; consent and environment gates still apply.

Private guides use random opaque references held only in memory. Private resource names, namespaces, titles, content, raw validation messages, and upstream response bodies are not diagnostic attributes. Existing private-guide URL/view attributes are anonymized, and private guide actions omit authored metadata from the Faro mirror. Public content URLs retain only normalized hostname/path. No load state is written to tab storage. These changes do not redact historical telemetry.

The optional `diagnostics` object on `/package-recommendations` reports `outcome`, bounded `reason`, `upstreamStatus`, `cache` (`hit`, `shared`, or `refresh`), `cacheAgeMs`, `manifestFailures` counts by reason, and `budgetExhausted`. Error responses retain `package-index-unavailable` and HTTP 503. Transient `/custom-guide-repository` responses retain their error identifier, HTTP 503, and Retry-After header and add the same safe diagnostic shape. Cache diagnostics contain no user data; cache lifetimes and retry policies are unchanged. Older clients ignore these additions and newer clients tolerate missing diagnostics.

In the ops Loki datasource, use the application's `app_id` label and parse the Faro logfmt fields. For example:

```logql
{app_id="77"} | logfmt | event_name="pathfinder_guide_render" | event_data_outcome=~"error|timeout"
```

Once a failing event provides a load ID, inspect its request attempts and outcome together:

```logql
{app_id="77"} | logfmt | event_data_load_id="<load ID>"
```

Inspect CDN index degradation independently of guide-not-found outcomes:

```logql
{app_id="77"} | logfmt | event_name="pathfinder_package_index" | event_data_outcome=~"error|degraded|suppressed"
```

Private guide content, settings, catalogue, and completion requests go through the SDK backend routes (`backendRoute()`), which delegate the signed-in caller. The public routes do not: the anonymous CDN recommendations feed and health read no tenant data, and achievement definitions come from a process-wide snapshot. Adding instrumentation to the local Go handlers in `grafana-pathfinder-backend` does not add production reporting: that repository currently deploys the CRD manifest only.

### App Platform proxy failures

The frontend Faro event `pathfinder_proxy_failure` records sanitized optional proxy diagnostics: `stage`,
`resource`, `operation`, `reason`, `upstream_status`, `outcome`, and `cache`.
The browser parser allowlists these fields; raw errors, guide names, user identities,
credentials and upstream response bodies are not event attributes. Faro app metadata
supplies the plugin version. Older backend responses without diagnostics remain valid.
`pathfinder_settings_store_resolved` remains the complementary settings outcome signal.

Backend `event=pathfinder_proxy_failure` logs contain `stack_namespace` (the trusted
plugin-context namespace), `resource`, `operation`, `stage`, `reason`, and
`upstream_status`, plus optional `error_type` and `attempt`. `error_type` is the Go type
of the unwrapped error on unexpected errors, never its message. `attempt` is set only on
frontend retries of a settings read, which log `event=pathfinder_proxy_retry_failure`
instead. `outcome` and `cache` belong to the response/Faro envelope, not this per-operation log. Grafana supplies plugin version and trace context.
These backend logs are the primary alert source, so browser
initialization and Faro activity gating are not detection prerequisites. A silent period
is not recovery proof; verify successful endpoint/user flows. Frontend degraded rendering
and upstream service recovery are separate observations.

## Step events and percentages

The interactive step events — `show_me_button_click`, `do_it_button_click`, `step_auto_completed`, `step_skipped`, and the blocking data check's `data_check_*` events — all build their properties through `buildInteractiveStepProperties` in `src/lib/analytics.ts`. They share `source_document`, `step_id`, `current_step`, `total_document_steps`, `completion_percentage`, `section_id` and `section_title`, and join on `source_document` + `step_id`. A `step_id` is positional unless the author set an `id`, and `block_position` and the counts shift when a guide is edited, so treat that join as valid only within one revision of a guide. Step events carry no `guide_id`: to join them to the completion events or historical `mark_complete_clicked` rows, take the bundled guide id from `source_document` by stripping `bundled:` and `/content.json`; other sources need the published catalog.

### What the step fields mean

- **`completion_percentage` is a step position, not progress.** It is `round(100 × current_step / total_document_steps)`, where `total_document_steps` is the number of tracked steps the section registry counted in the rendered document. The formula has not changed since it was introduced (#202, October 2025), so the series is comparable across versions — but it is never the percentage the app shows. `do_section_button_click` and the events built with `enrichWithStepContext` (links opened from a guide, `reset_progress_click`) carry the same step-position figure.
- **`completion_method`** is the constant `auto_detected` on `step_auto_completed` and is absent on quiz rows, so it says nothing about how a step was completed. Use `auto_completion_rule_version` instead to tell the two emission rules apart. Terminal `do_it_button_click` rows carry `copy` or `exec`.
- **`step_auto_completed` covers observed completions and quiz answers only.** Since passive guide completion (#2055) an interactive, guided or multistep block emits once, when the reader's own last required action is observed and any `verify` passes; blocks with more than one action carry `internal_actions_count`. Assisted and objective completions do not emit it. These rows carry `auto_completion_rule_version: observed-block-v1`; a block row without it, from an earlier plugin version, follows the old rule, and quiz rows never carry it. Before #2055 a guided step emitted one row per sub-action (`internal_step_number` of `internal_actions_count`), so only the row where the two were equal meant the block finished, and `step_auto_complete_failed` reported a failed post-verification. A quiz emits on a correct answer and also on a max-attempts reveal, with `quiz_is_correct` false and `quiz_revealed` true.
- **A successful Do it on a plain step emits `do_it_button_click` only**, at click time and before the action runs, so the row does not say whether the action succeeded. No completion event follows.
- **Some completions send no completion event**: a Do section run (only `do_section_button_click`), Show me on a step that has no Do it (only `show_me_button_click`, sent at click time), a step whose objectives were already met, and "Mark section as complete".

### Block properties

When the guide has a frozen block index (`getGuideIndex` in `src/global-state/active-guide-index.ts`, published for JSON guides only), step events also carry:

| Property                  | Meaning                                                                                                                                                                                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `block_position`          | The counted position the completion store credits when this step completes. It is computed by the same arithmetic (`furthestEvidencedPosition` over one "Do it" signal), so a step inside a conditional branch reports its conditional's position. |
| `total_block_count`       | The guide percentage's denominator: counted blocks, containers excluded.                                                                                                                                                                           |
| `completable_block_count` | Counted blocks that can emit completion evidence.                                                                                                                                                                                                  |
| `section_count`           | Section containers in the guide — the index's `sectionCount`, the same figure as the manifest stamp's `sectionCount` and the library survey in `docs/design/COMPLETION-MODEL.md`. A section with no counted blocks cannot move the percentage.     |

All four are omitted when there is no index for the content key (HTML docs never have one) or the step has no position (an anonymous standalone step, or a block whose runtime id a `snippet-ref` shifts). The index is looked up under `getContentKey()`, the key the completion store credits steps under; `source_document` is the same value before that key's sanitization. `mark_complete_clicked` (retired with the button) was click-only: a bottom-visible completion never emitted it. It carried `total_block_count`, `completable_block_count` and `section_count` under the same index rule. On a milestone it also carried the reader's `current_milestone` and the path's `total_milestones`. Its guide identity followed the [Identity policy](#identity-policy) and used the completion writer's resolver.

### Measuring guide progress

`block_progress_rule_version: block-position-v2` names the formula for the block properties. It replaced `block-position-v1` on 2026-10-29, when a guide began completing at its final completable block instead of at its final block, so percentages and completion rates from before and after the change must be separated on this property; `guide_stats_version` identifies the counting rules used by the live index. `percentage_rule_version` only ever describes `completion_percentage`: it is `step-position-v1` on step events, `do_section_button_click` and the step-context events. The footer's `completion_percentage_before` is a block-rule value, so it is tagged with the current `block_progress_rule_version` (`block-position-v2`), with or without an index. These markers do not reclassify stored percentages in older events.

The step stream cannot reconstruct exact guide progress. `do_it_button_click` fires before execution and may fail; Do section, Show me-only steps, already-satisfied objectives and section acknowledgements do not all emit completion signals. A maximum over click positions can therefore both over-credit and under-credit. `completion_percentage_before` is historical: it was a live observation at mark time on `mark_complete_clicked` rows from before the button's removal. Use terminal completion events as terminal observations. An authoritative incremental-progress event from the shared completion store, including reset and restoration semantics, remains a separate follow-up.

**Binary-only guides** are those with `completable_block_count` 0 and `section_count` 0. Since 2026-10-29 they complete when the end of the content is visible (until the button's removal, also when the reader clicked Mark complete), so they read 0% or 100% and nothing in between. Before that date only Mark complete could evidence them. In the completion model's survey that is 256 of the 308 guides with no completable block; the other 52 have sections, and "Mark section as complete" gives them intermediate percentages.

### Skips

`step_skipped` is emitted once per skip, from the click that performs it, by every Skip control and once for each step a Do section run skips. It carries the step properties above, so it joins `step_auto_completed` on `source_document` + `step_id`, plus `target_action` (the step type: the interactive action such as `button`, or `multistep`, `guided`, `quiz`, `challenge`, `code_block`, `terminal`, `terminal_connect`, `datasource_check`), `interaction_location` and `skip_reason`:

| `skip_reason`        | Produced by                                                                                                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`               | A Skip on a step that could still be done: the always-available Skip on plain, multistep, guided and quiz steps, a cancelled guided tour, and a challenge or data check not yet failed.             |
| `requirements_unmet` | A Skip offered because the step cannot be done here: failed requirements (plain, code block, terminal, data check), an unavailable Coda sandbox (terminal), or no data source of the authored type. |
| `after_failure`      | A Skip after the step was tried and failed: multistep and guided execution errors and timeouts, a failed challenge check or setup, and a data check that found no data or errored.                  |
| `section_run_auto`   | A Do section run skipping a skippable step whose requirements failed and could not be fixed.                                                                                                        |

A skipped step credits the guide percentage like a completed one. It is evidence of progress, but does not make the incomplete stream an exact progress ledger. Input blocks have no step id and record nothing, so their Skip sends no event. `data_check_skipped` still fires as before, gaining only the block properties every step event carries; each skip that sends one also sends `step_skipped`. Block-editor and PR-tester previews are not filtered out, as with every other step event. Neither are the local harness guides (`bundled:e2e-test`, `bundled:wysiwyg-preview`); their `source_document` identifies them, and #2071 stops the CLI guide runners sending to RudderStack. A PR-tester preview emits no completion record.

### Percentage properties by plugin version

Live values are computed when the event fires. Stored values are read back from browser storage, so the rule that produced them depends on when the value was written, not on the row's `plugin_version`.

| Property                                                                          | Events                                                                 | Source            | Cutovers                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `completion_percentage`                                                           | Step events, `do_section_button_click`, `enrichWithStepContext` events | Live              | Step position in every version.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `block_position`, `total_block_count`, `completable_block_count`, `section_count` | Step events; the three counts on `mark_complete_clicked` (retired)     | Live              | Absent before the first release after 2.20.1. `mark_complete_clicked` is no longer emitted.                                                                                                                                                                                                                                                                                                                                                                      |
| `completion_percentage_before`                                                    | `mark_complete_clicked` (retired)                                      | Historical        | Block rule since the event shipped in 2.18.0; conditional-branch steps credited from 2.18.2. No longer emitted since the button's removal.                                                                                                                                                                                                                                                                                                                       |
| `completion_percentage`                                                           | `open_resource_click` (featured cards and recommendations)             | Stored            | Before 2.18.0: completed steps / total document steps. 2.18.0 (#1866): block rule — furthest evidenced position / `total_block_count`, capped at 99 until complete, Mark complete (retired) = 100 — for values written from then on; #1864 dropped v2.17-shaped evidence, so values stored by older versions never heal on reopen. 2.18.2 (#1953): conditional-branch credit. 2.19.0 (#1925): legacy milestone completions backfilled as 100.                    |
| `completion_percent`                                                              | `learning_path_progress`                                               | Stored, rolled up | Before 2.18.0: completed guides / total guides. From 2.18.0 (#1866): the mean of the members' stored percentages, with the per-guide cutovers above. Only guide-list paths send this event and they have one sequence, so #1927's best-of-sequence rollup (2.19.0) does not change these rows.                                                                                                                                                                   |
| `completion_percentage`, `completion_percentage_before`                           | Stored and live percentages above, `guide_completed`                   | Stored and live   | 2026-10-29 (`block-position-v2`, `choice-path-v2`): a guide with a completable block reads 100 once the furthest evidenced position reaches its final completable block, not its final block. A guide with no completable block reads 100 when its end is visible. Values stored before the change keep their old value until the guide reopens; a guide whose reopen first takes its stored value to 100 records its completion after the 200 ms settle window. |
| `completion_percentage`                                                           | `milestone_arrow_interaction_click`, `close_tab_click` (journeys)      | Stored, averaged  | Before 2.18.0: the navigation ordinal (current milestone over total). From 2.18.0: the mean of the members' evidence percentages, with the per-guide cutovers above. From 2.20.0 (#2033), toolbar-arrow rows average the reader's active track when they have one.                                                                                                                                                                                               |

## Kiosk catalogs and launches

`pathfinder_kiosk_catalog_loaded` is sent to RudderStack through `reportAppInteraction` and mirrored as a Faro user action. The existing Faro event remains available for operational queries. It records the served `tier` (`override`, `configured`, `generic`, or `bundled`), whether loading `degraded`, and `rejected_rules`. `degraded` means only that a higher tier failed and a fallback served. `rejected_rules` counts the rules the served catalog lost to validation, capped at 100, so a catalog that still loads but serves a truncated tile list reports `degraded: false` with a non-zero `rejected_rules`. An unconfigured kiosk serves bundled rules without degradation. Cancelled loads emit no outcome. Catalog failure logs contain only the tier and a bounded reason. Rule rejections log once per tier with the uncapped count and the sorted names of the invalid fields, never their values.

`KioskDemoStarted` includes `launch_mode` (`instance` or `presentation`). Since URL-selected kiosks were added, `target_instance` is the current origin for instance launches and the catalog target (or current origin) for presentation launches. Filter by `launch_mode = presentation` for booth-demo comparisons; older events lack this field. Catalog URLs, rule content, and raw failure messages are not added to catalog telemetry.

Structured kiosk controls emit `kiosk_interaction`, mirrored to Faro through the normal analytics bridge:

| Component     | Actions                                                                   | Extra fields                                                           |
| ------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `input`       | `change` once per field per mounted form; `invalid` for native validation | `input_type`, zero-based `input_index`                                 |
| `launch_form` | `submit`, `ready`, `error`                                                | Errors use bounded `reason`: `validation`, `storage`, or `unavailable` |
| `command`     | `copy`                                                                    | `outcome`: `success` or `error`                                        |
| `guide_links` | `open_product` when a product card or link navigates                      | `rule_id` when the rule has a slug-shaped ID                           |

Product rules (`interactiveLearning: false`) open a Grafana page rather than a guide, so they emit `open_product` and never `KioskDemoStarted`, which counts guide launches only. Rejected destinations emit nothing. For "saw the kiosk page" exposure, count `pathfinder_kiosk_catalog_loaded` rather than launches.

Explicit exits emit the same event with `component=kiosk`, `action=exit`, and `method=button` or `escape`. Launching a guide is not counted as an exit, and dismissing a child dropdown is not counted either.

Opening a kiosk catalog creates an in-memory `kiosk_session_id`, shared by catalog-loaded events, interactions, and guide launches from that opening. Closing or replacing the catalog ends that kiosk session; reopening creates a new ID. Guide launches pass the ID to the destination, where subsequent guide analytics inherit it. Explicit event IDs take precedence over a previously launched guide's ID. IDs are not persisted in browser storage.

Every `pathfinder_*` event emitted while a Pathfinder surface is open carries `pathfinder_session_id`, a random opaque 128-bit hex ID minted when the panel goes from `closed` to any open surface (sidebar, floating, fullscreen, kiosk, controller). A handoff between surfaces keeps the ID; it changes only after the panel is closed and reopened. A kiosk guide launch dismisses the kiosk before the deep-link handler opens the sidebar on a 200/500 ms timer, so it marks the handoff (`setPathfinderHandoff`) and the session survives up to 5 s of `closed`; a close with no mark, or a marked handoff where no surface opens in time, ends it. `session_started_at` (epoch milliseconds) rides on the first event of the session only; it is consumed when that event is built, so if the RudderStack send throws it is lost there (best-effort) while the Faro mirror still carries it. Derive session start downstream from the earliest event per ID when it must be exact. Events fired while no surface is open omit both. A surface's close event belongs to the session it ends: the sidebar emits its `close` interaction before it reports itself closed. Only a surface reporting itself opens a session: a mounting surface does, and `openSidebar` does too, just before it publishes the open event, so the first events of an open (and a dock that is replaced by the sidebar) already carry the ID. The persisted panel mode read at cold start never does. There is no inactivity timeout. The ID is held in memory per browser tab, is never written to storage, and a page reload ends the session. It is also mirrored to Faro, including for private-guide events, and stamped as the Faro session attribute `pathfinder_session_id` (empty while closed). That attribute is captured per Faro item at push time and added in `beforeSend`, not set through `setSession`, because Faro mirrors the session meta to sessionStorage. The holder lives in `src/lib/telemetry/surface.ts`.

Kiosk guide opens use `source=kiosk_session` on sidebar-open analytics and the guide launch source, rather than `url_param`. A later unrelated open retains its own source even if guide events still carry kiosk session attribution.

`kiosk_name` identifies the catalog actually served and is carried through catalog loading, kiosk controls, guide launch, and subsequent session-attributed analytics. It is a lowercase path slug derived from the catalog URL: `/kiosk/dem/rules.json` becomes `dem`, and `/catalogs/customer-onboarding.json` becomes `customer-onboarding`. A `rules.json` URL uses its parent directory; other URLs use the final path segment with `.json` removed. Names allow 1–64 ASCII letters, digits, underscores, or hyphens, beginning with a letter or digit. Hostnames, credentials, query strings, fragments, and encoded path text are excluded. Unsupported names use `custom`; bundled catalogs use `default`; legacy session links with no name use `unknown`. The name travels in `kiosk_name` alongside `kiosk_session` in the guide deep link; both are stripped after consumption. This adds a catalog path identifier to analytics, not the catalog title or full URL.

All carry `launch_mode`; page controls also carry zero-based `block_index`. `fallback` means the guide opened without transferring inputs because its declarations or variable usage were incompatible. This is silent for visitors. `ready` means destination validation and input persistence succeeded; it does not assert that the guide rendered. Existing `KioskDemoStarted` and guide-render telemetry cover the subsequent launch. Alternative cards and links use that same launch event. Input engagement is measured on the first change, not focus or each keystroke. Unmounted/aborted forms do not emit a terminal outcome.

These events deliberately omit values, selected data source names, variable names, prompts, command text, catalog URLs, and raw exceptions. They use the existing consent gates and analytics-to-Faro bridge; they do not introduce another telemetry client.

Kiosk input launch failures log a bounded stage and reason through the shared logger (console and Faro), for example `destination/input-format-mismatch`. Diagnostics exclude submitted values, guide URLs, authored text, and raw exceptions. Ordinary input validation errors are not operational error logs.

Startup settings decisions record a `pathfinder_startup_settings` measurement with
`startup_settings_ms` and a closed `outcome` value (`resolved`, `read_error`,
`timeout`, or `remote_disabled`). Reporting waits for Faro initialization and the
first Pathfinder surface open, preserving the activity boundary. This measures
opened sessions, not all Grafana page loads; it cannot establish fleet-wide
opt-out coverage. The local startup diagnostic also reports duration and outcome
without settings, user IDs, or stack IDs.

## Assistant customization

`assistant_customize_click`, `assistant_customize_success` and `assistant_customize_error` cover both inline block customization and whole-guide customization. Whole-guide runs carry the fixed `source: private_guide` attribute; filter by this attribute when measuring them separately from inline block runs. Inline block events retain their existing `source_document`, `step_id`, `assistant_id`, `assistant_type` and `content_key` attributes.

Whole-guide clicks are recorded before context collection and prompt serialization, so local validation failures have a matching attempt. Success means a generated guide passed validation and was offered for editor review; it does not mean the user saved or published it. A repair attempt belongs to the original click. These events contain no answers, guide content, data-source metadata or generated output.

## Learning path events

These RudderStack events describe learning paths, badges and progress resets. Read them with the semantics below rather than their names: several are snapshots rather than state changes, and some changed meaning between releases.

### Badge unlocks

`badge_unlocked` fires once when a badge is newly written to the reader's learning progress, with `badge_id`, `badge_title` and `trigger_type` taken from `src/learning-paths/badges.ts`. Both award paths build the payload in `src/learning-paths/badge-coordinator.ts`:

- **Guide completion** (`markGuideCompleted`) evaluates every badge whose trigger is met. It runs when a bundled guide reaches 100% and when any journey milestone completes, and never for a standalone guide from the interactive-tutorials CDN, an online CDN package or App Platform. So `first-steps` ("Complete your first guide") means the first bundled guide or milestone completed, not the first guide completed, and the streak badges (`consistent-learner`, `dedicated-learner`) advance only on a day the reader completes a bundled guide or milestone they had not completed before.
- **Journey completion** (`markMilestoneDone`) awards a URL-based path's badge once every expected milestone is complete.

A `path_completed` badge (`trigger_type`) maps to one curated path through its `trigger.pathId` in `badges.ts`, and from the release after v2.20.1 the event sends that id as `path_id`. Every badge is curated, so the id is always a Grafana-published path; other trigger types send no `path_id`, and no badge sends a `journey_id`. The six URL-based path badges (`penguin-wrangler`, `log-visualizer`, `metric-miner`, `log-whisperer`, `dashboard-artisan` and `alert-guardian`) were awarded without this event from #587 (v1.8.0, 2026-02-18) through v2.20.1, so the warehouse holds almost none of those awards; count them only from later releases. Those paths are milestone-based, so once the completion events from #2035 ship, the same completion also appears as `journey_completed`; count each path once per reader.

A badge reports at most once per successful award, best effort: a progress save that fails and is retried can report it twice. Path resets keep earned badges, so only a full reset (`reset_scope` `all`) lets the same reader earn and report a badge again.

### Path progress snapshots

`learning_path_progress` is a snapshot, not a progress change. My Learning sends it every time a reader clicks **Start** or **Continue** on a path card, with `path_id`, `path_title`, `completion_percent`, `guides_total` and `guides_completed`. Only static guide-list paths send it: `handleOpenGuide` in `MyLearningTab.tsx` returns early, before the emit, for manifest-backed paths (App Platform paths, CDN course packages and online-catalogue assignments) and for URL-based paths, all of which open their cover page instead. That leaves the curated paths that list their own guides: `getting-started` and `observability-basics` on OSS, and `cloud-getting-started` on Cloud.

- `completion_percent` changed rule at v2.18.0 (#1866), so split any trend on it there. Before v2.18.0 it was `round(guides_completed / guides_total * 100)`: it moved only when a whole guide completed and always agreed with `guides_completed`. From v2.18.0 it is the mean of each member's stored percentage, computed at click time, with members in `completedGuides` counted as 100, floored and capped at 99 until every member is complete. Within 2.18.0 and later rows it reads stored values, so its rule follows whatever wrote each member's percentage rather than the event's `plugin_version`: a value stored under the pre-2.18.0 step rule stays in the mean.
- `guides_completed` counts members listed in `completedGuides` and ignores partial progress. From v2.18.0 it can disagree with `completion_percent`: one of three guides half done sends `completion_percent` 16 and `guides_completed` 0. `guides_total` is the path's member count.

The row sent when a reader accepts **Reset and continue** on an assignment is computed from the progress the card held before the reset, so it still counts the guides that were just reset as completed and overstates both `completion_percent` and `guides_completed`.

### Journey navigation percentage

`milestone_arrow_interaction_click` (from `milestone_progress_bar` and `bottom_navigation`) and `close_tab_click` on a learning-journey tab carry `completion_percentage`. Before v2.18.0 it was the navigation ordinal, `round(currentMilestone / totalMilestones * 100)`, which measured where the reader was rather than what they had done. From v2.18.0 (#1866) it is the mean of each unlocked milestone's stored percentage, floored and capped at 99 until every milestone is complete. Split any trend on this field at 2.18.0. Rows from `milestone_progress_bar` split again at v2.20.0 (#2033): from then the toolbar arrows average the sequence the reader is in, which is their active path track when they have one, and the toolbar also appears on guides that belong only to a track. From v2.18.0 through v2.19.x the toolbar arrows averaged the journey's own unlocked milestones. Bottom navigation and tab close still average the journey's own milestones.

### Learn step links

`pathfinder_open_extra_resource` uses `interaction_location=same_journey_step_link` when a Learn step link is routed into the active journey tab. Other content links, including Learn links that open a new journey tab, continue to use `interaction_location=content_link`. The event measures the click and routing decision, not a successful load. Before the release after v3.1.0 (#2517), both routes used `content_link`; split any trend on it there.

### Cover-page starts

`start_learning_journey_click` from a path's cover page carries `interaction_location` `get_started_cta`, `resume_cta` or `module_row_click`, with the path's `content_url` and `total_milestones`. Before the release after v2.26.0, only the "Up next" row was clickable, so `module_row_click` meant "continued from the next incomplete milestone". From that release every published milestone row is clickable, so it also counts revisits of completed milestones and jumps ahead. A `module_row_click` from then on carries `row_state`, the row's state when it was clicked: `up_next` for the next incomplete milestone, `completed` for a revisit, `ahead` for a jump past "Up next". Rows before that release have no `row_state`; read them as `up_next`. Split any trend on it there.

### Course overview exits

**Back to learning** on the full-screen course overview emits `full_screen_exit`. Use `return_page` to group these exits by the page the reader returned to.

- A return to Learn or Explore sends `reason=return_to_learning`, `return_page=learn` or `explore`, and `destination=none`.
- A return to another Grafana page that restores the reader sends `reason=manual_exit`, `return_page=grafana`, and `destination=sidebar` or `floating`. A popout uses `floating`, including when another app owns the sidebar.

### Progress resets

`reset_progress_click` for a guide means the reader confirmed a reset, not that it succeeded: it fires before storage is cleared. The Learn journey restart reports it only after the restart succeeded. It carries `reset_scope`, so a re-completion can be told apart from a first completion by an earlier reset of matching scope in the reader's stream:

| `reset_scope` | Fires when                                                                                                             | `interaction_location`                 | Extra fields                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| `guide`       | A reader chooses **Reset guide** (**Reset step** in a Learn journey) in the guide toolbar menu, in any surface         | `docs_content_meta_header`             | `content_url`, `content_type`, step context                              |
| `path`        | A reader confirms **Restart** on a completed path card                                                                 | `learning_path_card_restart`           | `path_id`, only for a curated path in `paths.json` or `paths-cloud.json` |
| `path`        | A reader confirms **Restart journey** on a Grafana Learn journey cover                                                 | `learn_journey_cover`                  | `content_url` (the journey URL), `content_type`                          |
| `assignment`  | A reader accepts **Reset and continue** on an assignment whose locally completed guides the assignment does not credit | `learning_path_assignment_reset_modal` | `guides_cleared`, the number of guides cleared                           |
| `all`         | A reader confirms **Reset progress** in the My Learning footer                                                         | `my_learning_footer`                   | None                                                                     |

Each reset reports once per action, never per member guide. An assignment reset clears only the guides the assignment does not credit, so it has its own scope and reports how many it cleared; a path restart and a full reset do not count what they clear. App Platform, CDN course, online-catalogue and assignment paths never send `path_id`, so a reset of one of those cannot be tied to its path. Rows from v2.20.1 and earlier have no `reset_scope`; every one of them is a per-guide reset, since nothing else reported. No mounted surface shows **Restart** today: the button appears only on a completed path card, and My Learning renders every path card as incomplete. Expect no `learning_path_card_restart` rows until a surface renders it.

## Catalog interactions

`pathfinder_catalog_interaction` groups Browse tab and Explore learning controls into one event, with `interaction_location=package_browser`:

| `action`    | Trigger                                                               | Attributes                                                                     |
| ----------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `tab_click` | Click the Browse tab, including when already selected                 | None                                                                           |
| `search`    | Edited non-empty search committed with Enter or blur                  | `search_topic`                                                                 |
| `topic`     | Click a topic shortcut or select a topic filter                       | `topic`, `control` (`shortcut` or `filter`)                                    |
| `view`      | Explicitly switch Explore / All content, including Browse all content | `view`, `previous_view` (`explore` or `all`)                                   |
| `source`    | Switch All / Official / Your organization                             | `content_source`, `previous_content_source` (`all`, `grafana`, `organization`) |

Search reports only when the reader commits an edited non-empty query with Enter or leaves the search field. Pauses while typing never emit, even for recognized keywords. Enter followed by blur reports once. Consecutive commits with the same classified topic are suppressed until the query is cleared or the organization changes.

Within a mounted catalog and organization scope, search events have a five-second cooldown. Rapid commits to different topics coalesce into the latest committed topic, reported when the cooldown ends. Further typing cancels that pending report until the edited query is committed again. Clearing cancels pending reporting and resets topic deduplication, but preserves the cooldown. Unmounting or changing organizations cancels pending events and resets tracking. Restoring a saved search and deleting an uncommitted query emit nothing. Clicking another control commits by blurring first; a subsequent Clear filters action cancels any queued report. This measures committed topic changes, not every query or keystroke. No raw search text, query length, or result metadata is sent.

`search_topic` comes from exact matching against a fixed keyword/phrase dictionary in `src/lib/catalog-analytics.ts`, after case, whitespace, hyphen and underscore normalization. Examples: `Tempo` maps to `traces`, `k8s` to `kubernetes`, and `RUM` to `frontend_observability`. Coverage includes signals, application/frontend/database/cloud/infrastructure observability, synthetic monitoring, performance testing, IRM, SLOs, Alloy, OpenTelemetry, fleet management, adaptive telemetry, Assistant, investigations, knowledge graph, agent observability, costs, observability as code, administration, workflows, and onboarding. Arbitrary text and mixed phrases such as `dashboard for alice@example.com` report `other`; no keywords are extracted from longer text. This dictionary affects analytics only, not search results or visible topics.

Topics report when they are on a fixed allowlist or come from the official catalog. Allowlist topics are converted to snake_case (`getting_started`); official-catalog topics are externally authored category names (not originated by this codebase), so they report verbatim and can be kebab-case (`play-demos`, `cost-and-usage`). The `topic` column therefore mixes both spellings by design. The allowlist holds `all`, `uncategorized`, the bundled guide categories `authoring`, `querying`, `reference` and `testing`, and every `search_topic` value except `other`. On top of that, any topic that at least one official-source (`source: 'grafana'`) package in the loaded catalog maps to, such as `play-demos` or `cost-and-usage`, reports verbatim, since those categories are public. Topics that only organization packages produce still report `other`, because their categories are customer-authored. The reportable set therefore varies with the loaded catalog: a topic reports as-is only while an official package in that catalog carries it. Rows from releases before this behaviour bucket every official topic outside the allowlist as `other`, and are not backfilled.

Automatic view changes caused by searching or choosing a topic do not emit `view`; resetting filters does not emit `source` or `topic`. Clicking an already selected view or source emits nothing. These events use the shared RudderStack pipeline and Faro mirror.

Launches continue to use `pathfinder_open_resource_click` with `interaction_location=package_browser` and `pathfinder_guide_launch_surface_chosen` with `source=package_browser`. The resource click measures an attempt before loading, not a successful open. No additional launch event is emitted.

Kiosks opened through the PR tester suppress catalog exposure, kiosk interactions, and demo-start conversions while retaining diagnostic errors. Guide events remain enabled after a preview launch and carry the fixed `kiosk_name=pr-preview` with the preview's session ID in both instance and presentation modes, rather than the production catalog name. Their launched content uses the existing PR-test marker and completion guards; saved form answers also include the per-fetch marker. Ordinary kiosk sessions retain the events above.
