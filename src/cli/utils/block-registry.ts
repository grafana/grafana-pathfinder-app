/**
 * Block schema registry.
 *
 * Maps CLI block-type names (the value of the `type` discriminator in
 * `content.json`) to their Zod schemas. Used by `add-block` to register one
 * subcommand per block type via the schema-options bridge, and by
 * `edit-block` to look up the schema for an existing block.
 *
 * The registry is the single place where new block types are wired into the
 * authoring CLI. Forgetting to register a newly added block type is caught by
 * the completeness test in `block-registry.test.ts`.
 */

import type { z } from 'zod';

import {
  JsonAssistantBlockSchema,
  JsonCalloutBlockSchema,
  JsonCarouselBlockSchema,
  JsonChallengeBlockSchema,
  JsonCodeBlockBlockSchema,
  JsonCollapsibleBlockSchema,
  JsonConditionalBlockSchema,
  JsonDividerBlockSchema,
  JsonGuidedBlockSchema,
  JsonHtmlBlockSchema,
  JsonImageBlockSchema,
  JsonInputBlockSchema,
  JsonInteractiveBlockSchema,
  JsonMarkdownBlockSchema,
  JsonMultistepBlockSchema,
  JsonQuizBlockSchema,
  JsonSectionBlockSchema,
  JsonTerminalBlockSchema,
  JsonTerminalConnectBlockSchema,
  JsonVideoBlockSchema,
  PresentationalBlockSchema,
} from '../../types/json-guide.schema';

/**
 * Block types that CLI authors can create with `add-block <type>`.
 *
 * The keys here are the discriminator strings written into `content.json`.
 * They must match the literal values in `VALID_BLOCK_TYPES` exactly — the
 * registry-completeness test enforces that every entry in `VALID_BLOCK_TYPES`
 * is either present here or in `CLI_EXCLUDED_BLOCK_TYPES`.
 *
 * Some entries — `JsonInteractiveBlockSchema`, the nested-block schemas — are
 * `.refine()`-wrapped or `z.lazy()`-wrapped at the source; Zod v4 keeps the
 * `.shape` accessor available through both, so the schema-options bridge can
 * still walk them.
 */
export const BLOCK_SCHEMA_MAP = {
  markdown: JsonMarkdownBlockSchema,
  divider: JsonDividerBlockSchema,
  html: JsonHtmlBlockSchema,
  image: JsonImageBlockSchema,
  carousel: JsonCarouselBlockSchema.safeExtend({
    items: JsonCarouselBlockSchema.shape.items
      .describe(
        'One or more images in display order. Each needs src (HTTP(S) URL or package-relative path) and alt (alternative text), with an optional caption. Replaces the entire list on edit.'
      )
      .meta({ structuredArray: true }),
  }),
  video: JsonVideoBlockSchema,
  callout: JsonCalloutBlockSchema,
  challenge: JsonChallengeBlockSchema,
  interactive: JsonInteractiveBlockSchema,
  multistep: JsonMultistepBlockSchema,
  guided: JsonGuidedBlockSchema,
  section: JsonSectionBlockSchema,
  collapsible: JsonCollapsibleBlockSchema,
  conditional: JsonConditionalBlockSchema,
  quiz: JsonQuizBlockSchema,
  input: JsonInputBlockSchema,
  assistant: JsonAssistantBlockSchema,
  terminal: JsonTerminalBlockSchema,
  'terminal-connect': JsonTerminalConnectBlockSchema,
  'code-block': JsonCodeBlockBlockSchema,
} as const satisfies Record<string, z.ZodObject>;

/**
 * Block types intentionally excluded from the authoring CLI surface.
 *
 * `grot-guide` is authored through a dedicated decision-tree editor, not the
 * sequential block model — its `welcome` / `screens` fields are nested
 * objects with their own discriminated union and don't have a sensible
 * single-flag-per-field projection. Authors who need a grot-guide should use
 * the block editor; the CLI will reject `add-block grot-guide`.
 *
 * `snippet-ref` is consumed from the block editor's Snippet Picker (which
 * resolves the catalog from the upstream snippets repository). Adding a CLI
 * flow for snippet refs is a follow-up — for v1, authors who want to insert
 * a snippet should use the editor's Reusable palette group.
 *
 * The completeness test asserts that this set, unioned with the keys of
 * `BLOCK_SCHEMA_MAP`, exactly matches `VALID_BLOCK_TYPES` — which is derived
 * from `KNOWN_FIELDS`, itself total over `JsonBlock['type']`. Adding a member
 * to the block union therefore forces a deliberate decision here: register it
 * for CLI authoring or document why it's excluded.
 */
export const CLI_EXCLUDED_BLOCK_TYPES: ReadonlySet<string> = new Set(['grot-guide', 'snippet-ref']);

/**
 * Block-type discriminator strings the CLI knows how to create. Sourced
 * statically from `BLOCK_SCHEMA_MAP` keys so callers can use `BlockType` in
 * function signatures without losing type information.
 */
export type BlockType = keyof typeof BLOCK_SCHEMA_MAP;

/**
 * All block-type discriminators the CLI exposes via `add-block`. Stable
 * ordering: insertion order of `BLOCK_SCHEMA_MAP`. Useful for help output and
 * for iterating to register subcommands.
 */
export const BLOCK_TYPES: readonly BlockType[] = Object.keys(BLOCK_SCHEMA_MAP) as BlockType[];

/**
 * Container block types — those that hold child blocks, steps, choices, or hints.
 * The CLI requires `--id` for these so subsequent `--parent <id>` commands
 * can target them. Leaf blocks fall back to auto-assigned `<type>-<n>` IDs.
 *
 * This list is the canonical answer to "does this block type need an
 * author-supplied id?" Used by `add-block` for the required-flag check and
 * by `inspect` to summarize containers vs leaves.
 */
export const CONTAINER_BLOCK_TYPES: ReadonlySet<BlockType> = new Set([
  'section',
  'conditional',
  'assistant',
  'multistep',
  'guided',
  'quiz',
  'challenge',
  'collapsible',
]);

/**
 * The only block types a `collapsible` may hold, read from
 * `PresentationalBlockSchema` so `add-block --parent` and the guide schema agree.
 */
export const PRESENTATIONAL_BLOCK_TYPES: readonly string[] = PresentationalBlockSchema.options.map(
  (schema) => schema.shape.type.value
);

/**
 * Look up the Zod schema for a block-type discriminator. Returns `undefined`
 * for unknown types and for types in `CLI_EXCLUDED_BLOCK_TYPES`.
 *
 * The narrow return type (`z.ZodObject` vs the original refined shape) is
 * deliberate — callers that want to *validate* a block should still use the
 * full schema via direct import, not this getter. The registry is for
 * introspection and option generation.
 */
export function getBlockSchema(type: string): z.ZodObject | undefined {
  if (!(type in BLOCK_SCHEMA_MAP)) {
    return undefined;
  }
  return BLOCK_SCHEMA_MAP[type as BlockType] as unknown as z.ZodObject;
}

/**
 * Predicate for narrowing arbitrary strings to the registered `BlockType`
 * union. Useful at command boundaries where the user supplies a block-type
 * argument.
 */
export function isBlockType(type: string): type is BlockType {
  return type in BLOCK_SCHEMA_MAP;
}

/**
 * Predicate for container block types. Container blocks require `--id` from
 * the CLI author so they're addressable as `--parent <id>` in later
 * commands.
 */
export function isContainerBlockType(type: BlockType): boolean {
  return CONTAINER_BLOCK_TYPES.has(type);
}
