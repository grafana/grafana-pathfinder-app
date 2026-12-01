/**
 * Zod Schemas for JSON Guide Types
 *
 * Runtime validation schemas that mirror the TypeScript types in json-guide.types.ts.
 * Type coupling is verified by tests in src/validation/__tests__/type-coupling.test.ts.
 *
 * @coupling Types: json-guide.types.ts - schemas must stay in sync with types
 */

import { z } from 'zod';

import type { JsonBlock } from './json-guide.types';
import { isValidRequirement, unknownRequirementMessage } from './requirements.types';

// ============ COMPLETENESS MESSAGES ============
//
// These message strings are referenced by the CLI's empty-container filters
// (src/cli/utils/package-io.ts and src/cli/commands/add-block.ts). Authoring
// commands legitimately produce transient empty containers between
// `add-block <container>` and the first `add-step` / `add-choice`; the
// filters drop these specific Zod issues so a mid-flight package is still
// persistable. The standalone `pathfinder-cli validate --package` path
// surfaces them as expected.
//
// Keep schema-side message text and CLI-side filter checks in lockstep by
// importing these constants on both sides instead of grepping by literal.

export const EMPTY_STEPS_MESSAGE = 'At least one step is required';
export const EMPTY_CHOICES_MESSAGE = 'At least one choice is required';
export const EMPTY_SCREENS_MESSAGE = 'At least one screen is required';
export const EMPTY_CONDITIONS_MESSAGE = 'At least one condition is required';
export const QUIZ_NO_CORRECT_CHOICE_PREFIX = 'Quiz has no correct choice yet';
export const QUIZ_MULTI_CORRECT_PREFIX = 'Single-select quiz has more than one correct choice';

/** Wide enough for any real PromQL/LogQL/TraceQL selector, narrow enough that a pasted payload is rejected at authoring time. */
const MAX_DATA_CHECK_QUERY_LENGTH = 2000;

// ============ PRIMITIVE SCHEMAS ============

/**
 * Schema for a single requirement / condition token. Wraps a plain string
 * with a refinement that rejects tokens not recognized by
 * `isValidRequirement` and suggests a fix via `unknownRequirementMessage`.
 *
 * Used wherever the JSON model accepts requirement expressions
 * (`requirements`, `conditions`). The check fires at every Zod parse, which
 * means `validatePackage()`, the CLI's in-flight `validatePackageState`, and
 * any future MCP-layer schema parse all enforce the same vocabulary.
 */
const RequirementTokenSchema = z.string().superRefine((token, ctx) => {
  if (!isValidRequirement(token)) {
    ctx.addIssue({ code: 'custom', message: unknownRequirementMessage(token) });
  }
});

/**
 * Schemas for the two condition-carrying fields that stay permissive where
 * `RequirementTokenSchema` is strict. Both are deliberate, and both for the
 * same reason.
 *
 * `upsert-learning-path.sh` forwards `objectives` and `verify` to the
 * InteractiveGuide CRD under jq shape checks alone, and `backend-guide.ts`
 * re-runs `validateGuide` on CRD-sourced content at render time. A Zod
 * rejection there returns `{ isValid: false, guide: null }`, so a token check
 * here would blank an already-published guide for its reader rather than flag
 * one bad field. Both fields were documented as something other than a
 * condition for their whole shipped history — `objectives` as learning
 * metadata, `verify` as a CSS selector — so customer stacks this repo cannot
 * enumerate may hold exactly the values that documentation invited.
 *
 * The vocabulary is enforced one layer later, and not silently:
 * `condition-validator` walks both fields and warns, `validate --strict`
 * promotes that warning to an error at the authoring gates, `json-parser`
 * drops an unexecutable objective, and the runtime refuses to complete a step
 * on any non-`satisfied` verdict — so an unrecognised `verify` fails that one
 * step's verification instead of erasing the guide around it.
 */
const ObjectiveTokenSchema = z.string();
const VerifyConditionSchema = z.string();

const objectivesDescription = (container: 'block' | 'section' | 'branch'): string => {
  // Only blocks carry `skippable`; sections and conditional branches have no such field to weigh it against.
  const closing =
    container === 'block'
      ? 'Prefer this over `skippable` for work the reader may already have done: skippable only lets them past the step, objectives record it as done.'
      : `When a ${container}'s objectives hold, every step inside it is marked complete too.`;
  return `Conditions that automatically complete this ${container}, in the same vocabulary as \`requirements\`. Every objective must be satisfied for completion, including after assistance. Checked first, before eligibility and requirements, so a ${container} whose objectives already hold is marked complete without the reader acting (e.g. has-datasource:prometheus for a ${container} that creates one). ${closing}`;
};

/**
 * Desired end state for a toggle target. `true`/`false` auto-detects the
 * control's state signal; `"<attribute>:<value>"` names it explicitly.
 */
const TargetStateSchema = z
  .string()
  .optional()
  .refine(
    (value) => value === undefined || value === 'true' || value === 'false' || /^[a-zA-Z][\w-]*:.+$/.test(value.trim()),
    { error: 'targetstate must be "true", "false", or "<attribute>:<value>" (e.g. "aria-expanded:true")' }
  )
  .describe(
    'Desired end state for a toggle target. The step reads the control and only clicks when the state differs, so it is safe to re-run. Use "true"/"false" to auto-detect (aria-expanded, aria-pressed, checked, aria-checked, aria-selected), or "<attribute>:<value>" when the control exposes state some other way. Authoring a bare `true`/`false` is accepted: `normalizeJsonGuideAliases` coerces it to the string form before this schema runs, because the backend InteractiveGuide CRD cannot model a boolean-or-string field.'
  );

/**
 * Schema for safe URLs (http/https only).
 */
const SafeUrlSchema = z
  .string()
  .min(1)
  .refine(
    (url) => {
      try {
        const parsed = new URL(url, 'https://example.com');
        return ['http:', 'https:'].includes(parsed.protocol);
      } catch {
        return false;
      }
    },
    { error: 'URL must use http or https protocol' }
  );

/**
 * Schema for interactive action types.
 * @coupling Type: JsonInteractiveAction
 */
export const JsonInteractiveActionSchema = z.enum([
  'highlight',
  'button',
  'formfill',
  'navigate',
  'hover',
  'noop',
  'popout',
]);

/**
 * Allowed targetvalue values for the `popout` action.
 * - 'sidebar' docks the panel back into the Grafana sidebar.
 * - 'floating' undocks the panel into a floating window.
 */
const POPOUT_TARGET_VALUES = ['sidebar', 'floating'] as const;

// ============ FIELD-NAME ALIAS ACCEPTANCE ============
//
// The canonical authoring form is lowercase (`action`, `reftarget`,
// `targetvalue`, `targetcomment`). The runtime JSON parser
// (`src/docs-retrieval/json-parser.ts`) additionally tolerates the
// camelCase aliases (`targetAction`, `refTarget`, `targetValue`,
// `targetComment`) on the raw JSON input so authors who lean on the
// engine's JS conventions don't trip a runtime failure.
//
// `validate-guide.ts` enforces the canonical lowercase shape — the
// CLI's flag generator and Commander help text depend on the strict
// schema and breaking that contract is out of scope here. The runtime
// parser's lenience is the back-compat hatch.
//
// Author tooling (CLI, MCP) emits the lowercase canonical form.

