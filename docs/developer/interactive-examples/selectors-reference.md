# Selectors reference

How to target DOM elements in interactive guides using the enhanced selector engine.

## Selector strategy

Use this order as authoring advice. The resolver evaluates the selector you supply.

1. **Prefer a known `grafana:` path.** It selects a catalog entry for the Grafana version. An unknown path stays unresolved. Check the resulting attribute, especially when the path resolves to an ARIA label.
2. **Use a stable `data-testid`** when no catalog entry fits. Verify uniqueness. IDs that include translated labels or instance data can change.
3. **Use semantic attributes** such as `href`, `id` or `role` when they identify the control. Scope a common role to a stable parent to avoid matching several controls.
4. **Match structure with `:has()`** if a descendant distinguishes the target. Test again when the component layout changes.
5. **Use visible text only as a last resort in guides without translation sidecars.** A button labelled `Guardar` does not match `Save`. The same risk applies to `aria-label`, `placeholder`, `title`, `:contains()` and `:text()` when the UI translates their values.

When a package ships a [translation sidecar](../../design/I18N.md#71-translation-sidecar-i18nlocalejson), validation rejects plain button text, `:contains()` and `:text()` with `text_dependent_selector`. Use a stable selector instead.

Avoid generated classes and long DOM paths. Even a unique match can disappear when a wrapper or class changes.

### Version-aware `grafana:` selectors

When the element picker recognizes a `data-testid` or `aria-label` from Grafana's E2E selector catalog, it emits a `grafana:` path instead of copying the rendered attribute value:

```text
grafana:components.RefreshPicker.runButton
grafana:pages.Login.username
grafana:components.Breadcrumbs.breadcrumb:Home
```

The final segment after the last colon is the argument for a parameterized selector. At runtime, Pathfinder resolves the path against the running Grafana version and queries both the resolved `data-testid` and `aria-label` forms. Reverse lookup covers both `components.*` and `pages.*`; if an attribute value maps ambiguously to multiple paths, the picker skips `grafana:` and uses its CSS strategies instead. The raw test ID remains available as an alternative selector.

#### A `grafana:` path is only as old as the release that added it

Version-aware means the _value_ follows the running version, not that the selector exists on every version. `resolveSelectors` floors an out-of-range target to the lowest entry in a selector's version map, so a path Grafana added in 13.2 still resolves on a 12.3 stack — to its 13.2 value, which that stack never renders. Nothing throws; the step's `exists-reftarget` simply never passes.

A guide that uses a path newer than the plugin's own `grafanaDependency` floor therefore owes two things:

- `testEnvironment.minVersion` in `manifest.json`, at or above the newest path the guide uses, so E2E routing sends it to a stack that can run it.
- A `min-version:<semver>` requirement on the step or its section, so a user below that floor sees "This feature requires Grafana version X or higher" instead of a step that never unblocks. `minVersion` alone gates nothing at runtime.

`src/validation/bundled-guide-selectors.test.ts` enforces both over every bundled guide, and names the offending token and the release that introduced it when either is missing.

### Generated structural fallbacks

The element picker only uses positional selectors as a last resort:

- A candidate that is not unique is scoped to the nearest stable ancestor with a test ID, a non-generated ID, or a stable `data-*` attribute.
- A bare tag such as `button` is accepted only when a stable ancestor makes the scoped form unique.
- An identity-less wrapper can borrow a stable descendant's identity with `:has()`. The generator prefers unique interactive descendants and tightens the selector with a parent-child relationship or stable ancestor scope until it identifies only the clicked wrapper.
- Primary and alternative selectors pass the same uniqueness and scoping checks. If no stable option exists, the picker can emit a positional fallback that Selector Health marks as structural.

The recorder ignores clicks inside `[data-pathfinder-content="true"]`, which marks Pathfinder's sidebar, floating panel, and full-screen surfaces. Record against the target Grafana UI, not controls inside Pathfinder itself.

## Pseudo-selectors

The enhanced selector engine supports complex CSS selectors including `:has()`, `:contains()`, and the custom `:nth-match()` pseudo-selector.

### `:contains()` -- text matching

Finds elements whose full text content contains the authored text, case-insensitively (jQuery-style selector). Descendant text counts.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "div:contains(\"checkoutservice\")",
  "content": "Highlight the checkout service container"
}
```

### `:text()` -- exact text matching

Finds elements whose full text content, including descendant text, equals the authored text case-insensitively. Use it when `:contains()` would also match a container or another longer label. It remains locale-bound.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "button:text(\"Save\")",
  "content": "Click **Save**"
}
```

### `:has()` -- structural matching

Finds elements that contain specific descendant elements.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "div[data-cy=\"service-card\"]:has(p)",
  "content": "Highlight service cards that have descriptions"
}
```

### Combined `:has()` and `:contains()`

The most powerful pattern: combine structural and text matching for precise targeting.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "div[data-cy=\"wb-list-item\"]:has(p:contains(\"checkoutservice\"))",
  "content": "Highlight the checkout service item"
}
```

