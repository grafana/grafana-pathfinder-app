# E2E testing contract: data-test-\* attributes

The Pathfinder interactive system exposes a stable testing contract via `data-test-*` attributes on step elements and comment boxes. This contract enables reliable E2E testing without depending on implementation details like CSS classes, text content, or DOM structure.

For prescriptive agent constraints on testing strategy, see `.cursor/rules/testingStrategy.mdc`.

## Overview

The interactive system maintains **two sets of data attributes** with distinct purposes:

### Runtime action attributes

Used by the interactive engine to coordinate action execution and state management. These are **imperative** - they describe what action should be performed.

Examples: `data-targetaction`, `data-reftarget`, `data-targetvalue`, `data-step-id`

See: [`docs/developer/interactive-examples/json-guide-format.md`](./interactive-examples/json-guide-format.md)

### Testing contract attributes

Used by E2E tests to observe the current state of the interactive system. These are **declarative** - they describe what state the component is in.

Examples: `data-test-step-kind`, `data-test-step-id`, `data-test-step-state`, `data-test-substep-index`, `data-test-action`

**This document describes the E2E testing contract attributes.**

---

## Tracked step root contract

Each tracked step component exposes these attributes on its stable root:

- `data-test-step-kind`: The registered kind of the tracked step.
- `data-test-step-id`: The stable test step ID from the guide, or the generated ID for a standalone component.

The registered kind values are:

- `plain`
- `multistep`
- `guided`
- `quiz`
- `terminal`
- `terminal-connect`
- `codeblock`
- `challenge`
- `datasource-check`

`getTrackedStepRootAttributes()` is the sole writer of `data-test-step-kind` and `data-test-step-id`. `StepTypeKind` is derived from `STEP_TYPE_KIND_KEYS`.

The registry owns the set of kind values. Each component owns its stable root and stable test step ID.

The plain, multistep, and guided roots keep the existing `data-step-id` runtime attribute. The other tracked roots do not add this runtime attribute.

The guide runner discovers current roots with `[data-test-step-kind][data-test-step-id]`. It records `current` as the contract source.

If current roots are absent, the runner uses the legacy `interactive-step-*` test IDs. It records `legacy` as the contract source.

The legacy selector excludes `interactive-step-completed-*` badges. These badges share the old step test ID prefix.

One `StepDriver` registry owns metadata inspection, product controls, execution, skip behavior, and completion rules. The registry uses `data-test-step-kind` keys.

The runner supports `plain`, `multistep`, `guided`, `codeblock`, `terminal`, and `terminal-connect`. It reports the other registered kinds as unsupported coverage and does not operate their controls.

Unsupported roots do not change the outcome when a guide also renders a supported root. The runner reports each unsupported kind and step ID.

A guide with only unsupported roots returns a skipped report before execution. The report includes each unsupported kind and step ID.

This report has `outcome: "skipped"` and no `errorCode`. It keeps the complete coverage inventory and gives an explicit reason.

The CLI shows `Skipped (unsupported steps)` and exits with code 0. The skipped guide blocks guides that declare it as a prerequisite.