// ============ QUIZ SCHEMAS ============

/**
 * Schema for quiz choice.
 * @coupling Type: JsonQuizChoice
 */
export const JsonQuizChoiceSchema = z.object({
  id: z.string().min(1, 'Choice id is required').describe('Choice identifier (e.g., "a", "b", "c")'),
  text: z.string().min(1, 'Choice text is required').describe('Visible choice text'),
  correct: z.boolean().optional().describe('Mark this choice as correct'),
  hint: z.string().optional().describe('Hint shown when this choice is selected'),
  pinned: z.boolean().optional().describe('Keep this choice at its authored index when the quiz is shuffled'),
});

// ============ STEP SCHEMA ============

/**
 * Schema for individual step within multistep/guided blocks.
 * @coupling Type: JsonStep
 */
export const JsonStepSchema = z
  .object({
    id: z.string().optional().describe('Stable identifier for this step (used for cross-step references)'),
    action: JsonInteractiveActionSchema.describe('Action to perform on target element'),
    // reftarget is optional for noop actions (informational steps)
    reftarget: z
      .string()
      .optional()
      .describe(
        'Verified Grafana DOM selector (CSS or data-testid) for the target element, taken from pathfinder_find_steps or given by the user. Required for non-noop actions. Prefer a `grafana:` selector path, a `data-testid` or a structural or ARIA `role` selector. Button text, `:contains()` and `:text()` match only the English Grafana UI and are not allowed in a guide that ships a translation. Never invent or guess one; without a verified selector, use `[data-testid="TODO-<target>"]` and start the enclosing `multistep` or `guided` block\'s `content` with `**⚠️ TODO: add the selector for <target>**` (step descriptions are not always shown). A wrong selector silently breaks the guide at runtime — the validator cannot catch this.'
      ),

    targetvalue: z
      .string()
      .optional()
      .describe('Value for formfill or popout (formfill: input value; popout: sidebar|floating)'),
    targetstate: TargetStateSchema,
    requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
    tooltip: z.string().optional().describe('Tooltip shown on highlighted element'),
    description: z.string().optional().describe('Step description shown to the user'),
    skippable: z.boolean().optional().describe('Allow user to skip this step'),
    formHint: z.string().optional().describe('Validation-failure message for formfill input fields'),
    validateInput: z.boolean().optional().describe('Strictly validate formfill input against targetvalue'),
    lazyRender: z.boolean().optional().describe('Wait for target to appear in DOM (virtual scroll support)'),
    scrollContainer: z.string().optional().describe('CSS selector of scroll container for lazy-rendered targets'),
  })
  .refine(
    (step) => {
      // Actions that don't operate on a DOM element don't require reftarget
      if (step.action === 'noop' || step.action === 'popout') {
        return true;
      }
      return step.reftarget !== undefined && step.reftarget.trim() !== '';
    },
    { error: "Non-noop actions require 'reftarget'" }
  )
  .refine(
    (step) => {
      if (step.action === 'formfill' && step.validateInput === true) {
        return step.targetvalue !== undefined && step.targetvalue !== '';
      }
      return true;
    },
    { error: "formfill with validateInput requires 'targetvalue'" }
  )
  .refine(
    (step) => {
      if (step.action === 'popout') {
        return step.targetvalue !== undefined && POPOUT_TARGET_VALUES.includes(step.targetvalue as never);
      }
      return true;
    },
    { error: "popout actions require 'targetvalue' to be 'sidebar' or 'floating'" }
  );

// ============ ASSISTANT PROPS SCHEMA ============

/**
 * Schema for assistant customization properties.
 * Can be added to blocks that support AI-powered customization.
 * @coupling Type: AssistantProps
 */
export const AssistantPropsSchema = z.object({
  assistantEnabled: z.boolean().optional(),
  assistantId: z.string().optional(),
  assistantType: z.enum(['query', 'config', 'code', 'text']).optional(),
});

/**
 * Schema for editor-only annotation fields. Spread into every block
 * schema so authors can attach a private note to any block; stripped
 * from published output by the editor's export path.
 * @coupling Type: AuthorAnnotated
 */
export const AuthorAnnotatedSchema = z.object({
  authorNote: z.string().optional(),
});

// ============ CONTENT BLOCK SCHEMAS ============

/**
 * Schema for markdown block with assistant props.
 * @coupling Type: JsonMarkdownBlock
 */
