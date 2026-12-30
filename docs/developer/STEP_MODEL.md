# Step model — canonical shape end to end

How a single interactive step flows from authored JSON to the engine action that drives Grafana's UI. Each row is a representation; each transition is the function that produces the next form.

| Layer          | Representation                                                                                      | Field naming                       | Owner                                |
| -------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------ |
| Author content | JSON block (`action`, `reftarget`, `targetvalue`, `tooltip`, `requirements[]`, optional `id`)       | lowercase, dashed where applicable | `src/types/json-guide.schema.ts`     |
| Parsed IR      | `ParsedElement.props` (`targetAction`, `refTarget`, `targetValue`, `targetComment`, `requirements`) | camelCase                          | `src/docs-retrieval/json-parser.ts`  |
| React props    | `InteractiveStepProps`, `InteractiveSectionProps`, etc.                                             | camelCase                          | `src/types/component-props.types.ts` |
| Engine payload | `InteractiveElementData` (`targetAction`, `refTarget`, `targetValue`, `targetComment`)              | camelCase                          | `src/types/interactive.types.ts`     |
| DOM attributes | `data-targetaction`, `data-reftarget`, `data-targetvalue`                                           | dashed-lowercase per W3C           | DOM, dev tooling                     |

The JSON authoring layer and the DOM-attribute layer keep their lowercase forms (external conventions); every JS object in between is camelCase.

## JSON field aliasing

The canonical JSON form is lowercase (`action`, `reftarget`, `targetvalue`). The runtime parser additionally tolerates the camelCase aliases (`targetAction`, `refTarget`, `targetValue`) on raw JSON input — when both are present, the lowercase form wins; when only the camelCase alias is set, the Zod validator still rejects the guide (CLI flag generation depends on the canonical-only schema). Schema-level acceptance of camelCase aliases is a deliberate follow-up.

Authors can also write an explicit `id` on an interactive block; the parser plumbs it through to `ParsedElement.props.stepId`, overriding the section's positional `${sectionId}-step-N` convention. This is the recommended path for stable `section-completed:` requirement targets.

### Step ID stability — type-change caveat

Stable IDs survive position and content edits. They do NOT survive a block-type change (e.g. `interactive-step` → `interactive-multi-step` without an explicit `id`), because `deriveStepId(...)` doesn't include the block's `type` in its hash input — by design, since the type can flip during authoring without the author considering it identity-changing. Authors who want type-change resilience must set an explicit `id` on the block.

The hash inputs are documented at `src/global-state/step-id.ts` (`deriveStepId(...)`): `sectionId`, zero-based `index`, `action`, `refTarget`, and an optional `variant` — notably no `type`. Audit that file to confirm which authoring edits do and do not orphan prior completion state in `interactiveStepStorage`.

Two walks outside the parser re-derive the same id straight from guide JSON — the AI-fix apply path and the completion counter in `src/lib/guide-stats` — through `resolveStepIdForBlock` in `src/global-state/guide-step-id-resolver.ts`. It must agree with the parser exactly, or a step resolves under a key nothing dispatches; `src/lib/guide-stats/progress.parity.test.ts` pins it over every block type that can emit completion evidence.

## Completion store — canonical persistence

Step completion lives in `src/global-state/completion-store.ts`. The store is the canonical persistence layer — `SectionState` no longer carries a parallel `completed` set, and step components no longer maintain a local `isLocallyCompleted` flag. The store uses `interactiveStepStorage`, whose keys are built by `src/lib/storage/progress-keys.ts`.

### Progress key shape

