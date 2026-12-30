/**
 * JSON Guide Type Definitions
 *
 * Structured format for interactive guides that converts to ParsedElement[]
 * for rendering through the existing content pipeline.
 */

// ============ ROOT STRUCTURE ============

/**
 * Root structure for a JSON-based interactive guide.
 * @coupling Zod schema: JsonGuideSchema in json-guide.schema.ts
 */
export interface JsonGuide {
  /** Schema version for forward compatibility (e.g., "1.0.0", "1.1.0") */
  schemaVersion?: '1.0.0' | '1.1.0' | string;
  /** Unique identifier for the guide */
  id: string;
  /** Display title for the guide */
  title: string;
  /** Content blocks that make up the guide */
  blocks: JsonBlock[];
  /** Present only on a guide compiled for a locale (docs/design/I18N.md §7.2). */
  translation?: GuideTranslationAnnotation;
}

/**
 * Root annotation a compiled `content.<locale>.json` carries.
 * @coupling Zod schema: GuideTranslationAnnotationSchema in json-guide.schema.ts
 */
export interface GuideTranslationAnnotation {
  language: string;
  canonicalLanguage: string;
  canonicalTitle: string;
  /** Blocks whose translation was made from older canonical text. */
  staleBlockIds: string[];
  /** Blocks rendered in the canonical language in a locale that stays available. */
  fallbackBlockIds: string[];
}

// ============ BLOCK UNION ============

/**
 * Discriminated union of all supported block types.
 * The `type` field determines which block interface applies.
 */
export type JsonBlock =
  | JsonMarkdownBlock
  | JsonDividerBlock
  | JsonHtmlBlock
  | JsonSectionBlock
  | JsonCollapsibleBlock
  | JsonCalloutBlock
  | JsonConditionalBlock
  | JsonInteractiveBlock
  | JsonMultistepBlock
  | JsonGuidedBlock
  | JsonImageBlock
  | JsonCarouselBlock
  | JsonVideoBlock
  | JsonQuizBlock
  | JsonAssistantBlock
  | JsonInputBlock
  | JsonTerminalBlock
  | JsonTerminalConnectBlock
  | JsonChallengeBlock
  | JsonCodeBlockBlock
  | JsonGrotGuideBlock
  | JsonSnippetRefBlock;

// ============ ASSISTANT CUSTOMIZATION PROPS ============

/**
 * Assistant customization properties.
 * Can be added to blocks that support AI-powered customization.
 * When assistantEnabled is true, the block will show a "Customize" button
 * that uses Grafana Assistant to adapt content to the user's environment.
 */
export interface AssistantProps {
  /** Enable AI customization for this block */
  assistantEnabled?: boolean;
  /** Unique ID for localStorage persistence (auto-generated if not provided) */
  assistantId?: string;
  /** Type of content - affects AI prompts and customization behavior */
  assistantType?: 'query' | 'config' | 'code' | 'text';
}

/**
 * Editor-only annotation fields. Stripped before publish/export so the
 * runtime never sees them.
 *
 * Currently just `authorNote` — a private comment the author leaves on
 * a block (think: "TODO: revisit this selector"). Surfaced as a small
 * note icon + tooltip in the editor; never rendered to readers.
 */
export interface AuthorAnnotated {
  /**
   * Editor-only note attached to this block. Visible to authors in the
   * block list, never published. Stripped during export.
   */
  authorNote?: string;
}

// ============ CONTENT BLOCKS ============

/**
 * Markdown content block.
 * Content is rendered as formatted text with support for
 * headings, bold, italic, code, links, and lists.
 */
export interface JsonMarkdownBlock extends AssistantProps, AuthorAnnotated {
  type: 'markdown';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** Markdown-formatted content */
  content: string;
}

/**
 * Visual separator between adjacent guide blocks.
 */
export interface JsonDividerBlock extends AuthorAnnotated {
  type: 'divider';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
}

/**
 * Raw HTML content block.
 * Used for migration path from HTML guides - prefer markdown for new content.
 * HTML is sanitized before rendering.
 */
export interface JsonHtmlBlock extends AuthorAnnotated {
  type: 'html';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** Raw HTML content (will be sanitized) */
  content: string;
}

/**
 * Image block for displaying images.
 */
export interface JsonImageBlock extends AuthorAnnotated {
  type: 'image';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** Image source URL */
  src: string;
  /** Alt text for accessibility */
  alt?: string;
  /** Display width in pixels */
  width?: number;
  /** Display height in pixels */
  height?: number;
}

export interface JsonCarouselItem {
  src: string;
  alt: string;
  caption?: string;
}

