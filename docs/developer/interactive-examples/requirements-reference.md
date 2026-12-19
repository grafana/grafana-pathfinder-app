# Requirements reference

For prescriptive agent constraints on the requirements system, see `.cursor/rules/interactiveRequirements.mdc`.

Requirements control when interactive elements become enabled. They are specified as a `requirements` array on any interactive, section, guided, multistep, conditional, or quiz block. All requirements in the array must pass for the block to be enabled.

## Core concepts

- **Requirements**: an array of condition strings -- e.g., `["navmenu-open", "on-page:/dashboard"]`
- **Validation**: all requirements must pass for the element to become enabled
- **Live checking**: event-driven rechecks respond to DOM/navigation changes and relevant clicks; an optional scoped heartbeat can re-validate fragile prerequisites for a short window
- **User feedback**: failed requirements show helpful explanations with "Fix this" or "Retry" buttons

## Navigation and UI state requirements

### `navmenu-open`

Ensures the navigation menu is open and visible.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "a[data-testid='data-testid Nav menu item'][href='/connections']",
  "requirements": ["navmenu-open"],
  "content": "Click **Connections** in the left-side menu."
}
```

If the user closes the navigation after a fix, the system re-detects the change and reverts the step to the fix state.

### `exists-reftarget`

Verifies the target element specified in `reftarget` exists on the page.

If a conditional omits `reftarget`, a standalone `exists-reftarget` shows `whenFalse` for compatibility with older guides. Negating the check without a target is invalid. Supply a target or use `exists:<selector>`.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Save dashboard",
  "requirements": ["exists-reftarget"],
  "content": "Save your dashboard changes."
}
```

### `exists:<selector>`

Verifies an element matching the given selector exists on the page. Unlike `exists-reftarget` it carries its own selector, so a block can test an element other than its `reftarget`, or several elements. It accepts the same selector syntax as `reftarget`.

```json
{
  "type": "conditional",
  "conditions": ["!exists:[data-testid='checks empty-state']"],
  "whenTrue": [{ "type": "markdown", "content": "Choose a check from the list." }],
  "whenFalse": [{ "type": "markdown", "content": "Create a check first." }]
}
```

A failed `exists:` check offers no automatic fix. To use commas in a selector, put the check in an array entry. In conditional expressions, pipes inside a quoted selector value are literal. For example, `exists:[data-testid='a || b'] || exists:#backup` checks two selectors.

### `form-valid`

Ensures the current form on the page passes validation.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Save",
  "requirements": ["form-valid"],
  "content": "Save your configuration."
}
```

## Page and navigation requirements

### `on-page:<path>`

Ensures the user is on a specific page or URL path.

```json
{
  "type": "interactive",
  "action": "highlight",
  "reftarget": "button[data-testid='add-panel-button']",
  "requirements": ["on-page:/dashboard"],
  "content": "Add a new panel to your dashboard."
}
```

Examples:

- `on-page:/dashboard` -- any dashboard page
- `on-page:/connections` -- connections page
- `on-page:/admin` -- any admin page

## User authentication and permissions

### Automatic token workflow detection

JSON guides using the shared Cloud access-policy token form need no additional completion configuration. A guided or multistep block containing exactly a `formfill` on `#tokenName` (or `[data-testid="generate-token-name-input"]`) followed by a `button` action on `Create token` (or `[data-testid="generate-token-submit-button"]`) gets an inferred completion objective. A standalone button using the submit test ID is also supported. The actions or block must specify one consistent `on-page:/a/...` requirement, and the token name must not have an authored target value.

The runtime checks the shared component's API-success marker in its unique visible form. Creating the token before reaching the guide step, or resetting the guide while that form still shows success, completes the block without creating another token. Clicking Create token alone does not complete it: errors and loading remain incomplete. Success-marker insertion or removal schedules a recheck after a 50 ms debounce, including in a paired pop-out. Unrelated DOM changes do not trigger it, and the existing polling remains a fallback. The check reads no input values, token secrets, or success-message text, and makes no API requests.