The per-section namespaces — interactive steps, skipped steps, section collapse, section acknowledgement, section done — all key records as `{prefix}{len(contentKey)}:{contentKey}:{sectionId}`. The character count in front of the content key marks the boundary, which matters because content keys contain hyphens (`bundled:welcome-to-grafana`) or are whole tab URLs: the shape this replaced joined content key and section id with a hyphen and marked neither end, so a scan for `bundled:welcome-to-grafana` also matched every record belonging to `bundled:welcome-to-grafana-cloud` (#1846).

Records in the superseded shape are not read. Which guide one belongs to cannot be recovered — the information was never stored — so they are discarded rather than migrated, in one pass per page load (`sweepDiscardedProgressRecords`, called from `useUserStorage`). The same pass removes the `CONTENT_PROGRESS_V2_PREFIX` markers the interim scheme used. What a reader loses is their position inside a guide they started and did not finish; completed guides, badges and the streak live under `LEARNING_PROGRESS`, finished milestones under `MILESTONE_COMPLETION`, and durable completions in the completion-record queue, none of which the sweep can reach.

`clearAllForContent` (the per-guide reset) writes no record of its own — the interim scheme completed by writing a per-content marker, and a refused write left the old progress live and still read. It deletes, then re-reads. The removal path swallows its own failures, so a removal that did not take is invisible to the caller; re-reading is what lets a reader be told the guide is clear only once it is. Any record still present at that point makes the reset throw rather than appear to work, whatever left it there.

The step-checker FSM (`src/requirements-manager/step-checker.hook.ts`) and the `SequentialRequirementsManager` orchestrator remain as mirrors of the store — they hold the in-memory checking state needed to drive the UI. The FSM writes through to the store on every terminal transition (manual completion, skipped, objectives auto-complete, and reset) via `writeStoreCompletion` / `writeStoreReset`, so the orchestration mirrors and the canonical store cannot disagree on either axis. The `step-checker.store-bridge.test.ts` tripwire pins this contract.

Public API:

- `useStepCompletion(stepId, sectionId?)` — `useSyncExternalStore`-backed live read for a single step.
- `useSectionCompletion(sectionId)` — `ReadonlySet<string>` of completed step IDs for the section, stable identity between renders that didn't change membership.
- `markStepCompleted(stepId, sectionId | undefined, reason, contentKey?, origin?)` — single-step write.
- `resetStep(stepId, sectionId?)` — single-step clear.
- `markStepsCompleted(stepIds, sectionId, reason?, origin?)` — atomic bulk write (used by the section's objectives-auto-complete and run-section paths).
- `resetSteps(stepIds, sectionId)` — atomic tail-reset used by the section's individual-step redo path.
- `resetSection(sectionId)` — atomic clear used by the section's full-reset path.
- `peekGuidePercentage(contentKey)` — the guide's percentage as an integer 0..100, derived by bridging stored evidence (completed steps and acknowledged sections) into the frozen block index's own position calculation in `src/lib/guide-stats`; the store is the only producer of that number. `0` when no index has been published for the key yet. A guide carrying the `guideCompletionMarkStorage` mark reports `100` whatever the evidence says, and `refreshGuidePercentage` persists the same, so a later step write cannot move a marked guide back down. Rationale: `docs/design/COMPLETION-MODEL.md`, decision 2. A guide with `completableBlockCount > 0` also reads `100` once the furthest evidenced position reaches `finalCompletablePosition` (`block-position-v2`, `src/lib/guide-stats/progress.ts`); otherwise the value is `position / totalBlockCount`, capped at 99. Choice-driven guides apply the same rule to the active path (`choice-path-v2`, `src/lib/guide-stats/choice-progress.ts`): complete when no required choice is unanswered and the final completable block on the active path is completed, or, with no completable block on the active path, when every active position is completed.
- `markGuideEndViewed(contentKey, expectsBlockIndex)` — writes the bottom-visible mark (`{ method: 'viewed' }` in `guideCompletionMarkStorage`, plus `choiceCompletionKeys` for choice guides) and returns whether it wrote. It applies only when the guide has no completable block, or no block index at all (a docs page or HTML milestone) and none is expected. It never applies to a preview key or an already marked guide, and a choice guide needs its required choices answered first. The mark is readable synchronously on return.
- `getGuideCompletionSource(contentKey)` — a viewed mark reports `objectives`, because seeing the end is the completion criterion of a guide with no completable block; there is no `viewed` completion source. Other explicit guide marks report `manual`; otherwise, any credited skipped step reports `skipped`, and other completions report `objectives`. Skipped IDs from blocks absent from the frozen index are ignored.
- `refreshAndNotifyGuideProgress(contentKey, origin?)` — recompute, persist and announce the percentage for callers outside the step-write path (an all-passive section acknowledgement, for instance, which `persistSection` never sees).
- `evictSectionCache(sectionId)` — drop a section's cache + hydration marker without writing storage. Called by `InteractiveSection`'s preview-mode unmount path so a remount under the same preview key starts fresh.
- `evictContentCache(contentKey)` — drop one content key's cache + hydration state + version counters. Called by per-guide reset paths so subscribers re-render against an empty completion set immediately.
- `evictAllContentCaches()` — drop every active content key's cache. Counterpart to `interactiveStepStorage.clearAll`.

Completed-step arrays retain their existing shape. A separate per-section skipped-ID array preserves skip attribution across reloads; only IDs also present in the completed-step array count. Hydration restores `skipped` reasons from these annotations and leaves other restored reasons `null`. Writes that only know completed IDs preserve existing skip annotations until the step is reset. Section, guide, path and full resets clear both namespaces. Legacy arrays without annotations do not acquire inferred skip reasons.

Hydration is lazy and per-section. Preview-mode content keys (`block-editor://preview/...`, `devtools`) bypass storage writes entirely — the in-memory cache still updates so ephemeral preview UI keeps reacting.

## Conditional branches

Inline conditional children participate in their parent section's active step roster. They receive the same section ID, sequential eligibility, execution callbacks, and reset signal as direct children. Nested inline branches are resolved recursively. An unresolved branch prevents section completion and execution. Unfinished branches follow live conditions, but selection is held during action execution. Once all active branch steps complete, or a section-display branch is acknowledged, that branch stays selected until its completion evidence is reset. Stored evidence restores the completed branch when the guide remounts. Empty and prose-only inline branches do not lock automatically.

The active roster controls ordering, not historical storage membership. Sections containing inline conditionals retain inactive step records, and section reset clears those records too. Branch children wait for parent ownership before mounting as executable steps. Section-display branches instead own separate sections, identified by conditional block ID and branch, and remount on branch changes to isolate acknowledgement and collapse state.

Conditional checks preserve unavailable and invalid verdicts. With no confirmed branch, the reader sees a retry control; a transient failure retains the previous branch. Controller-mode checks keep guide variables and section completion local and send other checks to the live tab. DOM conditionals observe structural, attribute, text, and input changes; controller checks also poll without overlapping their own requests.

## Passive completion

The active renderer owns one `CompletionCoordinator`. Interactive, guided, and multistep components register with it, including children of collapsed sections. Only the active conditional branch registers. Section objectives use the same scheduler; satisfying them still completes all subordinate steps.

Objectives are authoritative for passive and assisted completion. Finishing an action sequence requests completion; it does not bypass authored objectives. A request with nothing to gate it (no objectives, and no `verify`, or a `completeEarly` or Show me-only signal that `verify` does not apply to) commits at once, even mid-run. A gated request waits: the step reports `data-test-step-state="waiting"` and names the first unmet condition, and the reader can check completion without rerunning the actions. A wait has no timeout: it ends when the objective passes, or when the reader cancels a Do section run, skips a skippable step, resets or leaves the guide. As of 2026-10-09 no bundled guide authors objectives on an interactive, guided or multistep block, and one section does (`first-dashboard-cloud` › `datasource-setup`, `has-datasource:testdata`), so an indefinite Do it wait needs a custom or remote guide. A pending request survives its host unmounting (a final click that remounts the block, or a full-screen handoff) for 30 seconds and re-arms on the successor registration. Without objectives, the coordinator observes each expected action in sequence and applies `verify` where authored. Before any completion is requested, an eligible top-level `button` or `highlight` step without objectives also completes, as `objectives`, when its control already holds its `targetstate`; the read is local, so it runs in the sidebar and never in a paired pop-out, and it sets the same `'load'`/`'change'` baseline as an objective check. A formfill action counts when its field shows the authored value, whether the reader typed it or picked it from a dropdown. The field must have been touched by the reader since the step's last reset; a field that Show me or Do it focuses or fills does not count as touched. A later action never supplies evidence for earlier actions. Informational content is not evidence of reading; a `noop` step inside a section still completes when it becomes eligible, as before.

The coordinator writes completed blocks to the existing store, with `objectives`, `observed`, or `manual` (assisted) reasons. Partial action cursors live only for the open session. An intentional surface handoff transfers cursors, and the steps the reader acted on, through a one-use, ten-second browser-storage record; ordinary guide closure does not save them. A guide reset invalidates checks and observation generations; a step or section reset changes only that step's epoch, so other steps keep their checks, cursors and touched fields.

Read-only objectives check on open and relevant changes, with a shared five-second visible-tab fallback, four concurrent checks, and per-cycle deduplication. Command objectives require explicit assistance or **Check completion**. Passive completion runs unless the tenant stores `enableAutoDetection: false` (the **Automatic completion** setting) or the `pathfinder.passive-completion` flag is off; either one leaves the renderer without a coordinator, so steps complete through their own objective checks, Show me and Do it. Sections then follow the previous rules too: they complete when their steps (and any acknowledgement) do, objectives only complete them early, and neither the objective gate nor its waiting row is shown.

In a paired pop-out, signed observation subscriptions install matching in the live tab. Evidence carries subscription, guide, step and action identifiers; observed input values and DOM content stay in the live tab. Subscriptions expire after six seconds without renewal, and cancellation, reset and reconnect invalidate stale generations.

## Reset paths must evict the cache

The completion store keeps a module-scope cache (entries + hydration markers + version counters) that outlives any single component. Every path that clears persisted progress MUST also evict the cache, or live subscribers will keep rendering the prior "completed" snapshot until they remount.

Known reset sites (each pairs the storage clear with a cache eviction):

- `useContentReset` (docs-panel "Reset guide") — `interactiveStepStorage.clearAllForContent` + `evictContentCache`.
- `useGuidePreviewProgress.reset` (block-editor preview reset) — `interactiveStepStorage.clearAllForContent` + `evictContentCache`.
- `learning-paths.hook.ts` per-path reset — `interactiveStepStorage.clearAllForContent` + `evictContentCache` (URL and bundled branches).
- `MyLearningTab.handleResetProgress` (global "Reset all progress") — `interactiveStepStorage.clearAll` + `evictAllContentCaches`.

Adding a new reset path: pair the storage clear with the corresponding eviction, and clear `guideCompletionMarkStorage` too — the mark outranks the step counts, so a path that leaves it behind resets a guide straight back to 100%.

## Cross-tab synchronization

The completion store's caches (`entries`, `hydratedSections`, `hydrationVersion`, ...) live in the module instance for the current browser tab. `localStorage` is shared across every tab on the same origin. Without cross-tab sync, tab B's stale cache could silently write back over tab A's authoritative reset.

A module-scope `storage` event listener (installed via `installCrossTabSync` at module init) reacts to cross-tab writes:

1. `event.key === null` — another tab called `localStorage.clear()`; drop every in-memory cache via `evictAllContentCaches`.
2. `event.key.startsWith(StorageKeys.INTERACTIVE_STEPS_PREFIX)` — another tab wrote a `(contentKey, sectionId)` slot; rebuild the key for each active section and compare it whole rather than parsing the event's key, then `evictSectionCacheForKey` + `notify` so the subscriber re-hydrates from authoritative storage on the next render.

A per-section monotonic `hydrationVersion` counter closes the in-flight hydration race: every cache-clearing path bumps the version, and `ensureHydrated` snapshots the version at schedule time. When the storage read resolves, a mismatch indicates the cycle was invalidated (by an eviction or a fresh re-hydration kicked off by the listener) and the merge is dropped. This strictly supersedes the `!hydratedSections.has(key)` race guard — the version check also catches the case where a new `ensureHydrated` cycle has already re-added the key before the old `.then` runs.

**Resets.** The listener is not enough for a reset, because its event can arrive after the other tab has already written. `interactiveCompletionStorage` and `learnJourneyRecordStorage` therefore stamp a reset token in `localStorage` whenever they clear a key (`src/lib/storage/reset-tokens.ts`). The token is stamped right before the record is written, so no other tab can pair the new token with the old record:

- A writer calls `trackResets(keys)` before it reads what its value is based on, and passes the result to `set`. The write is dropped if a key was cleared in between.
- The completion store compares the token with the one its caches were built under before it adds, clears or saves steps or computes a percentage, and drops caches from before the reset. A section load that overlaps a reset starts again.
- `ContentRenderer` takes a tracker with `trackSurfaceResets` when it starts to count completed sections, and passes it along with the completion. After a reset it starts counting again.
- A reset path must call `stampReset` right before it removes the steps, with no `await` in between. Otherwise another tab can write its cached section back.
- A reset path must clear the percentages after the steps, marks and legacy milestone slugs they are computed from. Otherwise another tab can read an old mark under the new token.

Limits — best effort, not transactional:

- Last-write-wins. No merge of conflicting changes between tabs.
- Tab A writing immediately before tab B writes the same key follows browser-defined ordering; the listener fires after-the-fact in each tab.
- The completed-step and acknowledged-section scan caches in `lib/user-storage.ts` are also per-tab — the listener invalidates them via `interactiveStepStorage.invalidateCountCache(contentKey)` and `sectionAcknowledgementStorage.invalidateAcknowledgementCache(contentKey)` so the next `peekGuidePercentage` re-scans storage.

## Section reducer — minimal state

`section-state.ts` owns one bit: `acknowledged: true | null` (the #842 gate). Cursor is a pure derivation of `(stepIds, completedSet)` via `computeCursor(stepIds, completed)`; the completion set comes from `useSectionCompletion`. Reducer actions:

- `RESTORE` — `{ acknowledged }`. Mount-only.
- `ACKNOWLEDGE` — `{ completedCount }`. Refused when `completedCount === 0` (#842 Bug 1 structural invariant).
- `CLEAR_ACK` — fired by every reset path (single-step redo, section reset, run-section restart) so re-completing always re-triggers the gate.

The store handles completion writes; the reducer coordinates the ack bit. Call sites in `interactive-section.tsx` always do "store write THEN dispatch" so the ack-rejected-when-empty invariant is enforced by call-site sequence + reducer guard.

## Step-type registry — single source for type metadata

`src/components/interactive-tutorial/step-type-registry.ts` lists every tracked interactive step type via `STEP_TYPE_SCHEMAS`. Each schema carries:

- `kind` — runtime discriminant
- `parseTypeKey` — the `ParsedElement.type` string the JSON parser emits
- `idPrefix` — stepId numbering prefix
- `refTarget` — where the section stores ref callbacks
- `toStepInfoExtension(props)` / `toEnhancedProps(ctx)` — section orchestration glue

`STEP_TYPE_PARSE_KEYS` (derived from the schemas) drives `content-renderer.tsx`'s `INTERACTIVE_STEP_TYPES` set. Adding a new step type means editing the registry and `section-child-classifier.ts`'s `INTERACTIVE_STEP_COMPONENT_TYPES` — see `.cursor/rules/tracked-step-types.mdc` for the full checklist.

## Unified progress event

`src/global-state/progress-events.ts` defines the unified `pathfinder:progress` event:

```ts
type ProgressEventDetail =
  | { kind: 'step'; stepId; sectionId?; completed; reason }
  | { kind: 'section'; contentKey; sectionId; completed; hydrated; percentage? }
  | { kind: 'guide'; contentKey; percentage; hasProgress; origin? };
```

Listeners use `subscribeProgressEvent(detail => ...)`. The store fires `kind: 'step'` from `markStepCompleted` / `resetStep`, `kind: 'guide'` from its `persistSection` writes. `origin` is `'change'` for a write the reader just made and `'load'` for a recompute of stored evidence or objectives met on their first answered check with no completion requested; only `'change'` can start partial-progress tracking — see `COMPLETION_RECORDING.md`. `interactive-section.tsx` fires `kind: 'section'` when the section transitions to a terminal state, tagged with the owning renderer's key from `GuideContentKeyContext`. Reader hooks use this key for evidence, progress, completion, and resets. Outside a renderer, the hooks fall back to the ambient `getContentKey()`.

`hydrated` is true when the reader did not complete the section just now, as when storage already held it complete at mount: it announces `'load'`, never `'change'`, and `ContentRenderer` counts it toward its section tally without letting it complete the guide. An objectives-completed section is hydrated when its objectives were met on their first answered check, the `'load'` rule in `COMPLETION_RECORDING.md`. A section with no gate and no objectives of its own is hydrated when none of its steps was saved as `'change'` in this tab. Listeners match section events on that `contentKey`, so a preview's section cannot complete the sidebar guide. Concurrent readers keep separate progress keys, including the authoring companion and block-editor Preview.

The four legacy events (`interactive-step-completed`, `section-completed`, `interactive-section-completed`, `interactive-progress-saved`) are gone.

The orphan `step-auto-skipped` listener at `step-checker.hook.ts:746` was removed in C3 — there were no dispatchers anywhere in the repo.

`interactive-progress-cleared` is a first-class event in its own right, not a leftover: its name is owned by `StorageEvents` in `src/lib/event-names.ts`, it is dispatched by the reset paths (`handleResetSection`, `useContentReset`, and the block-editor preview reset), and it is what drives the ephemeral preview and alignment UI. Treat it as part of the contract alongside `PROGRESS_EVENT`, and dispatch it through the name constant rather than a literal.

## Tab loader

`docs-panel.tsx` exposes `loadTab(tabId, url, options?)` as the unified entry point. It dispatches to the legacy `loadTabContent` / `loadDocsTabContent` pair internally based on `shouldUseDocsLoader` + `packageInfo`. The previous explicit branches in `initializeRestoredActiveTab`, `setActiveTab`, `reloadActiveTab`, and `useContentReset` are gone.

## Content-key resolution

`src/global-state/content-key.ts` is the typed module that owns `getContentKey()`. It reads from the typed module state first, falling back to the legacy `window.__DocsPluginActiveTabUrl` / `__DocsPluginContentKey` globals so consumers can migrate piecemeal. These ambient publishers support legacy consumers outside a renderer. `ContentRenderer` supplies a reader-local key through `GuideContentKeyContext`, derived from `currentUrl || baseUrl || content.url` with `contentKeyForUrl`. `FloatingPanelContent` also supplies this context for its progress controls. The companion sets `publishContentKey={false}` and does not replace the ambient active-tab key. Use the scoped hooks inside a renderer, not a direct `getContentKey()` call.

## Importing the types

Each layer owns its own types — there is no central re-export module. Import directly from the authoritative location:

- `StepCompletionEntry`, `GuideProgress`, `UseStepCompletionResult` — `src/global-state/completion-store.ts`. `src/lib/guide-stats` exports a same-named `GuideProgress` for the position-based completion denominator; the two are distinct models, so import the one for the layer you are in.
- `ProgressEventDetail` — `src/global-state/progress-events.ts`
- `CompletionReason` — `src/requirements-manager` (barrel)
- `InteractiveElementData`, `InteractiveActionType` — `src/types/interactive.types.ts`
- `SectionState`, `SectionAction`, `computeCursor`, `deriveSectionState` — `src/components/interactive-tutorial/section-state.ts`

## Section-completed requirement gate

`section-completed:<sectionId>` requirements are evaluated by `src/requirements-manager/checks/section-completed-check.ts`. It reads `sectionDoneStorage` first (mount-independent — works for unmounted virtualized sections, cross-milestone gates, conditional branches not yet rendered), then falls back to the legacy `#sectionId.completed` DOM check for the transitional window before the async storage write resolves. Lives in the engines tier (not `lib/dom`) because the check is domain-aware — it knows about content keys and the completion-store persistence namespace.
