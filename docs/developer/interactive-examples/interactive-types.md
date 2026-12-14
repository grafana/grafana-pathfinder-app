# Interactive types

This guide explains the supported interactive action types, when to use each, what `reftarget` expects, and how Show vs Do behaves. See [json-guide-format.md](./json-guide-format.md) for the complete JSON reference.

## Concepts

- **Show vs Do**: every action runs in two modes. Show highlights the target without changing state; Do performs the action (click, fill, navigate) and marks the step completed.
- **Targets**: depending on the action, `reftarget` is either a CSS or `grafana:` selector, button text (English UI only, see [button](#button)), a URL/path, or omitted entirely (for `noop`).

## Action types

### highlight

- **Purpose**: focus and (on Do) click a specific element by CSS selector.
- **reftarget**: CSS selector.
- **Show**: ensures visibility and highlights.
- **Do**: ensures visibility then clicks.
- **Use when**: the target element is reliably selectable via a CSS selector (often `data-testid`-based).

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "a[data-testid='data-testid Nav menu item'][href='/dashboards']",
  "content": "Open Dashboards"
}
```

### button

- **Purpose**: click a button, found by selector or by its visible text.
- **reftarget**: a selector (a `grafana:` path or `data-testid` is best) or the button's text (exact match preferred; partial supported but less stable).
- **Show**: highlights matching buttons.
- **Do**: clicks matching buttons.
- **Use when**: the step clicks a button. Prefer a selector. Button text matches only the English Grafana UI, so it breaks for anyone who runs Grafana in another language, and a guide that ships a translation must not use it ([I18N.md §7.1](../../design/I18N.md#71-translation-sidecar-i18nlocalejson)). Use text only in an English-only guide when the button has no stable selector.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "grafana:pages.DataSource.saveAndTest",
  "content": "Save the data source"
}
```

The same step by button text, for an English-only guide:

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Save & test",
  "content": "Save the data source"
}
```

### Toggle targets (`highlight` and `button`)

Both actions click unconditionally on Do, which is wrong for any target with
toggle semantics — the outcome depends on where the user left the UI. Add
`targetstate` to declare the state you want instead:

- **Show**: unchanged; highlights the control without touching it.
- **Do**: reads the control, clicks only if the state differs, then re-reads to
  confirm. Already in the requested state means no click and the step still
  completes, so re-running is safe.
- **Use when**: the target expands, collapses, presses, checks or selects —
  switches, expanders, dropdown triggers, radio options.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "button[data-testid='data-testid Dashboard Sidebar new button']",
  "targetstate": "true",
  "content": "Open the edit sidebar"
}
```

See `targetstate` in [json-guide-format.md](./json-guide-format.md) for the
auto-detection order and the explicit `"attribute:value"` form.

### formfill

- **Purpose**: fill inputs, textareas (including Monaco), selects, and ARIA comboboxes.
- **reftarget**: CSS selector for the input element.
- **targetvalue**: string to set.
- **Show**: highlights the field.
- **Do**: sets the value and fires the right events; ARIA comboboxes are handled token-by-token; Monaco editors use enhanced events.
- **Use when**: setting values in fields or editors.

```json
{
  "type": "interactive",
  "action": "formfill",
  "reftarget": "input[id='connection-url']",
  "targetvalue": "http://prometheus:9090",
  "content": "Set URL"
}
```

### navigate