export interface JsonCarouselBlock extends AuthorAnnotated {
  type: 'carousel';
  id?: string;
  items: JsonCarouselItem[];
}

/**
 * Video block for embedded video content.
 */
export interface JsonVideoBlock extends AuthorAnnotated {
  type: 'video';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** Video source URL. For `native`, may be a fully-qualified URL or a path relative to the guide's package root (e.g. `assets/demo.mp4`). */
  src: string;
  /** Video provider - determines embed method */
  provider?: 'youtube' | 'native' | 'vimeo';
  /** Video title for accessibility */
  title?: string;
  /** Start time in seconds */
  start?: number;
  /** End time in seconds */
  end?: number;
}

/**
 * Assistant wrapper block for AI-customizable content.
 * Wraps multiple child blocks, each getting their own customize button.
 * Uses Grafana Assistant to customize content based on user's datasources and environment.
 */
export interface JsonAssistantBlock extends AuthorAnnotated {
  type: 'assistant';
  /** Stable identifier for the assistant block (required for container blocks via CLI) */
  id?: string;
  /** Unique ID prefix for wrapped elements (auto-generated if not provided) */
  assistantId?: string;
  /** Type of content - affects AI prompts and customization behavior */
  assistantType?: 'query' | 'config' | 'code' | 'text';
  /** Child blocks to wrap with assistant functionality */
  blocks: JsonBlock[];
}

// ============ SECTION BLOCK ============

/**
 * Section block that acts as a sequence container.
 * Sections group related interactive steps and provide
 * sequential execution with "Do Section" functionality.
 */
export interface JsonSectionBlock extends AuthorAnnotated {
  type: 'section';
  /** Optional HTML id for the section */
  id?: string;
  /** Section title displayed as a heading */
  title?: string;
  /** Nested blocks within this section */
  blocks: JsonBlock[];
  /** Requirements that must be met before this section is accessible */
  requirements?: string[];
  /** Objectives tracked for completion of this section */
  objectives?: string[];
  /** Whether to auto-collapse this section on completion. Defaults to true. */
  autoCollapse?: boolean;
  whenRequirementsUnmet?: 'disable' | 'heading-only' | 'hide';
}

/**
 * Collapsible content block.
 * A presentational container that hides its nested blocks behind a toggle —
 * used to gate solutions or answers until a learner chooses to reveal them.
 * Holds content blocks only (no interactive/step types, no containers), so it
 * carries no completion state.
 */
export interface JsonCollapsibleBlock extends AuthorAnnotated {
  type: 'collapsible';
  /** Optional HTML id for the collapsible */
  id?: string;
  /** Label shown on the toggle control */
  title?: string;
  /** Whether the block starts collapsed. Defaults to true. */
  collapsed?: boolean;
  /** Content blocks hidden behind the toggle */
  blocks: PresentationalBlock[];
}

/**
 * Content-only blocks — the only blocks a collapsible may hold.
 * Mirrors `PresentationalBlockSchema` in json-guide.schema.ts.
 */
export type PresentationalBlock =
  | JsonMarkdownBlock
  | JsonDividerBlock
  | JsonHtmlBlock
  | JsonImageBlock
  | JsonCarouselBlock
  | JsonVideoBlock
  | JsonCalloutBlock;

// ============ CALLOUT BLOCK ============

/**
 * Callout block: a highlighted, labeled box for calling out anything the
 * author wants to set apart (an objective, a summary, a call to action —
 * the author writes the label, not a fixed vocabulary). Presentational
 * only, like `image`/`video`/`markdown` — it carries no completion state.
 *
 * Not to be confused with the unrelated `objectives?: string[]` field
 * present on other block types (e.g. `JsonSectionBlock`), which drives
 * auto-completion and is never rendered.
 */
export interface JsonCalloutBlock extends AuthorAnnotated {
  type: 'callout';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** Label shown at the top of the box, e.g. "Objective" */
  title: string;
  /** Markdown-formatted body content */
  content: string;
}

// ============ CONDITIONAL BLOCK ============

/**
 * Display mode for conditional blocks.
 * - 'inline': Content renders directly without wrapper (default)
 * - 'section': Content wrapped with section styling, collapse controls, and "Do" button
 */
export type ConditionalDisplayMode = 'inline' | 'section';

/**
 * Configuration for a conditional section branch.
 * Each branch (pass/fail) can have its own section configuration.
 */
export interface ConditionalSectionConfig {
  /** Section title for this branch */
  title?: string;
  /** Requirements that must be met before this section is accessible */
  requirements?: string[];
  /** Objectives tracked for completion of this section */
  objectives?: string[];
}