export const JsonMarkdownBlockSchema = z.object({
  type: z.literal('markdown'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  content: z.string().min(1, 'Markdown content is required').describe('Markdown body shown to the user'),
  // Assistant customization props
  ...AssistantPropsSchema.shape,
  // Editor-only annotation (stripped on export)
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for a content divider. It intentionally has no reader-visible
 * fields: the block renders a semantic horizontal rule.
 * @coupling Type: JsonDividerBlock
 */
export const JsonDividerBlockSchema = z.object({
  type: z.literal('divider'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for HTML block.
 * @coupling Type: JsonHtmlBlock
 */
export const JsonHtmlBlockSchema = z.object({
  type: z.literal('html'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  content: z.string().min(1, 'HTML content is required').describe('Sanitized HTML body shown to the user'),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for image block.
 * @coupling Type: JsonImageBlock
 */
export const JsonImageBlockSchema = z.object({
  type: z.literal('image'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  src: SafeUrlSchema.describe('Image URL (http/https only)'),
  alt: z.string().optional().describe('Alt text for accessibility'),
  width: z.number().optional().describe('Display width in pixels'),
  height: z.number().optional().describe('Display height in pixels'),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for video block.
 * @coupling Type: JsonVideoBlock
 */
// JsonVideoBlockSchema — see the SafeUrlSchema description on `src` below.
// YouTube watch (`/watch?v=`), short (`youtu.be/`), and shorts URLs are
// auto-normalized to the embed form by the CLI runner before this schema
// runs (see `src/cli/utils/input-normalizers.ts`).
export const JsonVideoBlockSchema = z.object({
  type: z.literal('video'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  src: SafeUrlSchema.describe(
    'Video URL. YouTube must be an embed URL (`youtube.com/embed/<id>`); watch (`/watch?v=`), short (`youtu.be/`), and shorts URLs are auto-converted by the CLI to the embed form before this field is persisted. Vimeo watch URLs (`vimeo.com/<id>`) are auto-converted to the player embed form. For `native`, the value may be a fully-qualified http/https URL or a path relative to the guide package root (e.g. `assets/demo.mp4`).'
  ),
  provider: z.enum(['youtube', 'native', 'vimeo']).optional().describe('Video provider hint'),
  title: z.string().optional().describe('Display title'),
  start: z.number().min(0).optional().describe('Start time in seconds'),
  end: z.number().min(0).optional().describe('End time in seconds'),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for callout block.
 * @coupling Type: JsonCalloutBlock
 */
export const JsonCalloutBlockSchema = z.object({
  type: z.literal('callout'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  title: z.string().min(1, 'Callout title is required').describe('Label shown at the top of the box, e.g. "Objective"'),
  content: z.string().min(1, 'Callout content is required').describe('Markdown-formatted body content'),
  ...AuthorAnnotatedSchema.shape,
});

// ============ INTERACTIVE BLOCK SCHEMAS ============

/**
 * Schema for single-action interactive block with assistant props.
 * @coupling Type: JsonInteractiveBlock
 */
export const JsonInteractiveBlockSchema = z
  .object({
    type: z.literal('interactive'),
    id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
    action: JsonInteractiveActionSchema.describe('Action to perform on target element'),
    // reftarget is optional for noop actions (informational steps)
    reftarget: z
      .string()
      .optional()
      .describe(
        'Verified Grafana DOM selector (CSS or data-testid) for the target element, taken from pathfinder_find_steps or given by the user. Required for non-noop actions. Prefer a `grafana:` selector path, a `data-testid` or a structural or ARIA `role` selector. Button text, `:contains()` and `:text()` match only the English Grafana UI and are not allowed in a guide that ships a translation. Never invent or guess one; without a verified selector, use `[data-testid="TODO-<target>"]` and start the block\'s `content` with `**⚠️ TODO: add the selector for <target>**`. A wrong selector silently breaks the guide at runtime — the validator cannot catch this.'
      ),

    targetvalue: z
      .string()
      .optional()
      .describe('Value for formfill or popout (formfill: input value; popout: sidebar|floating)'),
    targetstate: TargetStateSchema,
    content: z
      .string()
      .min(1, 'Interactive content is required')
      .describe('Instructional text shown to user (markdown)'),
    tooltip: z.string().optional().describe('Tooltip shown on highlighted element'),
    requirements: z
      .array(RequirementTokenSchema)
      .optional()
      .describe('Prerequisite conditions, one condition per entry (e.g., on-page:/dashboards)'),
    objectives: z.array(ObjectiveTokenSchema).optional().describe(objectivesDescription('block')),
    skippable: z.boolean().optional().describe('Allow user to skip this block'),
    hint: z.string().optional().describe('Hint text shown if user is stuck'),
    formHint: z.string().optional().describe('Validation-failure message for formfill input fields'),
    validateInput: z.boolean().optional().describe('Strictly validate formfill input against targetvalue'),
    showMe: z.boolean().optional().describe('Enable "Show me" button (highlights target without acting)'),
    doIt: z.boolean().optional().describe('Enable "Do it" button (performs action automatically)'),
    completeEarly: z.boolean().optional().describe('Allow completion before all steps done'),
    verify: VerifyConditionSchema.optional().describe(
      'Post-action verification condition, evaluated after the action runs; the step completes only once it is satisfied. Same condition vocabulary as `requirements` (e.g., on-page:/connections/datasources/edit) — not a CSS selector. One string, comma-separated for more than one condition.'
    ),
    lazyRender: z.boolean().optional().describe('Wait for target to appear in DOM (virtual scroll support)'),
    scrollContainer: z.string().optional().describe('CSS selector of scroll container for lazy-rendered targets'),
    openGuide: z
      .string()
      .optional()
      .describe('Guide ID to open during an internal navigate action (ignored for external http(s) targets)'),
    // Assistant customization props
    ...AssistantPropsSchema.shape,
    // Editor-only annotation (stripped on export)
    ...AuthorAnnotatedSchema.shape,
  })
  .refine(
    (block) => {
      if (block.action === 'noop' || block.action === 'popout') {
        return true;
      }
      return block.reftarget !== undefined && block.reftarget.trim() !== '';
    },
    { error: "Non-noop actions require 'reftarget'" }
  )
  .refine(
    (block) => {
      if (block.action === 'formfill' && block.validateInput === true) {
        return block.targetvalue !== undefined && block.targetvalue !== '';
      }
      return true;
    },
    { error: "formfill with validateInput requires 'targetvalue'" }
  )
  .refine(
    (block) => {
      if (block.action === 'popout') {
        return block.targetvalue !== undefined && POPOUT_TARGET_VALUES.includes(block.targetvalue as never);
      }
      return true;
    },
    { error: "popout actions require 'targetvalue' to be 'sidebar' or 'floating'" }
  );

/**
 * Schema for multistep block.
 * @coupling Type: JsonMultistepBlock
 */
export const JsonMultistepBlockSchema = z.object({
  type: z.literal('multistep'),
  id: z.string().optional().describe('Stable identifier for this block (required for container blocks via CLI)'),
  content: z.string().min(1, 'Multistep content is required').describe('Block heading/intro text'),
  steps: z.array(JsonStepSchema).min(1, EMPTY_STEPS_MESSAGE).describe('Ordered steps; populated via add-step'),
  requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
  objectives: z.array(ObjectiveTokenSchema).optional().describe(objectivesDescription('block')),
  skippable: z.boolean().optional().describe('Allow user to skip this block'),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for guided block.
 * @coupling Type: JsonGuidedBlock
 */
export const JsonGuidedBlockSchema = z.object({
  type: z.literal('guided'),
  id: z.string().optional().describe('Stable identifier for this block (required for container blocks via CLI)'),
  content: z.string().min(1, 'Guided content is required').describe('Block heading/intro text'),
  steps: z.array(JsonStepSchema).min(1, EMPTY_STEPS_MESSAGE).describe('Ordered steps; populated via add-step'),
  stepTimeout: z.number().optional().describe('Per-step timeout in milliseconds'),
  requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
  objectives: z.array(ObjectiveTokenSchema).optional().describe(objectivesDescription('block')),
  skippable: z.boolean().optional().describe('Allow user to skip this block'),
  completeEarly: z
    .boolean()
    .optional()
    .describe(
      'Persist the guided block at its final completion signal. For a final button or highlight action, click activation causes completion to persist during capture, before the application click handler runs. A final action without click activation persists after its result. Cancellation, timeout, or error does not persist completion. Authored objectives still gate completion.'
    ),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for quiz block.
 *
 * Single-select quizzes (`multiSelect !== true`) must have exactly one
 * `correct: true` choice; multi-select quizzes must have at least one. The
 * empty-choices case is left to the standalone `validatePackage` completeness
 * check so the authoring flow can hold a transient empty quiz between
 * `add-block quiz` and the first `add-choice`.
 *
 * @coupling Type: JsonQuizBlock
 */
export const JsonQuizBlockSchema = z
  .object({
    type: z.literal('quiz'),
    id: z.string().optional().describe('Stable identifier for this block (required for container blocks via CLI)'),
    question: z.string().min(1, 'Quiz question is required').describe('Question text shown to the user'),
    choices: z
      .array(JsonQuizChoiceSchema)
      .min(1, EMPTY_CHOICES_MESSAGE)
      .describe('Quiz choices; populated via add-choice'),
    multiSelect: z.boolean().optional().describe('Allow selecting more than one choice'),
    completionMode: z.enum(['correct-only', 'max-attempts']).optional().describe('How the quiz is considered complete'),
    maxAttempts: z.number().optional().describe('Number of attempts allowed when completionMode=max-attempts'),
    requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
    skippable: z.boolean().optional().describe('Allow user to skip this block'),
    shuffle: z
      .boolean()
      .optional()
      .describe('Randomize choice display order (default: true); pinned choices keep their authored index'),
    ...AuthorAnnotatedSchema.shape,
  })
  .superRefine((quiz, ctx) => {
    // Empty quizzes are a transient authoring state; the publish-time
    // `validatePackage` completeness check covers them. Skip here so
    // `add-block quiz --id q` doesn't fail before the first `add-choice`.
    if (!quiz.choices || quiz.choices.length === 0) {
      return;
    }
    const correctCount = quiz.choices.filter((c) => c.correct === true).length;
    if (quiz.multiSelect === true) {
      if (correctCount === 0) {
        // "No correct yet" is a transient authoring state — the publish-time
        // `validatePackage` enforces it, the in-flight authoring filter
        // (`isEmptyContainerCompletenessMessage`) tolerates it so an agent
        // can add the un-marked choice before the correct one.
        ctx.addIssue({
          code: 'custom',
          path: ['choices'],
          message: `${QUIZ_NO_CORRECT_CHOICE_PREFIX} (mark a choice with --correct on add-choice or edit-block).`,
        });
      }
      return;
    }
    // Default: single-select. Two distinct failure modes — split so the
    // CLI can tolerate "no correct yet" (transient) but reject "two correct"
    // (genuine authoring bug) at write time.
    if (correctCount === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['choices'],
        message: `${QUIZ_NO_CORRECT_CHOICE_PREFIX} (mark a choice with --correct on add-choice or edit-block).`,
      });
      return;
    }
    if (correctCount > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['choices'],
        message: `${QUIZ_MULTI_CORRECT_PREFIX} (got ${correctCount}). Pass --multi-select on the quiz, or unset --correct on the extras with edit-block.`,
      });
    }
  });

/**
 * Schema for input block (collects user responses).
 * @coupling Type: JsonInputBlock
 */
export const JsonInputBlockSchema = z
  .object({
    type: z.literal('input'),
    id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
    prompt: z.string().min(1, 'Input prompt is required').describe('Prompt shown above the input'),
    inputType: z.enum(['text', 'boolean', 'datasource', 'checkbox-group']).describe('Kind of input to render'),
    choices: z
      .array(
        z.object({
          id: z
            .string()
            .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use a stable option ID with letters, numbers, underscores, or hyphens'),
          text: z.string().trim().min(1),
        })
      )
      .max(20)
      .optional(),
    format: z.enum(['http-origin', 'http-url']).optional(),
    variableName: z
      .string()
      .min(1, 'Variable name is required')
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Variable name must be a valid identifier')
      .describe('Variable name used to reference the captured value (valid JS identifier)'),
    placeholder: z.string().optional().describe('Placeholder text for text input'),
    checkboxLabel: z.string().optional().describe('Label shown next to a boolean checkbox'),
    defaultValue: z.union([z.string(), z.boolean()]).optional().describe('Default value (string or boolean)'),
    required: z.boolean().optional().describe('Whether the input must be provided to continue'),
    pattern: z.string().optional().describe('Regex pattern the value must match (text inputs only)'),
    validationMessage: z.string().optional().describe('Message shown when validation fails'),
    requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
    skippable: z.boolean().optional().describe('Allow user to skip this block'),
    datasourceFilter: z.string().optional().describe('Filter for datasource input (e.g., loki, prometheus)'),
    dataCheckQuery: z
      .string()
      .trim()
      .min(1, 'Data check query cannot be empty')
      .max(MAX_DATA_CHECK_QUERY_LENGTH, `Data check query cannot exceed ${MAX_DATA_CHECK_QUERY_LENGTH} characters`)
      .optional()
      .describe(
        "Query run against the picked data source to confirm it holds this guide's data. Its presence enables the check. Datasource inputs only, and only Prometheus, Loki, Tempo, and Pyroscope can be checked."
      ),
    dataCheckFailureMessage: z.string().optional().describe('Message shown when the check finds no data'),
    dataCheckTimeFrom: z.string().optional().describe('Check query range start (defaults to now-1h)'),
    dataCheckTimeTo: z.string().optional().describe('Check query range end (defaults to now)'),
    dataCheckBlocking: z
      .boolean()
      .optional()
      .describe(
        'Make a failing check hold the section up. Off by default, where the check only reports what it found.'
      ),
    ...AuthorAnnotatedSchema.shape,
  })
  .superRefine((block, ctx) => {
    const dataCheckFields = [
      'dataCheckQuery',
      'dataCheckFailureMessage',
      'dataCheckTimeFrom',
      'dataCheckTimeTo',
      'dataCheckBlocking',
    ] as const;

    if (block.variableName === '__choice_completed_blocks') {
      ctx.addIssue({
        code: 'custom',
        path: ['variableName'],
        message: 'This variable name is reserved for guide completion',
      });
    }
    if (block.inputType === 'checkbox-group') {
      if (!block.choices?.length) {
        ctx.addIssue({ code: 'custom', path: ['choices'], message: 'A checkbox group needs at least one option' });
      }
      if (new Set(block.choices?.map((choice) => choice.id)).size !== block.choices?.length) {
        ctx.addIssue({ code: 'custom', path: ['choices'], message: 'Option IDs must be unique within a group' });
      }
      for (const field of ['placeholder', 'checkboxLabel', 'defaultValue', 'pattern', 'format'] as const) {
        if (block[field] !== undefined) {
          ctx.addIssue({ code: 'custom', path: [field], message: `${field} does not apply to checkbox groups` });
        }
      }
    } else if (block.choices !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['choices'], message: 'choices requires a checkbox group' });
    }
    if (block.format && block.inputType !== 'text') {
      ctx.addIssue({ code: 'custom', path: ['format'], message: 'format requires a text input' });
    }
    if (block.inputType !== 'datasource') {
      for (const field of dataCheckFields) {
        if (block[field] !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: `\`${field}\` only applies when inputType is "datasource".`,
          });
        }
      }
      return;
    }

    if (block.dataCheckQuery) {
      // A blocking check is a tracked step, and its completion record is keyed
      // on the block id. A generated id moves whenever the guide is edited,
      // orphaning every record earned under the old one.
      if (block.dataCheckBlocking) {
        if (!block.id?.trim()) {
          ctx.addIssue({
            code: 'custom',
            path: ['id'],
            message: 'A blocking data check needs an explicit `id`, so its completion records survive an edit.',
          });
        }
        // A blocking check gates a section and writes durable completion, so it
        // only ever runs against a data source the user chose. Seeding the pick
        // would let it complete against one they never saw, and the tracked
        // renderer drops the field anyway — inert, not merely unwise.
        if (block.defaultValue !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['defaultValue'],
            message: '`defaultValue` cannot seed a blocking data check — the user has to pick the data source.',
          });
        }
      }
      return;
    }
    // Without a query there is no check, so the fields that configure one are
    // silently inert — which reads to an author as a check that never runs.
    for (const field of dataCheckFields.filter((f) => f !== 'dataCheckQuery')) {
      if (block[field] !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `\`${field}\` has no effect without \`dataCheckQuery\`.`,
        });
      }
    }
  });

// ============ TERMINAL BLOCK SCHEMA ============

/**
 * Schema for terminal command block.
 * @coupling Type: JsonTerminalBlock
 */
export const JsonTerminalBlockSchema = z.object({
  type: z.literal('terminal'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  command: z.string().min(1, 'Terminal command is required').describe('Command to execute in the terminal'),
  content: z.string().min(1, 'Terminal content is required').describe('Instructional text shown to the user'),
  requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
  objectives: z.array(ObjectiveTokenSchema).optional().describe(objectivesDescription('block')),
  skippable: z.boolean().optional().describe('Allow user to skip this block'),
  hint: z.string().optional().describe('Hint text shown if user is stuck'),
  ...AuthorAnnotatedSchema.shape,
});

// ============ TERMINAL CONNECT BLOCK SCHEMA ============

/**
 * Schema for terminal connect block.
 * @coupling Type: JsonTerminalConnectBlock
 */
export const JsonTerminalConnectBlockSchema = z.object({
  type: z.literal('terminal-connect'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  content: z.string().min(1, 'Terminal connect content is required').describe('Instructional text shown to the user'),
  buttonText: z.string().optional().describe('Connect button label'),
  vmTemplate: z.string().optional().describe('VM template to provision'),
  vmApp: z.string().optional().describe('App to launch in the VM'),
  vmScenario: z.string().optional().describe('Scenario to run in the VM'),
  credentials: z
    .array(z.object({ tool: z.literal('gcx') }).strict())
    .optional()
    .describe('Named tools that need Grafana credentials'),
  ...AuthorAnnotatedSchema.shape,
});

// ============ CHALLENGE BLOCK SCHEMA ============

/**
 * Schema for a single challenge hint.
 * @coupling Type: JsonChallengeHint
 */
export const JsonChallengeHintSchema = z.object({
  text: z.string().min(1, 'Hint text is required').describe('Markdown hint text revealed to the learner'),
});

/**
 * Schema for the challenge block (CTF-style learning task in a Coda VM).
 * @coupling Type: JsonChallengeBlock
 */
export const JsonChallengeBlockSchema = z.object({
  ...AuthorAnnotatedSchema.shape,
  type: z.literal('challenge'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  mode: z
    .enum(['coda', 'standard'])
    .optional()
    .describe(
      "Execution model. 'standard' runs against the learner's own Grafana — successCriteria is any Pathfinder requirement (e.g. has-dashboard-named:Foo). 'coda' runs in a Coda VM with a terminal — successCriteria is typically coda-exit-zero:<command>. The schema has no default: JSON that omits mode resolves to 'coda' at runtime, while the block editor seeds a new block with 'standard'. Set mode explicitly."
    ),
  title: z.string().min(1, 'Challenge title is required').describe('Short title shown above the brief'),
  brief: z.string().min(1, 'Challenge brief is required').describe('Markdown problem statement'),
  vmTemplate: z
    .string()
    .optional()
    .describe('VM template to provision (defaults to vm-aws); ignored when mode is standard'),
  vmScenario: z.string().optional().describe('Scenario for alloy-scenario template'),
  vmApp: z.string().optional().describe('App for sample-app template'),
  setupCommands: z
    .array(z.string().min(1, 'Setup command cannot be empty'))
    .optional()
    .describe(
      'Deprecated — prefer setupScript. Bash commands run sequentially server-side after the VM is ready; kept for back-compat.'
    ),
  setupScript: z
    .string()
    .optional()
    .describe(
      'Bash script run server-side after the VM is ready. The whole string is passed to the remote login shell as a single command, so multi-line scripts, heredocs, and control flow are supported. Preferred over setupCommands.'
    ),
  successCriteria: RequirementTokenSchema.describe(
    'Requirement evaluated when the user clicks Check my work (typically coda-exit-zero:<command>)'
  ),
  hintLevels: z.array(JsonChallengeHintSchema).optional().describe('Progressive hints revealed on demand'),
  failureMessage: z.string().optional().describe('Message shown when the success check fails'),
  requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions for the challenge'),
  objectives: z
    .array(ObjectiveTokenSchema)
    .optional()
    .describe('Conditions checked and surfaced as an informational note; only successCriteria completes a challenge'),
  skippable: z.boolean().optional().describe('Allow user to skip this block'),
});

// ============ CODE BLOCK SCHEMA ============

/**
 * Schema for code block (insert into Monaco editors).
 * @coupling Type: JsonCodeBlockBlock
 */
export const JsonCodeBlockBlockSchema = z.object({
  type: z.literal('code-block'),
  id: z.string().optional().describe('Stable identifier for edit-block / remove-block addressing'),
  reftarget: z
    .string()
    .min(1, 'Code block reftarget is required')
    .describe(
      'Verified Grafana DOM selector for the target Monaco editor, taken from pathfinder_find_steps or given by the user. Never invent or guess one; without a verified selector, use `[data-testid="TODO-<target>"]` and start the block\'s `content` with `**⚠️ TODO: add the selector for <target>**`. A wrong selector silently breaks the guide at runtime; the validator cannot catch this.'
    ),
  language: z.string().optional().describe('Source language hint (e.g., promql, logql, sql)'),
  code: z.string().min(1, 'Code is required').describe('Code to insert into the editor'),
  content: z.string().optional().describe('Optional instructional text shown above the code'),
  requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
  objectives: z.array(ObjectiveTokenSchema).optional().describe(objectivesDescription('block')),
  skippable: z.boolean().optional().describe('Allow user to skip this block'),
  hint: z.string().optional().describe('Hint text shown if user is stuck'),
  ...AuthorAnnotatedSchema.shape,
});

// ============ GROT GUIDE BLOCK SCHEMA ============

/**
 * Schema for a grot guide CTA button.
 * @coupling Type: GrotGuideCta
 */
export const GrotGuideCtaSchema = z.object({
  text: z.string().min(1, 'CTA text is required'),
  screenId: z.string().min(1, 'CTA screenId is required'),
});

/**
 * Schema for the grot guide welcome screen.
 * @coupling Type: GrotGuideWelcome
 */
export const GrotGuideWelcomeSchema = z.object({
  title: z.string().min(1, 'Welcome title is required'),
  body: z.string().min(1, 'Welcome body is required'),
  ctas: z.array(GrotGuideCtaSchema).min(1, 'At least one CTA is required'),
});

/**
 * Schema for a grot guide option.
 * @coupling Type: GrotGuideOption
 */
export const GrotGuideOptionSchema = z.object({
  text: z.string().min(1, 'Option text is required'),
  screenId: z.string().min(1, 'Option screenId is required'),
});

/**
 * Schema for a grot guide question screen.
 * @coupling Type: GrotGuideQuestionScreen
 */
export const GrotGuideQuestionScreenSchema = z.object({
  type: z.literal('question'),
  id: z.string().min(1, 'Screen id is required'),
  title: z.string().min(1, 'Question title is required'),
  options: z.array(GrotGuideOptionSchema).min(1, 'At least one option is required'),
});

/**
 * Schema for a grot guide link item.
 * @coupling Type: GrotGuideLinkItem
 */
export const GrotGuideLinkItemSchema = z.object({
  type: z.string().optional(),
  title: z.string().min(1, 'Link title is required'),
  linkText: z.string().min(1, 'Link text is required'),
  href: SafeUrlSchema,
});

/**
 * Schema for a grot guide result screen.
 * @coupling Type: GrotGuideResultScreen
 */
export const GrotGuideResultScreenSchema = z.object({
  type: z.literal('result'),
  id: z.string().min(1, 'Screen id is required'),
  title: z.string().min(1, 'Result title is required'),
  body: z.string().min(1, 'Result body is required'),
  links: z.array(GrotGuideLinkItemSchema).optional(),
});

/**
 * Schema for grot guide screens (discriminated union).
 * @coupling Type: GrotGuideScreen
 */
export const GrotGuideScreenSchema = z.discriminatedUnion('type', [
  GrotGuideQuestionScreenSchema,
  GrotGuideResultScreenSchema,
]);

/**
 * Schema for grot guide block — a self-contained decision tree.
 * Validates that all screenId references point to existing screen IDs.
 * @coupling Type: JsonGrotGuideBlock
 */
export const JsonGrotGuideBlockSchema = z
  .object({
    type: z.literal('grot-guide'),
    id: z
      .string()
      .optional()
      .describe('Stable identifier; grot-guide blocks are authored in the dedicated editor, not the CLI'),
    welcome: GrotGuideWelcomeSchema,
    screens: z.array(GrotGuideScreenSchema).min(1, EMPTY_SCREENS_MESSAGE),
    ...AuthorAnnotatedSchema.shape,
  })
  .refine(
    (block) => {
      // Validate all screenId references resolve to existing screens
      const screenIds = new Set(block.screens.map((s) => s.id));
      for (const cta of block.welcome.ctas) {
        if (!screenIds.has(cta.screenId)) {
          return false;
        }
      }
      for (const screen of block.screens) {
        if (screen.type === 'question') {
          for (const option of screen.options) {
            if (!screenIds.has(option.screenId)) {
              return false;
            }
          }
        }
      }
      return true;
    },
    { error: 'All screenId references must point to existing screen IDs' }
  );

// ============ SNIPPET REFERENCE BLOCK SCHEMA ============

/**
 * Kebab-case identifier shared by package and snippet IDs.
 * Matches the same shape as upstream package IDs in repository.json.
 */
const SnippetIdSchema = z
  .string()
  .min(1, 'Snippet ID is required')
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, 'Snippet ID must be kebab-case (lowercase letters, numbers, hyphens)');

/**
 * Schema for snippet reference block. Resolves after validation and before
 * render, so it never reaches the renderer.
 * @coupling Type: JsonSnippetRefBlock
 */
export const JsonSnippetRefBlockSchema = z.object({
  type: z.literal('snippet-ref'),
  id: z.string().optional().describe('Stable identifier for this snippet-ref instance'),
  snippetId: SnippetIdSchema.describe('Upstream snippet ID, resolved after validation and before render'),
  ...AuthorAnnotatedSchema.shape,
});

// ============ BLOCK UNION (Non-recursive blocks) ============

/**
 * Schema for non-recursive block types.
 * Used as building block for the full union.
 */
const NonRecursiveBlockSchema = z.union([
  JsonMarkdownBlockSchema,
  JsonDividerBlockSchema,
  JsonHtmlBlockSchema,
  JsonImageBlockSchema,
  JsonVideoBlockSchema,
  JsonCalloutBlockSchema,
  JsonInteractiveBlockSchema,
  JsonMultistepBlockSchema,
  JsonGuidedBlockSchema,
  JsonQuizBlockSchema,
  JsonInputBlockSchema,
  JsonTerminalBlockSchema,
  JsonTerminalConnectBlockSchema,
  JsonChallengeBlockSchema,
  JsonCodeBlockBlockSchema,
  JsonGrotGuideBlockSchema,
  JsonSnippetRefBlockSchema,
]);

/**
 * Schema for non-recursive block types EXCLUDING snippet-ref.
 * Used by JsonSnippetSchema to reject nested snippet-refs inside snippets.
 * Snippets are not allowed to contain refs to other snippets in v1.
 */
const NonRecursiveBlockSchemaNoRef = z.union([
  JsonMarkdownBlockSchema,
  JsonDividerBlockSchema,
  JsonHtmlBlockSchema,
  JsonImageBlockSchema,
  JsonVideoBlockSchema,
  JsonCalloutBlockSchema,
  JsonInteractiveBlockSchema,
  JsonMultistepBlockSchema,
  JsonGuidedBlockSchema,
  JsonQuizBlockSchema,
  JsonInputBlockSchema,
  JsonTerminalBlockSchema,
  JsonTerminalConnectBlockSchema,
  JsonChallengeBlockSchema,
  JsonCodeBlockBlockSchema,
  JsonGrotGuideBlockSchema,
]);

/**
 * Blocks a collapsible may hold: pure content only — no interactive/step
 * types and no containers. Keeps the collapsible presentational (see
 * `JsonCollapsibleBlock`), which is why nested-step completion never arises.
 * @coupling Type: PresentationalBlock in json-guide.types.ts
 */
export const PresentationalBlockSchema = z.union([
  JsonMarkdownBlockSchema,
  JsonDividerBlockSchema,
  JsonHtmlBlockSchema,
  JsonImageBlockSchema,
  JsonVideoBlockSchema,
  JsonCalloutBlockSchema,
]);

// ============ RECURSIVE BLOCK SCHEMAS ============

// Common properties for recursive blocks to avoid duplication
const SectionProps = {
  type: z.literal('section'),
  id: z.string().optional().describe('Stable identifier for the section (required for container blocks via CLI)'),
  title: z.string().optional().describe('Section heading'),
  requirements: z.array(RequirementTokenSchema).optional().describe('Prerequisite conditions'),
  objectives: z.array(ObjectiveTokenSchema).optional().describe(objectivesDescription('section')),
  autoCollapse: z.boolean().optional().describe('Collapse the section after the user completes its contents'),
  whenRequirementsUnmet: z.enum(['disable', 'heading-only', 'hide']).optional(),
};

function hasStableVisibilityId(section: { id?: string; whenRequirementsUnmet?: string }): boolean {
  return !section.whenRequirementsUnmet || section.whenRequirementsUnmet === 'disable' || Boolean(section.id?.trim());
}
const visibilityIdIssue = { path: ['id'], message: 'A section with hidden content needs a stable section ID' };

const CollapsibleProps = {
  type: z.literal('collapsible'),
  id: z.string().optional().describe('HTML id for the collapsible (usable as a deep-link anchor)'),
  title: z.string().optional().describe('Label shown on the toggle control'),
  collapsed: z.boolean().optional().describe('Whether the block starts collapsed'),
};

const AssistantProps = {
  type: z.literal('assistant'),
  id: z
    .string()
    .optional()
    .describe('Stable identifier for the assistant block (required for container blocks via CLI)'),
  assistantId: z.string().optional().describe('Assistant configuration identifier'),
  assistantType: z
    .enum(['query', 'config', 'code', 'text'])
    .optional()
    .describe('Kind of AI customization to enable inside this block'),
};

/**
 * Schema for conditional section config.
 * Each branch can have its own section configuration.
 * @coupling Type: ConditionalSectionConfig
 */
const ConditionalSectionConfigSchema = z.object({
  title: z.string().optional(),
  requirements: z.array(RequirementTokenSchema).optional(),
  objectives: z.array(ObjectiveTokenSchema).optional().describe(objectivesDescription('branch')),
});

const ConditionalProps = {
  type: z.literal('conditional'),
  id: z
    .string()
    .optional()
    .describe('Stable identifier for the conditional block (required for container blocks via CLI)'),
  conditions: z
    .array(RequirementTokenSchema)
    .min(1, EMPTY_CONDITIONS_MESSAGE)
    .describe('Requirement expressions evaluated to choose the active branch'),
  description: z.string().optional().describe('Description shown when the conditional acts as a section'),
  display: z
    .enum(['inline', 'section'])
    .optional()
    .describe('Render the conditional inline or as a collapsible section'),
  reftarget: z
    .string()
    .optional()
    .describe(
      'Verified Grafana DOM selector consumed by certain conditional styles, taken from pathfinder_find_steps or given by the user. Never invent or guess one; without a verified selector, use `[data-testid="TODO-<target>"]` (conditionals have no visible text to carry a lead; validate and finalize flag this placeholder) and tell the user which conditional still needs a selector. A wrong selector silently fails at runtime — the validator cannot catch this.'
    ),
  whenTrueSectionConfig: ConditionalSectionConfigSchema.optional().describe(
    'Section config applied to the whenTrue branch'
  ),
  whenFalseSectionConfig: ConditionalSectionConfigSchema.optional().describe(
    'Section config applied to the whenFalse branch'
  ),
};

export const MAX_NESTING_DEPTH = 5;

// Helper to create depth-limited block schema
function createBlockSchemaWithDepth(currentDepth: number, insideSection = false): z.ZodType {
  if (currentDepth >= MAX_NESTING_DEPTH) {
    // At max depth, only allow non-recursive blocks
    return NonRecursiveBlockSchema;
  }

  const nestedBlockSchema = z.lazy(() => createBlockSchemaWithDepth(currentDepth + 1, insideSection));
  const sectionChildSchema = z.lazy(() => createBlockSchemaWithDepth(currentDepth + 1, true));
  // A section cannot sit beneath another section, directly or through a
  // conditional or assistant block (the editor enforces the same rule).
  const sectionArm = z
    .object({
      ...SectionProps,
      blocks: z.array(sectionChildSchema),
      ...AuthorAnnotatedSchema.shape,
    })
    .refine(hasStableVisibilityId, visibilityIdIssue);

  // Each container arm spreads AuthorAnnotatedSchema.shape so `authorNote`
  // survives validation (Zod's default strip would otherwise drop it — leaf
  // block schemas already include it, so containers must too).
  return z.union([
    NonRecursiveBlockSchema,
    ...(insideSection ? [] : [sectionArm]),
    // Collapsible is presentational: it holds only content blocks (no
    // interactive/step types, no containers). See PresentationalBlockSchema.
    z.object({
      ...CollapsibleProps,
      blocks: z.array(PresentationalBlockSchema),
      ...AuthorAnnotatedSchema.shape,
    }),
    z.object({
      ...AssistantProps,
      blocks: z.array(nestedBlockSchema),
      ...AuthorAnnotatedSchema.shape,
    }),
    z.object({
      ...ConditionalProps,
      whenTrue: z.array(nestedBlockSchema),
      whenFalse: z.array(nestedBlockSchema),
      ...AuthorAnnotatedSchema.shape,
    }),
  ]);
}

/**
 * Discriminated union schema for all block types with depth limit.
 * @coupling Type: JsonBlock
 */
export const JsonBlockSchema = createBlockSchemaWithDepth(0);

// Variant that excludes snippet-ref at every nesting level. Used by the
// snippet root schema (json-snippet.schema.ts) so a snippet cannot
// contain a ref to another snippet.
function createBlockSchemaWithDepthNoRef(currentDepth: number, insideSection = false): z.ZodType {
  if (currentDepth >= MAX_NESTING_DEPTH) {
    return NonRecursiveBlockSchemaNoRef;
  }

  const nestedBlockSchema = z.lazy(() => createBlockSchemaWithDepthNoRef(currentDepth + 1, insideSection));
  const sectionChildSchema = z.lazy(() => createBlockSchemaWithDepthNoRef(currentDepth + 1, true));
  const sectionArm = z
    .object({
      ...SectionProps,
      blocks: z.array(sectionChildSchema),
      ...AuthorAnnotatedSchema.shape,
    })
    .refine(hasStableVisibilityId, visibilityIdIssue);

  // See createBlockSchemaWithDepth: container arms spread
  // AuthorAnnotatedSchema.shape so `authorNote` is preserved, not stripped.
  return z.union([
    NonRecursiveBlockSchemaNoRef,
    ...(insideSection ? [] : [sectionArm]),
    // Collapsible holds only content blocks (PresentationalBlockSchema has no
    // snippet-ref, so the NoRef variant needs no separate union here).
    z.object({
      ...CollapsibleProps,
      blocks: z.array(PresentationalBlockSchema),
      ...AuthorAnnotatedSchema.shape,
    }),
    z.object({
      ...AssistantProps,
      blocks: z.array(nestedBlockSchema),
      ...AuthorAnnotatedSchema.shape,
    }),
    z.object({
      ...ConditionalProps,
      whenTrue: z.array(nestedBlockSchema),
      whenFalse: z.array(nestedBlockSchema),
      ...AuthorAnnotatedSchema.shape,
    }),
  ]);
}

/**
 * Block-union schema used inside a JsonSnippet — same as JsonBlockSchema
 * but rejects snippet-ref at every nesting depth.
 */
export const JsonBlockSchemaNoRef = createBlockSchemaWithDepthNoRef(0);

/**
 * Schema for section block (contains nested blocks).
 * Uses JsonBlockSchema which enforces depth limit globally.
 * @coupling Type: JsonSectionBlock
 */
export const JsonSectionBlockSchema = z
  .object({
    ...SectionProps,
    blocks: z.lazy(() => z.array(createBlockSchemaWithDepth(1, true))),
    ...AuthorAnnotatedSchema.shape,
  })
  .refine(hasStableVisibilityId, visibilityIdIssue);

/**
 * Schema for collapsible block. Presentational container — holds only content
 * blocks (see PresentationalBlockSchema), so it does not recurse.
 * @coupling Type: JsonCollapsibleBlock
 */
export const JsonCollapsibleBlockSchema = z.object({
  ...CollapsibleProps,
  blocks: z.array(PresentationalBlockSchema),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for assistant block (contains nested blocks).
 * Uses JsonBlockSchema which enforces depth limit globally.
 * @coupling Type: JsonAssistantBlock
 */
export const JsonAssistantBlockSchema = z.object({
  ...AssistantProps,
  blocks: z.lazy(() => z.array(JsonBlockSchema)),
  ...AuthorAnnotatedSchema.shape,
});

/**
 * Schema for conditional block (contains nested blocks in two branches).
 * Uses JsonBlockSchema which enforces depth limit globally.
 * @coupling Type: JsonConditionalBlock
 */
export const JsonConditionalBlockSchema = z.object({
  ...ConditionalProps,
  whenTrue: z.lazy(() => z.array(JsonBlockSchema)),
  whenFalse: z.lazy(() => z.array(JsonBlockSchema)),
  ...AuthorAnnotatedSchema.shape,
});

// ============ ROOT GUIDE SCHEMA ============

/**
 * The current version of the schema.
 */
export const CURRENT_SCHEMA_VERSION = '1.1.0';

/**
 * Root annotation on a guide compiled for a locale (docs/design/I18N.md §7.2).
 * @coupling Type: GuideTranslationAnnotation
 */
export const GuideTranslationAnnotationSchema = z.object({
  language: z.string().min(1),
  canonicalLanguage: z.string().min(1),
  canonicalTitle: z.string(),
  staleBlockIds: z.array(z.string()),
  fallbackBlockIds: z.array(z.string()),
});

/**
 * Root schema for JSON guide (strict - no extra fields allowed).
 * @coupling Type: JsonGuide
 */
export const JsonGuideSchemaStrict = z.object({
  schemaVersion: z.string().optional(),
  id: z.string().min(1, 'Guide id is required'),
  title: z.string().min(1, 'Guide title is required'),
  blocks: z.array(JsonBlockSchema),
  translation: GuideTranslationAnnotationSchema.optional(),
});

/**
 * Root schema for JSON guide with passthrough (allows unknown fields).
 * Use this for forward compatibility - newer guides with new fields won't fail.
 * @coupling Type: JsonGuide
 */
export const JsonGuideSchema = JsonGuideSchemaStrict.loose();

// ============ TYPE INFERENCE ============

/**
 * Inferred types from schemas - use these for type checking.
 */
export type InferredJsonGuide = z.infer<typeof JsonGuideSchemaStrict>;
export type InferredJsonBlock = z.infer<typeof NonRecursiveBlockSchema>;
export type InferredJsonStep = z.infer<typeof JsonStepSchema>;
export type InferredJsonQuizChoice = z.infer<typeof JsonQuizChoiceSchema>;

// ============ KNOWN FIELDS FOR UNKNOWN FIELD DETECTION ============

/**
 * Non-block registry keys — nested shapes that are validated positionally
 * (`steps[]`, `choices[]`) or are not blocks at all (the guide root).
 */
type KnownFieldsMetaKey = '_guide' | '_step' | '_choice' | '_conditionalSectionConfig';

/**
 * Known fields for each block type.
 * Used by unknown-fields.ts to detect unknown fields for forward compatibility warnings.
 *
 * The `satisfies` clause is the ratchet: this registry must be **total** over
 * `JsonBlock['type']`. A block type with no entry here is invisible to
 * `detectUnknownFields`, which silently returns no warnings for it — so a
 * typo'd optional field would pass `validate --strict`. The public type stays
 * `Record<string, …>` so callers can index with an unvalidated `block.type`.
 */
export const KNOWN_FIELDS: Record<string, ReadonlySet<string>> = {
  _guide: new Set(['schemaVersion', 'id', 'title', 'blocks', 'translation']),
  _step: new Set([
    'id',
    'action',
    'reftarget',

    'targetvalue',
    'targetstate',
    'requirements',
    'tooltip',
    'description',
    'skippable',
    'formHint',
    'validateInput',
    'lazyRender',
    'scrollContainer',
  ]),
  _choice: new Set(['id', 'text', 'correct', 'hint', 'pinned']),
  // `authorNote` is the editor-only annotation spread from
  // `AuthorAnnotatedSchema` into every block type. It's stripped on
  // export, but stays in the schema so authoring tools can persist it.
  markdown: new Set(['type', 'id', 'content', 'assistantEnabled', 'assistantId', 'assistantType', 'authorNote']),
  divider: new Set(['type', 'id', 'authorNote']),
  html: new Set(['type', 'id', 'content', 'authorNote']),
  image: new Set(['type', 'id', 'src', 'alt', 'width', 'height', 'authorNote']),
  video: new Set(['type', 'id', 'src', 'provider', 'title', 'start', 'end', 'authorNote']),
  callout: new Set(['type', 'id', 'title', 'content', 'authorNote']),
  interactive: new Set([
    'type',
    'id',
    'action',
    'reftarget',

    'targetvalue',
    'targetstate',
    'content',
    'tooltip',
    'requirements',
    'objectives',
    'skippable',
    'hint',
    'formHint',
    'validateInput',
    'showMe',
    'doIt',
    'completeEarly',
    'verify',
    'lazyRender',
    'scrollContainer',
    'openGuide',
    'assistantEnabled',
    'assistantId',
    'assistantType',
    'authorNote',
  ]),
  multistep: new Set(['type', 'id', 'content', 'steps', 'requirements', 'objectives', 'skippable', 'authorNote']),
  guided: new Set([
    'type',
    'id',
    'content',
    'steps',
    'stepTimeout',
    'requirements',
    'objectives',
    'skippable',
    'completeEarly',
    'authorNote',
  ]),
  section: new Set([
    'type',
    'id',
    'title',
    'blocks',
    'requirements',
    'objectives',
    'autoCollapse',
    'whenRequirementsUnmet',
    'authorNote',
  ]),
  collapsible: new Set(['type', 'id', 'title', 'collapsed', 'blocks', 'authorNote']),
  conditional: new Set([
    'type',
    'id',
    'conditions',
    'whenTrue',
    'whenFalse',
    'description',
    'display',
    'reftarget',
    'whenTrueSectionConfig',
    'whenFalseSectionConfig',
    'authorNote',
  ]),
  _conditionalSectionConfig: new Set(['title', 'requirements', 'objectives']),
  quiz: new Set([
    'type',
    'id',
    'question',
    'choices',
    'multiSelect',
    'completionMode',
    'maxAttempts',
    'requirements',
    'skippable',
    'shuffle',
    'authorNote',
  ]),
  input: new Set([
    'type',
    'id',
    'prompt',
    'inputType',
    'format',
    'variableName',
    'placeholder',
    'checkboxLabel',
    'choices',
    'defaultValue',
    'required',
    'pattern',
    'validationMessage',
    'requirements',
    'skippable',
    'datasourceFilter',
    'dataCheckQuery',
    'dataCheckFailureMessage',
    'dataCheckTimeFrom',
    'dataCheckTimeTo',
    'dataCheckBlocking',
    'authorNote',
  ]),
  assistant: new Set(['type', 'id', 'assistantId', 'assistantType', 'blocks', 'authorNote']),
  terminal: new Set([
    'type',
    'id',
    'command',
    'content',
    'requirements',
    'objectives',
    'skippable',
    'hint',
    'authorNote',
  ]),
  'terminal-connect': new Set([
    'type',
    'id',
    'content',
    'buttonText',
    'vmTemplate',
    'vmApp',
    'vmScenario',
    'credentials',
    'authorNote',
  ]),
  'code-block': new Set([
    'type',
    'id',
    'reftarget',

    'language',
    'code',
    'content',
    'requirements',
    'objectives',
    'skippable',
    'hint',
    'authorNote',
  ]),
  challenge: new Set([
    'type',
    'id',
    'mode',
    'title',
    'brief',
    'vmTemplate',
    'vmScenario',
    'vmApp',
    'setupCommands',
    'setupScript',
    'successCriteria',
    'hintLevels',
    'failureMessage',
    'requirements',
    'objectives',
    'skippable',
    'authorNote',
  ]),
  'grot-guide': new Set(['type', 'id', 'welcome', 'screens', 'authorNote']),
  'snippet-ref': new Set(['type', 'id', 'snippetId', 'authorNote']),
} satisfies Record<JsonBlock['type'] | KnownFieldsMetaKey, ReadonlySet<string>>;

/**
 * All valid block type names. Derived from `KNOWN_FIELDS` so the two cannot
 * disagree; the CLI registry-completeness test anchors here.
 */
export const VALID_BLOCK_TYPES: ReadonlySet<string> = new Set(
  Object.keys(KNOWN_FIELDS).filter((key) => !key.startsWith('_'))
);
