# JSON Guide Format Reference

This document provides a comprehensive reference for the JSON guide format used to create interactive tutorials in Grafana Pathfinder.

## Overview

JSON guides are structured documents that combine content blocks (markdown, HTML, images, video) with interactive elements (highlight, button clicks, form fills) to create guided learning experiences.

### Why JSON?

- **Type-safe**: Strong TypeScript definitions catch errors at build time
- **Structured**: Block-based format is easier to parse, validate, and transform
- **Tooling-friendly**: Better support for editors, linters, and code generation
- **Extensible**: Block-based format supports content, interactive, and assessment blocks

## Root Structure

Every JSON guide has three required fields:

```json
{
  "id": "my-guide-id",
  "title": "My Guide Title",
  "blocks": []
}
```

| Field    | Type        | Required | Description                             |
| -------- | ----------- | -------- | --------------------------------------- |
| `id`     | string      | ✅       | Unique identifier for the guide         |
| `title`  | string      | ✅       | Display title shown in the UI           |
| `blocks` | JsonBlock[] | ✅       | Array of content and interactive blocks |

### Compatibility and validation

`schemaVersion` is optional on content. The app's guide parser accepts any string when it is present, so it does not select a separate runtime dialect. Package validation supplies `"1.1.0"` for an omitted manifest value and requires declared manifest and content values to agree. Use `"1.1.0"` in new package examples. The App Platform and Terraform references describe their own resource contracts, so keep their version fields with those examples.

For an interactive step, an unknown requirement such as `visited-dashboards` fails validation. The same token in `objectives` passes the schema but the parser drops it. Use `"objectives": ["on-page:/dashboards"]` to check whether the current pathname contains `/dashboards`.

For translated packages, the builder lists the locales it compiled in `repository.json`. A manifest's `translations` array alone cannot make a locale available. See [Translate a guide](../package-authoring.md#translate-a-guide).

## Block Types

### CLI block creation

The CLI’s `add-block` command has no subcommand for `grot-guide` or
`snippet-ref`. Author those blocks in JSON. You can still run
`pathfinder-cli validate` on an existing guide containing them. Validation
checks the supplied JSON separately from block creation.

### Content Blocks

#### Markdown Block

The primary block type for formatted text content.

````json
{
  "type": "markdown",
  "content": "# Heading\n\nParagraph with **bold** and *italic* text.\n\n- List item 1\n- List item 2\n\n```promql\nrate(http_requests_total[5m])\n```"
}
````

**Supported Markdown Features:**

- Headings (`#`, `##`, `###`, etc.)
- Bold (`**text**`) and italic (`*text*`)
- Inline code (`` `code` ``)
- Fenced code blocks with syntax highlighting
- Links (`[text](url)`)
- Unordered lists (`-` or `*`)
- Ordered lists (`1.`, `2.`, etc.)
- Tables

**Example with table:**

```json
{
  "type": "markdown",
  "content": "| Column 1 | Column 2 |\n|----------|----------|\n| Value 1  | Value 2  |"
}
```

#### Divider block

Adds a semantic horizontal separator with standard guide spacing. Divider blocks have no content fields.

```json
{
  "type": "divider"
}
```

#### HTML Block

For raw HTML content. Use sparingly—prefer markdown for new content.

```json
{
  "type": "html",
  "content": "<div class='custom-box'><p>Custom HTML content</p></div>"
}
```

**Notes:**

- HTML is sanitized before rendering (XSS protection)
- Best used for embedding rich static HTML content
- Can contain `<pre><code>` blocks with syntax highlighting

#### Image Block

Embed images with optional dimensions.

```json
{
  "type": "image",
  "src": "https://example.com/image.png",
  "alt": "Description for accessibility",
  "width": 400,
  "height": 300
}
```

| Field    | Type   | Required | Description                |
| -------- | ------ | -------- | -------------------------- |
| `src`    | string | ✅       | Image URL                  |
| `alt`    | string | ❌       | Alt text for accessibility |
| `width`  | number | ❌       | Display width in pixels    |
| `height` | number | ❌       | Display height in pixels   |

#### Video Block

Embed YouTube or native HTML5 video.

```json
{
  "type": "video",
  "src": "https://www.youtube.com/embed/VIDEO_ID",
  "provider": "youtube",
  "title": "Video Title"
}
```

| Field      | Type                                   | Required | Description                       |
| ---------- | -------------------------------------- | -------- | --------------------------------- |
| `src`      | string                                 | ✅       | Video URL (embed URL for YouTube) |
| `provider` | `"youtube"` \| `"native"` \| `"vimeo"` | ❌       | Video provider hint               |
| `title`    | string                                 | ❌       | Video title for accessibility     |
| `start`    | number                                 | ❌       | Start time in seconds             |
| `end`      | number                                 | ❌       | End time in seconds               |

**YouTube Example:**

```json
{
  "type": "video",
  "src": "https://www.youtube.com/embed/dQw4w9WgXcQ",
  "provider": "youtube",
  "title": "Getting Started with Grafana",
  "start": 10,
  "end": 120
}
```

**Native Video Example:**

```json
{
  "type": "video",
  "src": "https://example.com/tutorial.mp4",
  "provider": "native",
  "title": "Tutorial Video",
  "start": 5,
  "end": 60
}
```

#### Callout Block

A labeled, colored box for calling out anything the author wants to set apart — an objective, a summary, a call to action. Presentational only, with no completion state. Not to be confused with the unrelated `objectives` field present on other block types (e.g. `section`, `interactive`), which drives auto-completion and is never rendered.

```json
{
  "type": "callout",
  "title": "Objective",
  "content": "In this section you will learn how to build your first dashboard."
}
```

| Field     | Type   | Required | Description                       |
| --------- | ------ | -------- | --------------------------------- |
| `title`   | string | ✅       | Label shown at the top of the box |
| `content` | string | ✅       | Markdown-formatted body content   |

---

### Interactive Blocks

#### Interactive Block (Single Action)

A single interactive step with "Show me" and "Do it" buttons.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "a[data-testid='data-testid Nav menu item'][href='/dashboards']",
  "content": "Click on **Dashboards** to view your dashboards.",
  "tooltip": "The Dashboards section shows all your visualization panels.",
  "requirements": ["navmenu-open"],
  "objectives": ["on-page:/dashboards"],
  "skippable": true,
  "hint": "Open the navigation menu first"
}
```

| Field             | Type     | Required | Default             | Description                                                        |
| ----------------- | -------- | -------- | ------------------- | ------------------------------------------------------------------ |
| `action`          | string   | ✅       | —                   | Action type (see below)                                            |
| `reftarget`       | string   | ✅\*     | —                   | Selector or text (\*optional for `noop` and `popout`)              |
| `content`         | string   | ✅       | —                   | Markdown description shown to user                                 |
| `targetvalue`     | string   | ❌       | —                   | Value for `formfill` actions (supports regex, see below)           |
| `targetstate`     | string   | ❌       | —                   | Desired end state for a toggle target (see below)                  |
| `tooltip`         | string   | ❌       | —                   | Tooltip shown on highlight (supports markdown)                     |
| `requirements`    | string[] | ❌       | —                   | Conditions that must be met                                        |
| `objectives`      | string[] | ❌       | —                   | Conditions that auto-complete this step when already satisfied     |
| `skippable`       | boolean  | ❌       | `false`             | Allow skipping if requirements fail                                |
| `hint`            | string   | ❌       | —                   | Hint shown when step cannot be completed                           |
| `formHint`        | string   | ❌       | —                   | Hint shown when form validation fails (formfill only)              |
| `validateInput`   | boolean  | ❌       | `false`             | Require input to match `targetvalue` pattern                       |
| `showMe`          | boolean  | ❌       | `true`              | Show the "Show me" button                                          |
| `doIt`            | boolean  | ❌       | `true`              | Show the "Do it" button                                            |
| `completeEarly`   | boolean  | ❌       | `false`             | [Early completion](./completion.md#completeearly)                  |
| `verify`          | string   | ❌       | —                   | Post-action verification (e.g., `"on-page:/path"`)                 |
| `openGuide`       | string   | ❌       | —                   | Guide to open after a `navigate` action                            |
| `lazyRender`      | boolean  | ❌       | `false`             | Enable progressive scroll discovery for virtualized containers     |
| `scrollContainer` | string   | ❌       | `".scrollbar-view"` | CSS selector for the scroll container when `lazyRender` is enabled |

**Action Types:**

| Action      | Description                    | `reftarget`             | `targetvalue`                          | `targetstate` |
| ----------- | ------------------------------ | ----------------------- | -------------------------------------- | ------------- |
| `highlight` | Highlight an element           | CSS selector            | —                                      | ✅            |
| `button`    | Click a button                 | Selector or button text | —                                      | ✅            |
| `formfill`  | Enter text in input            | CSS selector            | Text to enter                          | —             |
| `navigate`  | Navigate to URL                | URL path                | —                                      | —             |
| `hover`     | Hover over element             | CSS selector            | —                                      | —             |
| `noop`      | Informational step (no action) | Optional                | —                                      | —             |
| `popout`    | Dock or undock the docs panel  | —                       | `"floating"` or `"sidebar"` (required) | —             |

**Choosing a `reftarget`:** follow the [selector strategy](./selectors-reference.md#selector-strategy). Verify a unique match. Packages with translation sidecars reject plain button text, `:contains()` and `:text()`.

**Open a guide after navigation:** `openGuide` runs only after a `navigate` action
to an internal Grafana route. Give it a resolvable `bundled:<guide-id>`, supported
interactive-learning URL, or Grafana Docs URL. Pathfinder navigates first, then
resolves and emits the guide for the sidebar. An unresolvable value only logs a
warning and does not prevent the navigation. `openGuide` takes precedence over the
legacy `doc` query parameter.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/connections/datasources/new",
  "openGuide": "bundled:prometheus-grafana-101",
  "content": "Open the data source setup guide."
}
```