- **Purpose**: navigate to a Grafana route or external URL.
- **reftarget**: internal path (e.g., `/dashboard/new`) or absolute URL.
- **Show**: indicates the intent to navigate.
- **Do**: uses Grafana `locationService.push` for internal paths; opens a new tab for external URLs.
- **Use when**: the interaction is pure navigation.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/dashboard/new",
  "content": "Create dashboard"
}
```

### hover

- **Purpose**: hover over an element to reveal hover-dependent UI.
- **reftarget**: CSS selector for the element to hover.
- **Show**: highlights the element without triggering hover events.
- **Do**: dispatches `mouseenter`, `mouseover`, `mousemove` events, triggering CSS `:hover` and Tailwind `group-hover:` classes. Maintains hover state for 2 seconds.
- **Use when**: UI elements are hidden behind hover states. Commonly used inside `multistep` or `guided` blocks.

```json
{
  "type": "interactive",
  "action": "hover",
  "reftarget": "div[data-testid='table-row']",
  "content": "Hover over the row to reveal action buttons"
}
```

### noop

- **Purpose**: informational step with no action. Displays content without interacting with the page.
- **reftarget**: optional (not required).
- **Show**: displays the step content as a comment/annotation.
- **Do**: completes immediately without performing any action.
- **Use when**: you need an informational step in a `multistep` or `guided` sequence (e.g., to explain what will happen next), or as a placeholder step that the user simply reads.

```json
{
  "type": "interactive",
  "action": "noop",
  "content": "The next step will open the configuration panel. Review the current settings before proceeding."
}
```

With an optional `reftarget` to highlight an area for reference:

```json
{
  "type": "interactive",
  "action": "noop",
  "reftarget": "div[data-testid='status-panel']",
  "content": "Notice the current status indicator before we make changes."
}
```

### popout

- **Purpose**: dock or undock the docs panel without interacting with the page. Useful when something else needs the right-hand sidebar (e.g., Grafana Assistant) and the guide should move out of the way, or when the guide is in a floating window and should return to the sidebar.
- **reftarget**: not used (omit).
- **targetvalue**: required, must be either `"floating"` (undock to a floating window) or `"sidebar"` (dock back into the sidebar).
- **Buttons**: a single button — labeled **Undock** when `targetvalue` is `"floating"`, **Dock** when `targetvalue` is `"sidebar"`. There is no "Show me" preview.
- **Use when**: the guide needs to make room for another sidebar, or to bring itself back after the user finishes a side task.

Move the guide out of the way:

```json
{
  "type": "interactive",
  "action": "popout",
  "targetvalue": "floating",
  "content": "Move this guide to a floating window so you can use the assistant on the right."
}
```

Bring the guide back into the sidebar:

```json
{
  "type": "interactive",
  "action": "popout",
  "targetvalue": "sidebar",
  "content": "Dock this guide back into the sidebar."
}
```

## Block types

### section

- **Purpose**: group and run a list of steps inside a container.
- **Behavior**: Show highlights each step; Do performs each step with timing and completion management.
- **Use when**: teaching a linear set of steps as a single section with "Do section".

```json
{
  "type": "section",
  "id": "setup-datasource",
  "title": "Set up data source",
  "blocks": [
    {
      "type": "interactive",
      "action": "highlight",
      "reftarget": "a[href='/connections']",
      "content": "Open Connections"
    },
    {
      "type": "interactive",
      "action": "formfill",
      "reftarget": "input[id='basic-settings-name']",
      "targetvalue": "prometheus-datasource",
      "content": "Name it"
    }
  ]
}
```

### multistep

- **Purpose**: a single "step" that internally performs multiple actions in order.
- **Behavior**: handles its own Show/Do timing and requirement checks per internal action.
- **Use when**: a user-facing instruction bundles multiple micro-actions that should run as one.

```json
{
  "type": "multistep",
  "content": "Click Add visualization, then pick the data source.",
  "steps": [
    { "action": "button", "reftarget": "Add visualization" },
    { "action": "button", "reftarget": "prometheus-datasource" }
  ]
}
```

### guided

- **Purpose**: highlights elements and waits for the user to perform actions manually.
- **Behavior**: system highlights each step and waits for user interaction before proceeding.
- **Use when**: actions depend on CSS `:hover` states or you want users to learn by doing.

```json
{
  "type": "guided",
  "content": "Follow along by clicking each highlighted element.",
  "stepTimeout": 30000,
  "steps": [
    {
      "action": "highlight",
      "reftarget": "a[href='/dashboards']",
      "description": "Click Dashboards to continue"
    },
    {
      "action": "button",
      "reftarget": "New",
      "description": "Now click New to create a dashboard"
    }
  ]
}
```

See [guided-interactions.md](./guided-interactions.md) for detailed documentation.

### Data source picker with a data check

- **Purpose**: confirms the data source the user picked actually holds the data the guide teaches against.
- **Behavior**: the user picks a data source and presses **Run check**. The author's query runs once, on that click, and passes when it returns at least one row. Without `dataCheckBlocking` the result is advisory; with it, the block becomes a tracked step that completes only on a pass.
- **Use when**: the rest of the guide is meaningless against an empty data source — "build a panel showing container CPU" against an instance with no container metrics ends in an empty panel and a confused user.
- **Not a requirement**: a `requirements` token is re-evaluated by several independent timers. A data source query behind one would fire on all of them, which on a metered backend is billable. This is a button the user presses.

```json
{
  "type": "input",
  "id": "check-container-metrics",
  "inputType": "datasource",
  "prompt": "Pick the data source holding your container metrics.",
  "variableName": "metricsDatasource",
  "datasourceFilter": "prometheus",
  "dataCheckQuery": "container_cpu_usage_seconds_total",
  "dataCheckFailureMessage": "No container CPU metrics here. Pick a data source scraping cAdvisor or kubelet.",
  "dataCheckBlocking": true,
  "skippable": true
}
```

Only Prometheus, Loki, Tempo, and Pyroscope can be checked; any other pick says so rather than passing silently. See [json-guide-format.md](./json-guide-format.md) for the full field reference.

## Choosing the right type

| Need                                    | Action/block type          |
| --------------------------------------- | -------------------------- |
| Click by CSS selector                   | `highlight`                |
| Click a button by selector or its text  | `button`                   |
| Enter text / select values              | `formfill`                 |
| Route change                            | `navigate`                 |
| Hover to reveal hidden UI               | `hover`                    |
| Informational step (no action)          | `noop`                     |
| Dock or undock the guide panel          | `popout`                   |
| Teach a linear section                  | `section`                  |
| Bundle micro-steps into one (automated) | `multistep`                |
| User performs steps manually            | `guided`                   |
| Confirm the data the guide needs exists | `input` + `dataCheckQuery` |