```json
{
  "type": "interactive",
  "action": "formfill",
  "reftarget": "div[data-cy=\"service-config\"]:has(button:contains(\"Advanced\")) input[name=\"timeout\"]",
  "targetvalue": "30s",
  "content": "Configure timeout for advanced services"
}
```

### `:nth-match()` -- global occurrence matching (custom)

Finds the Nth occurrence of an element matching the selector **globally across the page**. This is different from `:nth-child()` and `:nth-of-type()`, which only look within a single parent.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "div[data-testid=\"uplot-main-div\"]:nth-match(3)",
  "content": "Highlight the third chart on the page"
}
```

#### Why not `:nth-child()`?

`:nth-child(3)` means "match this element only if it is the 3rd child of its parent." When charts live in separate parent containers, `:nth-child()` fails because each chart is the 1st child of its own parent.

```html
<!-- Each chart is the 1st child of its own parent -- :nth-child(3) matches nothing -->
<div class="parent1">
  <div data-testid="uplot-main-div">First chart</div>
</div>
<div class="parent2">
  <div data-testid="uplot-main-div">Second chart</div>
</div>
<div class="parent3">
  <div data-testid="uplot-main-div">Third chart</div>
</div>
```

#### Quick reference

| Selector             | Meaning                                                     | Use when                                       |
| -------------------- | ----------------------------------------------------------- | ---------------------------------------------- |
| `div:nth-child(3)`   | Element that is the 3rd child of its parent                 | You know the element's position in its parent  |
| `div:nth-of-type(3)` | Element that is the 3rd `div` child of its parent           | You know the position among same-type siblings |
| `div:nth-match(3)`   | The 3rd `div` matching this selector in the entire document | You want the Nth global occurrence             |

Use positive, one-based positions. `:nth-match(-1)` does not select the last element.

### Browser compatibility

The engine tries the browser’s native query first. For complex selectors it can also evaluate supported patterns in JavaScript. Test the full selector in your target browser.

## Common stable selectors

These examples use Grafana 13.3.3 in English. Verify a unique match with the intended role, data source and locale.

### Navigation and core areas

| Component               | Preferred selector                                                | Notes                                                                  |
| ----------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Nav menu item (by href) | `a[data-testid='data-testid Nav menu item'][href='/connections']` | Replace `href` for Connections, Dashboards, Explore, Alerting or Admin |
| Navigation container    | `div[data-testid="data-testid navigation mega-menu"]`             | Check the expanded navigation menu                                     |

### Editor and panel building

| Component                | Preferred selector                                                            | Notes               |
| ------------------------ | ----------------------------------------------------------------------------- | ------------------- |
| Query mode toggle (Code) | `input[data-testid="data-testid radio-button-option code"] + label`           | Switch to Code mode |
| Visualizations tab       | `button[data-testid="data-testid Tab Visualizations"]`                        | Panel editor        |
| Panel title input        | `input[data-testid="data-testid Panel editor option pane field input Title"]` | Edit panel title    |

### Drilldowns (example)

These examples use Metrics Drilldown 3.4.0 with a Prometheus data source. Select a metric before looking for related tabs.

| Component             | Preferred selector                                                                             | Notes                   |
| --------------------- | ---------------------------------------------------------------------------------------------- | ----------------------- |
| Metrics drilldown app | `a[data-testid='data-testid Nav menu item'][href='/a/grafana-metricsdrilldown-app/drilldown']` | Opens app entrypoint    |
| Select metric action  | `button[data-testid="select-action-<metric_name>"]`                                            | Replace `<metric_name>` |
| Related metrics tab   | `button[data-testid="metric-action-tab-related"]`                                              | Tab toggle              |
| Related logs tab      | `button[data-testid="metric-action-tab-logs"]`                                                 | Tab toggle              |

### Buttons by text

Without translation sidecars, a `button` action can use visible text if no stable selector exists. Lookup prefers exact matches to partial matches. **Do it** can click every button in the returned list. For one click, require exactly one match. For example, with four **Save** buttons and one **Save as** button, targeting `Save` clicks all four exact matches and leaves **Save as** untouched.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Add new data source",
  "content": "Click **Add new data source**"
}
```

```json
{ "type": "interactive", "action": "button", "reftarget": "Save & test", "content": "Click **Save & test**" }
```

### Inputs and fields

- Prefer attribute-stable selectors: `input[id='connection-url']`, `input[placeholder='https://feed']`, `textarea.inputarea` (Monaco)
- ARIA comboboxes: check the input and its wrapper. For example, the input can have `role='combobox'` with `aria-autocomplete='list'` or `'both'`

```json
{
  "type": "interactive",
  "action": "formfill",
  "reftarget": "input[id='connection-url']",
  "targetvalue": "http://prometheus:9090",
  "content": "Enter the URL for your Prometheus server"
}
```

## Hover-dependent selectors