**Toggle targets — `targetstate`:**

Without `targetstate`, a step clicks its target unconditionally. For anything with
toggle semantics that is a trap: the step's effect depends on where the user left
the UI. Clicking Grafana's dashboard **+ New** button when the drawer is already
open _closes_ it, taking the next step's target out of the DOM with it.

`targetstate` declares the state you want instead of the click you want. The step
reads the control, clicks only if the state differs, then re-reads to confirm — so
it is safe to re-run and converges from either starting state.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "button[data-testid='data-testid Dashboard Sidebar new button']",
  "targetstate": "true",
  "content": "Open the edit sidebar."
}
```

`"true"` / `"false"` auto-detects the control's state signal, probing `checked`,
`aria-pressed`, `aria-expanded`, `aria-checked`, `aria-selected`, and finally an
`aria-label` that names the action ("Collapse …" means already expanded). If the
step targets a wrapper, it descends to the control that actually holds the state —
necessary for Grafana's `Switch`, where the stable `data-testid` sits on a wrapper
whose click does nothing.

A bare `true` / `false` is accepted too and means the same thing — validation
coerces it to the string form. The stored value is always a string, because the
backend `InteractiveGuide` CRD cannot model a field that is boolean-or-string
(the generated Kubernetes schema would be invalid), and a raw boolean sent to
that API is rejected. Prefer `"true"` when writing guides by hand so the file
matches what round-trips.

When a control carries its state somewhere else, name the attribute:

```json
{ "targetstate": "data-state:open" }
```

Naming an attribute also changes _where_ the state is read. The step looks for
that attribute on the element you selected first, then on its descendants —
rather than descending to the nearest checkbox or ARIA toggle, which is what the
`true`/`false` form does. That matters because the named-attribute form exists
for controls with no standard signal, so the element you point at usually is not
one the auto-detector would recognise. The click still lands on the interactive
control, which is not always the element carrying the attribute.

A step with `targetstate` never blocks. Requirements are unaffected — the
control exists in both states, so `exists-reftarget` still passes and "Do it"
stays enabled. Pressing it when the control is already in the requested state
does nothing and marks the step complete, so the user always moves on. Two
cases warn rather than fail:

- the control exposes no readable state → clicks unconditionally, i.e. exactly
  today's behaviour
- the click ran but the state did not change → completes, leaving the user free
  to set it by hand

So adding `targetstate` can never make a working step worse, and can never
strand someone mid-guide.

When there is nothing to change, the comment box says so — "Already in the right
position — nothing to change." is prepended above your own comment, so the guide
never instructs someone to flip a control that is already correct. This applies
to "Show me", to each step of a multistep, and to guided steps, which complete
straight away rather than waiting for a click that would undo the state.

A top-level `button` or `highlight` step with no `objectives` completes on its
own when its control is already in the requested state, and is saved with the
`objectives` reason. For a step with `objectives`, the target state alone cannot
satisfy them. **Skip** can record the step as skipped. A control that exposes no readable state never completes a
step this way, and neither does a state reached while "Do it" runs, which saves
as an assisted completion subject to the [completion rules](./completion.md). Steps inside a section still wait
for "Do it". The check needs passive completion (the **Automatic completion**
setting) and reads the sidebar's own tab, so a paired pop-out still waits for
"Do it".

**Formfill Validation:**

By default, any non-empty input completes a `formfill` step. Use `validateInput: true` to require the input to match the `targetvalue` pattern:

```json
{
  "type": "interactive",
  "action": "formfill",
  "reftarget": "input[data-testid='prometheus-url']",
  "targetvalue": "^https?://",
  "validateInput": true,
  "formHint": "URL must start with http:// or https://",
  "content": "Enter your Prometheus server URL."
}
```

**Regex Pattern Support:**

When `validateInput` is `true`, `targetvalue` is treated as a regex pattern if it:

- Starts with `^` or `$`, or
- Is enclosed in `/pattern/` syntax

| `targetvalue`          | Matches                                   |
| ---------------------- | ----------------------------------------- |
| `prometheus`           | Exact string "prometheus"                 |
| `^https?://`           | Strings starting with http:// or https:// |
| `/^[a-z]+$/`           | Lowercase letters only                    |
| `rate\\(.*\\[5m\\]\\)` | Pattern containing "rate(...[5m])"        |

**Button Visibility Control:**

Control which buttons appear for each step:

| Setting               | "Show me" Button | "Do it" Button | Use Case                      |
| --------------------- | ---------------- | -------------- | ----------------------------- |
| Default (both `true`) | ✅               | ✅             | Normal interactive step       |
| `doIt: false`         | ✅               | ❌             | Educational highlight only    |
| `showMe: false`       | ❌               | ✅             | Direct action without preview |
| Both `false`          | ❌               | ❌             | Auto-complete step (rare)     |

**Show-Only Example:**

Use `doIt: false` to create educational steps that only highlight elements without requiring user action. Perfect for guided tours and explanations.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "div[data-testid='dashboard-panel']",
  "content": "Notice the **metrics panel** displaying your data.",
  "tooltip": "This panel shows real-time metrics from your Prometheus data source.",
  "doIt": false
}
```

When `doIt` is false:

- Only the "Show me" button appears (no "Do it" button)
- Step completes automatically after showing the element
- No state changes occur in the application
- Focus is on education rather than interaction

**Execution Control:**

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/d/my-dashboard",
  "content": "Open the dashboard.",
  "verify": "on-page:/d/my-dashboard"
}
```