Contract checked against [GenerateToken.tsx](https://github.com/grafana/grafana-cloud/blob/36c7831ab28c3bd245e1d971f9050c51337a1fbe/packages/access-policies/src/components/AccessPolicies/GenerateToken.tsx): `GenerateTokenE2ESelectors` defines the name, submit and success test IDs; the input and success marker are children of the same Grafana `Form`; the marker renders only when `useGenerateTokenMutation` reports `isSuccess`. [TokensApi.ts](https://github.com/grafana/grafana-cloud/blob/36c7831ab28c3bd245e1d971f9050c51337a1fbe/packages/access-policies/src/api/TokensApi.ts) returns an error on failed creation and data only after token creation succeeds. Cached success can remain visible, so guide reset intentionally recognizes the existing success. This is source verification, not a live creation test. Recheck this contract when the upstream component changes; an absent marker leaves the objective incomplete.

Explicit `objectives` override inference, including `objectives: []` to retain action-based completion. A standalone block's explicit `verify` also prevents inference. Mixed blocks that include unrelated actions are not inferred, and ordinary token-name entry or token-mode selection steps retain their existing behavior.

To configure completion explicitly in the block editor, open the interactive, guided, or multistep block's **Objectives** field, select **Add condition**, choose **Cloud token created**, and select **Add**. No argument is required. This saves `workflow-ready:cloud-access-policy-token`; add an `on-page:` objective too if completion must be restricted to a specific page. For a mixed block, include objectives for its other required outcomes as well.

`workflow-ready:cloud-access-policy-token` is the underlying read-only condition, usable with the existing requirements/objectives/verify machinery. It confirms successful creation in the current form, not the existence, validity, or permissions of a previously issued token. Existing-token paste workflows, other credential components, hidden or ambiguous forms, and pages where the form has been removed are not supported by this detector. Add further workflow recognizers and state checks in code; authors do not need to describe authenticated APIs.

### `is-logged-in`

Ensures the user is authenticated.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/dashboards",
  "requirements": ["is-logged-in"],
  "content": "View your dashboards."
}
```

### `is-admin`

Requires Grafana admin privileges.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/admin/users",
  "requirements": ["is-admin"],
  "content": "Open the user management page."
}
```

### `is-editor`

Requires at least Editor role in the current organization.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Save dashboard",
  "requirements": ["is-editor"],
  "content": "Save your dashboard changes."
}
```

### `has-role:<role>`

Checks if the user has a specific organizational role.

Supported roles: `admin` (or `grafana-admin`), `editor`, `viewer`.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Create dashboard",
  "requirements": ["has-role:editor"],
  "content": "Create a new dashboard."
}
```

### `has-permission:<permission>`

Verifies the user has a specific Grafana permission.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/datasources/new",
  "requirements": ["has-permission:datasources:create"],
  "content": "Create a new data source."
}
```

## Data source requirements

### `has-datasources`

Ensures at least one data source is configured.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/dashboard/new",
  "requirements": ["has-datasources"],
  "content": "Create your first dashboard."
}
```

### `has-datasource:<identifier>`

Checks for a specific data source by name or type (case-insensitive). Searches name first, then type.

```json
{
  "type": "interactive",
  "action": "formfill",
  "reftarget": "textarea[data-testid='query-editor']",
  "targetvalue": "rate(http_requests_total[5m])",
  "requirements": ["has-datasource:prometheus"],
  "content": "Enter a Prometheus query."
}
```

Does **not** test connectivity -- use `datasource-configured` for that.

It reads the page's own data-source list first, ignoring Grafana's built-in sources (`-- Grafana --`, `-- Mixed --`, `-- Dashboard --`), and makes no request when the source is there. Otherwise it asks `/api/datasources`, so a source created from a terminal, by provisioning or in another tab still counts. That read is shared by every caller for two seconds, so a new source is visible within two seconds of the next check. If the read is denied (401 or 403), the page's list is treated as everything this user can see; any other failure reports `unavailable` instead of treating the source as missing.

### `datasource-configured:<identifier>`

Checks that a specific data source exists **and** passes a connection test. Searches by name or type (case-insensitive), then runs the data source's health check endpoint.

```json
{
  "type": "interactive",
  "action": "formfill",
  "reftarget": "textarea[data-testid='query-editor']",
  "targetvalue": "{job=\"grafana\"}",
  "requirements": ["datasource-configured:loki"],
  "content": "Enter a Loki query."
}
```

Difference from `has-datasource`:

| Requirement               | Checks existence | Checks connectivity |
| ------------------------- | ---------------- | ------------------- |
| `has-datasource:X`        | Yes              | No                  |
| `datasource-configured:X` | Yes              | Yes                 |

## Plugin and extension requirements

### `has-plugin:<pluginId>`

Verifies a specific plugin is installed (may be disabled).

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/a/volkovlabs-rss-datasource",
  "requirements": ["has-plugin:volkovlabs-rss-datasource"],
  "content": "Configure the RSS data source plugin."
}
```

### `plugin-enabled:<pluginId>`

Verifies a specific plugin is installed **and** enabled (ready to use).

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/a/volkovlabs-rss-datasource",
  "requirements": ["plugin-enabled:volkovlabs-rss-datasource"],
  "content": "Open the RSS data source plugin."
}
```

