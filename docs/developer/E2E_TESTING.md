# E2E guide test runner

The Pathfinder CLI includes an end-to-end test runner for interactive JSON guides. It verifies that guide steps function correctly in a live Grafana instance by automating interactions through a real browser.

For prescriptive agent constraints on testing (unit, integration, and E2E), see `.cursor/rules/testingStrategy.mdc`.

This is the canonical implementation-backed reference for E2E CLI behavior. Verify behavior against this document and the source files below before changing code.

## Key concepts

- **DOM-based step discovery**: Tests interact with the rendered UI, not raw JSON. The plugin handles conditional logic; the runner iterates whatever steps are visible.
- **Sequential execution**: Steps run in order, matching the real user flow.
- **Requirements handling**: The runner detects unmet requirements, clicks Fix buttons, and handles skip/mandatory logic.

## Source map for agents

- `src/cli/commands/e2e.ts` — options, input resolution, dependency planning, pre-flight orchestration, environment routing, and Playwright invocation selection.
- `src/cli/e2e/e2e-local-package.ts` — local package validation, checkout catalogs, source checks, milestone expansion, target gating, and guide hydration.
- `src/cli/e2e/local-cloud-preflight.ts` — health, version, and plugin checks against the provisioned target for local cloud packages.
- `src/cli/e2e/e2e-runner-contract.ts` — environment variables and the validated shared-chain file contract.
- `src/cli/e2e/e2e-package.ts` — remote package and repository resolution, content fetch, schema validation, side-effect classification, and pre-run skip reasons.
- `src/cli/e2e/guide-chains.ts` — pure package graph planning across hard dependencies, capabilities, and recursive milestones, followed by leaf-guide hydration.
- `src/cli/e2e/e2e-targets.ts` — manifest `testEnvironment` to concrete target URL or skip reason.
- `src/cli/e2e/cloud-provisioning.ts` and `src/cli/e2e/cloud-stack-pool-manager.ts` — shared-stack service-account isolation and pool-manager isolated stack leasing.
- `tests/e2e-runner/guide-runner.spec.ts` — isolated, single-guide wrapper for the reusable guide lifecycle.
- `tests/e2e-runner/shared-guide-runner.spec.ts` — one-test shared browser session for explicit path and journey selections.
- `tests/e2e-runner/fixtures.ts` — the runner-only Playwright fixture. It extends the shared `tests/fixtures.ts` and adds an init script on the browser context. This file is not the adjacent `tests/e2e-runner/fixtures/` directory, which holds test packages (for example `always-passes` and `always-fails`).
- `tests/e2e-runner/utils/disable-rudderstack.ts` — the init script the runner fixture installs. It blanks the RudderStack write key and data plane URL in `grafanaBootData` before Grafana starts its analytics backend, so runner sessions do not send analytics events.
- `tests/e2e-runner/utils/guide-runner/discovery.ts` — current and legacy DOM discovery, driver-based inspection, and supported/unsupported coverage collection.
- `tests/e2e-runner/utils/guide-runner/drivers/types.ts` — the `StepDriver` contract for inspection, timeout calculation, completion checks, skipping, and execution.
- `tests/e2e-runner/utils/guide-runner/drivers/registry.ts` — the exhaustive registry of tracked step kinds, their supported status, and their concrete drivers.
- `tests/e2e-runner/utils/guide-runner/drivers/shared.ts` and `drivers/guided.ts` — shared control behavior and guided-step-specific execution.
- `tests/e2e-runner/utils/guide-runner/execution.ts` — sequential execution through the selected driver and construction of step results.
- `tests/e2e-runner/utils/guide-runner/run-guide.ts` — guide lifecycle, unsupported-only skips, coverage finalization, and conversion to reporter input.
- `tests/e2e-runner/utils/console-reporter.ts`, `src/cli/e2e/e2e-reporter.ts`, `src/cli/e2e/e2e-results.ts`, and `src/cli/e2e/schemas/e2e-report.schema.ts` — console output, external report construction, CLI outcome mapping, and the report contract.
- `tests/e2e-runner/utils/guide-runner/milestone-replacement.ts` — runner-only progress reset and legacy E2E tab replacement.
- `docs/developer/E2E_TESTING_CONTRACT.md` — stable `data-test-*` selector contract used by the runner.

CLI guide runner specs in `tests/e2e-runner/` must import `test` from `./fixtures` (the runner fixture file), not from `../fixtures` or `@playwright/test`. Importing from either of those skips the RudderStack suppression. Other Playwright tests keep using their existing fixture.

## Quick start

```bash
# Build the CLI first (if not already built)
npm run build:cli

# Test a specific guide file
npx pathfinder-cli e2e ./path/to/guide.json

# Test all bundled guides
npx pathfinder-cli e2e --bundled

# Test a specific bundled guide by name
npx pathfinder-cli e2e bundled:welcome-to-grafana

# Run against an isolated, clean-slate docker-compose stack (see below)
npx pathfinder-cli e2e --bundled --clean
```

## CLI reference

```bash
npx pathfinder-cli e2e [options] [files...]
```

### Options

