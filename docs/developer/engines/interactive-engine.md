# Interactive Engine

The Interactive Engine (`src/interactive-engine/`) is responsible for executing interactive guide actions and managing the interactive guide system within Grafana.

## Overview

The Interactive Engine provides the core automation and interaction capabilities for interactive learning guides in Grafana. It powers "Show me" and "Do it" buttons, enabling guides to programmatically demonstrate actions (show mode) or automatically execute them (do mode). The engine handles action execution, element highlighting, navigation management, state coordination, user interaction blocking during automation, and automatic observation of user-performed actions while a guide is open.

## Architecture

### Core Components

- **`interactive.hook.ts`** - Main React hook (`useInteractiveElements`) that orchestrates all interactive functionality
- **`action-handlers/`** - Specialized handlers for each action type (highlight, button, formfill, navigate, hover, guided)
- **`navigation-manager.ts`** - Manages element visibility, scrolling, navigation menu state, and highlight rendering
- **`interactive-state-manager.ts`** - Tracks execution state and dispatches completion events
- **`global-interaction-blocker.ts`** - Singleton that blocks user interactions during section execution using overlays
- **`auto-completion/`** - Passive matchers that let the completion coordinator observe the reader's own actions, plus form value matching and validation
- **`use-sequential-step-state.hook.ts`** - `useSyncExternalStore`-based hook for subscribing to sequential step state changes

## Main Hook

### `useInteractiveElements()`

**Location**: `src/interactive-engine/interactive.hook.ts`

**Purpose**: Primary React hook that provides all interactive functionality to components. It initializes and coordinates action handlers, state management, navigation, and execution flow.

**Key Features**:

- Initializes and coordinates all action handlers (focus, button, formfill, navigate, hover, guided)
- Provides high-level `executeInteractiveAction()` method for direct action execution without DOM elements
- Manages requirements checking (pre-conditions) and post-conditions verification
- Runs one action at a time; the block components own the order of a section, multistep, or guided block (see [Multi-step execution](#multi-step-execution))
- Integrates with state manager for completion tracking
- Supports section-level blocking to prevent user interference during automation
- Provides emergency unblock method for safety

**High-level API** (preferred for most consumers):

- `executeInteractiveAction(request)` - Execute any interactive action programmatically (routes to the appropriate handler). Takes a single `InteractiveActionRequest`, so a caller holding a step object passes it by reference (`{ ...step, buttonType: 'do' }`) and a field added to the step reaches the engine without editing every call site
- `checkRequirementsFromData()` - Validate pre-conditions from step data before action execution
- `checkElementRequirements()` - Validate pre-conditions from a DOM element's `data-*` attributes
- `verifyStepResult()` - Validate post-conditions after action execution
- `fixNavigationRequirements()` - Attempt to fix navigation-related requirement failures
- `startSectionBlocking()` / `stopSectionBlocking()` - Control user interaction blocking during multi-step sections
- `isSectionBlocking()` - Check whether section blocking is currently active
- `cancelSection()` - Cancel a running section (triggers cancel callback)
- `forceUnblock()` - Emergency method to clear all blocking overlays

**Low-level action methods** (used internally; available for specialized consumers):

- `interactiveFocus()` - Directly execute a focus/highlight action
- `interactiveButton()` - Directly execute a button click action
- `interactiveFormFill()` - Directly execute a form fill action
- `interactiveNavigate()` - Directly execute a navigation action

## Action Handlers

Located in `src/interactive-engine/action-handlers/`, these specialized classes execute specific types of interactive actions. All handlers follow a consistent pattern and share common infrastructure.

### Handler Types

- **`focus-handler.ts`** - Highlights and optionally clicks elements by CSS selector (supports complex selectors, pseudo-selectors)
- **`button-handler.ts`** - Finds and clicks buttons using intelligent CSS selector or text matching fallback
- **`form-fill-handler.ts`** - Fills form inputs, textareas, selects, Monaco editors, and contenteditable elements; supports CLEAR command, combobox pattern detection (ARIA `role="combobox"` with `aria-autocomplete` and Grafana custom patterns), staged tokenization for combobox values, and 1000-char truncation safety
- **`navigate-handler.ts`** - Navigates to internal Grafana routes or external URLs using locationService; validates external URLs via `parseUrlSafely` to block `javascript:` and `data:` scheme injection
- **`hover-handler.ts`** - Simulates hover states by dispatching mouse events and applying programmatic hover classes (specifically handles Tailwind `group-hover` patterns)
- **`guided-handler.ts`** - Coordinates guided interactions where users manually perform actions while the system highlights targets and waits for completion

### Common Handler Pattern

Each handler follows a consistent execution pattern:

1. Find target element(s) using enhanced selector engine (supports `grafana:` prefix resolution)
2. Validate element visibility (non-breaking warnings)
3. Ensure navigation menu is open and element is scrolled into view
4. Execute action based on mode:
   - **Show mode**: Highlight element with optional comment overlay, no actual interaction
   - **Do mode**: Clear highlights, execute actual interaction (click, fill, navigate, etc.)
5. Mark step as completed and dispatch completion event
6. Wait for React updates and state propagation

Live-tab `InteractiveStep` controls with `doIt: false` complete only after the Show me action succeeds. Discovery or execution failures leave the step incomplete and expose the error state so the action can be retried. Controller-mode simple steps remain optimistic because the cross-tab command channel has no live acknowledgement.

## Navigation Manager

**Location**: `src/interactive-engine/navigation-manager.ts`

**Purpose**: Manages element visibility, scrolling, navigation menu state, and visual highlighting. Ensures interactive targets are accessible before actions execute.

**Key Functions**:

- `ensureNavigationOpen()` - Opens and docks Grafana's side navigation menu if target is in nav tree
- `ensureElementVisible()` - Scrolls elements into viewport with sticky header offset handling
- `highlightWithComment()` - Creates highlight overlays (outline or dot mode) with optional comment boxes containing sanitized HTML
- `expandParentNavigationSection()` - Expands collapsed navigation sections to reveal target elements
- `clearAllHighlights()` - Removes all highlight overlays and comment boxes from the page
- `showNoopComment()` - Displays centered comment box for informational noop steps
- `fixNavigationRequirements()` - Attempts to fix navigation-related requirement failures
- `fixLocationRequirement(targetPath)` - Navigates to a required path to satisfy `on-page:` requirements
- `expandAllNavigationSections()` - Expands all collapsed navigation sections in the side menu
- `openAndDockNavigation(element?, options?)` - Opens and docks the Grafana side navigation menu

**Highlight Features**:

- Supports both outline highlights (for visible elements) and dot indicators (for small/obscure elements)
- Active drift detection using requestAnimationFrame to keep highlights synchronized with element position
- "Show me" highlights stay until the reader clicks outside them, starts another action, or closes or switches the guide. The tooltip's close button removes only the tooltip. Timers and scrolling never remove either. Highlights replayed in a live session work the same way
- When Grafana replaces the highlighted element, the highlight moves to the new one. If the selector matches several elements, it moves only to one that looks the same as the original. While there is no such element, the highlight and tooltip are hidden. If the reader has moved to another page by then, both are removed. A change to only the query string doesn't count as another page
- Position tracking handles sticky headers, scrolling containers, and viewport changes
- Comment boxes with Pathfinder branding, sanitized HTML content, and smart positioning

## Multi-step execution

**Location**: `src/components/interactive-tutorial/`

The engine executes single actions. The component that renders a block decides which action runs next and when to stop, so each kind of block has its own loop:

| Block     | Component                                                         | How it runs                                                                       |
| --------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Section   | `interactive-section.tsx` (`handleDoSection`)                     | "Do section" runs the child steps in order, starting at the first incomplete step |
| Multistep | `interactive-multi-step.tsx` (`executeStep`)                      | Shows, then does, each internal action                                            |
| Guided    | `interactive-guided.tsx` with `action-handlers/guided-handler.ts` | Highlights each target and waits for the reader to act on it                      |

**Section**:

- Checks the section requirements first. If one is fixable, it tries the fix once and checks again
- Blocks the page through `startSectionBlocking()` for the run, and stops when the reader cancels
- Checks each step's requirements before it runs. If a fix attempt does not help, a `skippable` step is skipped and any other step stops the run
- Shows a single-action step (unless `showMe` is `false`), then does it. A multistep child runs its own loop through its ref
- Pauses at a guided step, or any other step only the reader can perform. The reader completes it and resumes the section

**Multistep**:

- Checks each action's requirements just before it runs. It attempts no fix beyond scrolling for `lazyRender` targets
- Stops at the first action that fails and reports which one it was
- Starts its own blocking only when it is not already inside a running section

**Guided**:

- Calls `GuidedHandler.executeGuidedStep()` for each action, and tries one fix if the action's requirements are not met
- Moves on when the reader completes or skips the action, and shows a timeout state when neither happens in time

## State Management

### Interactive State Manager

**Location**: `src/interactive-engine/interactive-state-manager.ts`

**Purpose**: Central state coordinator that tracks interactive action lifecycle and manages integration with the global interaction blocker.

**Key Features**:

- Manages state transitions: idle → running → completed/error
- Dispatches `interactive-action-completed` custom events to DOM for step completion tracking
- Error logging with context and structured error handling
- Section-level blocking coordination via `startSectionBlocking()` / `stopSectionBlocking()`
- Configurable options for logging, events, and global blocking
- Emergency `forceUnblock()` method for safety

**State Lifecycle**:

1. `setState(data, 'running')` - Action starts
2. Action handler executes
3. `setState(data, 'completed')` - Dispatches completion event
4. React components listening for `interactive-action-completed` event update UI

### Global Interaction Blocker

**Location**: `src/interactive-engine/global-interaction-blocker.ts`

**Purpose**: Singleton that prevents user interference during automated section execution using transparent blocking overlays.

**Features**:

- Creates three types of overlays:
  - **Main content overlay** - Blocks page content area
  - **Header overlay** - Blocks top navigation bar (spans full viewport width)
  - **Full-screen overlay** - Activates when modals are detected (initially hidden)
- Modal detection system with MutationObserver and polling fallback
- Automatic overlay switching based on modal state (ARIA dialogs, `data-overlay-container`, and the plugin's own `.journey-image-modal` lightbox)
- Position synchronization using ResizeObserver and window resize/scroll handlers
- Status indicator with spinner and cancel button (always visible, z-index 10001+)
- Keyboard shortcut support (Ctrl/Cmd+C to cancel running section)
- Intelligent event blocking that allows interactions within WYSIWYG editor
- Automatic cleanup of all resources (observers, listeners, timers) on unblock
- Uses TimeoutManager singleton to prevent interval stacking and memory leaks

## Passive Completion

Opening a guide observes user actions without any assistance. The renderer-owned `CompletionCoordinator` (`src/global-state/observation/coordinator.ts`) decides completion; this engine supplies the DOM matching it uses. `docs/developer/STEP_MODEL.md` describes the coordinator.

### Components

- **`auto-completion/passive-action.ts`** - Capture-phase `click`, `input`, `change`, and `mouseover` listeners plus navigation listeners. `matchesPassiveAction` rejects an event whose type the action cannot use before it resolves any element, ignores events inside the guide itself, and compares formfill values with `matchFormValue`. Shortly after each click, key, input or change, `matchesFormfillState` also reads what the formfill target currently shows — the typed value, a native select's option text, or, for a combobox, the selection a picker renders as its placeholder or beside its cleared input — so choosing the value from a dropdown counts the same as typing it.
- **`action-detector.ts`** (in `src/lib/dom/`) - Analyzes DOM elements and events to determine action type. Shared with devtools and the selector generator.
- **`auto-completion/action-matcher.ts`** - Regex and exact form value matching (`matchFormValue`).
- **`auto-completion/resolve-target-element.ts`** - Resolves a step's target element for form validation.
- **`auto-completion/useFormValidation.ts`** - Debounced form validation hook with regex pattern matching support.

### How It Works

1. The coordinator registers every guided, multistep, and interactive block in the active branch, including children of collapsed sections.
2. A user action reaches `matchesPassiveAction` for each eligible block without objectives, against the next required action only.
3. A match advances that block's ordered action cursor; a later action never implies an earlier one. One action advances one block. When several blocks wait on the same action, it goes to the earliest in guide order, unless the reader has started a later section this session (an observed action, partial progress, assistance or a skip there), in which case it goes to the earliest started block. A section reset clears that section's started state.
4. When the cursor reaches the end, the coordinator applies `verify` (or the objectives, when authored) and records completion with reason `observed`.
5. No evidence is recorded while any block is executing, so assistance clicks are never mistaken for manual actions.
6. Objective checks use the configured `requirementsCheckTimeout`. A timeout or abort preserves the last known waiting reason and releases the in-flight entry so a later recheck can retry.

In a paired pop-out, `src/integrations/cross-tab/passive-observer.ts` runs the same matchers in the live Grafana tab and reports identifiers only.

## Integration Points

The Interactive Engine integrates with several other system components:

### Requirements Manager

**Location**: `src/requirements-manager/`

**Integration**: The Interactive Engine uses the Requirements Manager for pre-condition validation and post-condition verification.

- `checkRequirements()` - Called before action execution to validate step prerequisites
- `checkPostconditions()` - Called after action execution to verify success
- `waitForReactUpdates()` - Used throughout action handlers to synchronize with React state
- Requirements strings are parsed and evaluated to check DOM state, routes, feature flags, etc.

### Content Renderer

**Location**: `src/components/content-renderer/content-renderer.tsx`

**Integration**: The Content Renderer creates the interactive step UI that triggers the Interactive Engine.

- Renders "Show me" and "Do it" buttons for interactive steps
- Extracts `data-*` attributes from markdown/JSON to create InteractiveElementData
- Calls `executeInteractiveAction()` when users click interactive buttons
- Displays step states (pending, running, completed) based on requirements and completion events

### Context Engine

**Location**: `src/context-engine/`

**Integration**: The Context Engine provides user state information used for requirements validation.

- Current route, feature flags, installed plugins, data sources
- User role and permissions
- This context is evaluated by the Requirements Manager during requirements checking

## Supported Action Types

The Interactive Engine supports the following action types via the `targetAction` attribute:

- **highlight** - Highlights and optionally clicks elements by CSS selector
- **button** - Finds and clicks buttons by text or CSS selector
- **formfill** - Fills form fields with specified values
- **navigate** - Navigates to internal routes or external URLs
- **hover** - Simulates hover interactions
- **guided** - Guided mode where user manually performs actions. `InteractiveGuided` runs it; `executeInteractiveAction()` returns an error for this type
- **multistep** - Executes an authored list of actions as one automated step. `InteractiveMultiStep` runs it; `executeInteractiveAction()` returns an error for this type
- **popout** - Moves Pathfinder between sidebar and floating-panel modes
- **noop** - Informational step with no interaction (displays comment only)

## Data Collected and Events

The Interactive Engine collects and dispatches the following information:

### Completion Events

Custom DOM event `interactive-action-completed` dispatched with:

```typescript
{
  data: InteractiveElementData, // Step configuration
  state: 'completed' | 'error'  // Final state
}
```

### State Tracking

The Interactive State Manager tracks:

- Current execution state per step (idle, running, completed, error)
- Section blocking state (active, inactive)
- Error context and messages
- Cancel callbacks for in-progress sections

## Usage Example

```typescript
import { useInteractiveElements } from '../interactive-engine';

const InteractiveGuide = () => {
  const {
    executeInteractiveAction,
    checkRequirementsFromData,
    startSectionBlocking,
    stopSectionBlocking,
    forceUnblock
  } = useInteractiveElements();

  const handleShowAction = async () => {
    // Execute in show mode (highlight only, no interaction)
    await executeInteractiveAction({
      targetAction: 'highlight',
      refTarget: '[data-testid="nav-datasources"]',
      targetComment: 'Click here to open data sources',
      buttonType: 'show',
    });
  };

  const handleDoAction = async () => {
    // Execute in do mode (actual interaction)
    await executeInteractiveAction({
      targetAction: 'button',
      refTarget: 'Add data source', // Will find button by text
      buttonType: 'do',
    });
  };

  return (
    <div>
      <button onClick={handleShowAction}>Show me</button>
      <button onClick={handleDoAction}>Do it</button>
    </div>
  );
};
```

## E2E Testing Contract

The interactive system exposes its state via `data-test-*` attributes for E2E testing. These form a stable contract between the interactive components and the E2E test runner.

**Key locations:**

- `src/interactive-engine/e2e-attributes.ts` - Shared helper for applying attributes to comment boxes
- `src/docs-retrieval/components/interactive/step-states.ts` - Constants defining valid attribute values
- Contract tests ensure attribute stability at build time

See: [`docs/developer/E2E_TESTING_CONTRACT.md`](../E2E_TESTING_CONTRACT.md) for the full specification.

## Key Dependencies

### Internal Dependencies

- **Requirements Manager** (`src/requirements-manager/`) - Pre/post-condition validation
- **DOM Utilities** (`src/lib/dom/`) - Enhanced selector engine, element visibility checking, button finding, action type detection
- **Security** (`src/security/`) - HTML sanitization for comment content and URL validation for navigate handler
- **Interactive Styles** (`src/styles/interactive.styles.ts`) - Global CSS for highlights and overlays
- **Interactive Config** (`src/constants/interactive-config.ts`) - Timing delays, retry counts, modal detection settings
- **Interactive Z-Index** (`src/constants/interactive-z-index.ts`) - Z-index constants for overlay layering
- **Timeout Manager** (`src/utils/timeout-manager.ts`) - Centralized interval/timeout management to prevent leaks

### External Dependencies

- **@grafana/runtime** - `locationService` for navigation
- **React** - Hooks (useMemo, useCallback, useSyncExternalStore) for state management

## Critical Configuration

Located in `src/constants/interactive-config.ts`:

- **Delays**: Timing for actions (button clicks, hover, navigation), React update settling, debouncing
- **Retries**: Maximum retry attempts for sequence steps (default: 3)
- **Modal Detection**: Polling interval and debounce settings for modal state detection
- **Position Tracking**: Drift detection threshold and check interval for guided mode highlights

## Design intent

<!-- intent -->

**Purpose**: The Interactive Engine bridges static documentation and hands-on learning by providing the automation and interaction capabilities for "Show me" and "Do it" buttons in interactive guides — programmatically demonstrating actions or executing them within Grafana's live UI. (from [Overview](#overview) above and [Why This Engine Exists](#why-this-engine-exists) below)

**Constraints**:

- Passive completion is on by default but must stay switchable: per tenant with `enableAutoDetection: false`, fleet-wide with the `pathfinder.passive-completion` flag. Off, the renderer provides no coordinator (from [Passive Completion](#passive-completion) above)
- Passive completion must record no evidence while any block is executing, so automation is never mistaken for the reader's own actions (from [Passive Completion](#passive-completion) above)
- Hover state is intentionally persisted until explicit cleanup — subsequent actions may need to interact with hover-revealed elements (from code comment in `hover-handler.ts`)
- An emergency unblock method must always be available — if the interaction blocker enters an invalid state, users must have an escape hatch (from [Interactive State Manager](#interactive-state-manager) and [Global Interaction Blocker](#global-interaction-blocker) above)
- External URLs in the navigate handler must be validated via `parseUrlSafely` to block `javascript:` and `data:` scheme injection (from [Handler Types](#handler-types) above)

**Non-goals**:

- Not a general-purpose browser automation framework — the engine is purpose-built for Grafana's interactive guide system and relies on Grafana-specific APIs and DOM structure
- Not responsible for deciding _when_ a step should run — that is the Requirements Manager's role; this engine only handles _how_ to execute actions (from [Integration Points](#integration-points) above)

**Key tradeoffs**:

- Three separate overlay types (content, header, full-screen) over a single full-screen overlay, because Grafana's layout has distinct regions requiring targeted blocking while keeping modal detection responsive (from [Global Interaction Blocker](#global-interaction-blocker) above)
- Custom DOM events (`interactive-action-completed`) over React state propagation, because completion events need to cross component boundaries without prop drilling (from [Data Collected and Events](#data-collected-and-events) above)
- CSS selector matching over text matching as the primary element targeting strategy, because selectors are more stable across UI changes — text matching is used as a fallback for buttons (from [Handler Types](#handler-types) above)

**Stability**: evolving

## Why This Engine Exists

The Interactive Engine exists to bridge the gap between static documentation and hands-on learning in Grafana:

1. **Eliminate Uncertainty** - Users don't have to hunt for buttons or features; the system shows and explains exactly where things are
2. **Reduce Friction** - "Do it" automation removes tedious setup steps, letting users focus on learning concepts
3. **Context-Aware Guidance** - Integration with Requirements Manager ensures guides adapt to user's current state (installed plugins, permissions, etc.)
4. **Safe Exploration** - Guided mode lets users learn actual interaction patterns while preventing mistakes
5. **Accessibility** - Automated actions help users who struggle with complex UIs or have accessibility needs

## See Also

- `docs/developer/engines/requirements-manager.md` - Requirements validation system
- `docs/developer/E2E_TESTING_CONTRACT.md` - E2E testing contract and data-test-\* attributes
- `docs/architecture.dot` - Overall architecture diagram (GraphViz DOT format)
- `.cursor/rules/interactiveRequirements.mdc` - Requirements system rules and patterns