Difference from `has-plugin`:

| Requirement        | Checks installed | Checks enabled |
| ------------------ | ---------------- | -------------- |
| `has-plugin:X`     | Yes              | No             |
| `plugin-enabled:X` | Yes              | Yes            |

## Dashboard and content requirements

### `dashboard-exists`

Ensures at least one dashboard exists in the current organization.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/dashboards",
  "requirements": ["dashboard-exists"],
  "content": "View your existing dashboards."
}
```

### `has-dashboard-named:<title>`

Ensures a dashboard with a specific title exists (case-insensitive).

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/d/monitoring-overview",
  "requirements": ["has-dashboard-named:System Monitoring"],
  "content": "Open your monitoring dashboard."
}
```

## System and environment requirements

### `has-feature:<toggle>`

Checks if a Grafana feature toggle is enabled.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Query splitting",
  "requirements": ["has-feature:queryLibrary"],
  "content": "Use the query library feature."
}
```

### `in-environment:<env>`

Restricts functionality to specific Grafana environments.

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/admin/settings",
  "requirements": ["in-environment:development"],
  "content": "Access development settings."
}
```

Values: `development`, `production`, `cloud`.

### `min-version:<version>`

Ensures Grafana version meets a minimum semver requirement.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Scene app",
  "requirements": ["min-version:9.0.0"],
  "content": "Open the new scene-based application."
}
```

## Renderer context requirements

### `renderer:<renderer>`

Controls content visibility based on the rendering context. Used for context-aware content that should differ between the Pathfinder app and other rendering environments (e.g., a public documentation website).

Supported values:

| Value        | In Pathfinder app | Description                                     |
| ------------ | ----------------- | ----------------------------------------------- |
| `pathfinder` | Always `true`     | Content is shown in the Pathfinder app          |
| `website`    | Always `false`    | Content is only for website/public docs context |

```json
{
  "type": "conditional",
  "conditions": ["renderer:pathfinder"],
  "whenTrue": [{ "type": "markdown", "content": "Click **Show me** below to highlight the button in the Grafana UI." }],
  "whenFalse": [{ "type": "markdown", "content": "Navigate to the Connections page in your Grafana instance." }]
}
```

This requirement is evaluated differently by different rendering tools, allowing the same guide source to produce different content in different contexts.

## Variable requirements

### `var-<variableName>:<expectedValue>`

Checks if a guide response variable has a specific value. Variables are set by [input blocks](./json-guide-format.md#input-block) and are scoped to the guide that collected them -- an answer given in one guide does not satisfy a `var-` requirement in another.

Syntax: `var-{variableName}:{expectedValue}`

- `var-name:*` passes for every value except a missing, empty, or `null` response.
  It therefore passes for `0` and `false` when those values can be stored.
- `var-name:true` and `var-name:false` each accept the corresponding boolean or its
  string representation.
- `var-name:includes:<optionId>` checks a selected checkbox option. Other expected
  values are compared with `String(actualValue)`.

```json
{
  "requirements": ["var-datasourceName:*"]
}
```

```json
{
  "type": "section",
  "title": "Advanced configuration",
  "requirements": ["var-termsAccepted:true"],
  "blocks": []
}
```

Examples:

- `var-termsAccepted:true` -- boolean variable must be `true`
- `var-experienceLevel:advanced` -- text variable must equal `"advanced"`
- `var-datasourceName:prometheus` -- variable must match specific value

Used with conditional blocks:

```json
{
  "type": "conditional",
  "conditions": ["var-isProd:true"],
  "whenTrue": [{ "type": "markdown", "content": "Production settings enabled." }],
  "whenFalse": [{ "type": "markdown", "content": "Development mode active." }]
}
```

See [variable substitution](./json-guide-format.md#variable-substitution) for more details.

## Terminal and challenge checks

### `is-terminal-active`

Passes only while the Coda terminal connection status is `connected`. A disconnected
or connecting terminal does not pass. If the terminal integration is unavailable, the
check remains unavailable. Terminal status changes trigger a recheck for steps that
use this requirement.

```json
{
  "type": "terminal",
  "content": "Print the current directory.",
  "command": "pwd",
  "requirements": ["is-terminal-active"]
}
```

### `coda-exit-zero:<command>`

Runs a command in the active Coda terminal and passes only when it exits with status
zero. It is deliberately not executed during background evaluation. It runs when an
explicit completion or challenge check permits execution. With no active session, a
failed command, or an unavailable VM, the check does not pass.

Use it as an objective or challenge `successCriteria`, not as a challenge requirement.
See the [terminal block](./json-guide-format.md#terminal-block) and
[challenge block](./json-guide-format.md#challenge-block) fields that provide the
terminal session and explicit check.

```json
{
  "objectives": ["coda-exit-zero:test -f /etc/my-service/config.yaml"]
}
```

## Sequential and dependency requirements

### `section-completed:<sectionId>`

Creates dependencies between sections, ensuring prerequisite sections are completed first.

```json
{
  "type": "section",
  "id": "create-dashboard",
  "title": "Create a dashboard",
  "requirements": ["section-completed:setup-datasource"],
  "blocks": []
}
```

## Combining multiple requirements

All requirements in the array must pass. Use multiple entries for AND logic.

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Delete user",
  "requirements": ["is-admin", "on-page:/admin/users"],
  "content": "Remove the selected user."
}
```