The CLI also uses `skipped_unsupported_steps` for interactive local-source cloud guides without a verified passed browser step. For a claimed browser pass, this includes empty results, all-skipped results, and zero executed coverage. The report has `outcome: "skipped"` and an explicit message that the local source was not tested. The same console label, exit code, and prerequisite-blocking behavior apply. This status does not always mean that the guide contains an unsupported step kind. Prose-only guides follow the exception in [local-source cloud runs](E2E_TESTING.md#non-execution-results).

Browser actions use only rendered DOM state. Raw guide JSON can identify authored interactive content, but it cannot control browser actions.

These runner changes do not change root ownership, existing test IDs, state values, or product completion behavior.

---

## Codeblock runner contract

A codeblock uses `code-block-step-${stepId}` as its root test ID, not `interactive-step-${stepId}`.

The codeblock driver clicks `code-block-insert-${stepId}`. It never substitutes Show me or Copy for Insert, and it never reads code from guide JSON.

The product owns editor resolution, insertion, and completion. The runner requires `data-test-step-state="completed"` after Insert or Skip. Root detachment alone does not establish completion.

The root exposes `data-test-skippable="true"` or `"false"`, including before a blocked step shows its Skip control. This attribute keeps discovery independent of transient control visibility.

Codeblock state values include `idle`, `checking`, `executing`, `completed`, `error`, and `requirements-unmet`. An insertion error uses `error` after execution settles. A successful retry clears the error. Completed state suppresses stale insertion errors.

The requirement explanation uses `interactive-requirement-${stepId}` (`testIds.interactive.requirementCheck`). The insertion error uses `interactive-error-${stepId}` (`testIds.interactive.errorMessage`). The blocked, skippable step uses the existing `interactive-skip-${stepId}` control.

Codeblocks do not expose an automatic Fix control. The driver waits for requirements checking, then reports an unmet mandatory requirement or operates the available Skip control.

Older plugin builds without the new skippability attribute fall back to the rendered Skip control. Without the error test ID or error state, an insertion failure can report a completion timeout instead of the product error. Builds without tracked codeblock roots remain outside codeblock discovery.

Contract tests live in `src/components/interactive-tutorial/code-block-step.contract.test.tsx`. Browser regression tests live in `tests/e2e-runner/codeblock-driver.spec.ts`.

### Terminal runner contract

Terminal roots retain their tracked kind and stable step ID. The root test IDs are `interactive-terminal-${stepId}` and `interactive-terminal-connect-${stepId}`.

| Attribute                         | Meaning                                                              |
| --------------------------------- | -------------------------------------------------------------------- |
| `data-test-terminal-status`       | Live connection status from the terminal context                     |
| `data-test-terminal-unavailable`  | A disconnected terminal has an unmet availability or permission gate |
| `data-test-terminal-checking`     | The Coda availability probe has not settled                          |
| `data-test-terminal-gcx`          | Connection step requests credential provisioning                     |
| `data-test-terminal-vm-requested` | Connection step specifies a VM template, app, or scenario            |
| `data-test-skippable`             | Command step permits an authored Skip                                |

The controls use `interactive-terminal-connect-button-${stepId}` and `interactive-terminal-exec-${stepId}`. `interactive-terminal-skip-${stepId}` is Skip on a blocked command step and Continue on a connected connection step. The runner never uses Copy or the gcx refusal controls as execution substitutes.

Errors use `interactive-error-${stepId}`. Requirement and availability messages use `interactive-requirement-${stepId}`. Command dispatch errors and connection errors expose `data-test-step-state="error"`.

After an action, success requires an attached root with `data-test-step-state="completed"` and `data-test-terminal-status="connected"`. An authored Skip requires explicit completion but does not require a connected terminal. Previously completed roots retain the existing `pre_completed` skip behavior.

A command completion proves product dispatch only. It does not prove process exit, exit code zero, or expected output. The runner sends no extra shell commands and does not use the Coda exec API.

The runner refuses `credentials: [{ "tool": "gcx" }]` before connection because credential provisioning is outside this implementation. An explicit VM request also refuses an existing connection rather than silently accepting an unverified VM. This includes connected or connecting sessions started by earlier steps in the same run; a later VM-requesting step fails as an unmet prerequisite. A missing `data-test-terminal-status` fails with a plugin-contract diagnostic.

Component tests in `terminal-step.test.tsx` and `terminal-connect-step.test.tsx` cover these attributes and controls. `tests/e2e-runner/terminal-driver.spec.ts` covers driver execution with browser DOM fixtures.

---

## Docs panel bootstrap contract

The guide runner must establish a ready Pathfinder panel before it can load guide content or discover steps. These signals form the stable contract between the plugin surface and `tests/e2e-runner/`:

- **Plugin readiness**: `window.__pathfinderPluginConfig` is assigned only after the authoritative settings read succeeds, including the OSS fallback. Plugin metadata and failed reads do not establish readiness. The runner waits for this before treating Grafana's Help control as a Pathfinder open action.
- **Sidebar mount**: the outer Pathfinder sidebar dispatches `pathfinder-sidebar-mounted` on `window` after Grafana accepts the extension-sidebar open request. The runner uses this event to avoid a duplicate Help click; because it is an edge signal rather than current mounted state, post-click readiness still requires the panel DOM.
- **Panel readiness**: the inner panel renders `data-testid="docs-panel-container"` when it is ready for guide content. Once this container is visible, the panel must be able to receive the content-open event below.
- **Content open**: the panel listens for `pathfinder-auto-open-docs` on `document` with detail `{ url: string; title: string; source?: string }`.

The Grafana-owned Help button and `grafana.navigation.extensionSidebarDocked` storage entry are recovery hints, not Pathfinder-owned contracts. A docs-panel or sidebar refactor must preserve the four Pathfinder signals above, or update the guide runner, contract tests, and this document in the same change.

Pathfinder-owned window globals are declared in `src/types/window-globals.ts`; add new globals there and access them through `window` directly.

The runner waits for Help only after Pathfinder readiness signals do not prove that the panel is ready. Bootstrap owns this fallback.

The default bootstrap budget is 20 seconds. Post-navigation guide loading uses 30 seconds for each attempt.

The source-level tripwires live in `src/components/docs-panel/docs-panel.contract.test.tsx` and `src/components/docs-panel/docs-panel.auto-open-event.test.tsx`.

---

## Runner guide-load contract

Both runner modes use the exact `bundled:e2e-test` URL. Shared execution does not add a plugin URL format.

The installed plugin reads guide JSON from `StorageKeys.E2E_TEST_GUIDE`. No guide content or bearer token is stored in the URL.

Before each later runnable milestone, the runner uses this replacement sequence:

1. It publishes the completed milestone result.
2. It opens the Pathfinder panel at the prior location.
3. It activates the exact E2E tab that the previous milestone opened.
4. It dismisses Pathfinder badge celebrations through bounded DOM event dispatch.
5. If `window.__pathfinderE2E` exists, it requires version 1 and calls `resetActiveGuide()`.
6. It requires empty E2E progress storage before tab closure.
7. If the control is absent, it uses the legacy reset sequence below.
8. It captures current step roots and closes the E2E guide tab.
9. It waits until all captured step roots detach.
10. It navigates to the authored starting location only when necessary.
11. It writes the next guide JSON to `StorageKeys.E2E_TEST_GUIDE`.
12. It dispatches `pathfinder-auto-open-docs` and records the new tab ID.
13. It waits for the replacement content before step discovery.

The plugin exposes `window.__pathfinderE2E` only while the exact `bundled:e2e-test` guide is active.

Version 1 contains one parameterless method: `resetActiveGuide(): Promise<void>`.

The method clears step, collapse, acknowledgment, done, percentage, and in-memory completion state. It emits `interactive-progress-cleared`.

The method does not reload guide content or Grafana. It preserves other guide progress and all non-progress application state.

The plugin removes the control when another tab becomes active or the panel unmounts.

An unsupported version or rejected reset is a fatal transition error. The runner does not use the legacy path in these cases.

If the control is absent, the runner uses this legacy sequence:

1. It inspects stored step completion for `bundled:e2e-test`.
2. If completion exists, it captures step roots and clicks `Reset guide`.
3. It waits for `interactive-progress-cleared`.
4. If completion does not exist, it clears namespaced residue and the E2E percentage entry.

If the prior guide had stored completion, the runner performs a bounded post-close check after either reset path.

Completed step IDs must remain absent.

It then removes matching safe residue.

The runner uses stored completion for the reset decision. It does not use the authored interactive-block count.

Malformed shared completion JSON is ambiguous while a prior tab remains active. The runner preserves it and requires the legacy reset path.

If no prior tab opened, the runner clears stored E2E residue before it continues. It removes an unusable shared completion record.

A page reload can clear the active-tab globals. The recorded tab ID lets the runner reactivate a visible or overflowed E2E tab.

The tab close control uses `docs-panel-tab-close-${tabId}`. The reset control uses `docs-panel-reset-guide-button`.

Both test IDs are part of the shared runner contract.

For plugin versions that predate this test ID, the legacy reset locator also accepts the exact accessible name `Reset guide`.

The standalone runner and first shared milestone can reload once during panel recovery. A later milestone never reloads during recovery.

If later panel recovery fails before new-tab activation, the chain can continue. Prior teardown has already removed the ambiguous state.

If the new tab publishes its ID, a content-load failure remains recoverable. The next milestone can close that recorded tab.

If an active E2E tab has no usable ID, the runner stops the chain. The same rule applies after reset, close, or detach errors.

The legacy UI reset clears Pathfinder progress and its in-memory completion cache. It does not reload the Grafana page.

The legacy product reload can recreate matching storage without completed step IDs. The runner accepts this state only after tab closure.

Stored completion that remains after the bounded check is a fatal transition error.

Hybrid `__timestamp` keys are not completion evidence. Residue cleanup removes them to match the product reset.

Direct no-completion cleanup does not evict the mounted cache. It is not a general mounted-progress reset.

The same page, browser context, cookies, session storage, form values, and application memory remain active.

The legacy fallback remains until all supported Pathfinder versions provide reset control version 1.

Fatal transitions use report error code `TRANSITION_FAILED`. The optional `transitionKind` uses the runner's bounded fatal-transition values.

The same code and kind appear on each unrun milestone that the fatal transition stops.

If this handshake changes, update both runner specs, runner contract tests, and this document in one change.

---

## Block editor header contract

The block-editor header exposes two stable row testids that responsive e2e tests depend on to assert the two-row layout holds at narrow widths:

- **`block-editor-title-row`** (`testIds.blockEditor.titleRow`): the editable title + status cluster row. Rendered in edit/JSON view; hidden entirely in preview.
- **`block-editor-toolbar-row`** (`testIds.blockEditor.toolbarRow`): the view-mode rocker + action cluster row, present in every view. In preview the status cluster relocates here, so `tests/block-editor-title-row.spec.ts` selects it to assert status stays visible at the 320px floating-panel minimum.

A header refactor that renames or removes these rows must update `tests/block-editor-title-row.spec.ts` in the same change.

---

## Learn page contract

The Learn Home page uses `home-page-container` (`testIds.homePage.container`). Its content is assignments first, followed by Continue learning when there is progress, available learning paths, and topic links to full-page Explore. When `pathfinder.package-browser` is false, Home hides its Explore action and topic section.

- **`learning-path-card-${pathId}`** (`testIds.learningPaths.card(pathId)`): a learning path card.
- **`my-learning-badges-section`** (`testIds.learningPaths.badgesSection`): the Home badge summary or full Badges page collection.
- **`learning-paths-badges-modal`** and **`learning-paths-badges-modal-close`**: badge details and its close control. Details render through a portal outside the page layout.
- **`package-browser`**: the Explore catalogue. Page mode exposes search and filters directly. Reading-only content opens full screen. Content that needs the live Grafana UI opens beside Grafana in the sidebar or popout.
- **`learning-paths-reset-progress`**: the global reset action.

`my-learning-courses-section`, `my-learning-private-paths-section`, `my-learning-discover-section`, `my-learning-completed-section`, and the `discover-more-*` actions belong to the legacy `MyLearningTab` layout (`homepage=false`). The shipped Home page does not render those sections; passing legacy tests does not verify Home's layout.

A Learn layout or selector refactor must preserve its current selectors or update the E2E selectors and this document in the same change.

---

## Course cover page contract

The course/learning-path cover page exposes stable testids for its hero and table-of-contents so E2E tests can assert cover-page rendering and launch the path without depending on text or DOM structure:

- **`learning-paths-cover-hero`** (`testIds.learningPaths.coverHero`): the cover page's hero section boundary (title, description, module count, duration, badge preview).
- **`learning-paths-toc`** (`testIds.learningPaths.tableOfContents`): the table of contents boundary, and the element that carries the path progress attribute below.
- **`learning-paths-toc-cta`** (`testIds.learningPaths.tableOfContentsCta`): the **Get started** or **Resume** action. Use it to enter the path from the cover.

A cover-page layout or selector refactor must preserve these values or update the E2E selectors and this document in the same change.

---

## Path progress contract

The path's rolled-up percentage is exposed declaratively on the table-of-contents root, alongside `testIds.learningPaths.tableOfContents`:

- **`data-test-path-percent`**: the path's progress as an integer 0-100 — the mean of its resolvable milestones' own percentages (`docs/design/COMPLETION-MODEL.md`, decision 4). Always present.

The attribute exists because the progress ring beside it is hidden at 0%, and 0% is the value a test most often needs to assert: it is what a reader who only paged through the path has earned. Reading the ring's rendered text would make "no progress" indistinguishable from "no ring".

It used to be absent until the cover page's own `progressLoaded` state — tracking an async read of stored milestone progress — resolved. That async read is gone: `journeyProgressFromMilestones` and `journeyMilestonePercentages` now read the consolidated store synchronously, so the rendered value is correct at first paint and the attribute is emitted unconditionally. A test still waits for the table-of-contents root to attach before reading the attribute; there is no separate "not loaded yet" window to wait out.

The guide progress bar displays progress in the active reader:

- **`guide-progress-bar`** (`testIds.guideProgress.bar`) exposes guide completion on a 0–100 scale once the guide index has completable blocks.
- **`guide-progress-percentage`** (`testIds.guideProgress.percentage`) displays the same guide-completion percentage as the bar. This is the percentage supplied by the completion store to My learning.

Use `storedGuidePercentage` from `tests/helpers/completion.helpers.ts` to assert the saved completion percentage for a specific guide or milestone. The path reader shows path progress in the lesson toolbar, and the cover exposes the path's rolled-up percentage separately.

The block editor preview keeps completion in memory. A preview without runnable steps may have no progress bar. The choice-driven preview test reads guide percentages from the preview's `pathfinder:progress` events.

The Mark complete footer has a separate interaction-readiness gate:

- **`data-test-progress-state`** on `mark-complete-footer` (`testIds.markComplete.footer`): `pending` until the footer has read the guide's stored completion mark, `ready` afterwards.

Until that read resolves the footer has no content key, so a click on `mark-complete-button` is silently dropped by the handler. Wait for `ready` before interacting with Mark complete. The footer no longer renders a percentage.

Read the footer's readiness from this attribute rather than inferring it from the control beside it. The control is not always there to read: once the guide is marked, the button is replaced by the completed indicator, so "has the footer hydrated" has no single element to ask. A declarative state attribute holds in both shapes.

That is about **selecting** elements, which this contract does by `data-test-*` and testid and not by ARIA attributes. Asserting a control's own disabled state with the framework's matcher is a different thing and is fine — `expect(locator).toBeDisabled()` resolves the standard disabled semantics including `aria-disabled`, which is how Grafana's `Button` expresses it. The suite uses exactly that to assert there is no next milestone at the end of a path.

Milestone navigation is addressed by testid rather than by the buttons' translated `aria-label`:

- **`docs-panel-next-milestone-button`** (`testIds.docsPanel.nextMilestoneButton`): advance to the next milestone.
- **`docs-panel-previous-milestone-button`** (`testIds.docsPanel.previousMilestoneButton`): return to the previous milestone, and from milestone 1 to the cover page.

Next is disabled on the last lesson. Previous on the first lesson returns to the cover. A lesson loading state may show disabled placeholders without test IDs.

The source-level tripwire for the two testids lives in `src/components/docs-panel/docs-panel.contract.test.tsx`.

To reset a standalone guide with progress, open **More actions** (`testIds.docsPanel.milestoneMoreActionsButton`), then select **Reset guide** (`testIds.docsPanel.resetGuideButton`).

---

## Badge celebration runner contract

After a guide completes, Pathfinder can show a full-screen badge celebration before the runner starts the next action.

The runner and plugin share these stable test IDs:

- **`learning-paths-badge-toast`** (`testIds.learningPaths.badgeToast`): identifies the visible badge dialog.
- **`learning-paths-badge-toast-dismiss`** (`testIds.learningPaths.badgeToastDismiss`): identifies the dismiss action inside the current dialog.

The runner uses only these selectors. It does not close generic Grafana modals.

The runner dispatches the dismiss click through the DOM. It does not require pointer actionability while the toast moves.

The dispatch and toast transition remain bounded. A persistent toast is a fatal shared-session transition error.

If a refactor changes these values, update `BadgeUnlockedToast.tsx`, the guide runner, the contract test, and this document in the same change.

The source-level tripwire lives in `src/components/LearningPaths/BadgeUnlockedToast.contract.test.ts`.

---

## Design Principles

### 1. Semantic Over Syntactic

Attributes expose **semantic state** rather than raw DOM details:

- ✅ `data-test-step-state="executing"` (semantic)
- ❌ Checking for spinner elements or "Executing..." text (syntactic)

### 2. Stability

These attributes form a **stable contract**:

- Changes require coordination with the E2E test suite
- Contract tests enforce correctness at build time
- Valid values are defined in TypeScript constants

### 3. Separation of Concerns

- **Runtime action attributes** → Internal state machine (action parameters)
- **Test attributes** → External testing interface (observable state)

### 4. DOM as Public Interface

The DOM is the natural boundary for testing a UI system. By exposing structured attributes, E2E tests can:

- Avoid parsing JSON strings or UI text
- Remain stable through UI refactors
- Work across different testing frameworks

---

## Attribute Reference

### Step Components

Applied to `InteractiveStep`, `InteractiveMultiStep`, and `InteractiveGuided` elements.

#### `data-test-step-state`

**Purpose**: Current execution state of the step

**Values**: See `STEP_STATES` in `src/components/interactive-tutorial/step-states.ts`

- `idle` - Ready to execute, waiting for user
- `checking` - Verifying requirements
- `executing` - Action in progress
- `completed` - Step successfully completed
- `error` - Execution failed
- `cancelled` - User cancelled execution
- `waiting` - The run finished, or the reader's actions were observed, and completion waits for authored objectives or `verify`. Keep polling: it is not a failure. The status row is `interactive-completion-waiting-{stepId}` and its button is `interactive-check-completion-{stepId}`
- `requirements-unmet` - Prerequisites not satisfied

Steps inside a collapsed section stay mounted with the `hidden` attribute so completion observation keeps running. Their roots, including `data-test-step-state`, are attached but not visible; count visible roots when a check depends on what the reader sees.

**Example**:

```html
<div class="interactive-step" data-test-step-state="executing">
  <!-- Step content -->
</div>
```

**Usage in tests**:

```typescript
// Wait for step to start executing
await page.waitForSelector('[data-test-step-state="executing"]');

// Wait for completion
await page.waitForSelector('[data-test-step-state="completed"]');
```

---

#### `data-test-substep-index`

**Purpose**: Current substep index during multi-step or guided execution

**Values**: `0`, `1`, `2`, ... (zero-based index)

**Presence**: Only present during execution (`data-test-step-state="executing"`)

**Example**:

```html
<div
  class="interactive-guided"
  data-test-step-state="executing"
  data-test-substep-index="2"
  data-test-substep-total="5"
>
  <!-- Currently on substep 3 of 5 -->
</div>
```

**Usage in tests**:

```typescript
// Wait for specific substep
await page.waitForSelector('[data-test-substep-index="2"]');

// Get progress
const stepElement = await page.locator('[data-test-step-state="executing"]');
const currentIndex = await stepElement.getAttribute('data-test-substep-index');
const totalSteps = await stepElement.getAttribute('data-test-substep-total');
console.log(`Progress: ${parseInt(currentIndex) + 1}/${totalSteps}`);
```

---

#### `data-test-substep-total`

**Purpose**: Total number of substeps in the sequence

**Values**: `1`, `2`, `3`, ... (positive integers)

**Presence**: Always present on multi-step and guided components

**See**: `data-test-substep-index` example above

---

#### `data-test-fix-type`

**Purpose**: Classification of requirement fix needed when requirements are unmet

**Values**: See `FIX_TYPES` in `src/components/interactive-tutorial/step-states.ts`

- `none` - No fix needed or no fix available
- `navigation` - Need to open/expand navigation menu
- `lazy-scroll` - Element not visible, needs scroll discovery
- `location` - Wrong page/route
- `expand-parent-navigation` - Parent nav section collapsed

**Example**:

```html
<div class="interactive-step" data-test-step-state="requirements-unmet" data-test-fix-type="navigation">
  <!-- User needs to open navigation first -->
</div>
```

**Usage in tests**:

```typescript
// Detect fixable requirement failures
const fixType = await page.locator('[data-test-step-state="requirements-unmet"]').getAttribute('data-test-fix-type');

if (fixType === 'navigation') {
  // Click the Fix button or manually open nav
  await page.click('[data-testid*="requirement-fix"]');
}
```

---

#### `data-test-requirements-state`

**Purpose**: Status of requirement checking

**Values**: See `REQUIREMENTS_STATES` in `src/components/interactive-tutorial/step-states.ts`

- `met` - All requirements satisfied, step is enabled
- `unmet` - Requirements failed, step is blocked
- `checking` - Currently validating requirements
- `unknown` - No requirements defined or check hasn't run

**Example**:

```html
<div class="interactive-step" data-test-requirements-state="checking">
  <!-- Spinner shown, checking if step can run -->
</div>
```

---

#### `data-test-form-state`

**Purpose**: Validation state for formfill actions (only present on formfill steps)

**Values**: See `FORM_STATES` in `src/components/interactive-tutorial/step-states.ts`

- `idle` - No validation in progress
- `checking` - Debouncing input, validation pending
- `valid` - Input matches expected pattern
- `invalid` - Input doesn't match expected pattern

**Example**:

```html
<div class="interactive-step" data-targetaction="formfill" data-test-form-state="checking">
  <!-- User is typing, waiting for debounce -->
</div>
```

**Usage in tests**:

```typescript
// Fill form and wait for validation
await page.fill('input[name="email"]', 'user@example.com');
await page.waitForSelector('[data-test-form-state="valid"]', { timeout: 3000 });
```

---

### Comment Boxes

Applied to comment box elements created by `NavigationManager` and `GuidedHandler`.

#### `data-guided-state`

**Value**: `completed`, present only on a retained final guided box after Skip or after a final noop step is continued. Active boxes omit it.

The retained box stays at 100% with only a focused Close button until dismissed, another guided action starts, or its session is cancelled. Action listeners, timers, highlights, and target tracking are already cleaned up; completion and persistence do not wait for Close.

When the user performs the final action on the page themselves (click, hover, or form fill), the box is removed at once and no `[data-guided-state="completed"]` box remains. Cancelled, timed-out, and failed actions do not retain a box either.

The retained box keeps its instructional content and original `data-test-*` metadata, but those attributes no longer describe a live action. Runners must not treat `[data-guided-state="completed"]` as ready for another substep. Starting a guided action removes completed boxes from previous handlers synchronously, before target resolution or a new noop box.

**Contract test**: `comment-box.contract.test.ts` exercises the live noop-to-completed transition, progress paint, keyboard focus, and dismissal.

#### `data-test-action`

**Purpose**: Action type being performed (on comment boxes during guided execution)

**Values**: `button`, `formfill`, `highlight`, `hover`, `noop`

**Example**:

```html
<div class="interactive-comment-box" data-test-action="formfill">
  <!-- Comment box guiding user to fill a form -->
</div>
```

**Implementation**: Applied via `applyE2ECommentBoxAttributes()` in `src/interactive-engine/e2e-attributes.ts`

**Noop actions**: A noop is an informational step with no target element (no click, formfill, or highlight). A centered comment box is shown; both `NavigationManager.showNoopComment()` and GuidedHandler's noop path set `data-noop="true"` and `data-test-action="noop"`. Used for guided noop steps and for multi-step noop steps (e.g. intro text).

---

#### `data-test-target-value`

**Purpose**: Expected value for formfill actions (Tier 2 attribute)

**Values**: String value that the form field should contain

**Example**:

```html
<div class="interactive-comment-box" data-test-action="formfill" data-test-target-value="username@example.com">
  <!-- E2E test can validate that form is filled with correct value -->
</div>
```

---

#### `data-test-reftarget`

**Purpose**: Selector string for the current target element so the E2E runner can drive actions from the DOM only (no guide JSON dependency).

**Values**: CSS selector or other selector string that resolves to the current target (e.g. `[data-testid="submit-btn"]`, `.btn-primary`).

**Presence**: Set only when the action has a target (button, highlight, formfill, hover). **Absent for noop** (informational step with no target).

**Example**:

```html
<div class="interactive-comment-box" data-test-action="button" data-test-reftarget="[data-testid='create-dashboard']">
  <!-- E2E can locate and click the target using the reftarget selector -->
</div>
```

**Usage in tests**: Read `data-test-reftarget` from `.interactive-comment-box` together with `data-test-action` and `data-test-target-value` to perform the current substep (click, fill, hover) without parsing guide JSON.

---

## Implementation Details

### Constants and Type Safety

All valid attribute values are defined in `src/components/interactive-tutorial/step-states.ts`:

```typescript
export const STEP_STATES = {
  IDLE: 'idle',
  EXECUTING: 'executing',
  COMPLETED: 'completed',
  // ...
} as const;

export type StepStateValue = (typeof STEP_STATES)[keyof typeof STEP_STATES];
```

This ensures:

- **Type safety** in React components
- **Single source of truth** for valid values
- **Easy refactoring** if values need to change

### Comment Box Attribute Helper

`src/interactive-engine/e2e-attributes.ts` provides a shared helper for DOM-created elements:

```typescript
import { applyE2ECommentBoxAttributes } from './e2e-attributes';

const commentBox = document.createElement('div');
applyE2ECommentBoxAttributes(commentBox, {
  actionType: 'formfill',
  targetValue: 'username@example.com',
});
```

This ensures consistency between:

- `NavigationManager.highlightWithComment()`
- `NavigationManager.showNoopComment()` (for noop comment boxes)
- `GuidedHandler.executeGuidedStep()`

### React Component Integration

React components derive attributes from existing UI state:

```tsx
// interactive-guided.tsx / interactive-multi-step.tsx
<div
  data-test-step-state={
    isExecuting
      ? 'executing'
      : hasError
        ? 'error'
        : isCompleted
          ? 'completed'
          : isChecking
            ? 'checking'
            : !isEnabled
              ? 'requirements-unmet'
              : 'idle'
  }
  data-test-substep-index={isExecuting ? currentIndex : undefined}
/>
```

For multi-step components, `executing` takes precedence over `completed`. A multi-step `completeEarly` write can occur before its automated actions settle; authored objectives still gate it, and the step reports `waiting` until they hold.

For guided components, `executing` also takes precedence during a narrower final-action window. Final click activation can persist while the application handler and guided cleanup settle.

After composite execution settles, genuine objectives completion is authoritative. It suppresses stale local error or cancellation state.

For multi-step execution, a `completeEarly` write alone does not suppress an error. For guided execution, callback failure becomes an error before completion wins. Successful final-action persistence keeps the completed outcome if later setup or cleanup fails.

`InteractiveStep` also prioritizes active execution, but after execution settles it lets `completed` override a stale local error because completed rendering suppresses its error affordances. The `cancelled` state applies only to guided execution.

**Key insight**: Attributes ARE the source of truth for rendered state. If they're wrong, the UI is wrong, so tests catch real bugs.

---

## Contract Tests

### Purpose

Contract tests enforce the stability of E2E attributes at build time, preventing drift between attributes and actual UI state.

### Location

- `src/components/interactive-tutorial/data-attributes.contract.test.tsx` - React component attributes
- `src/components/interactive-tutorial/tracked-step-root.contract.test.ts` - Tracked step root attributes and registry parity
- `src/interactive-engine/comment-box.contract.test.ts` - DOM-created element attributes
- `src/components/docs-panel/docs-panel.contract.test.tsx` - Docs panel test IDs (constant values, source reference mapping, auto-derived exhaustiveness, bootstrap signals, scroll-restoration)
- `src/components/LearningPaths/BadgeUnlockedToast.contract.test.ts` - Badge celebration test IDs and source references
- `src/integrations/coda/GcxSetupPanel.contract.test.tsx` - gcx credential test IDs, source references, and the form's visibility states

### Pattern: Dual Assertion

Each test verifies:

1. The attribute exists and has the correct value
2. The corresponding UI state matches the attribute

### Example

```typescript
it('has data-test-step-state attribute', () => {
  render(<InteractiveStep stepId="test" targetAction="button" refTarget=".btn" />);

  const element = screen.getByTestId(testIds.interactive.step('test'));

  // Attribute exists
  expect(element).toHaveAttribute('data-test-step-state');

  // Value is valid
  const stateValue = element.getAttribute('data-test-step-state');
  expect(Object.values(STEP_STATES)).toContain(stateValue);
});
```

### Running Contract Tests

```bash
npm run test:ci  # Includes contract tests
npm test -- data-attributes.contract  # Run specific contract tests
```

---

## E2E Test Integration

### Selector patterns

Use attribute selectors for stable queries.
For tracked roots, use the [tracked step root contract](#tracked-step-root-contract).

```typescript
// ✅ Good - semantic state selector
await page.waitForSelector('[data-test-step-state="completed"]');
// ✅ Good - combine the tracked kind, test step ID, and state
await page.waitForSelector(
  '[data-test-step-kind="guided"][data-test-step-id="create-dashboard"][data-test-step-state="idle"]'
);

// ❌ Bad - fragile to UI changes
await page.waitForSelector('.interactive-step.completed');
await page.getByText('Step completed');
```

### Waiting for State Transitions

```typescript
// Wait for step to become ready
await page.waitForSelector('[data-test-step-state="idle"]', { timeout: 5000 });

// Click "Do it" button
await page.click('[data-testid="do-it-button"]');

// Wait for execution
await page.waitForSelector('[data-test-step-state="executing"]');

// Wait for completion
await page.waitForSelector('[data-test-step-state="completed"]', { timeout: 30000 });
```

### Guided steps

Guided steps run a substep loop driven by the comment box. The runner uses only the DOM and contract attributes (no guide JSON):

1. **Wait for execution to start**: After clicking "Do it", wait for the step element to have `data-test-step-state="executing"`.
2. **Read substep bounds**: From the step element, read `data-test-substep-index` (current substep, 0-based) and `data-test-substep-total` (total substeps).
3. **Locate the comment box**: Use `.interactive-comment-box:not([data-guided-state="completed"])`. A completed box can remain visible after execution, but is not a live substep.
4. **Read the comment box contract**: From the comment box, read `data-test-action` (e.g. `button`, `highlight`, `formfill`, `hover`, `noop`), `data-test-reftarget` (selector for the current target; see [Comment Boxes](#comment-boxes) — absent for noop), and `data-test-target-value` (for formfill).
5. **Perform the substep**: For noop, click the Continue button; for button/highlight, resolve the target from `data-test-reftarget` and click; for hover, resolve and hover; for formfill, resolve and fill with `data-test-target-value`.
6. **Wait for advance**: Poll the step element until `data-test-substep-index` increases or `data-test-step-state` becomes `"completed"`. If the step becomes `"error"` or `"cancelled"`, fail.

Completion is standardized on `data-test-step-state="completed"` for all step types (single, multistep, guided).

The calculated step timeout remains the inner operation budget. A separate wall-clock backstop uses twice this budget plus 20 seconds.

If the backstop expires, the runner closes the page and reports an infrastructure outcome. Normal step failures retain their evidence and skippable behavior.

During active step execution, an unexpected page, context, or browser termination produces an infrastructure outcome. The runner retains results from steps that completed before the termination.

```typescript
// Wait for guided execution to start
await page.waitForSelector('[data-test-step-state="executing"]');

// Read substep progress from step element
const stepElement = page.locator('[data-testid="interactive-step-my-step"]');
const totalStr = await stepElement.getAttribute('data-test-substep-total');
const total = parseInt(totalStr ?? '1', 10);

// Each substep: read comment box, perform action, wait for advance
const commentBox = page.locator('.interactive-comment-box:not([data-guided-state="completed"])').first();
const action = await commentBox.getAttribute('data-test-action');
const reftarget = await commentBox.getAttribute('data-test-reftarget');
const targetValue = await commentBox.getAttribute('data-test-target-value');
// ... resolve target from reftarget, then click/fill/hover per action ...

// Wait for completion
await page.waitForSelector('[data-test-step-state="completed"]');
```

### Handling Requirement Failures

```typescript
// Check if requirements are unmet
const requirementsState = await page.getAttribute('[data-step-id="my-step"]', 'data-test-requirements-state');

if (requirementsState === 'unmet') {
  const fixType = await page.getAttribute('[data-step-id="my-step"]', 'data-test-fix-type');

  if (fixType !== 'none') {
    // Click fix button
    await page.click('[data-testid*="requirement-fix"]');

    // Wait for requirements to be met
    await page.waitForSelector('[data-test-requirements-state="met"]');
  }
}
```

---

### Skip controls and runner synchronization

The plugin renders two Skip controls that both call the same underlying `markSkipped()` action:

- **`interactive-skip-${stepId}`** (`testIds.interactive.skipButton`): the step's always-available Skip button. It renders whenever the step is skippable, is not a noop action, and is not already completed, regardless of requirements state. Step discovery uses this control to determine `step.skippable`.
- **`interactive-requirement-skip-${stepId}`** (`testIds.interactive.requirementSkipButton`): a narrower Skip button rendered only inside the requirements-explanation banner when requirements have failed. `detectRequirements()` reports this control's presence as `hasSkipButton`.

A test or runner that needs to skip a step should prefer the step-level control and fall back to the requirement-scoped one only when the step-level control is not rendered, so it supports whichever shape the plugin actually renders instead of assuming one fixed control.

Clicking either control does not skip the step immediately from the runner's point of view. The runner must wait for `data-test-step-state` to reach a terminal value, `completed`, or for the step element to detach, before treating the step as skipped. A transient value such as `checking` is not a terminal state; a runner that stops polling on the first non-`requirements-unmet` value can record a false skip while the plugin is still mid-transition.

```typescript
// Prefer the step-level Skip control; fall back to the requirement-scoped one.
const stepSkip = page.getByTestId(testIds.interactive.skipButton(stepId));
const requirementSkip = page.getByTestId(testIds.interactive.requirementSkipButton(stepId));
const skipButton = (await stepSkip.count()) > 0 ? stepSkip : requirementSkip;
await skipButton.click();

// Wait for a terminal state before treating the step as skipped.
await page.waitForSelector('[data-step-id="my-step"][data-test-step-state="completed"]');
```

---

### gcx credential setup

A `terminal-connect` block with `credentials: [{ "tool": "gcx" }]` does not finish at `connected`: the step stays incomplete
until a credential is installed, so a runner that waits only for the connection hangs. The same form
appears in the terminal toolbar's **gcx** modal, keyed by fixed ids rather than a step id.

| Control                       | Step id (`testIds.interactive.*`)          | Toolbar id (`testIds.codaTerminal.*`) | Rendered when                                                         |
| ----------------------------- | ------------------------------------------ | ------------------------------------- | --------------------------------------------------------------------- |
| Open the toolbar modal        | —                                          | `coda-terminal-gcx`                   | The terminal is connected                                             |
| Mint a token                  | `interactive-gcx-mint-${stepId}`           | `coda-terminal-gcx-mint`              | No mint has been refused for this session yet                         |
| Paste a token                 | `interactive-gcx-token-${stepId}`          | `coda-terminal-gcx-token`             | Always, while the form is shown — the paste path is primary           |
| Pasted-token lifetime warning | `interactive-gcx-token-lifetime-${stepId}` | `coda-terminal-gcx-token-lifetime`    | Always, while the form is shown                                       |
| Install the pasted token      | `interactive-gcx-install-${stepId}`        | `coda-terminal-gcx-install`           | Always, while the form is shown; disabled until the field has a value |
| Continue without gcx          | `interactive-gcx-skip-${stepId}`           | — (dismiss the modal instead)         | Always, while the form is shown                                       |
| Credential installed          | `interactive-gcx-ready-${stepId}`          | `coda-terminal-gcx-ready`             | A credential exists for this session                                  |
| Set up again                  | —                                          | `coda-terminal-gcx-redo`              | A credential exists for this session                                  |
| Refusal message               | `interactive-gcx-error-${stepId}`          | `coda-terminal-gcx-error`             | The last attempt was refused                                          |

Lifecycle notes a runner has to honour:

- **The whole form disappears while provisioning.** `state === 'provisioning'` renders a spinner and
  nothing else, so mint, paste and install all detach mid-flight. Poll for the ready line or the error,
  not for the control you just clicked.
- **The step's controls are gated on the `gcx` flag, not on the store.** A `terminal-connect` step
  without `gcx` never renders any of the step-scoped ids above, even while another surface is installing
  a credential into the same session. It completes on its **Continue** button
  (`interactive-terminal-skip-${stepId}`) as it always did.
- **A sequentially blocked step renders none of the form either.** Inside a section the whole action
  area — connect button, **Continue**, and every step-scoped id above — sits behind the step's own
  eligibility gate, so a `terminal-connect` step whose predecessor is incomplete shows only
  "Complete previous step" at `data-test-step-state="requirements-unmet"`. The block takes no
  `skippable`, so there is no skip control to fall back on: drive the earlier steps first.
- **A credential belongs to one session.** After a reconnect the ready line detaches and the form
  returns, because the new VM holds no credential.
- **A held-back mint brings its own button back.** A mint whose preflight could not reach an answer is
  retryable rather than refused, so the error appears _and_ the mint control re-attaches. Only a refusal
  detaches it for the rest of the session.
- **Skipping still completes the step.** "Continue without gcx" marks it complete, so
  `data-test-step-state` reaches `completed` on that path too.

The values and the visibility states above are pinned by
`src/integrations/coda/GcxSetupPanel.contract.test.tsx`.

---

## Versioning and Stability

### Current Version

The E2E testing contract is at **version 1** (implicit). There is no explicit version attribute yet.

### Breaking Changes

Changes that break the contract (require E2E test updates):

- Renaming attributes (e.g., `data-test-step-state` → `data-test-state`)
- Removing attributes
- Changing valid values (e.g., `idle` → `ready`)
- Changing when attributes appear/disappear

### Non-Breaking Changes

Changes that don't break the contract:

- Adding new attributes
- Adding new valid values (if E2E tests use allowlists, not blocklists)
- Adding attributes to more elements
- Internal implementation changes that maintain the same attribute contract

### Future: Explicit Versioning

Consider adding `data-test-version="v1"` to step elements. This allows:

- E2E tests to detect contract version
- Gradual migration when the contract changes
- Clear signaling of breaking vs. non-breaking changes

---

## Related Documentation

- [E2E Testing Guide](./E2E_TESTING.md) - E2E test runner and CLI
- [Interactive Engine](./engines/interactive-engine.md) - Interactive system architecture
- [JSON Guide Format](./interactive-examples/json-guide-format.md) - Block types, properties, and action types reference
- [Requirements Manager](./engines/requirements-manager.md) - Requirements checking system

---

## Maintenance Guidelines

### Adding New Attributes

1. Define constants in `step-states.ts` with valid values (if applicable)
2. Add TypeScript type for the values
3. Apply attribute in React component or use `applyE2ECommentBoxAttributes()` (for comment box attributes, add to `E2ECommentBoxAttributeOptions` in `e2e-attributes.ts`)
4. Add contract test in `data-attributes.contract.test.tsx` or `comment-box.contract.test.ts`
5. Document in this file (Comment Boxes or Step Components as appropriate)
6. Update E2E test selectors if needed

### Changing Existing Attributes

1. **Don't** change attribute names or values unless absolutely necessary
2. If you must change:
   - Coordinate with E2E test maintainers
   - Update contract tests first (TDD approach)
   - Update this documentation
   - Consider deprecation period for values
3. Run full E2E test suite to verify no breakage

### Deprecating Attributes

1. Add new attribute alongside old one
2. Update E2E tests to use new attribute
3. Wait 2-3 releases
4. Remove old attribute and update contract tests

---

## Troubleshooting

### "Attribute not found" in E2E tests

**Symptom**: `await page.waitForSelector('[data-test-step-state="idle"]')` times out

**Causes**:

- Step hasn't mounted yet (wait for `[data-step-id="..."]` first)
- Step is in a different state (check actual state with `getAttribute()`)
- Typo in attribute name or value
- Step was removed from DOM (check with `locator().count()`)

**Debug**:

```typescript
// Check what state the step is actually in
const actualState = await page.getAttribute('[data-step-id="my-step"]', 'data-test-step-state');
console.log(`Expected: idle, Actual: ${actualState}`);
```

### Contract test failures

**Symptom**: `data-attributes.contract.test.tsx` fails after component changes

**Cause**: Attribute contract changed (intentionally or accidentally)

**Fix**:

1. If intentional: Update contract test and coordinate with E2E tests
2. If accidental: Restore original attribute behavior

### Attributes out of sync with UI

**Symptom**: `data-test-step-state="completed"` but UI still shows "Do it" button

**Cause**: Bug in state derivation logic

**Debug**:

1. Check component's state variables in React DevTools
2. Trace attribute derivation in `src/components/interactive-tutorial/interactive-step.tsx`
3. Verify contract test covers this scenario

**Prevention**: Contract tests should catch these issues, but only if they verify both attribute AND UI state.

---

## FAQ

### Why separate attributes for testing vs. internal state?

**Separation of concerns**. Internal attributes (`data-targetaction`) describe what the component should _do_. Test attributes (`data-test-step-state`) describe what the component _is doing right now_. Mixing these creates tight coupling between tests and implementation.

### Why not use CSS classes for E2E tests?

CSS classes are implementation details that change during refactoring. Attributes form a **public contract** that's explicitly maintained and tested.

### Why not use ARIA attributes?

ARIA attributes are for accessibility, not testing. Overloading them for testing creates semantic confusion and can confuse screen readers.

### Can I use these attributes for non-E2E tests?

Yes! They're useful for:

- Integration tests checking state transitions
- Visual regression tests that need to wait for specific states
- Manual QA workflows that inspect the DOM
- Browser extensions that enhance Pathfinder

### What if I need an attribute that doesn't exist?

1. Check if existing attributes can solve your need
2. If not, propose a new attribute following the "Adding New Attributes" guidelines
3. Consider if it belongs in the testing contract or is a one-off need