/**
 * Conditional block that shows different content based on conditions.
 * Evaluates conditions at runtime and displays the appropriate branch.
 * Uses the same condition syntax as requirements (e.g., has-datasource:prometheus).
 */
export interface JsonConditionalBlock extends AuthorAnnotated {
  type: 'conditional';
  /** Stable identifier for the conditional block (required for container blocks via CLI) */
  id?: string;
  /** Conditions that determine which branch to show (uses requirement syntax) */
  conditions: string[];
  /** Blocks shown when ALL conditions pass */
  whenTrue: JsonBlock[];
  /** Blocks shown when ANY condition fails */
  whenFalse: JsonBlock[];
  /** Optional description for authors (not shown to users) */
  description?: string;
  /** Display mode: 'inline' (default) or 'section' for section-styled rendering */
  display?: ConditionalDisplayMode;
  /** Target element for exists-reftarget condition (CSS selector or button text) */
  reftarget?: string;
  /** Section config for the 'pass' branch (only used when display is 'section') */
  whenTrueSectionConfig?: ConditionalSectionConfig;
  /** Section config for the 'fail' branch (only used when display is 'section') */
  whenFalseSectionConfig?: ConditionalSectionConfig;
}

// ============ INTERACTIVE BLOCKS ============

/**
 * Action types for JSON guide interactive elements.
 * Named differently from collaboration.types.ts InteractiveAction to avoid conflicts.
 *
 * The `popout` action toggles the docs panel between sidebar and floating modes.
 * It uses `targetvalue` ('sidebar' | 'floating') to select the target panel mode.
 */
export type JsonInteractiveAction = 'highlight' | 'button' | 'formfill' | 'navigate' | 'hover' | 'noop' | 'popout';

/**
 * Single-action interactive step.
 * Renders with "Show me" and "Do it" buttons by default.
 * Use showMe/doIt to control button visibility.
 * Supports AI customization via AssistantProps.
 */
export interface JsonInteractiveBlock extends AssistantProps, AuthorAnnotated {
  type: 'interactive';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** The action to perform (canonical authoring field). */
  action: JsonInteractiveAction;
  /**
   * camelCase alias for `action`. The Zod schema treats `action` as
   * canonical; the runtime JSON parser
   * (`src/docs-retrieval/json-parser.ts`) reads this slot too when
   * present so authors who prefer camelCase still get a working guide.
   */
  targetAction?: JsonInteractiveAction;
  /** CSS selector or Grafana selector for the target element (optional for noop actions) */
  reftarget?: string;
  /** camelCase alias for `reftarget`. Tolerated by the runtime parser. */
  refTarget?: string;
  /**
   * Value for formfill actions (supports regex patterns starting with ^ or $ or enclosed in /pattern/).
   * For popout actions, must be 'sidebar' (dock) or 'floating' (undock).
   */
  targetvalue?: string;
  /** camelCase alias for `targetvalue`. Tolerated by the runtime parser. */
  targetValue?: string;
  /**
   * Desired end state for a toggle target, so the step drives the control to
   * that state instead of clicking it blindly. `"true"`/`"false"` auto-detects
   * the control's state signal; `"<attribute>:<value>"` names it explicitly.
   *
   * String-only by the time it reaches the schema: a bare `true`/`false` is
   * accepted when authoring and coerced by `normalizeJsonGuideAliases`, because
   * the backend InteractiveGuide CRD cannot model a boolean-or-string field.
   */
  targetstate?: string;
  /** camelCase alias for `targetstate`. Tolerated by the runtime parser. */
  targetState?: boolean | string;
  /** Markdown description shown to the user */
  content: string;
  /** Tooltip/comment shown when highlighting the element */
  tooltip?: string;
  /** Requirements that must be met for this step */
  requirements?: string[];
  /** Objectives tracked for this step */
  objectives?: string[];
  /** Whether this step can be skipped if requirements fail */
  skippable?: boolean;
  /** Hint shown when step cannot be completed */
  hint?: string;
  /** Hint shown when form validation fails (for formfill actions with regex patterns) */
  formHint?: string;
  /** Enable strict validation for formfill (require targetvalue match). Default: false (any non-empty input) */
  validateInput?: boolean;

  // ---- Button Visibility ----
  /** Whether to show the "Show me" button (default: true) */
  showMe?: boolean;
  /** Whether to show the "Do it" button (default: true) */
  doIt?: boolean;

  // ---- Execution Control ----
  /** Mark step as complete BEFORE action executes (default: false) */
  completeEarly?: boolean;
  /** Post-action verification requirement (e.g., "on-page:/dashboard") */
  verify?: string;