| Option                                        | Description                                                                                                                                              | Default                           |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `--grafana-url <url>`                         | Grafana instance URL. Auto-switches to `http://localhost:3010` when `--clean` is set and this flag is not passed.                                        | `http://localhost:3000`           |
| `--output <path>`                             | Explicit path for JSON report output. Non-passing runs also write a default report under `--artifacts`.                                                  | None                              |
| `--artifacts <dir>`                           | Directory for failure artifacts (screenshots, DOM snapshots)                                                                                             | `/tmp/pathfinder-e2e-{uuid}`      |
| `--verbose`                                   | Enable detailed logging                                                                                                                                  | `false`                           |
| `--bundled`                                   | Test all bundled guides                                                                                                                                  | `false`                           |
| `--trace`                                     | Generate Playwright trace files for debugging                                                                                                            | `false`                           |
| `--headed`                                    | Run browser visibly (not headless)                                                                                                                       | `false`                           |
| `--always-screenshot`                         | Capture screenshots on success and failure                                                                                                               | `false`                           |
| `--clean`                                     | Run against an isolated docker-compose stack (project `pathfinder-e2e`, Grafana on `:3010`). Resets between dependency chains and tears down at the end. | `false`                           |
| `--clean-ready-timeout-ms <ms>`               | How long to wait for the isolated Grafana to become healthy after a `--clean` reset                                                                      | `120000`                          |
| `--package <dirOrId>`                         | Test a local or remote guide, path, or journey package. Local paths/journeys also require `--repository` so milestone IDs resolve.                       | None                              |
| `--locale <tag>`                              | Test the guide of a local `--package` directory in this language (see [Testing a translated guide](#testing-a-translated-guide))                         | None                              |
| `--repository <path>`                         | Repository index file, or checkout directory for an explicit local cloud package. Directory input builds an in-memory index.                             | Bundled index                     |
| `--tier <tier>`                               | Current environment tier (`local` or `cloud`); `cloud` guides are skipped on a `local` environment                                                       | `local`                           |
| `--remote`                                    | Resolve and test every package from the CDN repository index                                                                                             | `false`                           |
| `--repo-url <url>`                            | CDN base URL for `--remote`                                                                                                                              | Public package repository         |
| `--resolver-url <url>`                        | Recommender base URL for `--package <id>` resolution                                                                                                     | `https://recommender.grafana.com` |
| `--cloud-instance-admin-token <host=env>`     | Admin service-account token env var for a cloud target. Repeat for multiple cloud instances.                                                             | None                              |
| `--allow-cloud-instance-mutations <hostname>` | Permit non-readonly guides on this exact authenticated host. Repeat for multiple hosts.                                                                  | None                              |
| `--cloud-url <url>`                           | Default Grafana Cloud instance URL for cloud-tier guides without a manifest `instance`.                                                                  | `https://learn.grafana.net/`      |
| `--cloud-stack-pool-manager-url <url>`        | Pool manager base URL for isolated Grafana Cloud stack leasing.                                                                                          | None                              |
| `--cloud-stack-pool-manager-token <env>`      | Pool manager bearer token env var for isolated Grafana Cloud stack leasing.                                                                              | None                              |
| `--cloud-stack-pool-id <id>`                  | Pool manager pool id for isolated Grafana Cloud stack leasing. Pass the pool id configured on the pool manager you are targeting.                        | `nightly`                         |
| `--cloud-stack-max-wait-seconds <seconds>`    | Maximum wait budget for pool-manager lease requests. The manager returns a lease within this budget or fails the chain.                                  | None                              |

### Input formats

The CLI accepts these input formats:

1. **File paths**: `npx pathfinder-cli e2e ./my-guide.json ./another.json`
2. **Bundled flag**: `npx pathfinder-cli e2e --bundled` (tests all guides in `src/bundled-interactives/`)
3. **Bundled by name**: `npx pathfinder-cli e2e bundled:welcome-to-grafana`
4. **Local package directory**: `node dist/cli/cli/index.js e2e --package ./my-package/` (reads `content.json` + `manifest.json`; use `--repository <index-file>` for a local-target path or journey, or `--repository <checkout-directory>` for an explicit cloud-tier package)
5. **Remote package ID**: `npx pathfinder-cli e2e --package alerting-101` (guides, paths, and journeys resolve via the recommender; see [Remote package-aware testing](#remote-package-aware-testing))
6. **Remote repository**: `npx pathfinder-cli e2e --remote` (every package in the CDN index)

### Testing a translated guide

`--locale` compiles one guide from its `i18n/` translation files and runs the compiled text:

```bash
node dist/cli/cli/index.js e2e --package ./my-package/ --locale ja
```

It works on both tiers, and only when `--package` names a local directory that holds one guide. Loose guide files, `--bundled`, `--remote`, a bare package ID, and a path or journey directory are rejected. To test a journey, run its guides one at a time.

The tag is put in canonical form (`pt-br` becomes `pt-BR`) and then matched exactly, so a package with only `i18n/ja.json` does not offer `ja-JP`. The text is the same as the `content.<locale>.json` that `build-repository` writes. The run stops before the browser opens when the locale is not available, or when the build would report an error for that package. Guides that the run adds because of `depends` stay in their own language.

In the report, `guide.path` (and `guide.sourceUrl` on the cloud tier) still points at `content.json`, while `guide.contentDigest` is the digest of the compiled text that ran.

`--locale` changes the guide's text, not Grafana's UI language. Known limit: the runner finds the Help button by its English label (`button[aria-label="Help"]`), so with a UI in another language, such as Japanese, the guide does not load. Keep the test identity's UI in English. Runs that set the UI language are tracked in [#2736](https://github.com/grafana/grafana-pathfinder-app/issues/2736).

## Exit codes

| Code | Meaning                                   |
| ---- | ----------------------------------------- |
| 0    | No guide produced a failure outcome       |
| 1    | One or more steps failed                  |
| 2    | Configuration or setup error              |
| 3    | Grafana unreachable                       |
| 4    | Authentication failure or session expired |

## How it works

### Browser viewport

The main Playwright suite and dedicated guide runner use a fixed 1920×1080 Chromium viewport from `playwright.config.ts` and `tests/e2e-runner/playwright.config.ts`. The stable wide viewport prevents responsive layouts from moving common action targets into overflow menus and keeps selector behavior and screenshots consistent across local, CI, and container runs.

### Architecture overview

```
┌─────────────────────────────────────────────────────────────────┐
│                         CLI Entry Point                          │
│  - Validates JSON against guide schema                           │
│  - Spawns Playwright with environment variables                  │
│  - Collects exit codes and reports                               │
└──────────────────────────────┬──────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│                      Playwright Test Runner                      │
│  - Authenticates to Grafana                                      │
│  - Injects guide JSON via localStorage                           │
│  - Discovers steps from rendered DOM                             │
│  - Executes steps sequentially                                   │
│  - Reports results back to CLI                                   │
└─────────────────────────────────────────────────────────────────┘
```

### Test execution flow

1. **Pre-flight checks**
   - CLI checks Grafana health via `/api/health` (public endpoint)
   - Playwright validates authentication and plugin installation
   - The version floor is `testEnvironment.minVersion` when the manifest declares one, and the top-level
     `minGrafanaVersion` otherwise. An explicit test floor always wins — a guide whose rig needs something newer than
     its readers do declares both. A guide that declares only the runtime floor is still gated on it here: an E2E run
     below the version its readers are warned about proves nothing. See
     [package authoring](./package-authoring.md#mingrafanaversion).
   - A `testEnvironment.tier` mismatch short-circuits before any version or plugin work — no network calls are made.

2. **Guide injection**
   - Guide JSON written to localStorage
   - Plugin loads guide via `bundled:e2e-test` pattern

3. **Step discovery**
   - The runner scans for `[data-test-step-kind][data-test-step-id]` roots.
   - If current roots are absent, the runner uses the documented legacy selector.
   - The driver registry collects metadata and identifies supported steps.
   - Unsupported roots remain in coverage, but the runner does not operate their controls.
   - A guide with only unsupported roots returns a skipped report before execution.
   - The skipped report includes each unsupported kind and step ID. It does not include `errorCode`.

4. **Sequential execution**
   - For each step:
     - Check if pre-completed (objectives already met)
     - Handle requirements (Fix buttons with retry)
     - Operate the driver's action control: Do it, Show me, codeblock Insert, terminal Connect, or terminal Exec
     - Wait for the driver's completion signal
   - Session validated before each shared milestone and every 5 steps

5. **Reporting**
   - Console output with real-time progress
   - JSON report when `--output` is specified; non-passing runs also write a default report under `--artifacts`
   - Failure artifacts in `--artifacts` directory

### Adding support for a step kind

`STEP_DRIVERS` is the runner's extension point. Discovery and execution select behavior from this registry instead of branching on step kinds themselves.

To support a registered kind that is currently reported as unsupported:

1. Implement the `StepDriver` contract from `drivers/types.ts`. Its methods own root lookup, DOM inspection, requirements handling, timeout calculation, completion checks, skip synchronization, and execution. Set `detachmentCompletes` explicitly. Codeblocks require an attached completed root, while existing drivers retain their legacy detachment behavior.
2. Put behavior shared with existing drivers in `drivers/shared.ts`. Keep specialized behavior in a focused driver module, as `drivers/guided.ts` does.
3. Replace the kind's `unsupportedDriver(...)` entry in `drivers/registry.ts` with a supported driver. Do not add kind-specific branches to `discovery.ts` or `execution.ts`.
4. Update `drivers/registry.test.ts` and add focused discovery and execution tests. If the change affects unsupported-only handling or externally reported fields, also update `run-guide.test.ts`, reporter/result tests, and the report schema as required.

When introducing a product step kind rather than enabling an existing one, first add it to `STEP_TYPE_KIND_KEYS`, emit the tracked root attributes, and update the contract tests and [E2E testing contract](./E2E_TESTING_CONTRACT.md). The registry test requires every tracked kind to have exactly one registry entry, supported or unsupported.

### Codeblock steps

The runner supports the tracked `codeblock` kind through `drivers/codeblock.ts`. It clicks the product's Insert control and waits for explicit completion. Show me and Copy are not insertion fallbacks.

The driver includes codeblocks in document order, so a successful insertion can unlock the next sequential step. Pre-completed blocks do not insert again. Requirements, insertion errors, disabled controls, and missing completion produce bounded results. A blocked optional block can use the product's Skip control.

Codeblock errors and skippability use the [codeblock testing contract](./E2E_TESTING_CONTRACT.md#codeblock-runner-contract). Older installed plugins can lack the newer error and skippability attributes. Successful insertion still works on tracked roots, but errors can fall back to timeouts and optionality can depend on visible Skip controls.

Run the browser regressions without Grafana authentication:

```bash
npm run e2e -- --config tests/e2e-runner/playwright.config.ts codeblock-driver.spec.ts --project chromium --no-deps
```

These tests use a DOM fixture, not a real Monaco editor. They cover discovery, insertion ordering, the next-step gate, insertion errors, disabled Insert controls, and root detachment. Component contract tests cover the product's Insert and Skip controls and their state transitions.

### Terminal steps

The runner supports `terminal-connect` and `terminal` through `drivers/terminal.ts`. Both require the [terminal DOM contract](./E2E_TESTING_CONTRACT.md#terminal-runner-contract) from the installed Pathfinder build.

A connection step clicks its own Connect control and waits for a connected, completed root. An existing default connection uses Continue. An explicit VM request with an existing connection fails before Continue, because the product does not prove that the current VM matches. This also applies when an earlier step in the same run opened the connection. Disconnecting before the run does not enable later steps to switch VMs.

A command step connects through its own control if necessary, then clicks Exec once. It never substitutes Copy. Completion means the product sent the command, not that the shell finished or returned exit code zero. The driver does not parse terminal output, append shell markers, or resend commands after errors.

Connection steps allow 240 seconds for provisioning. Command steps allow 270 seconds, including connection. Root detachment, connection errors, dispatch errors, and missing completion do not count as success.

Missing Coda or insufficient permissions produce unmet prerequisites. Mandatory steps fail and stop the guide under the existing result contract. Optional command steps can skip only through an available product Skip control, with explicit completion afterward.

Connection steps with legacy `credentials: [{ "tool": "gcx" }]` metadata run like any other connection step: the product ignores the field, and the step completes on connect. Challenge blocks remain unsupported.

Run the browser fixtures without Coda or Grafana authentication:

```bash
npm run e2e -- --config tests/e2e-runner/playwright.config.ts terminal-driver.spec.ts --project chromium --no-deps
```

These fixtures do not provision VMs or send real commands. A live smoke test needs an enabled, registered Coda plugin and a disposable sandbox. Verify the authored command output separately from the runner verdict.

### Shared path and journey sessions

An explicit path or journey selection uses one Playwright test. The test owns one browser context and one primary page.

The first runnable milestone navigates to its starting location. If it has no authored location, it starts at `/`.

A later milestone keeps the current page when it has no authored location. This preserves forms, wizards, cookies, and in-memory application state.

If a later milestone has an authored location, the runner compares the complete path, query, and fragment. It navigates only when these values differ.

Before a later milestone, the runner publishes the prior result. It opens the current panel and activates the recorded E2E tab.

The runner dismisses badge celebrations and checks for `window.__pathfinderE2E`.

If version 1 is available, the runner calls `resetActiveGuide()`. This parameterless operation resets only `bundled:e2e-test`.

The operation clears step, collapse, acknowledgment, done, percentage, and in-memory completion state. It emits `interactive-progress-cleared`.

The operation does not reload the guide or Grafana. The runner requires empty E2E progress storage before it closes the tab.

An unsupported control version or a rejected reset is fatal. An absent control starts the legacy fallback.

The fallback inspects stored E2E step completion. It does not use the authored block count.

If no completed step IDs exist, the fallback removes namespaced residue and the E2E percentage entry. Then it closes the tab.

This direct cleanup does not evict a mounted completion cache. It is not a general reset for mounted guide progress.

If no prior tab opened, the runner applies direct cleanup regardless of stored completion. It removes a malformed shared percentage record.

If completed step IDs exist, the fallback uses the accessible `Reset guide` control. This path supports older installed plugins.

The fallback waits for `interactive-progress-cleared`. This acknowledgment proves that storage and the completion cache were cleared.

The runner closes the prior tab and waits for all captured step roots to detach. This teardown occurs before navigation.

The product reload can recreate matching storage without completed step IDs. The runner accepts this safe state after tab closure.

The runner requires completed step IDs to remain absent during a bounded check. Then it removes the recreated residue.

The reset acknowledgment proves cache eviction. Direct residue cleanup does not make this claim.

After teardown, the runner navigates only when the authored location differs. Then it prepares the panel and opens the next guide.

Panel bootstrap uses 20 seconds by default. Post-navigation guide loading uses 30 seconds for each attempt.

The legacy fallback remains during plugin rollout. It supports Pathfinder versions that only provide the existing `bundled:e2e-test` URL.

An ordinary guide failure or an unsupported-only skip adds that guide to the blocked set.

Later milestones still run unless a resolved `depends` edge names a blocked guide.

If a dependency is blocked, the runner emits the existing `SKIPPED_PREREQ` result. Milestone order does not create a dependency.

Authentication expiry or browser-session loss stops the chain. The runner writes zero-step authentication or infrastructure results for all unrun milestones.

A fatal transition error also stops the chain while the browser remains open. Fatal errors include these conditions:

- Stored completion has no usable legacy reset control.
- Stored completion remains after acknowledged reset and tab closure.
- The prior tab does not close.
- Prior step roots do not detach.
- A badge celebration remains as an obstruction.
- An active E2E tab does not publish a usable tab ID.

A load error remains recoverable before tab activation or after the runner records the new tab ID.

Prior teardown has already removed ambiguous state. Later soft-ordered milestones can continue.

Only a 401, a 403, or a login redirect means authentication expired. Network errors, server errors, and browser loss are infrastructure outcomes.

Each planned milestone produces one `E2ETestReport`. The reports remain in `MultiGuideReport.reports[]` execution order.

Fatal transition reports use `TRANSITION_FAILED` and an optional bounded `transitionKind`. See [report validation](#report-validation) for the versioned contract.

The runner copies the transition code and kind to each unrun milestone. `REPORT_MISSING` remains for missing reports and lost browser sessions.

Standalone guides, multiple input files, bundled sweeps, and remote repository sweeps keep separate browser contexts. These modes do not share browser state.

`doIt: false` remains show-only. Shared sessions preserve state from actions that the runner executes. They do not simulate omitted user actions.

## Requirements and skip behavior

The runner follows this decision tree when requirements are not met:

```
Requirements met? → Execute step
    │
    └─ Not met
         │
         ├─ Skippable step → SKIPPED (continue to next step)
         │
         └─ Mandatory step
              │
              ├─ Fix button available → Attempt fix (max 3 attempts)
              │    │
              │    ├─ Fix succeeded → Execute step
              │    │
              │    └─ Fix failed → FAILED (remaining steps marked not_reached)
              │
              └─ No fix button → FAILED (remaining steps marked not_reached)
```

**Skippable steps** (those with a Skip button) allow the test to continue when requirements cannot be met. **Mandatory steps** cause the test to abort on failure, marking remaining steps as `not_reached`.

An unmet read without a Fix button gets a short settle window before the runner treats it as terminal. A visible Fix button is already an actionable settled state. See `Requirements settle window` in the timing table below.

The plugin's requirement check can be mid-transition right after the initial check, or right after a Fix button click. The runner polls briefly for the state to settle, instead of failing on one transient read.
Skipping a step is a two-part handshake, not just a runner-side decision. The runner clicks the plugin's Skip control (the step's always-available Skip button, or the narrower Skip button inside the requirements-explanation banner, whichever the plugin rendered) and waits for the step to reach a terminal state: `completed`, or a successful detach. Only then does the runner record the step as `SKIPPED`. If the plugin never reaches that terminal state, for example no Skip control is found, the click fails, or it stays `requirements-unmet`, the runner records `FAILED` instead of a false `SKIPPED`. A false skip would leave the plugin gated on "Complete previous step" for every step that follows.

A no-op or objective-based step can complete, or its element can detach, between discovery and this point in execution, before the runner even scrolls to it. The runner rechecks for this right before scrolling and records `PASSED`, the same outcome it records when it observes a step completing via objectives right before clicking "Do it". This keeps one DOM state, attached and `completed`, mapped to one outcome, no matter which check in the runner happens to observe it first.

Overall success requires zero mandatory failures and either at least one verified pass or zero failed steps. A run where every step is skipped cleanly succeeds; a run with no verified pass and any failed skippable step fails.

Local-source cloud runs add a stricter report check for interactive guides: without a verified passed step, an interactive guide receives `skipped`, not `passed`. A prose-only guide in an otherwise interactive graph can receive `passed` with zero browser steps. This includes a selected prose-only root with an interactive prerequisite. The report does not claim a verified browser step for that prose-only guide. See [local-source cloud runs](#local-source-cloud-runs).

## Artifacts and reporting

### Console output

The runner displays real-time progress with status icons:

- `✓` passed
- `✗` failed
- `⊘` skipped
- `○` not_reached

### JSON report

Use `--output report.json` to generate a structured report:

```json
{
  "schemaVersion": "1.3.0",
  "outcome": "passed",
  "runner": {
    "name": "pathfinder-e2e-runner",
    "version": "commit-<sha>",
    "nodeVersion": "v24.x",
    "playwrightVersion": "1.61.1"
  },
  "startedAt": "2026-01-01T00:00:00.000Z",
  "endedAt": "2026-01-01T00:00:01.000Z",
  "target": { "url": "http://localhost:3000", "tier": "local", "uiLocale": "en-US" },
  "guide": { "id": "...", "title": "...", "path": "...", "targetUrl": "...", "contentLocale": "ja" },
  "config": { "timestamp": "..." },
  "summary": {
    "total": 10,
    "passed": 8,
    "failed": 1,
    "skipped": 1,
    "notReached": 0,
    "duration": 1000,
    "mandatoryFailed": 1,
    "skippableFailed": 0
  },
  "steps": [
    {
      "stepId": "section-1-step-1",
      "stepKind": "plain",
      "index": 0,
      "status": "passed",
      "duration": 1000,
      "currentUrl": "http://localhost:3000/",
      "consoleErrors": []
    }
  ],
  "coverage": {
    "contractSource": "current",
    "rendered": 2,
    "supported": 1,
    "executed": 1,
    "unsupported": 1,
    "unsupportedSteps": [{ "stepKind": "quiz", "stepId": "section-1-quiz-1" }]
  }
}
```

The report contract's single source of truth is the Zod schema in `src/cli/e2e/schemas/e2e-report.schema.ts`; TypeScript types derive from it via `z.infer<>`, and the runner self-validates every report before writing.

Key contract fields:

- `outcome`: one of `passed`, `failed`, `aborted`, `skipped`, `infrastructure_error`, or `configuration_error`. Multi-guide reports surface `aborted` when any guide's session expired.
- `errorCode`: structured code for failures. An unsupported-only skipped report omits this field. `TRANSITION_FAILED` identifies a fatal shared-browser transition. `REPORT_MISSING` identifies a missing report or lost browser session. Other values include `TIER_MISMATCH`, `SKIPPED_PREREQ`, `AUTH_EXPIRED`, `NO_CAPACITY`, and `PLAYWRIGHT_SPAWN_FAILED`.
- `transitionKind`: optional fatal-transition detail. Values cover badge obstruction, guide-load ambiguity, reset ambiguity, tab-close errors, and step-detach errors.
- `guide.contentDigest`: SHA-256 digest of the exact guide content executed
- `guide.contentLocale`: the `--locale` the guide was compiled for; absent without `--locale` and on auto-included prerequisites. When the selected guide is skipped before the run, its `preRunSkipped` entry has `contentLocale`
- `target.uiLocale`: Grafana's UI language as the browser saw it (`window.grafanaBootData.user.language`), or `unknown` when Grafana gives no language tag; absent when the run did not open Grafana or could not read the page. In a shared path or journey run, the milestones that started have it, and the first one when the run stopped before any started
- `guide.sourceUrl`: remote package source URL when available
- `selection`: for an explicitly selected path or journey, the multi-guide report records the root package `id` and `type` separately from its executable leaf-guide reports
- `steps[].stepKind`: optional registered driver kind for a reported step
- `coverage.contractSource`: `current` for tracked roots, or `legacy` for the compatibility selector
- `coverage.rendered`: number of tracked roots in the rendered DOM
- `coverage.supported`: number of rendered roots with supported drivers
- `coverage.executed`: number of supported roots that reached a terminal runner result
- `coverage.unsupported`: number of rendered roots without supported drivers
- `coverage.unsupportedSteps`: unsupported kind and step ID pairs

Coverage fields are optional and additive. Unsupported roots do not change outcomes when the guide also has a supported root.

A guide with only unsupported roots returns `outcome: "skipped"` before execution. Its report keeps the complete coverage inventory and an explicit reason.

The CLI shows `Skipped (unsupported steps)` and exits with code 0. The skipped guide blocks guides that declare it as a prerequisite.

Multi-guide reports keep coverage inside each individual guide report. The aggregate outcome and step summary use the existing rules.

Report schema `1.3.0` adds optional `guide.contentLocale` and `target.uiLocale` to each single-guide report, including nested multi-guide reports. The two are independent: a Japanese guide on an English UI reports `ja` and `en-US`. Consumers pinned to `1.2.0` must adopt the new schema and runner together; do not change a pinned schema in place.

### Report validation

The runner always attempts to write a report, even when self-validation fails, so a diagnostic artifact is not lost. A failed validation logs the schema error, writes the original object, and exits with code 2. Consumers must validate the report against the schema matching the producing runner before processing it.

Catchable setup, preflight, provisioning, and Playwright spawn failures still write zero-step reports that validate against the schema. Observable browser termination during step execution produces a runner report. A container OOM or SIGKILL that prevents report creation remains the worker's responsibility.

Consumers that need a language-agnostic contract can extract the JSON Schema from the CLI, so the artifact always matches the binary that produced the report:

```bash
# from a checkout
npx pathfinder-cli schema e2e-report --include-version

# from the published runner image (self-describing, in-sync by construction)
docker run --rm --entrypoint node ghcr.io/grafana/pathfinder-e2e-runner:commit-<sha> \
  /app/dist/cli/cli/index.js schema e2e-report --include-version
```

The emitted schema carries a stable `$id` (`https://grafana.com/schemas/pathfinder/e2e-test-report-<version>.json`) and `x-schema-version`. Pin consumers on the image digest plus `schemaVersion`.

The `e2e-report` and `e2e-multi-report` schemas are **open-world**: the exported JSON Schema does not include `additionalProperties: false`. Extra fields alone do not cause validation errors, but each schema requires its exact `schemaVersion`. Consumers must adopt the schema from the producing runner when the report version changes. Among the non-e2e schemas, `guide`, `block`, `content`, and `graph` remain strict. `manifest` and `repository` are deliberately open at the **top level only** — unknown top-level manifest keys are extension metadata that the packaging CLI forwards into the package's repository entry (see [extension fields](./package-authoring.md#extension-fields)). The `manifest` export therefore carries `additionalProperties: {}` on its root object, and `repository` carries it on each entry object. Their nested `author`, `targeting`, and `testEnvironment` schemas stay strict.

Runs that execute more than one guide, or execute an explicitly selected path/journey with one milestone, write a multi-guide report with aggregate summary fields plus the individual per-guide reports.

The dedicated `Dockerfile.e2e-runner` image contains the matching Playwright runner and Chromium, runs as a non-root user, and is published as a signed immutable `ghcr.io/grafana/pathfinder-e2e-runner:commit-<sha>` tag. Cloud Run Jobs should pin the resulting image digest rather than a mutable tag. The deterministic `always-passes` and `always-fails` package fixtures under `tests/e2e-runner/fixtures/` exercise the contract and artifact paths.

### Failure artifacts

When a step fails, the runner captures:

- **Screenshot**: `{stepId}-failure.png` of the viewport
- **DOM snapshot**: `{stepId}-dom.html` for selector debugging
- **Console errors**: `{stepId}-console.json` when the step records console errors

Artifacts are saved to the `--artifacts` directory (or a temporary directory by default). Shared runs use one subdirectory per milestone.

With `--always-screenshot`, the runner also captures pre-step screenshots, success screenshots, and a final screenshot.

`--trace` records one Playwright trace for the invocation and shows its path. The runner removes non-trace Playwright output directories.

Trace capture is disabled for bearer-token cloud runs. Traces can contain authorization headers, cookies, and temporary credentials.

## Guided-block test guide

To verify guided-block support (substep loop, comment box contract, completion), run the E2E CLI against a guide that includes at least one guided block. The bundled guide **Block editor tutorial** (`block-editor-tutorial`) contains a guided block with two highlight substeps and is skippable:

```bash
npx pathfinder-cli e2e bundled:block-editor-tutorial
```

Or by path:

```bash
npx pathfinder-cli e2e src/bundled-interactives/block-editor-tutorial/content.json
```

Guided steps are discovered via `data-targetaction="guided"` and `data-test-substep-total`; after "Do it", the runner drives substeps using only the comment box (`data-test-action`, `data-test-reftarget`, `data-test-target-value`) and step state (`data-test-step-state`, `data-test-substep-index`). Full coverage (button, highlight, formfill, hover, noop, skippable) may require additional guides such as `prometheus-grafana-101` or `loki-grafana-101`.

## Framework test guide

The bundled guide `e2e-framework-test` validates the E2E runner itself. It follows strict principles:

- **No side effects**: Read-only operations only (no data creation/modification)
- **No dependencies**: Works on a fresh Grafana instance with defaults
- **Fast execution**: Completes in under 60 seconds
- **Deterministic**: Produces the same result every run

Run it to verify your setup:

```bash
npx pathfinder-cli e2e bundled:e2e-framework-test
```

## Dependency-aware ordering

Before running, the CLI builds an execution plan from a `repository.json` index (the bundled `src/bundled-interactives/repository.json` by default, or `--repository <path>`). Local-source cloud runs instead build their catalog from the explicit checkout directory, without using a committed index. Guides linked by a hard `depends` prerequisite are run in dependency order and grouped into **chains**; unrelated guides form independent single-guide chains.

- **Auto-included prerequisites**: if you test a guide whose prerequisite is not in the selection (for example `bundled:loki-grafana-101` alone), the missing prerequisite (`prometheus-grafana-101`) is pulled in from the repository and run first.
- **Virtual capabilities**: a `depends` target may be a capability name; it resolves to whichever guide `provides` it.
- **Failure propagation**: if a prerequisite fails, its dependents in the same chain are marked skipped (`prerequisite failed`) and not run; the runner continues with the next chain.
- Only `depends` forms a chain. `recommends` and `suggests` are advisory and do not affect ordering. A `depends` cycle is a configuration error.
  An explicitly selected `path` or `journey` recursively expands its `milestones` into executable leaf guides:

- Milestones run in declared order and share one environment, including nested paths/journeys.
- A metapackage or milestone can declare normal CNF `depends`, including a dependency on another path/journey or a virtual capability provider.
- Milestone order is not an implicit hard dependency. If a milestone fails, later milestones continue unless their resolved `depends` includes the failed guide or metapackage.
- A hard dependency on a metapackage requires all of that metapackage's executable leaves to pass before the dependent package can run.
- Missing milestones, incompatible targets, and cycles crossing `depends` and `milestones` fail before Grafana provisioning or Playwright execution.
- The metapackage cover `content.json` is not executed; only leaf guides are sent to Playwright.

For isolated guide invocations, the runner carries a passed guide's final location to the next guide. The location includes its path, query, and fragment.

An explicit manifest `startingLocation` always takes precedence. A failed guide, a skipped final step, an unsafe final URL, or a zero-step guide does not replace the carried location. Each new chain starts without a carried location, so omitted metadata falls back to `/`.

Explicit path and journey runs do not use this URL-only handoff. They keep the current page in one browser session.

This ordering applies to every run. `--clean` additionally isolates each chain in its own environment (see below).

## Clean-slate runs (`--clean`)

The `--clean` flag boots a dedicated, isolated docker-compose stack (project `pathfinder-e2e`, Grafana on `:3010`) for the test run and tears it down at the end — the normal local dev stack on `:3000` is never touched. Use it when residual state from prior runs is making failures hard to attribute, or when you want clean-slate guarantees across a `--bundled` sweep.

The environment is reset **between dependency chains**, not between every guide. Guides within a chain share one environment so a prerequisite's state survives for its dependents. For example, the bundled `prometheus-grafana-101 → loki-grafana-101` chain runs as `docker up → prometheus-grafana-101 → loki-grafana-101 → docker down`, with no reset between the two guides.

## Timing and timeouts

| Constant                   | Value            | Purpose                                                                                     |
| -------------------------- | ---------------- | ------------------------------------------------------------------------------------------- |
| Base step timeout          | 30s              | Maximum time for a single step                                                              |
| Multistep bonus            | +5s per action   | Added for each internal action in multisteps                                                |
| Guided substep bonus       | +30s per substep | Added for each substep in guided blocks                                                     |
| Runner step backstop       | 2× step + 20s    | Wall-clock limit after normal step operation budgets                                        |
| Backstop cleanup grace     | 3s per guide     | Page close, inner-work drain, and result publication after a backstop                       |
| Button enable wait         | 10s              | Wait for sequential dependencies                                                            |
| Fix button timeout         | 10s              | Per fix operation                                                                           |
| Max fix attempts           | 3                | Retry limit before giving up                                                                |
| Requirements settle window | 1s               | Poll budget before an unmet read with no Fix button counts as terminal                      |
| Panel bootstrap            | 20s or 30s       | Uses 30s after navigation and 20s for same-page panel opening                               |
| Scroll into view           | 5s               | Bounds scrolling a step into view, so a step completing or detaching there can't hang       |
| Late completion check      | 2s               | Bounds the pre-scroll recheck for a step that completed or detached since discovery         |
| Skip sync                  | 5s               | Bounds waiting for the plugin to reach a terminal state after the runner clicks Skip        |
| Guided reload wait         | 15s              | Bounds waiting for `domcontentloaded` after a detected reload or navigation mid-guided-step |

Examples:

- A multistep with 5 internal actions gets a 55s timeout (30s base + 5×5s).
- A guided block with 3 substeps gets a 120s timeout (30s base + 3×30s).

The calculated step timeout remains the operation budget for normal completion and artifact collection. The runner backstop is twice this budget plus 20 seconds.

If the backstop expires, the runner closes the page and reports an infrastructure error. Normal skippable and mandatory timeout behavior remains unchanged.

During step execution, the runner also watches for page crash, page close, context close, and browser disconnect events. An unexpected event stops the active work and writes an `infrastructure_error` report with completed prior steps.

Fatal shared-browser transitions use `TRANSITION_FAILED`. See [report validation](#report-validation) for the versioned contract.

## Troubleshooting

### Grafana not reachable (exit code 3)

```
❌ Pre-flight check failed: Grafana not reachable at http://localhost:3000
```

**Solutions:**

- Ensure Grafana is running: `npm run server`
- Check the URL is correct: `--grafana-url http://your-grafana:3000`
- Verify network access if using a remote instance

### Authentication failure (exit code 4)

```
❌ Session expired: Auth check returned 401
```

**Solutions:**

- For local development, restart Grafana to reset the session
- For CI, ensure auth credentials are valid

### Step timeouts

Steps may timeout if:

- The Grafana UI is slow to respond
- Network requests take too long
- The step action triggers heavy operations

**Solutions:**

- Use `--trace` to generate a trace file for debugging
- Use `--headed` to watch the browser execution
- Check the DOM snapshot in artifacts for state at failure

### Configuration error (exit code 2)

```
❌ Guide validation failed
```

**Solutions:**

- Run `npm run validate` to check guide JSON syntax
- Ensure the guide file exists and is valid JSON
- Check that the guide follows the required schema

## CI integration

Example GitHub Actions workflow:

```yaml
name: E2E Guide Tests

on: [push, pull_request]

jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '24'
          cache: 'npm'

      - name: Install dependencies
        run: npm ci

      - name: Build plugin and CLI
        run: |
          npm run build
          npm run build:cli

      - name: Start Grafana
        run: npm run server &
        # Wait for Grafana to be ready

      - name: Wait for Grafana
        run: |
          for i in {1..30}; do
            curl -s http://localhost:3000/api/health && break
            sleep 2
          done

      - name: Install Playwright browsers
        run: npx playwright install chromium

      - name: Run E2E tests
        run: npx pathfinder-cli e2e --bundled --output results.json

      - name: Upload test artifacts
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: e2e-artifacts
          path: /tmp/pathfinder-e2e-*
```

## Environment variables

These variables are consumed by the CLI or passed to the spawned Playwright process. You generally do not need to set runner variables directly — the CLI sets them from its own flags and defaults.

| Variable                      | Description                                                                    | Default                 |
| ----------------------------- | ------------------------------------------------------------------------------ | ----------------------- |
| `GUIDE_JSON_PATH`             | Path to JSON guide file                                                        | Required                |
| `E2E_CHAIN_INPUT_PATH`        | Path to validated input for an explicit path or journey                        | Shared runs only        |
| `GRAFANA_URL`                 | Grafana instance URL                                                           | `http://localhost:3000` |
| `STARTING_LOCATION`           | Effective same-origin start path from the manifest, current chain, or `/`      | `/`                     |
| `AUTH_STATE_FILE`             | Per-invocation Playwright storage-state path for form-login auth               | Temporary CLI path      |
| `GRAFANA_TOKEN`               | Opaque Bearer credential sent only to the Grafana target origin                | Unset (form login)      |
| `E2E_VERBOSE`                 | Enable verbose logging                                                         | `false`                 |
| `E2E_TRACE`                   | Generate Playwright trace file                                                 | `false`                 |
| `ABORT_FILE_PATH`             | Path where the runner writes abort reason metadata                             | Temporary CLI path      |
| `RESULTS_FILE_PATH`           | Path where the isolated runner writes step results                             | Temporary CLI path      |
| `E2E_CHAIN_RESULTS_FILE_PATH` | Path where the shared runner atomically writes ordered milestone results       | Shared runs only        |
| `ARTIFACTS_DIR`               | Directory for screenshots, DOM snapshots, and related artifacts                | `/tmp/pathfinder-e2e-*` |
| `ALWAYS_SCREENSHOT`           | Capture screenshots on success and failure                                     | `false`                 |
| `E2E_TRACE_OUTPUT_FILE`       | Path where the runner records the generated Playwright trace artifact location | Temporary CLI path      |
| `E2E_UI_LOCALE_FILE`          | Path where the runner writes Grafana's UI locale                               | Temporary CLI path      |

For cloud targets, pass `--cloud-instance-admin-token host=ENV_VAR_NAME`; the named env var contains an admin service-account token for that exact host. The env var name is user-defined, for example `GRAFANA_PLAY_ADMIN_TOKEN`.

## Error classification

When a step fails, the runner assigns an error classification to help with triage:

| Code                 | Classification   | Notes                                        |
| -------------------- | ---------------- | -------------------------------------------- |
| `SELECTOR_NOT_FOUND` | `unknown`        | Could be content-drift OR product-regression |
| `ACTION_FAILED`      | `unknown`        | Needs human triage                           |
| `REQUIREMENT_FAILED` | `unknown`        | Could be content-drift OR missing setup      |
| `TIMEOUT`            | `unknown`        | Could be content, product, or performance    |
| `NETWORK_ERROR`      | `infrastructure` | Definitely environmental                     |
| `AUTH_EXPIRED`       | `infrastructure` | Definitely environmental                     |

Only high-confidence network, authentication, browser-crash, and closed-target failures are auto-classified as `infrastructure`. Selector, action, requirement, and step timeout failures default to `unknown` and require human triage.

The implemented classifier lives in `tests/e2e-runner/utils/guide-runner/classification.ts`.

### Result triage boundary

The CLI produces local execution results, JSON reports, and artifacts. It does not own fleet scheduling, guide-health aggregation, artifact retention, metrics emission, alerting, or recommendation suppression; those concerns belong to the backend guide-health platform.

Use CLI output to determine where the fix belongs:

| Failure type   | Typical signal                                                         | Likely owner                               |
| -------------- | ---------------------------------------------------------------------- | ------------------------------------------ |
| Content drift  | A selector, requirement, or guide step no longer matches Grafana UI    | Guide/content author                       |
| Product change | Grafana behavior changed and the guide still describes valid behavior  | Product owner or shared selector contract  |
| Runner issue   | The CLI, Playwright runner, or `data-test-*` contract misreports state | Pathfinder CLI/E2E runner implementation   |
| Infrastructure | Grafana, auth, networking, pool capacity, or environment setup failed  | Test environment or guide-health operators |

When the failure is not clearly a runner or contract bug, avoid changing Pathfinder code just to make a guide pass. Update the guide, the test environment, or the backend guide-health platform instead.

## Shared-session fixture

The fixture at `tests/e2e-runner/fixtures/shared-session-path/` contains two milestones. The first milestone enters an unsaved configuration value.

The second milestone requires the exact value without an authored starting location. Its observational step cannot create the missing state.

The marker is `https://shared-session.invalid/exact-browser-marker`. It does not enter the page URL, local storage, or server configuration.

Build the CLI before you run the fixture:

```bash
npm run build:cli
node dist/cli/cli/index.js e2e \
  --package tests/e2e-runner/fixtures/shared-session-path \
  --repository tests/e2e-runner/fixtures/shared-session-path/repository.json
```

Use the verifier to run the shared path and the isolated negative case:

```bash
GRAFANA_URL=http://localhost:3000 \
  bash tests/e2e-runner/fixtures/shared-session-path/verify.sh
```

## Local-source cloud runs

The runner can test unpublished guides, prerequisites, paths, and journeys from a local checkout against Grafana Cloud. Uncommitted content is supported. No commit, PR, coordinator, generated `repository.json`, or CDN publication is required.

### Run a local package against a leased stack

1. Build the CLI with `npm run build:cli`.
2. Set `POOL_MANAGER_TOKEN` through your approved credential source, outside the guide checkout.
3. Select a package whose manifest declares `testEnvironment.tier: "cloud"`.
4. Replace the checkout, package, manager URL, and pool ID in this command.
5. Run the command against an approved disposable pool.

The token flag takes an environment variable name, not the token value. The pool ID must already exist on the platform.

```bash
TUTORIALS_CHECKOUT=/path/to/interactive-tutorials
node dist/cli/cli/index.js e2e \
  --package "$TUTORIALS_CHECKOUT/your-cloud-guide" \
  --repository "$TUTORIALS_CHECKOUT" \
  --tier cloud \
  --cloud-stack-pool-manager-url https://pool-manager.example.com \
  --cloud-stack-pool-manager-token POOL_MANAGER_TOKEN \
  --cloud-stack-pool-id approved-disposable-pool \
  --output ./artifacts/local-cloud-report.json \
  --artifacts ./artifacts/local-cloud
```

The runner uses the Pathfinder version already installed on the target. This command does not deploy local plugin changes.

The report records each executed guide's identity, local content digest, and actual target URL. Failure artifacts use the directory from `--artifacts`. The runner retires leased stacks during cleanup. A retirement failure appears in `cleanupWarnings`.

### Source and target selection

The CLI builds an in-memory catalog from `--repository` on every run. It resolves the selected package, milestones, and prerequisites from that checkout, including renamed package directories. Missing required packages and duplicate IDs in the selected graph stop the run before leasing.

Catalog build errors for selected packages, dependency alternatives, or providers of required capabilities also stop the run before leasing. The error report includes the build errors, rather than silently choosing another provider. Errors in unrelated packages do not prevent a valid selected graph from running.

A run checks only the selected packages, not the whole checkout. If a broken package gives no usable ID, because `content.json` has none and `manifest.json` cannot be read, the CLI cannot tell whether the selected graph needs it. The run continues when the graph resolves without it, and a warning on stderr names the directory and the build error of up to 10 such packages. A directory name is never used as a package ID.

For these cloud runs, `--repository <index-file>` also works: its parent directory becomes the checkout root. The CLI rebuilds the catalog instead of trusting the index contents. Local-target paths and published-source runs retain their existing index behavior.

The selected package directory and manifest are validated before the manifest is read to determine its tier. Linked or special-file manifests are rejected without reading their bytes, including when `--repository` is omitted. When a repository is supplied, the selected package must also be inside its package catalog and reached without traversing links below the checkout root.

A package proceeding to cloud execution receives full checkout validation before catalog loading or execution. This scan rejects symbolic links, hard links, and special files, includes assets, and excludes the root `.git`, `.github`, `node_modules`, and `scripts` directories. It does not freeze the checkout or prevent later edits.

Cloud execution reuses the existing pool and named-target policies. A named target still needs its matching `--cloud-instance-admin-token` binding. Missing credentials for a selected local cloud package or its required guides produce a configuration error (exit code 2). This applies to guides, paths, and journeys. Existing shared-target safety refusals still apply. See [remote package-aware testing](#remote-package-aware-testing) for those policies.

After provisioning, the runner checks health and manifest requirements against the actual target. For `minVersion`, it reads `buildInfo.version` from authenticated `/api/frontend/settings`. Missing, invalid, or insufficient versions stop execution. The runner does not substitute the version from `/api/health`. Plugin checks also use the target's runner token. Authenticated version and plugin checks require HTTPS and refuse redirects. Token-free plugin checks still support local HTTP targets.

### Non-execution results

The following cases produce skipped reports rather than an unqualified pass:

- A local-tier package selected with `--tier cloud`. This skip needs neither `--repository` nor cloud credentials. It reads only the safely validated selected manifest, without scanning content, assets, or unrelated checkout files. A skipped report does not imply that the checkout passed validation.
- A selected graph with no interactive blocks. The report lists the selected root and all planned leaves as unexecuted.
- A `snippet-ref` block, including nested references.
- A navigate action with `openGuide`, or a `reftarget`/`refTarget` URL with a nonempty `doc` query value.
- An interactive guide with no passed browser step, including guides whose steps are all skipped or not reached.

Prose-only guides have no interactive steps to verify. In an otherwise interactive graph, a prose-only guide can pass with zero browser steps. This applies to prerequisites, milestones, and a selected prose-only root with an interactive prerequisite. A prose-only pass does not block dependent guides or later milestones.

The first four checks happen before provisioning. A path report retains passed sibling results but does not claim an overall pass when another milestone skips. Exit code 0 alone does not prove execution. Consumers must inspect the report outcome and per-guide results.

### Trust and isolation limits

This capability is for trusted local checkouts. It does not provide safe PR archive extraction, an immutable snapshot, or a worker download-digest check. An automated worker must establish those boundaries before passing source to the CLI.

Source checks do not pin every guide-owned URL. Markdown links, arbitrary URL-valued fields, and navigation targets without a `doc` query remain outside these checks. The browser is not network-isolated.

Untrusted PR execution requires a separate security review and approval. These local-source checks do not establish a sandbox or complete source isolation.

A trusted live fixture ran an uncommitted prerequisite and reached an intentional browser failure in the selected guide. Its report contained both local digests and a failure screenshot, and the lease retired. That feasibility result is not acceptance evidence for an untrusted PR service.

## Remote package-aware testing

The CLI can resolve published guides instead of reading local files, then test them against the configured Grafana instance.

- **By ID** (`--package <id>`): when the `--package` value is not an existing local directory, it is treated as a bare package ID and resolved through the recommender (`--resolver-url`, default `https://recommender.grafana.com`). Guides run directly. Paths and journeys expand recursively from the CDN `repository.json`, then fetch and run their leaf guides.
- **Whole repository** (`--remote`): fetches the CDN `repository.json` (`--repo-url`, default the public package repository) and tests every leaf guide in the index. Dependency-aware chaining still applies. Metapackages are not expanded implicitly in a repository sweep; select one explicitly with `--package`.

Guides are routed by their manifest's `testEnvironment.tier`:

- `local` (or no tier) guides run against `--grafana-url`.
- `cloud` guides run against `--cloud-url` (default `https://learn.grafana.net/`), or against `https://{instance}/` when the manifest declares a host-only `testEnvironment.instance`. Shared-stack runs require an admin token explicitly associated with that host via `--cloud-instance-admin-token host=ENV_VAR_NAME`; isolated-stack runs require pool manager config instead.

Cloud auth:

- **Admin token per cloud target.** Pass `--cloud-instance-admin-token learn.grafana.net=GRAFANA_LEARN_ADMIN_TOKEN` to associate an admin service-account token env var with a cloud target. The CLI uses that admin token only to mint a fresh service account and short-lived token for each dependency chain; the browser runner receives only the minted token. Repeat the flag for each supported instance.
- **Isolated stack leasing.** Pass `--cloud-stack-pool-manager-url <url>` and `--cloud-stack-pool-manager-token <env>` to let unsafe cloud dependency chains lease disposable Grafana Cloud stacks from the pool manager instead of the shared target. Pass `--cloud-stack-pool-id <id>` matching the pool configured on the pool manager you are targeting; the CLI default is `nightly`. The CLI sends `POST /v1/leases` before a dependency chain, runs all cloud guides in that chain against the returned `grafanaUrl` and `runnerToken`, then sends `POST /v1/leases/{leaseId}/retire` during teardown.

The browser runner treats each `GRAFANA_TOKEN` value, including a pool-manager `runnerToken`, as an opaque Bearer credential. It adds the credential to the `Authorization` header only for requests to the Grafana target origin. The runner does not inspect the credential prefix or format.

Per-chain service-account isolation mirrors how `--clean` resets the local docker stack per chain. Minted tokens carry a TTL, and accounts orphaned by crashed runs are swept on the next run. This isolates per-identity state (preferences, stars, sessions) between chains; it does **not** reset org data such as dashboards or data sources created by guides.

Pool-manager stack routing is used when pool manager config is present for any cloud dependency chain that is classified as `possibly_mutating`, `mutating`, or `unknown`, or whose target host has no matching `--cloud-instance-admin-token`. Read-only chains with a matching admin token keep using the faster shared-stack service-account path; read-only chains without one route through the pool manager rather than being skipped.

The E2E side-effect classifier treats guided highlight steps as clicks. A Save target is `mutating`; an ambiguous target is `possibly_mutating`. Highlights outside guided blocks remain `readonly`.

### Mutations on named testing stacks

Named targets remain readonly by default. An admin token is authentication, not mutation authorization. For a dedicated testing stack only, pass both exact-host bindings:

```bash
npx pathfinder-cli@<version> e2e --package <id> --tier cloud \
  --cloud-instance-admin-token docs-testing.grafana.net=DOCS_ADMIN_TOKEN \
  --allow-cloud-instance-mutations docs-testing.grafana.net
```

The mutation flag takes a bare hostname, not a boolean, URL, port, or token mapping. Hostnames normalize to lowercase like credential hostnames. Repeat each flag for multiple hosts; every mutation permission requires matching credentials. Duplicate permissions are rejected. Package metadata cannot grant permission. Each non-readonly guide in the resolved dependency chain must have permission for its own target; an authorized prerequisite or selected root cannot authorize a different host. Unapproved `possibly_mutating`, `mutating`, and `unknown` chains still skip without a pool. Classification is never downgraded.

Pool routing is unchanged when pool-manager configuration is present. For named mutation runs, omit pool-manager arguments; mutation permission never changes the execution target or grants pool fallback for named instances.

Report schema `1.2.0` adds optional `target.mutationAuthorization` to each single-guide report, including nested multi-guide reports:

```json
{ "hostname": "docs-testing.grafana.net", "source": "cli-explicit-host" }
```

Evidence is emitted only for an authenticated, explicitly authorized actual cloud target. Absence means no authorization. The guide's `sideEffects` remains intact. Consumers pinned to `1.1.0` must adopt the new schema and runner together before enabling this flag; do not change a pinned schema in place.

Mutation authorization does not provide isolation, rollback, or a clean starting state. Use a dedicated stack that serves no real users, with controlled access and no overlapping writers across develop, production, manual runs, and docs activity. Job parallelism of one alone is insufficient: use separate stacks or shared per-host coordination. Agree with the docs team on prerequisites, expected changes, repeatability, repair ownership, and concurrent access before enabling mutations. Failed, interrupted, or retried runs can leave state behind; docs owns diagnosis and manual repair. Temporary service-account cleanup does not undo org data changes. Generic reset and automatic rollback are not v1 features.

Platform configuration and policy support can precede runner publication, but mutation execution must remain disabled until a compatible runner is published and adopted. The current published `1.1.0` runner and schema provenance remain unchanged during this staged delivery.

After publication, pin the compatible runner and its exported schema before enabling the dedicated hostname. Confirm that credentials and controlled access are ready. Complete a contained repeatable pilot before normal scheduling. To disable future mutations, remove the platform mutation allowlist entry and redeploy. Already-running executions retain their launch configuration and need separate containment.

### Pool-backed cloud runs

The pool manager leases from a **hot pool**: a set of pre-warmed Grafana Cloud stacks that already exist before the runner asks for one. Hot-pool leases are immediate when capacity is available because the manager returns an existing stack URL and a runner token. The runner requests leases with `fallbackPolicy: "hot_only"` and does not concern itself with how the pool manager fulfills or replenishes that pool.

Pool-backed run behavior:

- A configured but unreachable pool manager fails the run during setup with a pool-manager request error. The runner does not silently fall back to a shared cloud stack for unsafe chains.
- `--cloud-stack-max-wait-seconds` is sent to the manager as the maximum lease wait budget. If the budget expires, the manager should return an error such as `no_capacity` or a timeout-specific code; the affected chain is reported as failed.
- Each successful lease is retired with `POST /v1/leases/{leaseId}/retire` during teardown. The retire request includes `sideEffectLevel` for the full resolved guide chain only if every guide passed. A non-passing outcome or missing guide classification counts as `unknown`, not `readonly`. The lease request does not include this classification. If the runner crashes before teardown, the pool manager recovers the orphaned lease through its TTL-based expiry, currently one hour.
- When pool capacity is exhausted, CI should treat the result as infrastructure capacity exhaustion, not content drift. Operators should increase hot-pool capacity, free stuck leases, or retry after capacity recovers.

### Known gaps and follow-up

- Interactive SSO/Okta login (driving the identity provider's login UI) is not supported.

### Package outcomes

In remote modes a package can end in one of these states. `failed`, `provisioning_failed`, and `validation_failed` produce a non-zero test-failure exit; `auth_expired` produces the auth-failure exit. Other skipped outcomes are logged and the batch continues.

| Outcome                       | Meaning                                                              | Test failure? |
| ----------------------------- | -------------------------------------------------------------------- | ------------- |
| `passed` / `failed`           | The guide ran (see step results)                                     | `failed` only |
| `provisioning_failed`         | Cloud target provisioning or pool-manager leasing failed             | **Yes**       |
| `skipped_tier_mismatch`       | `cloud` guide on a `local` environment                               | No            |
| `skipped_no_auth`             | `cloud` guide with no matching cloud auth                            | No            |
| `skipped_invalid_instance`    | manifest `instance` is not a bare hostname                           | No            |
| `skipped_unsafe_shared_stack` | Cloud chain lacks named mutation authorization and an isolated stack | No            |
| `resolution_failed`           | Recommender returned 404 or a network error                          | No            |
| `fetch_failed`                | Could not fetch `content.json` from the CDN                          | No            |
| `unsupported_type`            | Repository sweep encountered a non-guide composition package         | No            |
| `prerequisite_failed`         | A required prerequisite could not be resolved or run                 | No            |
| `skipped_prereq`              | A prerequisite in the same dependency chain failed                   | No            |
| `skipped_unsupported_steps`   | The guide rendered only unsupported step kinds                       | No            |
| `validation_failed`           | Fetched `content.json` failed guide schema validation                | **Yes**       |

With `--output`, pre-run skips are recorded under a `preRunSkipped` array, and each tested guide's report carries package metadata (`packageId`, `tier`, `instance`, `targetUrl`, `sourceUrl`).

```bash
# Resolve and test a single published guide against local Grafana
npx pathfinder-cli e2e --package alerting-101

# Resolve and test every milestone in a published path
npx pathfinder-cli e2e --package prometheus-lj

# Test the whole published repository (local-tier guides run, cloud guides skip)
npx pathfinder-cli e2e --remote --output results.json

# Resolve and test a cloud-tier guide on Grafana Cloud with per-chain ephemeral auth
export GRAFANA_LEARN_ADMIN_TOKEN=glsa_admin_xxx
npx pathfinder-cli e2e --tier cloud --package alerting-101 \
  --cloud-url https://learn.grafana.net/ \
  --cloud-instance-admin-token learn.grafana.net=GRAFANA_LEARN_ADMIN_TOKEN

# Test all cloud-tier guides against the default cloud instance
npx pathfinder-cli e2e --remote --tier cloud \
  --cloud-url https://learn.grafana.net/ \
  --cloud-instance-admin-token learn.grafana.net=GRAFANA_LEARN_ADMIN_TOKEN

# Test all cloud guides with pool-manager isolated stacks
export POOL_MANAGER_TOKEN=pool_manager_token_xxx
npx pathfinder-cli e2e --remote --tier cloud \
  --cloud-stack-pool-manager-url https://pool-manager.example.com/ \
  --cloud-stack-pool-manager-token POOL_MANAGER_TOKEN \
  --cloud-stack-pool-id <pool-id>

# Test a guide whose manifest declares instance: play.grafana.org
export GRAFANA_PLAY_ADMIN_TOKEN=glsa_play_admin_xxx
npx pathfinder-cli e2e --tier cloud --package play-guide \
  --cloud-instance-admin-token play.grafana.org=GRAFANA_PLAY_ADMIN_TOKEN
```

## Related documentation

- [E2E Testing Contract](./E2E_TESTING_CONTRACT.md) - data-test-\* attributes for reliable E2E selectors
- [CLI tools](./CLI_TOOLS.md) - Guide validation commands
- [Local development](./LOCAL_DEV.md) - Setting up the development environment