```json
{
  "type": "interactive",
  "action": "navigate",
  "reftarget": "/a/my-custom-app",
  "requirements": ["has-plugin:my-custom-app", "has-feature:customApps"],
  "content": "Launch the custom application."
}
```

### Progressive requirements

Build complexity gradually:

```json
[
  {
    "type": "interactive",
    "action": "highlight",
    "reftarget": "div[data-testid='panel']",
    "requirements": ["has-datasources"],
    "content": "Start with any data source."
  },
  {
    "type": "interactive",
    "action": "highlight",
    "reftarget": "div[data-testid='panel']",
    "requirements": ["has-datasource:prometheus"],
    "content": "Now use Prometheus specifically."
  },
  {
    "type": "interactive",
    "action": "highlight",
    "reftarget": "div[data-testid='panel']",
    "requirements": ["has-datasource:prometheus", "has-feature:expressions", "min-version:9.0.0"],
    "content": "Use advanced Prometheus expressions."
  }
]
```

## Objectives system

See [Completion semantics](./completion.md) for how action evidence, verification and objectives interact.

Objectives declare what a guide step will accomplish. They use the same syntax as requirements but serve a different purpose.

### Purpose

1. **Auto-completion**: if an objective is already met when a user visits a guide, the step is automatically marked complete with an "Already done!" message. While a guide is open, objectives also gate completion from the reader's own actions and from Show me or Do it
2. **Skip unnecessary work**: users do not need to redo steps they have already accomplished

### Syntax

```json
{
  "type": "interactive",
  "action": "button",
  "reftarget": "Install plugin",
  "requirements": ["exists-reftarget"],
  "objectives": ["has-plugin:volkovlabs-rss-datasource"],
  "content": "Install the RSS data source plugin."
}
```

### Key behaviors

- **Objectives always win**: if objectives are met, the step is marked complete regardless of requirements state
- **Multiple objectives**: ordinary completion requires all objectives. **Skip** records a skippable step as skipped even if objectives are unmet.
- **Completion authority**: authored objectives must pass after manual actions and assisted execution alike. Clicking Save is not evidence that saving succeeded.
- **Automatic observation**: opening a guide starts read-only checks, including existing outcomes and later steps. An unsatisfied or unavailable objective prevents automatic completion. Tokens that are not condition types, such as legacy prose, are dropped at load with an authoring diagnostic and never gate completion.
- **Action fallback**: without objectives, supported user actions and authored verification can complete a step. A formfill action counts once its field shows the authored value, typed or picked from a dropdown. Guided and multistep blocks require each observable action in order; `noop` and `popout` actions cannot be observed and are skipped.
- **Same syntax as requirements**: use the condition vocabulary to express the outcome. `exists-reftarget` proves a target is available, not that the intended action succeeded.
- **Explicit command checks**: `coda-exit-zero:` is never polled by the observer. It can run after explicit assistance or when the reader chooses **Check completion**.

### Objectives vs requirements

| Aspect        | Requirements               | Objectives                               |
| ------------- | -------------------------- | ---------------------------------------- |
| Purpose       | Gate when step CAN execute | Gate WHETHER step NEEDS to execute       |
| When met      | Step becomes enabled       | Step is auto-completed                   |
| Empty/missing | Always allowed to execute  | Action evidence, subject to verification |

## Validation rules

The CLI validates condition syntax statically. Invalid conditions produce **warnings** in normal mode and **errors** in strict mode (`--strict`).