  // ---- Lazy Render Support ----
  /** Enable progressive scroll discovery for virtualized containers (default: false) */
  lazyRender?: boolean;
  /** CSS selector for the scroll container when lazyRender is enabled (default: ".scrollbar-view") */
  scrollContainer?: string;

  // ---- Navigate: Guide Opening ----
  /** Guide to open in sidebar after navigation completes (e.g., "bundled:my-guide" or a docs URL) */
  openGuide?: string;
}

/**
 * Multi-step block for automated action sequences.
 * System performs all steps automatically when "Do it" is clicked.
 */
export interface JsonMultistepBlock extends AuthorAnnotated {
  type: 'multistep';
  /** Stable identifier for this block (required for container blocks via CLI) */
  id?: string;
  /** Markdown description shown to the user */
  content: string;
  /** Sequence of steps to execute automatically */
  steps: JsonStep[];
  /** Requirements for the entire multistep block */
  requirements?: string[];
  /** Objectives tracked for this block */
  objectives?: string[];
  /** Whether this block can be skipped */
  skippable?: boolean;
}

/**
 * Guided block for user-performed action sequences.
 * System highlights elements and waits for user to perform actions.
 */
export interface JsonGuidedBlock extends AuthorAnnotated {
  type: 'guided';
  /** Stable identifier for this block (required for container blocks via CLI) */
  id?: string;
  /** Markdown description shown to the user */
  content: string;
  /** Sequence of steps for user to perform */
  steps: JsonStep[];
  /** Timeout per step in milliseconds (default: 30000) */
  stepTimeout?: number;
  /** Requirements for the entire guided block */
  requirements?: string[];
  /** Objectives tracked for this block */
  objectives?: string[];
  /** Whether this block can be skipped */
  skippable?: boolean;
  /**
   * Persist completion from the final guided action signal.
   * For a final button or highlight action, click activation causes completion to persist during capture.
   * The application click handler runs after persistence.
   * A final action without click activation persists after its result.
   * Cancellation, timeout, or error does not persist completion.
   */
  completeEarly?: boolean;
}

// ============ STEP (shared by multistep & guided) ============

/**
 * Individual step within a multistep or guided block.
 * The parent block type determines execution semantics:
 * - multistep: steps are executed automatically
 * - guided: steps highlight and wait for user action
 */
export interface JsonStep {
  /** Stable identifier for this step (used for cross-step references). */
  id?: string;
  /** The action to perform or wait for (canonical authoring field). */
  action: JsonInteractiveAction;
  /** camelCase alias for `action`. Tolerated by the runtime parser. */
  targetAction?: JsonInteractiveAction;
  /** CSS selector or Grafana selector for the target element (optional for noop actions) */
  reftarget?: string;
  /** camelCase alias for `reftarget`. Tolerated by the runtime parser. */
  refTarget?: string;
  /**
   * Value for formfill actions (supports regex patterns starting with ^ or $ or enclosed in /pattern/).
   * For popout actions, must be 'sidebar' (dock) or 'floating' (undock).
   */
  targetvalue?: string;
  /** camelCase alias for `targetvalue`. Tolerated by the runtime parser. */
  targetValue?: string;
  /**
   * Desired end state for a toggle target. In a multistep the engine drives the
   * control to it; in a guided step an already-satisfied control completes
   * without asking the user to click it.
   *
   * String-only by the time it reaches the schema — see `targetstate` on
   * `JsonInteractiveBlock` for why a bare boolean is coerced, not carried.
   */
  targetstate?: string;
  /** camelCase alias for `targetstate`. Tolerated by the runtime parser. */
  targetState?: boolean | string;
  /** Requirements for this specific step */
  requirements?: string[];
  /** Tooltip shown during this step (multistep) */
  tooltip?: string;
  /** Description shown in the steps panel (guided) */
  description?: string;
  /** Whether this step can be skipped (guided only) */
  skippable?: boolean;
  /** Hint shown when form validation fails (for formfill actions with regex patterns) */
  formHint?: string;
  /** Enable strict validation for formfill (require targetvalue match). Default: false (any non-empty input) */
  validateInput?: boolean;
  /** Enable progressive scroll discovery for virtualized containers (default: false) */
  lazyRender?: boolean;
  /** CSS selector for the scroll container when lazyRender is enabled */
  scrollContainer?: string;
}

// ============ QUIZ BLOCK ============

/**
 * Quiz block for knowledge assessment.
 * Supports single or multiple choice questions with configurable completion modes.
 */