| Field           | Description                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `completeEarly` | Requests completion before the action runs. Objectives still gate it. See [Completion semantics](./completion.md#completeearly).                    |
| `verify`        | Gates an ordinary completion request without objectives. An early request or **Skip** bypasses this check. Objectives take precedence when present. |

#### Section Block

Groups related interactive steps into a sequence with "Do Section" functionality.

```json
{
  "type": "section",
  "id": "explore-tour",
  "title": "Explore the Interface",
  "requirements": ["is-logged-in"],
  "objectives": ["section-completed:intro"],
  "blocks": [
    {
      "type": "interactive",
      "action": "highlight",
      "reftarget": "...",
      "content": "First step..."
    },
    {
      "type": "interactive",
      "action": "highlight",
      "reftarget": "...",
      "content": "Second step..."
    }
  ]
}
```

| Field          | Type        | Required | Description                               |
| -------------- | ----------- | -------- | ----------------------------------------- |
| `id`           | string      | ❌       | HTML id for the section                   |
| `title`        | string      | ❌       | Section heading                           |
| `blocks`       | JsonBlock[] | ✅       | Nested blocks (usually interactive)       |
| `requirements` | string[]    | ❌       | Section-level requirements                |
| `objectives`   | string[]    | ❌       | Conditions that auto-complete the section |

**Recovery.** If a learner drifts out of the state a section's earlier steps set up, for example by leaving the page or collapsing a control a step opened, the section pauses and offers **Restore**, without resetting progress. Nothing needs authoring: recovery is derived from the steps. To let it reopen controls, give toggle steps a `targetstate` (for example `"targetstate": "aria-expanded:true"` on the step that expands a row), and give steps the `on-page:` requirements they rely on. Recovery checks for each step's own `reftarget` itself, so it needs no `exists-reftarget`. Form fills and one-way clicks such as Save are never replayed. See [the design](../../design/AUTORECOVERY_DESIGN.md#implicit-section-recovery-implemented).

#### Collapsible Block

Hides its nested blocks behind a toggle. Use it to gate solutions or example outputs so learners attempt an exercise before revealing the answer. Unlike a section, it is purely presentational and tracks no completion state.

````json
{
  "type": "collapsible",
  "title": "Show solution",
  "collapsed": true,
  "blocks": [
    {
      "type": "markdown",
      "content": "Here's one approach:\n\n```logql\n{app=\"foo\"} |= \"error\" | json\n```"
    }
  ]
}
````

| Field       | Type                | Required | Description                                         |
| ----------- | ------------------- | -------- | --------------------------------------------------- |
| `id`        | string              | ❌       | HTML id for the collapsible (usable as a deep-link) |
| `title`     | string              | ❌       | Label shown on the toggle (defaults to "Show more") |
| `collapsed` | boolean             | ❌       | Whether it starts collapsed (defaults to `true`)    |
| `blocks`    | content block array | ✅       | Content hidden behind the toggle                    |

> A collapsible is presentational: it accepts content blocks only — `markdown` (including fenced code), `html`, `image`, `video`, `callout`, and `divider`. Interactive steps and containers (`section`, `collapsible`, `conditional`) are rejected, so a collapsible never carries completion state. To gate interactive steps, use a `section`.

> A `section` cannot be nested inside another `section`, whether directly or through a `conditional` or `assistant` block. Validation rejects it and names the offending block. A `conditional` inside a section is allowed.

#### Conditional Block

Shows different content based on runtime condition evaluation. Conditions use the same syntax as requirements (e.g., `has-datasource:prometheus`, `is-admin`). When ALL conditions pass, the `whenTrue` branch is shown; a confirmed failed condition selects `whenFalse`. An unavailable or invalid check does not select a new branch: the last confirmed branch stays visible, or a retry control appears if no branch has resolved yet.

```json
{
  "type": "conditional",
  "conditions": ["has-datasource:prometheus"],
  "description": "Show Prometheus-specific content or fallback",
  "whenTrue": [
    {
      "type": "markdown",
      "content": "Great! You have Prometheus configured. Let's write some PromQL queries."
    }
  ],
  "whenFalse": [
    {
      "type": "markdown",
      "content": "You'll need to set up a Prometheus data source first."
    },
    {
      "type": "interactive",
      "action": "navigate",
      "reftarget": "/connections/datasources/new",
      "content": "Click here to add a data source."
    }
  ]
}
```

| Field                    | Type                      | Required | Default    | Description                                                      |
| ------------------------ | ------------------------- | -------- | ---------- | ---------------------------------------------------------------- |
| `conditions`             | string[]                  | ✅       | —          | Conditions to evaluate (requirement syntax, plus `!` and `\|\|`) |
| `whenTrue`               | JsonBlock[]               | ✅       | —          | Blocks shown when ALL conditions pass                            |
| `whenFalse`              | JsonBlock[]               | ✅       | —          | Blocks shown when ANY condition fails                            |
| `description`            | string                    | ❌       | —          | Author note (not shown to users)                                 |
| `display`                | `"inline"` \| `"section"` | ❌       | `"inline"` | Display mode for the branch content                              |
| `whenTrueSectionConfig`  | ConditionalSectionConfig  | ❌       | —          | Section config for the pass branch (when display is section)     |
| `whenFalseSectionConfig` | ConditionalSectionConfig  | ❌       | —          | Section config for the fail branch (when display is section)     |

**Display Modes:**

| Mode      | Behavior                                                                 |
| --------- | ------------------------------------------------------------------------ |
| `inline`  | Content renders directly without wrapper (default)                       |
| `section` | Content wrapped with section styling, collapse controls, and "Do" button |

Within a section, active inline branch steps participate in the section's sequence, resume, and reset. Switching a branch preserves previously completed steps and cancels any section run that was using the old branch. Give each conditional a unique `id`; section-display branches use it to keep their state separate.

**Condition expressions:**

Every entry of `conditions` must pass for `whenTrue` to show. Only here, an entry can also:

- **Negate a requirement** with a leading `!`: `"!exists:[data-testid='checks empty-state']"` passes while the element is absent.
- **Offer alternatives** with `||`: `"on-page:/explore || on-page:/drilldown"` passes when either does. Each alternative can be negated.

In a step’s `requirements`, `objectives` and `verify`, each value remains a single check. For example, `coda-exit-zero:test -f /a || test -f /b` keeps the entire command.

In a conditional, commands and resource names can contain literal pipes. Put `coda-exit-zero:`, `has-dashboard-named:`, `has-datasource:`, `datasource-configured:`, `has-plugin:` and `plugin-enabled:` last when using alternatives. They consume the rest of the entry literally. For example, `is-admin || has-datasource:Prod || Staging` checks for an admin or a data source named `Prod || Staging`.

For guide answers and section IDs, use spaces around `||` before the next check, as in `var-ready:true || section-completed:intro`. Both `var-choice:a||b` and `var-choice:Prod || Staging` compare a single answer because neither contains a spaced operator followed by a recognized check.

Keep `var-` and `section-completed:` alternatives separate from page and session checks. The reader evaluates guide answers locally, and the paired Grafana tab evaluates page checks. Use separate array entries when both must pass.

Negation only reverses a definite result. A failed lookup cannot satisfy `!has-dashboard-named:X`, and an invalid selector cannot satisfy a negated element check.

To test an element other than the conditional's `reftarget`, or several elements, use `exists:<selector>` in place of `exists-reftarget`. See the [requirements reference](requirements-reference.md#existsselector).

Older readers can reject guides that use `!`, `||` or `exists:` during validation, or silently show the wrong branch. For example, an older reader can interpret `on-page:/explore || on-page:/dashboards` as a single path. Wait until all target readers support these operators before publishing a guide that uses them.

**Branch locking:**

A conditional re-evaluates when the page changes, when Grafana navigates, and when a step completes. Once the learner completes a step in the visible branch, that branch stays visible even if its condition stops holding, so the remaining steps do not disappear when a step changes the page. Resetting the section releases it. A branch with no completed step still switches freely.

A section whose items all render nothing, for example because every item is a conditional showing an empty branch, is hidden until one of them has content.

Conditions describe current state, not a saved outcome. Use step `objectives` or `verify` to establish outcomes such as a saved configuration. A selector disappearing after navigation does not prove that a save succeeded. Keep page-readiness checks separate from resource-existence checks when absence on the wrong page would be misleading.

**Section Display Mode:**

When `display` is `"section"`, each branch can have its own section configuration:

```json
{
  "type": "conditional",
  "conditions": ["has-datasource:loki"],
  "display": "section",
  "whenTrueSectionConfig": {
    "title": "Explore your logs",
    "objectives": ["has-datasource:loki"]
  },
  "whenFalseSectionConfig": {
    "title": "Set up Loki",
    "requirements": ["is-admin"]
  },
  "whenTrue": [
    {
      "type": "interactive",
      "action": "navigate",
      "reftarget": "/explore",
      "content": "Open Explore to query your logs."
    }
  ],
  "whenFalse": [
    {
      "type": "markdown",
      "content": "You need to configure Loki before exploring logs."
    }
  ]
}
```

**ConditionalSectionConfig:**

| Field          | Type     | Description                               |
| -------------- | -------- | ----------------------------------------- |
| `title`        | string   | Section title for this branch             |
| `requirements` | string[] | Requirements that must be met             |
| `objectives`   | string[] | Conditions that auto-complete the section |

**Multiple Conditions:**

All conditions must pass for `whenTrue` to be shown:

```json
{
  "type": "conditional",
  "conditions": ["has-datasource:prometheus", "has-feature:alerting", "is-editor"],
  "whenTrue": [
    {
      "type": "markdown",
      "content": "You're ready to create Prometheus alerting rules!"
    }
  ],
  "whenFalse": [
    {
      "type": "markdown",
      "content": "You need Prometheus, alerting enabled, and editor permissions."
    }
  ]
}
```

#### Multistep Block

Executes multiple actions **automatically** when user clicks "Do it".

```json
{
  "type": "multistep",
  "content": "This will automatically navigate to Explore and open the query editor.",
  "requirements": ["navmenu-open"],
  "skippable": true,
  "steps": [
    {
      "action": "button",
      "reftarget": "a[href='/explore']",
      "tooltip": "Navigating to Explore..."
    },
    {
      "action": "highlight",
      "reftarget": "[data-testid='query-editor']",
      "tooltip": "This is the query editor!"
    }
  ]
}
```

| Field          | Type       | Required | Description                       |
| -------------- | ---------- | -------- | --------------------------------- |
| `content`      | string     | ✅       | Description shown to user         |
| `steps`        | JsonStep[] | ✅       | Sequence of steps to execute      |
| `requirements` | string[]   | ❌       | Requirements for the entire block |
| `objectives`   | string[]   | ❌       | Conditions that auto-complete it  |
| `skippable`    | boolean    | ❌       | Allow skipping                    |

Individual steps accept `targetstate` too, and a sequence is where toggles bite
hardest — one blind click part-way through can remove the target the next step
needs:

```json
{
  "type": "multistep",
  "content": "Open the edit sidebar and add a panel.",
  "steps": [
    {
      "action": "highlight",
      "reftarget": "button[data-testid='data-testid Dashboard Sidebar new button']",
      "targetstate": "true"
    },
    {
      "action": "highlight",
      "reftarget": "div[data-testid='data-testid sidebar add new panel']"
    }
  ]
}
```

#### Guided block

Highlights elements and **waits for user** to perform actions.

```json
{
  "type": "guided",
  "content": "Follow along by clicking each highlighted element.",
  "stepTimeout": 30000,
  "completeEarly": true,
  "requirements": ["navmenu-open"],
  "steps": [
    {
      "action": "highlight",
      "reftarget": "a[href='/dashboards']",
      "tooltip": "Click Dashboards to continue..."
    },
    {
      "action": "highlight",
      "reftarget": "button[aria-label='New dashboard']",
      "tooltip": "Now click New to create a dashboard"
    }
  ]
}
```

| Field           | Type       | Required | Description                                                                     |
| --------------- | ---------- | -------- | ------------------------------------------------------------------------------- |
| `content`       | string     | ✅       | Description shown to user                                                       |
| `steps`         | JsonStep[] | ✅       | Sequence of steps for user to perform; excludes `navigate` and `popout` actions |
| `stepTimeout`   | number     | ❌       | Block setting applied to each action (default 120000 ms)                        |
| `completeEarly` | boolean    | ❌       | Persist completion from the final action signal                                 |
| `requirements`  | string[]   | ❌       | Requirements for the block                                                      |
| `objectives`    | string[]   | ❌       | Conditions that auto-complete it                                                |
| `skippable`     | boolean    | ❌       | Allow skipping                                                                  |

Steps accept `targetstate` here too, with the meaning adjusted for a step the
user performs: a control already in the requested state completes immediately
instead of asking the user to click it. Without that, the guide would tell
someone to click a toggle that is already correct, and their click would move it
the wrong way.

`completeEarly` does not skip guided actions or complete the block before its
final action. For a final `button` or `highlight` action, click activation stores
completion during capture. Activation can match the target or its proximity
fallback. The application click handler runs after capture-phase completion work.
A final action without click activation stores completion after its result. This
rule includes a satisfied `targetstate`. Cancellation, timeout, or error does not
store completion.

`InteractiveGuided` owns the idempotent completion write and completion
callbacks. `GuidedHandler` owns listeners, timeouts, connectivity intervals, the
overlay, click ordering, and cleanup.

#### Quiz Block

Knowledge assessment with single or multiple choice questions.

```json
{
  "type": "quiz",
  "question": "Which query language does Prometheus use?",
  "completionMode": "correct-only",
  "choices": [
    { "id": "a", "text": "SQL", "hint": "SQL is used by traditional databases, not Prometheus." },
    { "id": "b", "text": "PromQL", "correct": true },
    { "id": "c", "text": "GraphQL", "hint": "GraphQL is an API query language, not for metrics." },
    { "id": "d", "text": "LogQL", "hint": "LogQL is for Loki logs, not Prometheus metrics." }
  ]
}
```

| Field            | Type         | Required | Default          | Description                                                                 |
| ---------------- | ------------ | -------- | ---------------- | --------------------------------------------------------------------------- |
| `question`       | string       | ✅       | —                | Question text (supports markdown)                                           |
| `choices`        | QuizChoice[] | ✅       | —                | Answer choices (see below)                                                  |
| `multiSelect`    | boolean      | ❌       | `false`          | Allow multiple answers (checkboxes vs radio)                                |
| `completionMode` | string       | ❌       | `"correct-only"` | `"correct-only"` or `"max-attempts"`                                        |
| `maxAttempts`    | number       | ❌       | `3`              | Attempts before revealing answer (max-attempts)                             |
| `requirements`   | string[]     | ❌       | —                | Requirements for this quiz                                                  |
| `skippable`      | boolean      | ❌       | `false`          | Allow skipping                                                              |
| `shuffle`        | boolean      | ❌       | `true`           | Randomize choice display order. Set to `false` to render in authored order. |

**Choice Structure:**

| Field     | Type    | Required | Description                                                                                                             |
| --------- | ------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `id`      | string  | ✅       | Choice identifier (e.g., "a", "b", "c")                                                                                 |
| `text`    | string  | ✅       | Choice text (supports markdown)                                                                                         |
| `correct` | boolean | ❌       | Is this a correct answer?                                                                                               |
| `hint`    | string  | ❌       | Hint shown when this wrong choice is selected                                                                           |
| `pinned`  | boolean | ❌       | When the quiz is shuffled, keep this choice at its authored index. Useful for "All of the above" / "None of the above". |

**Completion Modes:**

| Mode           | Behavior                                                |
| -------------- | ------------------------------------------------------- |
| `correct-only` | Quiz completes only when user selects correct answer(s) |
| `max-attempts` | After `maxAttempts` wrong tries, reveals correct answer |

**Multi-Select Example:**

```json
{
  "type": "quiz",
  "question": "Which of these are valid Grafana data sources? (Select all that apply)",
  "multiSelect": true,
  "choices": [
    { "id": "a", "text": "Prometheus", "correct": true },
    { "id": "b", "text": "Microsoft Word", "hint": "Word is not a data source!" },
    { "id": "c", "text": "Loki", "correct": true },
    { "id": "d", "text": "InfluxDB", "correct": true }
  ]
}
```

**Shuffle and Pinned Choices:**

By default, quiz choices are shuffled on each view to prevent learners from memorizing answer positions. Authors can opt out at the block level, or pin individual choices to their authored index — useful for "All of the above" / "None of the above" answers that must stay in a specific slot.

```json
{
  "type": "quiz",
  "question": "Which Grafana data source uses PromQL?",
  "choices": [
    { "id": "a", "text": "Loki" },
    { "id": "b", "text": "Prometheus", "correct": true },
    { "id": "c", "text": "Tempo" },
    { "id": "d", "text": "All of the above", "pinned": true, "hint": "Only one is correct." }
  ]
}
```

To preserve the authored order across all renders (e.g., when ordering matters pedagogically), set `shuffle: false`:

```json
{
  "type": "quiz",
  "question": "Order matters here — pick the lowest tier.",
  "shuffle": false,
  "choices": [
    { "id": "a", "text": "Free", "correct": true },
    { "id": "b", "text": "Pro" },
    { "id": "c", "text": "Advanced" },
    { "id": "d", "text": "Enterprise" }
  ]
}
```

**Blocking Behavior:**

When a quiz is inside a section, subsequent steps automatically show "Complete previous step" until the quiz is completed. This enforces learning progression.

#### Input Block

Collects user responses that can be stored as variables and used elsewhere in the guide. Variables can be referenced in content using `{{variableName}}` syntax or checked as requirements using `var-variableName:value` syntax.

```json
{
  "type": "input",
  "prompt": "What is the name of your Prometheus data source?",
  "inputType": "text",
  "variableName": "prometheusName",
  "placeholder": "e.g., prometheus-main",
  "required": true,
  "pattern": "^[a-zA-Z][a-zA-Z0-9-]*$",
  "validationMessage": "Name must start with a letter and contain only letters, numbers, and dashes"
}
```

| Field               | Type                                      | Required | Default | Description                                                                                                                                                                       |
| ------------------- | ----------------------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`            | string                                    | ✅       | —       | Question/instruction shown to user (supports markdown)                                                                                                                            |
| `inputType`         | `"text"` \| `"boolean"` \| `"datasource"` | ✅       | —       | Input type: text field, checkbox, or datasource picker                                                                                                                            |
| `variableName`      | string                                    | ✅       | —       | Identifier for storing/referencing the response                                                                                                                                   |
| `format`            | `"http-origin"` \| `"http-url"`           | ❌       | —       | For text inputs: normalize a website URL or derive its origin. Accepts bare hosts and surrounding whitespace; rejects credentials and non-HTTP schemes. Maximum 2,048 characters. |
| `placeholder`       | string                                    | ❌       | —       | Placeholder text for text input                                                                                                                                                   |
| `checkboxLabel`     | string                                    | ❌       | —       | Label for boolean checkbox                                                                                                                                                        |
| `defaultValue`      | string \| boolean                         | ❌       | —       | Default value for the input                                                                                                                                                       |
| `required`          | boolean                                   | ❌       | `false` | Whether a response is required to proceed                                                                                                                                         |
| `pattern`           | string                                    | ❌       | —       | Regex pattern for text validation                                                                                                                                                 |
| `validationMessage` | string                                    | ❌       | —       | Custom message shown when validation fails                                                                                                                                        |
| `datasourceFilter`  | string                                    | ❌       | —       | Filter datasources by type (e.g., `"prometheus"`). Only for `"datasource"` inputType                                                                                              |
| `requirements`      | string[]                                  | ❌       | —       | Honoured only on a blocking data check; inert on every other input (see below)                                                                                                    |
| `skippable`         | boolean                                   | ❌       | `false` | Whether this input can be skipped                                                                                                                                                 |

Data check fields, all for `"datasource"` inputType only. `dataCheckQuery` is what enables the check; the rest are rejected without it.

| Field                     | Type    | Required | Default  | Description                                                              |
| ------------------------- | ------- | -------- | -------- | ------------------------------------------------------------------------ |
| `dataCheckQuery`          | string  | ❌       | —        | Query run against the picked data source. Its presence enables the check |
| `dataCheckFailureMessage` | string  | ❌       | —        | Message shown when the check finds no data                               |
| `dataCheckTimeFrom`       | string  | ❌       | `now-1h` | Check query range start                                                  |
| `dataCheckTimeTo`         | string  | ❌       | `now`    | Check query range end                                                    |
| `dataCheckBlocking`       | boolean | ❌       | `false`  | Make a failing check hold the section up                                 |

**Text Input Example:**

```json
{
  "type": "input",
  "prompt": "Enter the URL of your Prometheus server:",
  "inputType": "text",
  "variableName": "prometheusUrl",
  "placeholder": "http://localhost:9090",
  "required": true,
  "pattern": "^https?://",
  "validationMessage": "URL must start with http:// or https://"
}
```

**Boolean (Checkbox) Example:**

```json
{
  "type": "input",
  "prompt": "Before continuing, please confirm you understand the requirements.",
  "inputType": "boolean",
  "variableName": "policyAccepted",
  "checkboxLabel": "I understand and accept the terms",
  "required": true
}
```

**Datasource Picker Example:**

```json
{
  "type": "input",
  "prompt": "Select the Prometheus data source you want to use for this guide:",
  "inputType": "datasource",
  "variableName": "selectedDatasource",
  "datasourceFilter": "prometheus",
  "required": true
}
```

When `inputType` is `"datasource"`, the block renders a datasource picker dropdown. The `datasourceFilter` property limits the list to datasources of a specific type. The stored value is the data source **name**, not its uid, which is what `{{variable}}` substitution and reftarget selectors match against.

**Data check:**

A guide can teach "build a panel showing container CPU", the user can follow every step against an instance with no container metrics, and end with an empty panel and no idea why. Adding `dataCheckQuery` to a datasource picker lets the user confirm up front that the data is really there:

```json
{
  "type": "input",
  "id": "check-container-metrics",
  "prompt": "Pick the data source holding your container metrics.",
  "inputType": "datasource",
  "variableName": "metricsDatasource",
  "datasourceFilter": "prometheus",
  "dataCheckQuery": "container_cpu_usage_seconds_total",
  "dataCheckFailureMessage": "No container CPU metrics here. Pick a data source scraping cAdvisor or kubelet.",
  "dataCheckTimeFrom": "now-6h",
  "dataCheckBlocking": true,
  "skippable": true
}
```

The check runs **only when the user presses the button** — never on a polling cadence. A requirements token would be re-evaluated by several independent timers, which on a metered backend is billable.

`dataCheckBlocking` is the one thing that changes the block's behaviour in a guide:

| `dataCheckBlocking` | The block is                | A failing check                                                    |
| ------------------- | --------------------------- | ------------------------------------------------------------------ |
| unset (default)     | passive, like any input     | reports what it found; the user carries on                         |
| `true`              | a tracked, completable step | holds the section up until it passes, or is skipped if `skippable` |

Turn blocking on deliberately. It makes the block count toward the section's step total, so an author who cannot guarantee the data exists on every instance should pair it with `skippable`.

Only Prometheus, Loki, Tempo, and Pyroscope can be queried. If the user picks a data source of any other type, the block says so instead of offering the button rather than silently passing. Pyroscope queries are written as `<profileTypeId>|<labelSelector>`.

Every check aborts after 15 seconds. Result size is capped at 100 wherever the query type honours it — Tempo's `limit`, Loki's `maxLines` — but a Prometheus instant query takes no `step`, so its cost is series cardinality, which nothing here caps. Keep the query selective: `{__name__=~".+"}` is one unbounded high-cardinality query against whatever tenant the user picked. `dataCheckTimeFrom` / `dataCheckTimeTo` are defaults, not bounds; nothing rejects `now-10y`.

`dataCheckFailureMessage` is shown **only** when the query ran and came back empty. A timeout, a permissions error, or a broken data source reports the underlying error instead — a user told their metric is missing might go looking for the wrong problem, or skip a blocking step believing the data is genuinely absent. Write the message for the empty-result case and let the error path speak for itself.

A blocking check **must** carry an explicit `id`, and **must not** carry a `defaultValue`; validation rejects either. A gating check writes durable completion, so the data source has to be one the user chose — a seeded pick could complete a step against a data source they never saw. An advisory check honours `defaultValue` as usual. The id becomes the step id that completion is stored against, so a generated one would orphan a user's progress the next time the guide is edited. An advisory check needs no id — it is not a tracked step.

`requirements` on an input block is honoured **only** when `dataCheckBlocking` is set. On every other input — text, boolean, and an advisory datasource picker — the field validates, parses, and then does nothing: the block always renders and always accepts a response. Do not use it to gate a plain input.

**Using Variables:**

Once a response is collected, it can be used in two ways:

1. **In content** — Use `{{variableName}}` syntax for dynamic text:

```json
{
  "type": "markdown",
  "content": "Your data source **{{prometheusName}}** is now configured at `{{prometheusUrl}}`."
}
```

2. **In requirements** — Use `var-variableName:value` to gate content:

```json
{
  "type": "section",
  "title": "Advanced configuration",
  "requirements": ["var-policyAccepted:true"],
  "blocks": [...]
}
```

See the [Variable Substitution](#variable-substitution) section for more details.

#### Assistant Block

Wraps child blocks with AI-powered customization capabilities. Each child block gets a "Customize" button that uses Grafana Assistant to adapt content to the user's actual environment (datasources, metrics, etc.).

````json
{
  "type": "assistant",
  "assistantId": "prom-queries",
  "assistantType": "query",
  "blocks": [
    {
      "type": "markdown",
      "content": "Here's a sample PromQL query:\n\n```promql\nrate(http_requests_total[5m])\n```"
    },
    {
      "type": "interactive",
      "action": "formfill",
      "reftarget": "textarea[data-testid='query-editor']",
      "targetvalue": "rate(http_requests_total[5m])",
      "content": "Enter this query in the editor."
    }
  ]
}
````

| Field           | Type                                            | Required | Description                                                            |
| --------------- | ----------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| `assistantId`   | string                                          | ❌       | Unique ID prefix for wrapped elements (auto-generated if not provided) |
| `assistantType` | `"query"` \| `"config"` \| `"code"` \| `"text"` | ❌       | Type of content - affects AI prompts and customization behavior        |
| `blocks`        | JsonBlock[]                                     | ✅       | Child blocks to wrap with assistant functionality                      |

**Assistant Types:**

| Type     | Use Case                                       |
| -------- | ---------------------------------------------- |
| `query`  | PromQL, LogQL, or other query language content |
| `config` | Configuration snippets (YAML, JSON, etc.)      |
| `code`   | Code examples that may need adaptation         |
| `text`   | General text content                           |

**AssistantProps on Individual Blocks:**

Instead of using a wrapper block, you can enable AI customization directly on `markdown` and `interactive` blocks:

````json
{
  "type": "markdown",
  "content": "Try this query:\n\n```promql\nsum(rate(http_requests_total[5m])) by (status_code)\n```",
  "assistantEnabled": true,
  "assistantId": "http-query-example",
  "assistantType": "query"
}
````

| Field              | Type                                            | Description                                                             |
| ------------------ | ----------------------------------------------- | ----------------------------------------------------------------------- |
| `assistantEnabled` | boolean                                         | Enable AI customization for this block                                  |
| `assistantId`      | string                                          | Unique ID for localStorage persistence (auto-generated if not provided) |
| `assistantType`    | `"query"` \| `"config"` \| `"code"` \| `"text"` | Type of content for AI prompts                                          |

When `assistantEnabled` is `true`, the block displays a "Customize" button that invokes Grafana Assistant to adapt the content based on the user's configured datasources and environment.

---

#### Code Block

A code snippet with copy-to-clipboard and (in supported contexts) an Insert button that types the code into a Grafana Monaco editor.

```json
{
  "type": "code-block",
  "content": "Try this PromQL query:",
  "code": "rate(http_requests_total[5m])",
  "language": "promql",
  "reftarget": "textarea.inputarea"
}
```

| Field          | Type     | Required | Description                                                            |
| -------------- | -------- | -------- | ---------------------------------------------------------------------- |
| `content`      | string   | ❌       | Markdown description shown above the code block                        |
| `code`         | string   | ✅       | The code snippet                                                       |
| `language`     | string   | ❌       | Syntax highlighting language (e.g., `promql`, `logql`, `yaml`, `json`) |
| `reftarget`    | string   | ✅       | Verified CSS selector of the target Monaco editor                      |
| `requirements` | string[] | ❌       | Conditions that must be met for this step                              |
| `objectives`   | string[] | ❌       | Conditions that auto-complete this step when already satisfied         |
| `skippable`    | boolean  | ❌       | Allow skipping                                                         |
| `hint`         | string   | ❌       | Hint shown when step cannot be completed                               |

#### Terminal Block

A shell command shown with copy-to-clipboard and an "Execute" button that runs the command in the Coda terminal panel.

```json
{
  "type": "terminal",
  "content": "Install nginx:",
  "command": "sudo apt-get install -y nginx"
}
```

| Field          | Type     | Required | Description                                                 |
| -------------- | -------- | -------- | ----------------------------------------------------------- |
| `content`      | string   | ✅       | Markdown description shown above the command                |
| `command`      | string   | ✅       | The shell command                                           |
| `requirements` | string[] | ❌       | Conditions that must be met (commonly `is-terminal-active`) |
| `skippable`    | boolean  | ❌       | Allow skipping                                              |
| `hint`         | string   | ❌       | Hint shown when step cannot be completed                    |

Terminal blocks only render in the docs panel when the administrator has enabled the Coda terminal integration.

#### Terminal Connect Block

A button that provisions a sandbox VM (via Coda) and opens a terminal panel inside the docs panel.

```json
{
  "type": "terminal-connect",
  "content": "Connect to an nginx sandbox to follow along:",
  "buttonText": "Connect to nginx sandbox",
  "vmTemplate": "vm-aws-sample-app",
  "vmApp": "nginx"
}
```

| Field         | Type   | Default             | Description                                                                                                                                                                                                                            |
| ------------- | ------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content`     | string | —                   | Markdown description shown above the button                                                                                                                                                                                            |
| `buttonText`  | string | `"Try in terminal"` | Button label                                                                                                                                                                                                                           |
| `vmTemplate`  | string | `""` (→ `vm-aws`)   | VM template to provision                                                                                                                                                                                                               |
| `vmApp`       | string | `""`                | App name for `vm-aws-sample-app`                                                                                                                                                                                                       |
| `vmScenario`  | string | `""`                | On an SDK stack: `grafana/<repository>@<full commit hash>:<directory>`, a workload at a pinned commit, with no `vmTemplate` needed. The step completes when the workload is ready. Otherwise a scenario ID for `vm-aws-alloy-scenario` |
| `credentials` | array  | omitted             | Legacy; accepted for backward compatibility and ignored                                                                                                                                                                                |

Inside a section the block gates on sequential position (`isEligibleForChecking`), which is a behavior change: a published guide with a `terminal-connect` step after any other step now shows "Complete previous step" where it previously offered the connect button unconditionally. The block takes no `requirements` or `skippable`, so position is its only gate and a blocked step offers no skip: the learner has to complete the step before it.

Published guides may still carry `credentials: [{ "tool": "gcx" }]` from the retired gcx setup. The schema still accepts the field, and the block editor preserves it on save, but nothing reads it: the step renders as an ordinary `terminal-connect` step and completes when the terminal connects. It installs no credential and offers no token prompt. Leave it out of new guides.

See [`CODA.md`](../CODA.md) for the full VM template catalog and lifecycle details.

#### Grot Guide block

A choose-your-own-adventure decision tree where each screen offers options that branch to other screens.

```json
{
  "type": "grot-guide",
  "id": "intro-tree",
  "welcome": {
    "title": "Choose your path",
    "body": "Pick the path that best matches your goal.",
    "ctas": [{ "text": "Start", "screenId": "start" }]
  },
  "screens": [
    {
      "type": "question",
      "id": "start",
      "title": "What do you want to do?",
      "options": [
        { "text": "Set up Prometheus", "screenId": "prometheus" },
        { "text": "Set up Loki", "screenId": "loki" }
      ]
    },
    {
      "type": "result",
      "id": "prometheus",
      "title": "Set up Prometheus",
      "body": "Open the connections page to add a Prometheus data source.",
      "links": [{ "title": "Prometheus docs", "linkText": "View documentation", "href": "https://grafana.com/docs" }]
    },
    {
      "type": "result",
      "id": "loki",
      "title": "Set up Loki",
      "body": "Open the connections page to add a Loki data source.",
      "links": [{ "title": "Loki docs", "linkText": "View documentation", "href": "https://grafana.com/docs" }]
    }
  ]
}
```

| Field     | Type                | Required | Description                       |
| --------- | ------------------- | -------- | --------------------------------- |
| `id`      | string              | ❌       | Block ID                          |
| `welcome` | `GrotGuideWelcome`  | ✅       | Welcome copy and entry-point CTAs |
| `screens` | `GrotGuideScreen[]` | ✅       | Question and result screens       |

Welcome CTAs and question options use `{ "text", "screenId" }`; every `screenId` must resolve to a screen. A question screen has `type: "question"` and an `options` array. A result screen has `type: "result"`, markdown `body`, and optional links. The block editor includes a YAML import flow for converting Grot Guide YAML directly into JSON.

##### Graph validation guarantees

A post-schema validation pass analyzes the directed graph of screens:

- **Unreachable screens (`unreachable_screen`, warning)**: Screens defined in `screens` that cannot be reached from any welcome CTA.
- **Duplicate screen IDs (`duplicate_screen_id`, warning)**: Multiple screens sharing the same ID (last-write-wins at runtime).
- **Empty result screens (`empty_result`, warning)**: Reachable result screens that have no `links`, leaving the learner at a dead end.
- **No path to result (`no_result_path`, error)**: Reachable question screens that cannot reach any terminal result screen (soft-lock). Cycles with escape edges to a result remain valid; cycles with no escape path fail with this error.
- **Self-loops (`self_loop`, error)**: An option pointing directly to its enclosing screen ID.
- **Broken screen references (`dangling_screen_ref`) and empty questions (`empty_question`)**: Rejected by the Zod schema.

#### Challenge block

A capture-the-flag style task: a title, a markdown brief, optional progressive hints, and a "Check my work" button that evaluates a single requirement token. The `mode` field picks the execution model, and most of the other fields follow from it.

| Mode         | Behavior                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `"standard"` | Runs against the learner's own Grafana. Nothing is provisioned, and the brief and "Check my work" are available immediately. `successCriteria` is any Pathfinder requirement, such as `has-datasource:prometheus`. |
| `"coda"`     | Provisions a Coda VM with a terminal, runs the setup script, then reveals "Check my work". `successCriteria` is typically `coda-exit-zero:<command>`.                                                              |

`mode` is optional, and it resolves to a different value depending on how the block reaches you:

- **Omitted in JSON** — the runtime treats the block as `"coda"`. Challenges predate `"standard"`, so an existing guide with no `mode` keeps its original Coda behavior.
- **Created in the block editor** — the challenge form writes `mode` explicitly and seeds a brand-new block with `"standard"`, the cheaper authoring path. Opening a legacy block that has no `mode` infers `"coda"`, either from the presence of a VM or setup field or as the safe fallback.

**Always write `mode` explicitly in hand-written JSON.** A challenge with no `mode` resolves to `"coda"` and provisions a VM, which is rarely what an author omitting the field intended. Read the availability note at the end of this section before choosing that path.

Standard mode:

```json
{
  "type": "challenge",
  "mode": "standard",
  "title": "Connect your first data source",
  "brief": "Add a Prometheus data source so the rest of this guide has something to query.",
  "successCriteria": "has-datasource:prometheus",
  "failureMessage": "No Prometheus data source yet — check the connections page.",
  "hintLevels": [
    { "text": "Start from Connections > Data sources." },
    { "text": "The Add new data source button is in the top right." }
  ]
}
```

Coda mode:

```json
{
  "type": "challenge",
  "mode": "coda",
  "title": "Fix the broken scrape config",
  "brief": "The Prometheus config in `/etc/prometheus` has an invalid scrape setting. Repair it so `promtool check config` passes.",
  "vmTemplate": "vm-aws",
  "setupScript": "set -euo pipefail\nsed -i 's/scrape_interval:/scrape_intervall:/' /etc/prometheus/prometheus.yml",
  "successCriteria": "coda-exit-zero:promtool check config /etc/prometheus/prometheus.yml"
}
```

| Field             | Type                     | Required | Default   | Description                                                                        |
| ----------------- | ------------------------ | -------- | --------- | ---------------------------------------------------------------------------------- |
| `mode`            | `"coda"` \| `"standard"` | ❌       | see above | Execution model                                                                    |
| `title`           | string                   | ✅       | —         | Short title shown above the brief                                                  |
| `brief`           | string                   | ✅       | —         | Markdown problem statement                                                         |
| `successCriteria` | string                   | ✅       | —         | Requirement evaluated when the user clicks "Check my work"                         |
| `id`              | string                   | ❌       | —         | Block ID                                                                           |
| `vmTemplate`      | string                   | ❌       | `vm-aws`  | VM template to provision; ignored when `mode` is `"standard"`                      |
| `vmScenario`      | string                   | ❌       | —         | Scenario for the `alloy-scenario` template; ignored when `mode` is `"standard"`    |
| `vmApp`           | string                   | ❌       | —         | App for the `sample-app` template; ignored when `mode` is `"standard"`             |
| `setupScript`     | string                   | ❌       | —         | Bash script run server-side once the VM is ready                                   |
| `setupCommands`   | string[]                 | ❌       | —         | **Deprecated** — bash commands run sequentially server-side; prefer `setupScript`  |
| `hintLevels`      | `{ text: string }[]`     | ❌       | `[]`      | Progressive hints revealed on demand                                               |
| `failureMessage`  | string                   | ❌       | —         | Message shown when the success check fails, replacing the checker's own error text |
| `requirements`    | string[]                 | ❌       | —         | Prerequisite conditions for the challenge                                          |
| `objectives`      | string[]                 | ❌       | —         | Conditions evaluated and surfaced as an informational note                         |
| `skippable`       | boolean                  | ❌       | `false`   | Allow skipping                                                                     |

`requirements` and `skippable` gate challenge execution and offer a skip control using the unified step checker runtime. The block also gates on sequential position (`isEligibleForChecking`), which is a behavior change: a published guide with a challenge after any other step now shows "Complete previous step" where it previously showed "Start challenge" unconditionally. `objectives` are evaluated and surfaced as an informational note, but only `successCriteria` (via Check my work) can complete a challenge.

`hintLevels` is an array of objects, not an array of strings. Each entry is `{ "text": "..." }` with non-empty text, and hints are revealed one at a time in array order. Hints appear only once the challenge is ready to attempt or has failed a check, so a learner stuck waiting on VM provisioning cannot reach them.

`setupScript` and `setupCommands` are not equivalent. The whole `setupScript` string is passed to the remote login shell as a single command with a 120-second budget, so multi-line scripts, heredocs, and control flow all work. Each `setupCommands` entry is a separate remote invocation with its own 30-second budget and no shared shell state, so `cd`, `export`, and heredocs do not carry from one entry to the next; the first non-zero exit abandons the remaining entries.

`setupScript` takes precedence, but only when it is non-empty after trimming — a whitespace-only `setupScript` falls through to `setupCommands`. `setupCommands` is kept only for back-compat: opening a legacy block in the block editor joins the array with newlines into `setupScript` and drops `setupCommands` on save, so a block migrates the first time an author edits it. Write `setupScript` in new content.

Switching a challenge from `"coda"` to `"standard"` in the block editor discards `setupScript` along with the VM fields, and switching back does not restore it. Copy the script out first if you might need it again.

Coda mode is gated on two settings at once: the plugin's Coda-terminal setting, and per-user dev mode for the user viewing the guide. Both must be on, so coda mode is currently a development-only path rather than something an administrator turns on for everyone. When the gate is closed the block neither errors nor hides — it sits on "Provisioning challenge VM…" indefinitely, offering only a Cancel button ([#1541](https://github.com/grafana/grafana-pathfinder-app/issues/1541)). Because a challenge with no `mode` resolves to `"coda"`, an omitted `mode` is the most common way to reach that state. `"standard"` mode has no such dependency and works on every stack.

#### Snippet reference block

A pointer to a published snippet. The renderer never sees this block — the guide schema accepts `snippet-ref`, and every ref is expanded after validation and before render, splicing the referenced snippet's blocks in at the ref's position. A guide therefore picks up the snippet's published content on every load, subject to a short cache: successful resolutions are held for five minutes, so a republished snippet can take that long to appear. Failed resolutions are not cached, so a broken ref is retried on every load.

```json
{
  "type": "snippet-ref",
  "snippetId": "connect-prometheus-data-source"
}
```

| Field       | Type   | Required | Description                                                                                                             |
| ----------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `snippetId` | string | ✅       | Upstream snippet ID, resolved after validation and before render. Must be kebab-case: `^[a-z0-9]([a-z0-9-]*[a-z0-9])?$` |
| `id`        | string | ❌       | Stable identifier for this snippet-ref instance                                                                         |

A ref may sit at the top level of `blocks`, or nested inside a `section`, a `conditional` (in either `whenTrue` or `whenFalse`), or an `assistant`. It may not sit inside a `collapsible` — that container holds content blocks only, and the schema rejects a ref there.

Snippets cannot reference other snippets. The snippet schema rejects `snippet-ref` at every supported nesting depth, so a snippet body may contain any other block type but never a ref.

If a ref cannot be resolved — unknown ID, catalog fetch failure — it is replaced with an inert markdown placeholder naming the snippet ID and an error code. The guide still renders, but nothing interactive appears in the ref's place.

---

### Block Types Summary

| Block Type         | Category    | Description                                                                     |
| ------------------ | ----------- | ------------------------------------------------------------------------------- |
| `markdown`         | Content     | Formatted text with headings, lists, code, tables                               |
| `divider`          | Content     | Horizontal separator between adjacent guide sections                            |
| `html`             | Content     | Raw HTML for migration/custom content                                           |
| `image`            | Content     | Embedded images with optional dimensions                                        |
| `video`            | Content     | YouTube, Vimeo, or native HTML5 video embeds                                    |
| `code-block`       | Content     | Code snippet with copy and Monaco-editor insert                                 |
| `callout`          | Content     | Labeled, colored box for calling out anything you want to set apart             |
| `section`          | Structure   | Container for grouped interactive steps with "Do Section"                       |
| `collapsible`      | Structure   | Hides nested content behind a toggle                                            |
| `conditional`      | Structure   | Shows different content based on runtime conditions                             |
| `assistant`        | Structure   | Wraps blocks with AI-powered customization                                      |
| `interactive`      | Interactive | Single-action step (highlight, button, formfill, navigate, hover, noop, popout) |
| `multistep`        | Interactive | Automated sequence of actions                                                   |
| `guided`           | Interactive | User-performed sequence with detection                                          |
| `terminal`         | Interactive | A shell command with copy and execute (requires Coda terminal)                  |
| `terminal-connect` | Interactive | Button that provisions a sandbox VM and opens a terminal panel                  |
| `challenge`        | Interactive | Task with hints and a "Check my work" success check                             |
| `grot-guide`       | Interactive | Choose-your-own-adventure decision tree                                         |
| `quiz`             | Assessment  | Knowledge check with single/multiple choice                                     |
| `input`            | Assessment  | Collects user responses as variables                                            |
| `snippet-ref`      | Reusable    | Expands a published snippet in place before render                              |

---

### Step Structure

Steps used in `multistep` and `guided` blocks share this structure. One field
differs by parent: `guided` accepts a narrower set of actions than `multistep`
does — see [Actions a guided step accepts](#actions-a-guided-step-accepts).

```json
{
  "action": "highlight",
  "reftarget": "selector",
  "targetvalue": "value for formfill",
  "requirements": ["step-requirement"],
  "tooltip": "Tooltip shown during multistep execution",
  "description": "Description shown in guided steps panel",
  "skippable": true,
  "formHint": "Hint for formfill validation",
  "validateInput": false
}
```

| Field             | Type     | Required | Default             | Description                                                                                                                            |
| ----------------- | -------- | -------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `action`          | string   | ✅       | —                   | Action type: `highlight`, `button`, `formfill`, `navigate`, `hover`, `noop`, `popout`. `guided` blocks exclude `navigate` and `popout` |
| `reftarget`       | string   | ✅\*     | —                   | Selector or text (\*optional for `noop` and `popout`)                                                                                  |
| `targetvalue`     | string   | ❌       | —                   | Value for `formfill` actions (supports regex patterns)                                                                                 |
| `requirements`    | string[] | ❌       | —                   | Requirements for this specific step                                                                                                    |
| `tooltip`         | string   | ❌       | —                   | Tooltip shown during multistep execution                                                                                               |
| `description`     | string   | ❌       | —                   | Description shown in guided steps panel                                                                                                |
| `skippable`       | boolean  | ❌       | `false`             | Whether this step can be skipped (guided only)                                                                                         |
| `formHint`        | string   | ❌       | —                   | Hint shown when form validation fails                                                                                                  |
| `validateInput`   | boolean  | ❌       | `false`             | Require input to match `targetvalue` pattern                                                                                           |
| `lazyRender`      | boolean  | ❌       | `false`             | Enable progressive scroll discovery for virtualized containers                                                                         |
| `scrollContainer` | string   | ❌       | `".scrollbar-view"` | CSS selector for the scroll container when `lazyRender` is enabled                                                                     |

**Note:** The `tooltip` property is primarily used in `multistep` blocks (shown during automated execution), while `description` is used in `guided` blocks (shown in the steps panel as instructions for the user).

#### Actions a guided step accepts

A `guided` step waits for the reader to act and then detects that they did, so
it only accepts actions that produce a detectable interaction:

| Action      | `multistep` | `guided` |
| ----------- | ----------- | -------- |
| `highlight` | ✅          | ✅       |
| `button`    | ✅          | ✅       |
| `formfill`  | ✅          | ✅       |
| `hover`     | ✅          | ✅       |
| `noop`      | ✅          | ✅       |
| `navigate`  | ✅          | ❌       |
| `popout`    | ✅          | ❌       |

The shared step schema accepts `navigate` and `popout`. Inside a `guided` block,
shared guide validation rejects them. The CLI and editor lint report an error,
and the editor blocks GitHub PR preparation. The picker hides both actions
for new guided steps. You can still import and resave a legacy step to repair it.
The runtime parser loads it, but the guided handler skips it if skippable
or reports an error.

Use a separate `interactive` block
for the action, or move the step into a `multistep` block, which performs its
steps automatically.

---

## Requirements

Requirements control when interactive elements are accessible. Common requirements:

| Requirement               | Description                                           |
| ------------------------- | ----------------------------------------------------- |
| `navmenu-open`            | Navigation menu must be open                          |
| `is-admin`                | User must have admin role                             |
| `is-logged-in`            | User must be authenticated                            |
| `exists-reftarget`        | Target element must exist in DOM                      |
| `on-page:/path`           | User must be on specific page                         |
| `has-datasource:X`        | Specific data source must exist                       |
| `datasource-configured:X` | Specific data source must exist and pass health check |
| `has-plugin:X`            | Specific plugin must be installed                     |
| `plugin-enabled:X`        | Specific plugin must be installed and enabled         |
| `renderer:pathfinder`     | Content only for Pathfinder app context               |

See [requirements-reference.md](./requirements-reference.md) for the complete list.

## Author notes

Use `authorNote` for an optional reminder on a block. Guided and multistep
actions inside a block do not accept this field. Learners do not see the note
in the reader, but anyone with the JSON can read it.

Saving to the backend and finalizing through the authoring MCP strip notes.
**Copy JSON**, **Download JSON** and the editor’s GitHub PR flow keep notes
that are present in the guide. Inspect the JSON and remove any notes before
sharing or publishing it through those paths.

```json
{
  "type": "markdown",
  "content": "Save your changes.",
  "authorNote": "Confirm the wording with the product team."
}
```

---

## Variable Substitution

Variables collected by [Input blocks](#input-block) can be used throughout the guide in two ways:

### Content Substitution

Use `{{variableName}}` syntax to insert variable values into any content string:

```json
{
  "type": "markdown",
  "content": "Your data source **{{datasourceName}}** is configured at `{{datasourceUrl}}`."
}
```

If the variable is not set, `[not set]` is displayed as a fallback.

### Variable Requirements

Use the `var-` prefix in requirements to gate content based on user responses:

```json
{
  "type": "section",
  "title": "Advanced configuration",
  "requirements": ["var-termsAccepted:true"],
  "blocks": [...]
}
```

**Syntax:** `var-{variableName}:{expectedValue}`

| Example                         | Description                           |
| ------------------------------- | ------------------------------------- |
| `var-termsAccepted:true`        | Boolean variable must be `true`       |
| `var-experienceLevel:advanced`  | Text variable must equal `"advanced"` |
| `var-datasourceName:prometheus` | Variable must match specific value    |

### Complete Variable Flow Example

```json
{
  "id": "custom-datasource-guide",
  "title": "Configure your data source",
  "blocks": [
    {
      "type": "input",
      "prompt": "What would you like to name your data source?",
      "inputType": "text",
      "variableName": "dsName",
      "placeholder": "e.g., my-prometheus",
      "required": true
    },
    {
      "type": "input",
      "prompt": "I confirm this data source will be used for production monitoring.",
      "inputType": "boolean",
      "variableName": "isProd",
      "checkboxLabel": "Yes, this is for production"
    },
    {
      "type": "markdown",
      "content": "## Setting up {{dsName}}\n\nLet's configure your new data source."
    },
    {
      "type": "section",
      "title": "Production hardening",
      "requirements": ["var-isProd:true"],
      "blocks": [
        {
          "type": "markdown",
          "content": "Since **{{dsName}}** is for production, let's enable high availability settings."
        }
      ]
    }
  ]
}
```

---

## Complete Example

```json
{
  "id": "dashboard-basics",
  "title": "Dashboard Basics",
  "blocks": [
    {
      "type": "markdown",
      "content": "# Getting Started with Dashboards\n\nIn this guide, you'll learn how to navigate to the dashboards section and create your first dashboard."
    },
    {
      "type": "section",
      "id": "navigation",
      "title": "Navigate to Dashboards",
      "blocks": [
        {
          "type": "interactive",
          "action": "highlight",
          "reftarget": "a[data-testid='data-testid Nav menu item'][href='/dashboards']",
          "requirements": ["navmenu-open"],
          "content": "First, let's find the **Dashboards** section in the navigation menu.",
          "tooltip": "Dashboards contain your visualizations and panels."
        },
        {
          "type": "interactive",
          "action": "button",
          "reftarget": "New",
          "requirements": ["on-page:/dashboards", "exists-reftarget"],
          "skippable": true,
          "content": "Click **New** to start creating a dashboard."
        }
      ]
    },
    {
      "type": "markdown",
      "content": "## Congratulations!\n\nYou've learned the basics of dashboard navigation. Next, try adding panels to your dashboard."
    }
  ]
}
```

---

## Bundling a JSON Guide

To add a JSON guide to the plugin:

1. Create a package directory in `src/bundled-interactives/` (e.g., `src/bundled-interactives/my-guide/`) and place the guide content in `content.json` inside it.
2. Add an entry to `src/bundled-interactives/index.json` with the `filename` pointing to `<dir>/content.json`:

```json
{
  "id": "my-guide",
  "title": "My Guide Title",
  "summary": "A brief description of what this guide covers.",
  "filename": "my-guide/content.json",
  "url": ["/"],
  "targetPlatform": "oss"
}
```

| Field            | Required | Description                                                    |
| ---------------- | -------- | -------------------------------------------------------------- |
| `id`             | ✅       | Unique identifier, matches `bundled:id` URL                    |
| `title`          | ✅       | Display title in the guide list                                |
| `summary`        | ✅       | Brief description shown in the guide list                      |
| `filename`       | ✅       | Path to `content.json` relative to `src/bundled-interactives/` |
| `url`            | ❌       | URL patterns where this guide is recommended                   |
| `targetPlatform` | ❌       | `"oss"` or `"cloud"` to filter by platform                     |

The guide will appear in the homepage list and can be opened via `bundled:my-guide`.

> **Package metadata**: For a richer package with metadata, dependencies, and targeting, add a `manifest.json` alongside `content.json`. See [package authoring](../package-authoring.md) for the full two-file model.

---

## TypeScript Types

All types are exported from `src/types/json-guide.types.ts`:

```typescript
import {
  // Root structure
  JsonGuide,

  // Block union
  JsonBlock,

  // Content blocks
  JsonMarkdownBlock,
  JsonHtmlBlock,
  JsonImageBlock,
  JsonVideoBlock,

  // Structural blocks
  JsonSectionBlock,
  JsonCollapsibleBlock,
  JsonConditionalBlock,
  ConditionalDisplayMode,
  ConditionalSectionConfig,
  JsonAssistantBlock,
  AssistantProps,

  // Interactive blocks
  JsonInteractiveBlock,
  JsonMultistepBlock,
  JsonGuidedBlock,
  JsonInteractiveAction,
  JsonStep,

  // Assessment blocks
  JsonQuizBlock,
  JsonQuizChoice,
  JsonInputBlock,
  JsonTerminalBlock,
  JsonTerminalConnectBlock,
  JsonChallengeBlock,
  JsonCodeBlockBlock,
  JsonGrotGuideBlock,
  JsonSnippetRefBlock,
} from '../types/json-guide.types';
```

Type guards are also available:

```typescript
import {
  isMarkdownBlock,
  isHtmlBlock,
  isImageBlock,
  isVideoBlock,
  isSectionBlock,
  isCollapsibleBlock,
  isConditionalBlock,
  isAssistantBlock,
  isInteractiveBlock,
  isMultistepBlock,
  isGuidedBlock,
  isQuizBlock,
  isInputBlock,
  isTerminalBlock,
  isTerminalConnectBlock,
  isChallengeBlock,
  isCodeBlockBlock,
  isGrotGuideBlock,
  isSnippetRefBlock,
  hasAssistantEnabled,
} from '../types/json-guide.types';
```

**Zod Schemas:**

Runtime validation schemas are available in `src/types/json-guide.schema.ts`:

```typescript
import {
  JsonGuideSchema,
  JsonGuideSchemaStrict,
  JsonBlockSchema,
  CURRENT_SCHEMA_VERSION,
} from '../types/json-guide.schema';
```

The prescriptive coupling checklist and the limits of the automated drift checks are documented in [schema-type coupling rules](../../../.cursor/rules/schema-coupling.mdc). The recursive JSON guide schemas rely on manual paired review plus focused tests; unlike several non-recursive package schemas, they are not declared with `satisfies z.ZodType<T>`.

## See also

- [Authoring interactive guides](./authoring-interactive-journeys.md) — starting point, external repo link, and full reference index
- [Interactive types](./interactive-types.md) — action type details, Show vs Do behavior
- [Selectors reference](./selectors-reference.md) — targeting DOM elements with the enhanced selector engine
- [Requirements reference](./requirements-reference.md) — pre-condition and post-condition system
- [Guided interactions](./guided-interactions.md) — user-performed action mode
- [Where a guide completes](../CUSTOM_GUIDES.md#where-a-guide-completes) — a guide completes at its last interactive block; prose-only guides complete when read to the end

### Website URL inputs

Text input blocks support `format: "http-url"` to store a normalized HTTP(S) URL and `format: "http-origin"` to store only its origin. Both accept a bare hostname (defaulting to HTTPS) or a pasted URL with surrounding whitespace. Paths and queries are preserved for `http-url`; fragments are omitted because they are not sent in HTTP requests. Credentials and non-HTTP schemes are rejected. The input previews the normalized values before saving.

Use `{{appUrl}}` for the full saved URL and `{{appUrl:origin}}` to derive its exact origin for an allowed-origin field. The origin modifier returns the normal missing-value fallback when the response cannot be parsed as an HTTP(S) URL. Keep kiosk and destination input formats identical. These formats apply to JSON-served guides; the current App Platform CRD does not preserve the `format` field.