### Limits

- Maximum 10 components per condition string (comma-separated)

### Syntax rules

- Fixed types (`is-admin`, `is-logged-in`, `is-editor`, `exists-reftarget`, `navmenu-open`, `has-datasources`, `dashboard-exists`, `form-valid`) cannot have arguments
- Parameterized types (`has-datasource:X`, `on-page:/path`, `var-name:value`) require an argument after the colon
- Path arguments (e.g., `on-page:`) should start with `/`
- Version arguments (e.g., `min-version:`) should be semver format (e.g., `11.0.0`)
- Variable arguments (e.g., `var-`) use format `var-{variableName}:{expectedValue}`

### Common errors

| Invalid              | Error                  | Fix                                     |
| -------------------- | ---------------------- | --------------------------------------- |
| `is-admin:true`      | Unexpected argument    | `is-admin`                              |
| `has-datasource:`    | Missing argument       | `has-datasource:prometheus`             |
| `has-datasource`     | Unknown type           | `has-datasource:X` or `has-datasources` |
| `on-page:dashboard`  | Invalid path format    | `on-page:/dashboard`                    |
| `min-version:latest` | Invalid version format | `min-version:11.0.0`                    |
| `var-myVar`          | Missing value          | `var-myVar:true`                        |
| `var-:value`         | Missing variable name  | `var-variableName:value`                |

## Complete requirements reference table

### Fixed requirements (no parameters)

| Requirement          | Purpose                                |
| -------------------- | -------------------------------------- |
| `navmenu-open`       | Navigation menu is open and visible    |
| `exists-reftarget`   | Target element exists on the page      |
| `form-valid`         | Current form passes validation         |
| `is-logged-in`       | User is authenticated                  |
| `is-admin`           | User has Grafana admin privileges      |
| `is-editor`          | User has at least Editor role          |
| `has-datasources`    | At least one data source is configured |
| `dashboard-exists`   | At least one dashboard exists          |
| `is-terminal-active` | Coda terminal is connected             |

### Parameterized requirements

| Requirement                                | Purpose                                                           |
| ------------------------------------------ | ----------------------------------------------------------------- |
| `on-page:<path>`                           | User is on a specific page                                        |
| `has-role:<role>`                          | User has a specific organizational role                           |
| `has-permission:<permission>`              | User has a specific Grafana permission                            |
| `workflow-ready:cloud-access-policy-token` | Successful token creation in the unique visible shared Cloud form |
| `has-datasource:<identifier>`              | Specific data source exists (by name or type)                     |
| `datasource-configured:<identifier>`       | Specific data source exists and passes connection test            |
| `has-plugin:<pluginId>`                    | Specific plugin is installed                                      |
| `plugin-enabled:<pluginId>`                | Specific plugin is installed and enabled                          |
| `has-dashboard-named:<title>`              | Dashboard with specific title exists                              |
| `has-feature:<toggle>`                     | Feature toggle is enabled                                         |
| `in-environment:<env>`                     | Running in a specific environment                                 |
| `min-version:<version>`                    | Grafana version meets minimum requirement                         |
| `section-completed:<sectionId>`            | Another section has been completed                                |
| `coda-exit-zero:<command>`                 | Explicit command check returns exit status zero                   |
| `var-<name>:*`                             | Response is present and neither empty nor null                    |
| `var-<name>:<value>`                       | Guide variable has expected value                                 |
| `renderer:<renderer>`                      | Rendering context matches (`pathfinder` or `website`)             |
| `exists:<selector>`                        | An element matching the selector is on the page                   |

## Error handling and user guidance

Each requirement provides helpful error messages and, where possible, "Fix this" buttons:

- **Automatic fixes**: `navmenu-open` can auto-open the navigation
- **Retry buttons**: most requirements offer retry functionality
- **Clear explanations**: users understand what needs to be done
- **Contextual help**: error messages explain why the requirement exists

## Troubleshooting

**Requirements never pass:**

- Check browser console for detailed error messages
- Verify requirement syntax matches examples exactly
- Ensure required elements/data actually exist

**Requirements pass but should not:**

- Requirements may be cached -- try refreshing the page
- Check for typos in requirement names
- Verify case sensitivity for names and identifiers

**"Fix this" button does not work:**

- Only certain requirements support automatic fixing
- Check browser console for error details
- Some fixes require specific user permissions

### Debug tools

Enable development mode logging:

```javascript
localStorage.setItem('grafana-docs-debug', 'true');
// Reload page to see detailed requirement checking logs
```