export interface JsonQuizBlock extends AuthorAnnotated {
  type: 'quiz';
  /** Stable identifier for this block (required for container blocks via CLI) */
  id?: string;
  /** The question text (supports markdown) */
  question: string;
  /** Answer choices */
  choices: JsonQuizChoice[];
  /** Allow multiple correct answers (checkbox style vs radio buttons) */
  multiSelect?: boolean;
  /** Completion mode: correct-only requires right answer, max-attempts reveals after X tries */
  completionMode?: 'correct-only' | 'max-attempts';
  /** Max attempts before revealing answer (only for max-attempts mode, default: 3) */
  maxAttempts?: number;
  /** Requirements that must be met for this quiz */
  requirements?: string[];
  /** Whether quiz can be skipped */
  skippable?: boolean;
  /**
   * Randomize choice display order (default: true). Set to false to render
   * in authored order. Choices with `pinned: true` keep their authored index
   * even when shuffling is enabled.
   */
  shuffle?: boolean;
}

/**
 * Individual choice for a quiz question.
 */
export interface JsonQuizChoice {
  /** Choice identifier (e.g., "a", "b", "c") */
  id: string;
  /** Choice text (supports markdown) */
  text: string;
  /** Is this a correct answer? */
  correct?: boolean;
  /** Hint shown when this wrong choice is selected */
  hint?: string;
  /**
   * Keep this choice at its authored index when the quiz is shuffled.
   * Useful for "All of the above" / "None of the above" answers that must
   * stay in a specific slot. Has no effect when `shuffle` is false.
   */
  pinned?: boolean;
}

// ============ INPUT BLOCK ============

/**
 * Input block for collecting user responses.
 * Responses can be stored and used as variables elsewhere in the guide:
 * - As requirements (e.g., "var-policyAccepted:true")
 * - As variable substitution in content (e.g., "{{datasourceName}}")
 * - As targetvalue in interactive blocks
 * - As variable substitution in reftarget selectors (e.g., "button:contains({{myDatasource}})")
 */
export interface JsonInputBlock extends AuthorAnnotated {
  type: 'input';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** The prompt/question text (supports markdown) */
  prompt: string;
  /** Input type determines the UI: text input, checkbox, or datasource picker */
  inputType: 'text' | 'boolean' | 'datasource' | 'checkbox-group';
  choices?: Array<{ id: string; text: string }>;
  format?: 'http-origin' | 'http-url';
  /** Variable name for storing/referencing the response */
  variableName: string;
  /** Placeholder text (for text input) */
  placeholder?: string;
  /** Label for boolean checkbox */
  checkboxLabel?: string;
  /** Default value */
  defaultValue?: string | boolean;
  /** Whether a response is required to proceed */
  required?: boolean;
  /** Regex pattern for text validation */
  pattern?: string;
  /** Message shown when validation fails */
  validationMessage?: string;
  /** Requirements that must be met for this input */
  requirements?: string[];
  /** Whether this input can be skipped */
  skippable?: boolean;
  /** Filter datasources by type (e.g., 'prometheus', 'loki'). Only used when inputType is 'datasource'. */
  datasourceFilter?: string;
  /**
   * Query run against the picked data source to confirm it holds the data this
   * guide teaches against. Its presence is what enables the check; it runs on
   * click only, never on a polling cadence. Only used when inputType is
   * 'datasource', and only against Prometheus, Loki, Tempo, and Pyroscope.
   */
  dataCheckQuery?: string;
  /** Message shown when the check finds no data */
  dataCheckFailureMessage?: string;
  /** Check query range start (defaults to "now-1h") */
  dataCheckTimeFrom?: string;
  /** Check query range end (defaults to "now") */
  dataCheckTimeTo?: string;
  /**
   * Make a failing check hold the section up. Off by default: the check reports
   * what it found and the user moves on. Turning it on makes this block a
   * tracked step that completes only on a pass, or a skip when `skippable`.
   */
  dataCheckBlocking?: boolean;
}

// ============ TERMINAL BLOCK ============

/**
 * Terminal command block.
 * Renders a shell command with "Copy" and "Exec" buttons.
 * Copy copies to clipboard; Exec sends the command to the connected Coda terminal.
 * Participates in sections and step counting like other interactive blocks.
 * @coupling Zod schema: JsonTerminalBlockSchema in json-guide.schema.ts
 */
export interface JsonTerminalBlock extends AuthorAnnotated {
  type: 'terminal';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** The shell command to display and execute */
  command: string;
  /** Markdown description shown to the user */
  content: string;
  /** Requirements that must be met for this step */
  requirements?: string[];
  /** Objectives tracked for this step */
  objectives?: string[];
  /** Whether this step can be skipped if requirements fail */
  skippable?: boolean;
  /** Hint shown when step cannot be completed */
  hint?: string;
}