Some UI elements only appear when hovering over their parent containers (e.g., Tailwind's `group-hover:` or CSS `:hover` states). Use the `hover` action to reveal elements before interacting with them.

### How hover actions work

**Show mode** (Show me): highlights the element that will be hovered; does not trigger hover events.

**Do mode** (Do it): dispatches mouse events and applies styles for supported `group-hover:` classes. Synthetic events do not activate native CSS `:hover`. Use a guided action when the learner must hover.

### Hover-then-click with multistep

Use a `multistep` block to ensure hover and click happen as a single atomic sequence:

```json
{
  "type": "multistep",
  "content": "Inspect the checkout service workload",
  "steps": [
    {
      "action": "hover",
      "reftarget": "div[data-cy=\"wb-list-item\"]:contains(\"checkoutservice\")",
      "tooltip": "Hover to reveal action buttons"
    },
    {
      "action": "button",
      "reftarget": "Dashboard",
      "requirements": ["exists-reftarget"],
      "tooltip": "Click the Dashboard button"
    }
  ]
}
```

### Common patterns

**Hover-revealed action buttons:**

```json
{
  "type": "multistep",
  "content": "Edit user details",
  "steps": [
    { "action": "hover", "reftarget": "tr[data-row-id=\"user-123\"]" },
    { "action": "button", "reftarget": "Edit" }
  ]
}
```

**Hover-revealed menus:**

```json
{
  "type": "multistep",
  "content": "Open preferences from the settings menu",
  "steps": [
    { "action": "hover", "reftarget": "nav[role=\"navigation\"] > div:contains(\"Settings\")" },
    { "action": "button", "reftarget": "Preferences" }
  ]
}
```

### Timing

The default hover duration is 2000 ms, configured in `INTERACTIVE_CONFIG.delays.perceptual.hover`. This allows time for CSS transitions, hover styles, and subsequent actions.

## Selector resilience pipeline

Single-pass selector resolution is fragile against lazy-loaded UI and minor markup churn. The interactive engine ships with a resilience pipeline (`resolveSelectorPipeline`) that retries while lazy-loaded UI mounts and reports whether the match was exact or retried.

The pipeline runs through these stages:

1. **Resolve prefixes** — `grafana:` paths resolve against the running Grafana version; `panel:` paths resolve to a panel container by title.
2. **Exact attempt** — the enhanced query engine evaluates native CSS and the `:contains()`, `:has()`, `:text()`, and `:nth-match()` extensions. Plain-text `button` actions use button-text lookup. `data-testid` prefix matching is handled inside this query step and only succeeds for a unique prefix match.
3. **Retry with backoff** — the pipeline waits 200 ms, 600 ms, then 1.8 s between attempts. From the second retry onward, it can relax child combinators (`>`) to descendant combinators when the original selector still has no match.

Exact pipeline matches report confidence `1.0`; retried matches report `0.95`. Separately, the block editor derives the Selector Health badge from the selector's stability signals:

| Badge     | Confidence | Meaning                                                                    |
| --------- | ---------- | -------------------------------------------------------------------------- |
| 🟢 Green  | High       | Stable selector — `data-testid`, `aria-*`, `id`, or short `:text()` match. |
| 🟡 Yellow | Medium     | Multiple matches, semantic but generic, or `:contains()` on long strings.  |
| 🔴 Red    | Low        | Auto-generated CSS classes, deep DOM nesting, or no match.                 |

The block editor's **Test selector** button evaluates a selector against the live DOM and flash-highlights every match with numbered overlays, so you can confirm targeting before publishing.

### `panel:` domain prefix

Use `panel:<title> > <child-selector>` to search inside panels. Include both spaces in the literal separator ` > `. The title must match the start of the panel title, including case.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "panel:HTTP request rate > input[data-testid='time-picker']",
  "content": "Open the time picker on the HTTP request rate panel."
}
```

For a panel titled **HTTP request rate**, `panel:HTTP > input` searches for inputs under every panel whose test ID contains `Panel header HTTP`. The prefix can match multiple panels. Check that the complete selector finds one target.

- `panel:HTTP>input` lacks the spaces, so the engine treats `HTTP>input` as the title.
- `panel:request rate` and `panel:http` do not match that title.

## Performance best practices

1. **Native first** -- the engine always tries the browser's native `querySelectorAll()` before falling back to JavaScript parsing
2. **Specific base selectors** -- narrow the search scope (e.g., `div[data-testid="panel"]:has(...)` rather than `div:has(...)`)
3. **Check test IDs** for uniqueness and changes between locales
4. **Test in target browsers** -- especially when using `:has()` on older Firefox
5. **Prefer `:text()` over `:contains()` for short button labels** — avoids longer labels like "Save as" but cannot distinguish two "Save" buttons
6. **Use `panel:` for panel targets** — far more stable than relying on auto-generated panel IDs

## Troubleshooting

### "No elements found" with `:nth-match()`

1. Verify the base selector finds elements: `document.querySelectorAll('div[data-testid="uplot-main-div"]').length` in the browser console
2. Confirm enough matches exist (`:nth-match(3)` needs at least 3 elements)
3. Ensure elements are loaded -- add `requirements: ["exists-reftarget"]` or `requirements: ["on-page:/dashboards"]`

### General selector issues

- **Invalid syntax** -- the engine handles malformed selectors gracefully and returns empty arrays
- **Missing elements** -- check requirements to ensure the page state is correct before the step runs
- **Browser compatibility** -- test the full query in your target browser
