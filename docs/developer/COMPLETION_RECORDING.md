# Completion recording — the seam end to end

How a reader's click becomes a durable progress or completion record, which modules own each hop, and what a change must keep true. Load this when you add an interactive block, add or refactor a surface that renders guides (sidebar, floating, full screen, guide reader, or a new view mode), add a way to finish or reset a guide, or read raw `CompletionRecord` rows.

This page is the map. The contracts it routes to live elsewhere and win when they disagree with this page:

- `docs/design/COMPLETION-MODEL.md` — why progress is counted the way it is (decision records).
- `docs/developer/STEP_MODEL.md` — the completion store's read/write surface, reset eviction, cross-tab sync.
- [Completion writes](../design/BACKEND_PROXY_PATTERN.md#completion-writes) — the SDK handler, identity, retry taxonomy.
- `docs/developer/FEATURE_FLAGS.md` and `docs/developer/TELEMETRY.md` — the flags and analytics events named below.
- `docs/design/CONCERN_DETAILS.md` → `completion-records` — review questions and named invariants.

## Why this seam is fragile

Most of the pipeline is reached by **convention**, not by types. A block that never calls the store, a surface that never supplies its content key, or a new reset path that skips the attempt all type-check, render correctly, and record nothing. Nothing throws; the progress observer logs at debug level and returns. Review routing cannot see an omission either, because an omission adds no lines to a diff. Treat every extension checklist below as mandatory, and prefer a change that turns an omission into a compile or test failure. Surface wiring is one such change: `ContentRenderer` takes a required `completion` prop and owns identity registration and terminal recording, so a surface cannot omit them, and `src/validation/completion-wiring.test.ts` fails if a second caller appears.

## Two signals, one pipeline

A guide produces two kinds of record:

- **Partial progress** — an _attempt_: one record per `(user, attemptId)`, updated in place as the reader's percentage rises, with no `completedAt` until it reaches 100.
- **Terminal completion** — one fact per `(kind, guideSource, guideId)` per completion, emitted through the single recorder. When the guide had an open attempt, the terminal fact carries that `attemptId` and closes it.

```text
block component ──markStepCompleted / markStepsCompleted / section acknowledgement──▶ completion-store
completion-store ──guideProgress() against the frozen index──▶ percentage
completion-store ──dispatchProgress({kind:'guide', origin})──▶ pathfinder:progress
                         │                                          │
                         ▼                                          ▼
         ContentRenderer terminal triggers              progress-observer (origin 'change' only)
                         │                                          │ lookupGuideIdentity(contentKey)
                         ▼                                          ▼
     ContentRenderer (completion prop)                    guide-attempts (mint, high-water)
     → recordGuideCompletionForSurface                              │
     → completion-recorder (attemptEligible)                        │ records mode + flag
                         │                                          ▼
                         └────────────▶ completion-write-hook → completion-write-queue
                                                     │
                                                     ▼
                       POST /completion-records (Go) → attempt upsert or legacy create
                                                     │
                                  ┌──────────────────┴──────────────────┐
                                  ▼                                     ▼
                  /completion-records/my collation          assignment satisfaction
                  (completions + inProgress)                (raw rows, terminal only)
```

## The hops

### 1. Evidence — blocks write to the completion store

`src/global-state/completion-store.ts` is the only producer of a guide's percentage. Blocks never compute or announce one; they write **evidence** keyed by the parser-assigned step id:

- `markStepCompleted(stepId, sectionId, reason, contentKey?, origin?)` — one step. Persists with origin `'change'` by default; the step checker's objectives path passes `'load'` for objectives met on their first answered check.
- `markStepsCompleted(stepIds, sectionId, reason?, origin?)` — bulk (Do section, objectives auto-complete). Persists with origin `'change'` by default; section objectives pass their own origin, which is `'load'` for objectives met on their first answered check.
- `refreshAndNotifyGuideProgress(contentKey, 'change')` — a section acknowledgement (`interactive-section.tsx`), which writes no step. A section that storage already held complete at mount, that reopens with its done bit set, or whose objectives were met on their first answered check, by the coordinator or the step checker, refreshes through `refreshGuidePercentageOnLoad` instead, announcing `'load'`; its child-step write carries the same origin. So does a section with no gate and no objectives of its own when no step was saved as `'change'` in this tab (`sectionHasChangeCompletion`). All of these set `hydrated` on the section event.

The bottom-visible mark (`markGuideEndViewed`, `src/global-state/completion-store.ts`), `markMilestoneDone` and `backfillLegacyMilestoneCompletion` (`src/docs-retrieval/learning-journey-helpers.ts`, folding legacy milestone data into the store) write 100 to the percentage namespace themselves and announce it with no origin. They are terminal paths, not progress: the observer ignores 100. Any other direct `dispatchProgress({ kind: 'guide' })` outside the store is a bypass.

Which block types count is fixed by `COMPLETION_AFFORDANCE_BLOCK_TYPES` (`src/lib/guide-stats/completion-affordance.ts`), kept in step with the runtime registry `STEP_TYPE_PARSE_KEYS` (`src/components/interactive-tutorial/step-type-registry.ts`). See `.cursor/rules/tracked-step-types.mdc` for the four-site registry.

### 2. Percentage and origin

The store bridges stored evidence into `guideProgress` (`src/lib/guide-stats/`) against the frozen per-key index in `global-state/active-guide-index.ts`, and announces `{ kind: 'guide', contentKey, percentage, hasProgress, origin }` on `pathfinder:progress` (`src/global-state/progress-events.ts`).

`origin` is the attempt contract:

| origin     | Meaning                                                                                                                                  | Can start or raise an attempt |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `'change'` | A step or section write the reader just made, or a `noop` step completing on its own                                                     | Yes                           |
| `'load'`   | A recompute of evidence already stored (hydration, reopen), or objectives met on their first answered check with no completion requested | No                            |
| absent     | Resets, terminal 100% announcements, anything else                                                                                       | No                            |

A new path that replays stored evidence — cross-device resume, sync, migration, restore — must never reach a `'change'` producer, or reopening a guide mints a phantom attempt.

### 3. Content key and identity

The event names a **content key** (a URL or path), not a guide. Inside a renderer, `GuideContentKeyContext` supplies that reader's key. `ContentRenderer` derives it from `currentUrl || baseUrl || content.url` through `contentKeyForUrl`, which preserves the existing storage identity. `useGuideContentKey` scopes evidence subscriptions, and `useScopedCompletionStore` binds writes and resets to the same reader. `useResolvedGuideContentKey` supplies the key for progress and terminal completion.

Outside a renderer, these hooks retain the ambient fallback. `getContentKey()` prefers the typed active-tab URL, then the legacy window globals. The sidebar publishes through `useGlobalActiveTabExposure`; ordinary floating, full-screen and guide-reader surfaces use `usePublishSurfaceContentKey`. These publishers run in layout effects. The authoring companion does not publish an ambient key: its `FloatingPanelContent` sets `publishContentKey={false}`. Concurrent readers therefore keep their evidence separate. Block-editor Preview also keeps its own scoped key and does not persist practice evidence.

Only the surface rendering a guide holds the manifest that turns a key into an identity. The surface hands its `SurfaceCompletionInput` to `ContentRenderer` in the `completion` prop, and `ContentRenderer` calls `useGuideIdentityRegistration(content.url, input)` (`src/components/content-renderer/`), which:

- resolves the identity through `resolveSurfaceGuideIdentity` — the **same** derivation `recordGuideCompletionForSurface` uses, so live progress and the terminal record key on one identity;
- resolves the content key in a passive effect, relying on the surface's key already being published by a layout effect;
- registers into `src/completion-records/guide-identity-registry.ts`: the latest mounted surface wins, and its cleanup restores the previous owner without removing another surface's registration.

`resolveSurfaceGuideIdentity` returns `null` — no attempt — for milestones, path and journey manifests, and guides with no manifest identity. Milestones and journeys are not attempt-eligible.

A milestone's durable identity comes from `resolveMilestoneCompletionIdentity` (`src/completion-records/completion-identity.ts`): its own slug, under the resolved repository or `bundled`. A Grafana Learn step is the exception, because its slug repeats across journeys. Its record is `guideSource: 'grafana-learn'`, with `guideId` set to its path below `/docs/learning-hub/` and `pathId` set to the journey slug, all read from `classifyDocsUrl`. A Learn journey records `('grafana-learn', <journey slug>)` once every step of a fully resolved tree is complete. `markMilestoneDone` hands a Learn URL to `completeLearnMilestone`, which never calls `markGuideCompleted`, reads no slug-keyed legacy milestone storage, and awards no curated-path badge. A Learn page above step depth records nothing durable. A renamed Learn step starts fresh, because the permalink is the only identifier the website offers; see decision 11 of `docs/design/COMPLETION-MODEL.md`.

### 4. Observation — attempts

`src/completion-records/progress-observer.ts`, installed by `armCompletionWriteHook`, acts only on a `kind: 'guide'` event with origin `'change'`, a percentage in 1..99, a non-preview key, a registered identity, and a guide not already recorded complete. Under the origin-wide Web Lock (`withAttemptLock`) it:

1. reads or mints the attempt (`src/completion-records/guide-attempts.ts`);
2. ignores a closed attempt or a percentage at or below the high-water mark;
3. in `records` mode with `pathfinder.progress-records` on, hands the partial to the write queue, and stops if the queue declines it;
4. raises the high-water mark and reports a `guide_progress` threshold (0 on mint, then the highest of 25/50/75 crossed) when `pathfinder.progress-analytics` is on.

An attempt's **mode is fixed at mint**. It is `records` only when there is a queue owner, Web Locks work, the backend capability (`progress-records-capability.ts`) is `'yes'`, and `pathfinder.progress-records` is on; otherwise `analytics`. Unknown capability preserves the legacy completion path.

### 5. Terminal completion

`ContentRenderer` (`src/components/content-renderer/content-renderer.tsx`) records a completion once per content, from the first of:

- every interactive section in its container completed;
- a `kind: 'guide'` event at 100% whose key matches the owning renderer's scoped key (`useResolvedGuideContentKey`), which includes a guide whose furthest evidenced position reaches its final completable block;
- the bottom-visible trigger: `GuideEndSentinel` (`src/components/content-renderer/GuideEndSentinel.tsx`), a sentinel between the content and the completed-state footer, offset 50px upward, observed with `IntersectionObserver` and `root: null`. It applies only to a guide with `completableBlockCount === 0`, or a docs page or HTML milestone that publishes no block index. It is armed only after `onContentReady`, after every image has loaded or errored, and while `document.visibilityState === 'visible'`. It latches once per mount, is never armed for a preview (`untracked`) or a path cover page, and does nothing if `IntersectionObserver` is unavailable. It records source `objectives`; there is no `viewed` source, and the backend schema allows only `objectives`, `manual` and `skipped`;
- the load backfill: a guide whose load-time recompute (`refreshGuidePercentageOnLoad`) first takes it to 100% (for example, a reader who finished the last step under the old rule and sat at 99%) records its completion once the 200 ms settle window passes, through the same `triggerGuideComplete`, without `duration_ms`. It records only when the persisted percentage read before the recompute was below 100 (`takeLoadCompletionCrossing`, `src/global-state/completion-store.ts`). A choice guide computes nothing until its saved responses arrive, so its crossing is judged at the first refresh that can compute a percentage, against the same pre-load baseline, and its completion also carries no `duration_ms`. The persisted percentage lives in the same per-browser record as the evidence that produces it; neither syncs down from Grafana storage. A guide already at 100 in this browser, completed or click-marked, records nothing at load.

A reset re-arms it. The bottom-visible trigger re-arms on the next mount (reopening the guide), not in place. A viewed mark is cleared by the same three reset scopes and the per-guide reset gate as a mark written by the retired Mark complete button. For a `tracked` mount, `ContentRenderer` forwards the surface's input, the trigger's source and the content key to `recordGuideCompletionForSurface` (`src/docs-retrieval/learning-journey-helpers.ts`), the single surface-neutral router, then runs the mount's optional `onComplete` for UI that reacts to a completion. An `untracked` mount (a block-editor preview) records nothing. The router decides milestone versus bundled versus standalone guide, and calls the recorder with `attemptEligible` true only for an ordinary guide. Journey refreshes pass `attemptEligible: false`.

`src/completion-records/completion-recorder.ts` emits once per `(kind, guideSource, guideId)`. It attaches the guide's attempt (minting one if none exists and the fact is eligible), reports the `guide_completed` analytics event under its own guard (with `duration_ms`, from the content becoming ready to the completion, for guide and milestone completions; omitted for a load backfill and for whole-journey facts), and — only once a subscriber durably accepts the fact — sets the durable guard, closes the attempt, and raises its high-water mark to 100.

### 6. Queue and write

`completion-write-hook.ts` turns facts and partials into `CompletionWriteBody`s. `attemptId` goes on the wire only for a `records`-mode attempt; every other body is byte-identical to what released plugins accept. `completion-write-queue.ts`:

- names attempt items `${attemptId}-${percent}`, so same-percent writes from two tabs collapse;
- lets a later partial of the same attempt supersede a queued one, and debounces partials;
- holds a partial while capability is `unknown`, drops it on `no` or when its attempt is no longer current;
- on a lost attempt **completion**, reopens the attempt so the re-completion records under the same `attemptId`.

The Go side (`pkg/services/completion_attempt.go`) upserts one record per `(userID, attemptId)`: a stored percent at or above the incoming one is a no-op (monotonic, replay-safe), and `completedAt`, source and duration are written only at 100. An older CRD that still requires `completedAt` maps to a retryable 503, so partials wait for the schema.

### 7. Consumers of raw rows

- `pkg/services/completions.go` `collateCompletions` — completed rows become completions; rows with an empty `completedAt` become `inProgress`, shown only if the attempt started after the last completion.
- `src/completion-records/recommend-completions.ts` — projects `/completion-records/my` for the recommender. It reads the collated response, not raw rows, so partials arrive as `inProgress` and are never counted as completions. See [Completion history in recommend requests](engines/context-engine.md#completion-history-in-recommend-requests).
- `pkg/services/assignment_progress.go` — #2218 **extends** assignment evidence to `(guideId, guideSource)`: one row must reach 100% and carry a valid `completedAt` at or after the optional, inclusive `acceptCompletionsFrom` cutoff. Partial rows are explicitly excluded, even with a timestamp; separate rows cannot contribute percentage and timestamp to one completion. An invalid cutoff leaves the target unresolved. Direct guides use the assignment's explicit source and cannot carry a track. Paths resolve bundled → custom → online, respecting `targetSource`; missing or unpublished custom members leave the whole path unresolved. Custom members always use `app-platform`, matching the reader's resolver even when the manifest declares another repository. Online members use index path slugs and the public resolver source set (`online-cdn` for CDN resolution; `interactive-tutorials` for recommender resolution), not a manifest-embedded repository. For the seven IDs in `bundled-tutorials.json`, direct and path targets accept `bundled`, `online-cdn`, and `interactive-tutorials` interchangeably; `first-dashboard` accepts only bundled completion evidence because historical online rows belong to RSS. Other historical/default sources are not matched by bare ID or migrated.
- `pkg/provider/insights.go` — shares that evaluator for admin assignment evidence, applying the existing per-caller assignment-read limiter to the verified subject before upstream work (429 with `Retry-After` on exhaustion), with a deliberately different history budget: 20 pages / 10,000 retained rows per kind under a cancellable 30-second report deadline, versus the learner's uncapped completion drain. Incomplete history cannot prove an unmet obligation outstanding or overdue. A journey-category row with absent or self-equal `pathId` is excluded only from the chart projection (with an in-period warning); its raw source-qualified terminal evidence remains eligible for assignments, matching `/assignments/my`. Its custom catalogue uses the same report bounds and its online index is freshly fetched; the learner uses the standard custom catalogue drain and cached recommendations. `pkg/provider/assignment_source_parity_test.go` protects successful source-chain precedence and identity/progress parity, not equal drain policies. See [Completion writes](../design/BACKEND_PROXY_PATTERN.md#completion-writes) for failure semantics.

### 8. Reset

`resetGuideProgress` (`src/components/docs-panel/hooks/resetGuideProgress.ts`) clears step, percentage and mark storage, evicts the store cache, derives the identity the writer would have used (from the milestone URL for a milestone, so a Learn step resets its path identity), and calls `invalidateEmittedCompletion`. That lifts both guards and calls `clearAttempt`, which also discards the queue's partials for that attempt. "Reset all" goes through `invalidateAllEmittedCompletions` → `clearAllAttempts` and `discardQueuedCompletionWrites`. The next `'change'` mints a fresh attempt.

**Restart a Grafana Learn journey.** `restartLearnJourney` (`src/docs-retrieval/learn-journey-progress.ts`) first calls `invalidateEmittedCompletion` for each step's `('grafana-learn', <path>)` identity and for the journey's `('grafana-learn', <slug>)` identity, which also drops any record waiting in the recorder's startup buffer, so a replay cannot write the marker after the clear. The restart and a step reset both run inside `withLearnJourneyReset`, so completion work that began before them cannot record the journey or write the marker after they finish, while work started afterwards is valid. `recordLearnJourneyIfComplete` passes the recorder an `isCurrent` check that runs under the recorder's lock before anything is reported or emitted, so a completion that waited at the lock across a reset sends no durable fact either. The stores swallow their own write errors, so both read each clear back (the percentages, marks, step state and legacy milestone record, including a legacy entry stored under a step URL), wait for every started clear, fail when progress or a marker survives, and announce only the keys verified cleared. It then clears the journey's local record marker, `learnJourneyRecordStorage[<journey URL>]`, and the journey's aggregate progress and step marks (each verified before the step percentages), and only then the step progress that exposes Restart, so a failure part way leaves a journey that is not listed as completed and that Restart can run again. A step is announced as cleared only when its own clear ran and its progress is gone. Every marker key goes through `learnJourneyRecordKey` (`src/docs-retrieval/learn-journey-record.ts`), and clearing removes every stored spelling of it. `recordLearnJourneyIfComplete` passes `recordJourneyCompletion` an `onAccepted` callback that writes the marker only once the recorder accepts the durable journey record or finds it already held, including after the Web Lock and on startup-buffer replay (it is never written from a partial tree), so My learning lists only journeys that have the record, and it announces the change with `announceGuideProgressChanged`, which reads as no guide's percentage. A journey finished before the marker existed is not recovered on open: the stored percentages are browser-wide and carry no owner, so attributing them to the current account could write another learner's history. Recovery restricted to completions verified for the signed-in learner is a follow-up. Resetting any step of that journey through `resetGuideProgress` clears the marker; a 100% value in `journeyCompletionStorage` is progress, not evidence of a record. One restart runs per journey: `trackLearnJourneyRestart` (`src/docs-retrieval/learn-journey-restart-pending.ts`) joins a second call to the running one, and every restart surface reads that state, so changing panel mode mid-restart offers no second Restart. The restart refuses (`learnJourneyRestartBlocker`) while the tree has an unavailable section or a step URL the progress key would truncate or alter, reports `reset_progress_failed` (see `TELEMETRY.md`), and announces one `interactive-progress-cleared` event per verified cleared key, even when it fails, rather than a reset of every reader. Durable records already sent stay as history; the restart never deletes them. Finishing the journey again starts a new attempt and writes a new journey record. `learning-journey-helpers.learn-completion.test.ts` pins both halves.

## Invariants

- **Owner-scoped attempts.** Attempts are device-local, stored under the `(user, org)` queue owner, never synchronized through user storage, and legacy unscoped entries are never adopted.
- **Monotonic.** Within an attempt the client high-water mark and the stored percent only rise.
- **Terminal is terminal.** Only a 100% write sets `completedAt`. A closed attempt accepts no more partials until a reset clears it.
- **Retry identity.** A retried completion reuses its idempotency key; a lost attempt completion reopens and reuses its `attemptId`.
- **Origin.** Only a reader's write is `'change'`. Initialization, hydration, cross-tab sync and restore are never `'change'`. The passive completion coordinator (`src/global-state/observation/coordinator.ts`, via `use-observed-completion.ts` and the section objective registration) checks every interactive, guided and multistep step in the active branch, including steps inside collapsed sections: a step whose objectives pass on its first answered check, with no completion requested, is saved as `'load'`; one whose objectives were seen unmet first, and an observed, assisted or skipped completion, is `'change'`. A skipped, timed-out, aborted or `unavailable` check sets no baseline, and a reset takes a fresh one. For what the coordinator does not manage (every step and section when passive completion is off through `enableAutoDetection: false` or the `pathfinder.passive-completion` flag, and code block and terminal steps always), `step-checker.hook.ts` applies the baseline half of that rule to the checks it runs, and exposes the result as `objectivesOrigin`: objectives met on the first answered check are `'load'`, and an unmet check first makes them `'change'`. A thrown or `unavailable` check sets no baseline. Unlike the coordinator, the hook does not know when the reader is acting, so if its first answered check comes after the reader's own action made the objectives true (for example because every earlier check threw, or because the reader confirmed an alignment prompt, which pauses checks until then), it saves `'load'` where the coordinator would save `'change'`. Two more cases save `'load'` the same way: an unmet objective checked alongside an `unavailable` one combines to `unavailable` and sets no baseline, and the hook's baseline lasts one mount, where the coordinator keeps `seenUnmet` across a remount. A section with no objectives of its own takes its origin from its steps, with passive completion on or off: it counts as `'change'` only if a step was saved as `'change'` in this tab or the reader acknowledged it. The store keeps that record in memory, so it survives a cross-tab eviction but not a reload. A `noop` step saves as `'change'` when it completes on its own, so a section with one still counts as `'change'`, and opening that guide can start an attempt.
- **One identity per surface render.** The identity registered for live progress and the identity recorded at completion come from the same `SurfaceCompletionInput`.
- **Separate guards.** The analytics guard (`completionReportedStorage`) and the durable guard (`completionEmittedStorage`) are independent; a dropped write lifts only the durable one.

## Extension checklists

### Adding an interactive block

- [ ] Decide whether it is completable — can emit evidence — not merely interactive. Passive blocks stay out of `COMPLETION_AFFORDANCE_BLOCK_TYPES`.
- [ ] Update the four-site registry in `.cursor/rules/tracked-step-types.mdc`.
- [ ] Record completion only through `markStepCompleted` / `markStepsCompleted` under the parser's `props.stepId`. Never call `dispatchProgress({ kind: 'guide' })` or compute a guide percentage — a block-local metric (for example "watched %") is not guide progress.
- [ ] Add a driver for it to `BLOCKS` in `src/components/interactive-tutorial/completion-origin.parity.test.tsx`, then run it with `completion-affordance.parity.test.ts` and `progress.parity.test.ts`.

### Adding or refactoring a guide-rendering surface

- [ ] Build one `SurfaceCompletionInput` and pass `completion={{ kind: 'tracked', input }}` to `ContentRenderer`. The prop is required; a mount that must record nothing says so with `{ kind: 'untracked', reason: 'preview' }`. Do not call `useGuideIdentityRegistration`, `registerGuideIdentity` or `recordGuideCompletionForSurface` from the surface: `completion-wiring.test.ts` fails if you do.
- [ ] Publish this surface's content key with `usePublishSurfaceContentKey`, in the sidebar's spelling, so the store writes under this surface's guide and not the sidebar's. The hook's layout effect runs before `ContentRenderer`'s registration effect.
- [ ] Keep `ContentRenderer`'s `key` stable per content; a remount re-arms terminal completion.
- [ ] Add a row to `SURFACES` in `src/components/content-renderer/surface-conformance.test.tsx`. Its checks (identity registered under the key steps persist to, a step starts an attempt, unmounting keeps another surface's registration) must pass unchanged.
- [ ] Mirror an existing surface test for what the surface itself owns: `DocsPanelContentArea.test.tsx`, `FloatingPanelContent.test.tsx`, `GuideReaderOverlay.test.tsx`.

### Adding a way to finish a guide

- [ ] Route through `ContentRenderer`'s terminal triggers. Do not call `recordGuideCompletionForSurface` or `recordGuideCompletion` from a component.
- [ ] Keep `attemptEligible` false for milestones and journeys.

### Adding a reset or clear path

- [ ] Go through `resetGuideProgress` or `invalidateEmittedCompletion` / `invalidateAllEmittedCompletions`, so the attempt and queued partials clear with the storage. Clearing storage alone leaves a closed attempt that blocks re-completion.
- [ ] A reset-all path also calls `discardQueuedCompletionWrites` and `discardQueuedAchievementEvents` before any `await`, as `MyLearningTab.tsx` does. `invalidateAllEmittedCompletions` clears the queue only once the write hook is armed, through the `onAttemptReset` listener, and a scheduled drain can fire between the reset and that clear.

### Reading raw `CompletionRecord` rows

- [ ] Treat a row with empty `completedAt` (or `completionPercent < 100`) as in progress, explicitly — not as a parse failure.
- [ ] Add a test with a matching partial row that must not count as done.

## Tests that protect each hop

| Hop                      | Tests                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Evidence and percentage  | `src/global-state/completion-store.test.tsx`, `src/components/interactive-tutorial/completion-origin.parity.test.tsx`, `src/lib/guide-stats/progress.parity.test.ts`, `completion-affordance.parity.test.ts`  |
| Identity registration    | `src/completion-records/guide-identity-registry.test.ts`, `src/components/content-renderer/useGuideIdentityRegistration.test.tsx`, `surface-conformance.test.tsx`, `src/validation/completion-wiring.test.ts` |
| Observation and attempts | `progress-observer.test.ts`, `guide-attempts.test.ts`, `guide-attempt-coordination.test.ts`, `progress-records.test.ts`                                                                                       |
| Terminal routing         | `src/docs-retrieval/learning-journey-helpers.completion-boundary.test.ts`, `learning-journey-helpers.learn-completion.test.ts`, `completion-recorder.test.ts`                                                 |
| Queue and write          | `completion-write-queue.test.ts`, `completion-write-queue.attempts.test.ts`, `completion-write-hook.test.ts`                                                                                                  |
| Backend                  | `pkg/provider/completion_write_test.go`, `pkg/services/completions_test.go`, `pkg/provider/assignment_source_parity_test.go`                                                                                  |
| Reset                    | `src/components/docs-panel/hooks/resetGuideProgress.test.ts`                                                                                                                                                  |

`completion-origin.parity.test.tsx` mounts each completable block with the real store and fails if its completion does not reach the guide percentage with `origin: 'change'`, or if a stored completion replays as anything but `'load'`. Its table is keyed by the completable block types, so a new one needs a driver. `src/validation/completion-wiring.test.ts` also fails on a new direct `dispatchProgress({ kind: 'guide' })` call or a new caller of `recordGuideCompletion` or a reset or clear entry point.