// ============ TERMINAL CONNECT BLOCK ============

/**
 * Terminal connect block.
 * Renders a "Try in terminal" button that opens and connects to the Coda terminal.
 * Use this to provide a guided entry point for users to start using the terminal feature.
 * @coupling Zod schema: JsonTerminalConnectBlockSchema in json-guide.schema.ts
 */
export interface JsonTerminalConnectBlock extends AuthorAnnotated {
  type: 'terminal-connect';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** Markdown description shown above the button */
  content: string;
  /** Custom button text (defaults to "Try in terminal") */
  buttonText?: string;
  /** VM template to use (defaults to "vm-aws"). Set to "vm-aws-sample-app" for sample app VMs. */
  vmTemplate?: string;
  /** App name for sample-app template (e.g. "nginx", "mysql"). Only used with vm-aws-sample-app. */
  vmApp?: string;
  /** Scenario name for alloy-scenario template. Only used with vm-aws-alloy-scenario. */
  vmScenario?: string;
  /** Legacy: accepted so published guides still validate, and otherwise ignored. */
  credentials?: Array<{ tool: 'gcx' }>;
}

// ============ CHALLENGE BLOCK ============

/**
 * Progressive hint shown to the user when they're stuck on a challenge.
 */
export interface JsonChallengeHint {
  /** Markdown hint text */
  text: string;
}

/**
 * Challenge block: a CTF-style learning task that runs in a Coda VM.
 *
 * The block provisions a VM (same templates as terminal-connect), runs
 * setup commands to put it into a deliberately broken state, and then
 * verifies a success criterion when the user clicks "Check my work".
 * Progressive hints can be revealed one at a time.
 *
 * @coupling Zod schema: JsonChallengeBlockSchema in json-guide.schema.ts
 */
export interface JsonChallengeBlock extends AuthorAnnotated {
  type: 'challenge';
  /** Stable identifier for edit-block / remove-block addressing */
  id?: string;
  /**
   * Execution model for the challenge.
   *
   * - `'standard'` — runs against the user's own Grafana instance. No VM,
   *   no terminal. `successCriteria` is interpreted as a literal Pathfinder
   *   requirement string (e.g. `has-dashboard-named:My Dashboard`). The
   *   block renders the brief + Check my work immediately on mount; there's
   *   no Start button because there's no heavyweight provisioning to opt
   *   into. The `vmTemplate` / `vmScenario` / `vmApp` / `setupCommands` /
   *   `setupScript` fields are ignored when `mode === 'standard'`.
   * - `'coda'` (default when absent) — runs in a Coda VM with a terminal
   *   panel. Setup commands run server-side; `successCriteria` is typically
   *   a `coda-exit-zero:<command>` check against the VM. Full lifecycle:
   *   idle → connecting → preparing → ready → checking → solved /
   *   failed-check / setup-failed.
   *
   * The field is optional so legacy guides written before this discriminator
   * existed continue to render as Coda challenges without modification.
   */
  mode?: 'coda' | 'standard';
  /** Short title shown above the brief */
  title: string;
  /** Markdown problem statement explaining what to do */
  brief: string;
  /** VM template to provision (defaults to "vm-aws"). Ignored when `mode === 'standard'`. */
  vmTemplate?: string;
  /** Scenario name for the alloy-scenario template */
  vmScenario?: string;
  /** Sample app for the sample-app template */
  vmApp?: string;
  /**
   * Bash commands run sequentially in the sandbox VM after it is ready
   * and before "Check my work" becomes available.
   *
   * @deprecated Prefer `setupScript` for new challenges — it accepts
   *   multi-line shell (heredocs, control flow, etc.) and runs as a
   *   single command on the remote, which is significantly more
   *   ergonomic. `setupCommands` is still honored for back-compat with
   *   existing guides; the block editor migrates it to `setupScript` on
   *   first save. Runtime prefers `setupScript` when both are set.
   */
  setupCommands?: string[];
  /**
   * Bash script run in the sandbox VM after it is ready and before
   * "Check my work" becomes available. The whole string (including
   * newlines) is passed to the remote login shell as a single command,
   * so heredocs and multi-line control flow work as expected.
   *
   * A sentinel file at /tmp/pathfinder-ready is written automatically
   * after the script exits successfully, gating the success criterion
   * so it cannot pass prematurely. Non-zero exit aborts setup and
   * surfaces stderr to the learner.
   */
  setupScript?: string;
  /**
   * Requirement string evaluated when the user clicks "Check my work".
   * Typically a `coda-exit-zero:<command>` check, but any requirement
   * string is allowed.
   */
  successCriteria: string;
  /** Progressive hints, revealed one at a time as the user clicks. */
  hintLevels?: JsonChallengeHint[];
  /** Message shown when the success check fails */
  failureMessage?: string;
  /** Standard interactive-block fields */
  requirements?: string[];
  objectives?: string[];
  skippable?: boolean;
}

// ============ CODE BLOCK ============

/**
 * Code block for inserting code into Monaco editors.
 * Renders syntax-highlighted code with "Copy" and "Insert" buttons.
 * Copy copies code to clipboard; Insert clears the target Monaco editor and inserts the code.
 * Participates in sections and step counting like other interactive blocks.
 * @coupling Zod schema: JsonCodeBlockBlockSchema in json-guide.schema.ts
 */
export interface JsonCodeBlockBlock extends AuthorAnnotated {
  type: 'code-block';
  /** Stable identifier for edit-block / remove-block addressing (auto-assigned by the CLI when omitted) */
  id?: string;
  /** CSS selector for the Monaco editor container */
  reftarget: string;
  /** Programming language for syntax highlighting (e.g., 'javascript', 'typescript', 'python') */
  language?: string;
  /** The code to display and insert */
  code: string;
  /** Optional markdown description shown above the code block */
  content?: string;
  /** Requirements that must be met for this step */
  requirements?: string[];
  /** Objectives tracked for this step */
  objectives?: string[];
  /** Whether this step can be skipped if requirements fail */
  skippable?: boolean;
  /** Hint shown when step cannot be completed */
  hint?: string;
}

// ============ GROT GUIDE BLOCK ============

/**
 * CTA button on the grot guide welcome screen.
 */
export interface GrotGuideCta {
  /** Button text */
  text: string;
  /** Screen ID to navigate to */
  screenId: string;
}

/**
 * Welcome screen for a grot guide.
 */
export interface GrotGuideWelcome {
  /** Welcome screen title */
  title: string;
  /** Welcome screen body text (supports markdown) */
  body: string;
  /** Call-to-action buttons */
  ctas: GrotGuideCta[];
}

/**
 * Single option within a question screen.
 */
export interface GrotGuideOption {
  /** Option display text */
  text: string;
  /** Screen ID to navigate to when selected */
  screenId: string;
}

/**
 * Question screen in a grot guide.
 */
export interface GrotGuideQuestionScreen {
  type: 'question';
  /** Unique screen identifier */
  id: string;
  /** Question title */
  title: string;
  /** Answer options */
  options: GrotGuideOption[];
}

/**
 * Link within a grot guide result screen.
 */
export interface GrotGuideLinkItem {
  /** Link category (e.g., 'docs', 'tutorial', 'video') */
  type?: string;
  /** Display title for the link */
  title: string;
  /** Button/link text */
  linkText: string;
  /** URL target */
  href: string;
}

/**
 * Result screen in a grot guide (terminal node).
 */
export interface GrotGuideResultScreen {
  type: 'result';
  /** Unique screen identifier */
  id: string;
  /** Result title */
  title: string;
  /** Result body text (supports markdown) */
  body: string;
  /** Links to related resources */
  links?: GrotGuideLinkItem[];
}

/**
 * Discriminated union of grot guide screen types.
 */
export type GrotGuideScreen = GrotGuideQuestionScreen | GrotGuideResultScreen;

/**
 * Grot guide block — a self-contained choose-your-own-adventure decision tree.
 * Users start at the welcome screen, answer questions, and arrive at result screens.
 * @coupling Zod schema: JsonGrotGuideBlockSchema in json-guide.schema.ts
 */
export interface JsonGrotGuideBlock extends AuthorAnnotated {
  type: 'grot-guide';
  /** Stable identifier for edit-block / remove-block addressing (not exposed via the authoring CLI; grot-guide is authored in the dedicated decision-tree editor) */
  id?: string;
  /** Welcome screen shown at start */
  welcome: GrotGuideWelcome;
  /** All screens (questions and results) in the guide */
  screens: GrotGuideScreen[];
}

// ============ SNIPPET REFERENCE BLOCK ============

/**
 * Reference to a reusable snippet. The block resolves at parse time:
 * the parser fetches the snippet by id (CDN-first, bundled fallback),
 * validates its content, and splices the snippet's blocks into this
 * block's position. The renderer never sees a snippet-ref.
 *
 * Snippets are authored upstream in `grafana/interactive-tutorials` and
 * are immutable from the consumer's perspective. To customize an
 * inserted snippet, use the editor's "Detach" action to convert the ref
 * into the inlined block contents (one-way).
 *
 * @coupling Zod schema: JsonSnippetRefBlockSchema in json-guide.schema.ts
 */
export interface JsonSnippetRefBlock extends AuthorAnnotated {
  type: 'snippet-ref';
  /** Stable identifier for this ref instance (auto-assigned when omitted) */
  id?: string;
  /** Upstream snippet ID — kebab-case, matches the package-ID regex */
  snippetId: string;
}

// ============ TYPE GUARDS ============

/**
 * Type guard for JsonMarkdownBlock
 */
export function isMarkdownBlock(block: JsonBlock): block is JsonMarkdownBlock {
  return block.type === 'markdown';
}

export function isDividerBlock(block: JsonBlock): block is JsonDividerBlock {
  return block.type === 'divider';
}

/**
 * Type guard for JsonHtmlBlock
 */
export function isHtmlBlock(block: JsonBlock): block is JsonHtmlBlock {
  return block.type === 'html';
}

/**
 * Type guard for JsonSectionBlock
 */
export function isSectionBlock(block: JsonBlock): block is JsonSectionBlock {
  return block.type === 'section';
}

/**
 * Type guard for JsonCollapsibleBlock
 */
export function isCollapsibleBlock(block: JsonBlock): block is JsonCollapsibleBlock {
  return block.type === 'collapsible';
}

/**
 * Type guard for JsonCalloutBlock
 */
export function isCalloutBlock(block: JsonBlock): block is JsonCalloutBlock {
  return block.type === 'callout';
}

/**
 * Type guard for JsonConditionalBlock
 */
export function isConditionalBlock(block: JsonBlock): block is JsonConditionalBlock {
  return block.type === 'conditional';
}

/**
 * Type guard for JsonInteractiveBlock
 */
export function isInteractiveBlock(block: JsonBlock): block is JsonInteractiveBlock {
  return block.type === 'interactive';
}

/**
 * Type guard for JsonMultistepBlock
 */
export function isMultistepBlock(block: JsonBlock): block is JsonMultistepBlock {
  return block.type === 'multistep';
}

/**
 * Type guard for JsonGuidedBlock
 */
export function isGuidedBlock(block: JsonBlock): block is JsonGuidedBlock {
  return block.type === 'guided';
}

/**
 * Type guard for JsonImageBlock
 */
export function isImageBlock(block: JsonBlock): block is JsonImageBlock {
  return block.type === 'image';
}

export function isCarouselBlock(block: JsonBlock): block is JsonCarouselBlock {
  return block.type === 'carousel';
}

/**
 * Type guard for JsonVideoBlock
 */
export function isVideoBlock(block: JsonBlock): block is JsonVideoBlock {
  return block.type === 'video';
}

/**
 * Type guard for JsonQuizBlock
 */
export function isQuizBlock(block: JsonBlock): block is JsonQuizBlock {
  return block.type === 'quiz';
}

/**
 * Type guard for JsonAssistantBlock
 */
export function isAssistantBlock(block: JsonBlock): block is JsonAssistantBlock {
  return block.type === 'assistant';
}

/**
 * Type guard for JsonInputBlock
 */
export function isInputBlock(block: JsonBlock): block is JsonInputBlock {
  return block.type === 'input';
}

/**
 * Type guard for JsonTerminalBlock
 */
export function isTerminalBlock(block: JsonBlock): block is JsonTerminalBlock {
  return block.type === 'terminal';
}

/**
 * Type guard for JsonTerminalConnectBlock
 */
export function isTerminalConnectBlock(block: JsonBlock): block is JsonTerminalConnectBlock {
  return block.type === 'terminal-connect';
}

/**
 * Type guard for JsonChallengeBlock
 */
export function isChallengeBlock(block: JsonBlock): block is JsonChallengeBlock {
  return block.type === 'challenge';
}

/**
 * Type guard for JsonCodeBlockBlock
 */
export function isCodeBlockBlock(block: JsonBlock): block is JsonCodeBlockBlock {
  return block.type === 'code-block';
}

/**
 * Type guard for JsonGrotGuideBlock
 */
export function isGrotGuideBlock(block: JsonBlock): block is JsonGrotGuideBlock {
  return block.type === 'grot-guide';
}

/**
 * Type guard for JsonSnippetRefBlock
 */
export function isSnippetRefBlock(block: JsonBlock): block is JsonSnippetRefBlock {
  return block.type === 'snippet-ref';
}

/**
 * Type guard to check if a block has assistant customization enabled
 */
export function hasAssistantEnabled(block: JsonBlock): block is JsonBlock & AssistantProps {
  return 'assistantEnabled' in block && block.assistantEnabled === true;
}
