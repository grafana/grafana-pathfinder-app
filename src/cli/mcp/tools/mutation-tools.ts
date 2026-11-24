/**
 * Contract: cli-routed
 *
 * Thin wrap of CLI tree/manifest commands. `operation` is the Commander
 * command name; `opts` is the help-derived bag. Shared MCP plumbing
 * (tmpdir bridge, `artifact` | `sessionToken`) sits around the runner and
 * is not a second command interface.
 *
 * `opts` is intentionally permissive (`record<string, unknown>`) so the CLI
 * remains the sole content validator.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getVerifiedSelectors } from '../../utils/step-index/cache';
import { mutationQualityHints } from '../lib/quality-hints';
import { dropVerifiedSelectorWarnings } from '../lib/unverified-selector';
import { blockKeys, hintPath, ownerBlockId, type LocatedWarning } from '../lib/attention';
import { readPackage } from '../../utils/package-io';

import { parseCommandInput, variantNames, type CommandSpec } from '../../contracts';
import { ARTIFACT_ETAG_FIELD, computeArtifactEtag } from '../../utils/etag';
import type { CommandOutcome } from '../../utils/output';
import { bindCommandInterface, commandArgViolations } from '../lib/command-interface';
import { COMMAND_GROUPS, COMMAND_SPECS } from '../../commands/manifest';
import type { AuthoringSessionStore } from '../lib/session-store';
import { writeAppend } from './annotations';
import { resolveAndPinToken } from './read-input';
import {
  concurrentModificationResult,
  mutationAckResult,
  outcomeResult,
  sessionNotFoundResult,
  sessionTooLargeResult,
  withToolErrorEnvelope,
  type ToolResult,
} from './result';
import {
  dispatchSessionMutation,
  isConcurrentModification,
  isSessionNotFound,
  isSessionTooLarge,
  withArtifact,
} from './state-bridge';
import {
  ArtifactInputWithEtag,
  ExpectedGenerationBase,
  SessionTokenBase,
  classifyTwoModeInput,
} from './two-mode-input';

/**
 * Input schema for the two-mode dispatch (P7). Mutation tools accept
 * EITHER `artifact` (stateless mode, the historical contract) OR
 * `sessionToken` (session-mode). Both are optional at the
 * Zod layer; the handler enforces "exactly one of" at runtime via
 * `classifyTwoModeInput` — Zod's discriminated unions don't map cleanly
 * to MCP tool inputSchema, so the check is in handler code.
 */
const ArtifactInputSchema = {
  artifact: ArtifactInputWithEtag.describe(
    'STATELESS MODE. In-flight authoring artifact returned by the previous authoring tool. Echo it back verbatim — including `__etag`. Do not re-serialize, reformat, re-key, or "fix" any field; even fields that look wrong are valid CLI output. The server hashes content+manifest and checks it against the echoed `__etag`; a mismatch returns ARTIFACT_MUTATED before the schema validator runs. Pass EITHER `artifact` OR `sessionToken`, not both.'
  ),
  sessionToken: SessionTokenBase.describe(
    'SESSION MODE. Opaque token returned by pathfinder_create_package or a previous mutation ack. The server loads the artifact from session storage, runs the mutation, and writes the result back — the full artifact does not return to your context. Use pathfinder_inspect / pathfinder_read_session to read state on demand. Pass EITHER `artifact` OR `sessionToken`, not both.'
  ),
  expectedGeneration: ExpectedGenerationBase.describe(
    'OPTIONAL with sessionToken. The generation you observed on a previous call. When set, the server surfaces CONCURRENT_MODIFICATION immediately on mismatch instead of retrying. Omit this if you do not have specific concurrency expectations — the server will retry-once silently on a race.'
  ),
};

/**
 * Verify the agent echoed the artifact back verbatim — issue #1. Returns
 * an `ARTIFACT_MUTATED` outcome on mismatch, or `null` to proceed.
 *
 * When `__etag` is absent on the input we skip the check. This preserves
 * graceful behavior for the first call (no previous response to echo
 * from) and for any client that omits the field.
 */
function verifyArtifactEtag(artifact: {
  content: Record<string, unknown>;
  manifest?: Record<string, unknown>;
  __etag?: string;
}): ToolResult | null {
  if (typeof artifact.__etag !== 'string' || artifact.__etag.length === 0) {
    return null;
  }
  const recomputed = computeArtifactEtag({ content: artifact.content, manifest: artifact.manifest });
  if (recomputed === artifact.__etag) {
    return null;
  }
  return outcomeResult({
    status: 'error',
    code: 'ARTIFACT_MUTATED',
    message:
      'The artifact you passed in does not match the integrity tag the server issued. Common cause: re-serializing or reformatting fields between calls (e.g., wrapping a markdown `content` string in an array, sorting keys, dropping fields you thought were optional). Re-fetch the latest artifact from your previous tool response and pass it back byte-for-byte.',
    data: {
      expected: artifact.__etag,
      actual: recomputed,
      field: ARTIFACT_ETAG_FIELD,
    },
  });
}

const OptsSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Opaque CLI runner parameters keyed exactly as pathfinder_help returns them (camelCase). The CLI is the sole content validator.'
  );

/** The operations each mutation tool offers, and what each withholds from agents. */
const MANAGE_BLOCK_OPERATIONS = {
  'add-block': { withhold: ['before', 'after', 'position'] },
  'edit-block': { withhold: ['before', 'after', 'position'] },
  'remove-block': { withhold: ['orphanChildren', 'pruneTranslations'] },
  'add-step': {},
  'add-choice': {},
  'add-hint': {},
} as const satisfies Record<string, { withhold?: readonly string[] }>;

const MANAGE_GUIDE_OPERATIONS = {
  'set-manifest': {},
} as const satisfies Record<string, { withhold?: readonly string[] }>;

type ManageBlockOperation = keyof typeof MANAGE_BLOCK_OPERATIONS;
type ManageGuideOperation = keyof typeof MANAGE_GUIDE_OPERATIONS;
type MutationOperation = ManageBlockOperation | ManageGuideOperation;

/**
 * Operation names as a non-empty tuple, for `z.enum`. `Object.keys` widens to
 * `string[]`, so the key union is restored by assertion — true by construction,
 * since the tables are `const`.
 */
function operationNames<K extends string>(table: Record<K, unknown>): [K, ...K[]] {
  const names = Object.keys(table) as K[];
  return [names[0]!, ...names.slice(1)];
}

const MAX_BATCH_OPERATIONS = 20;

/**
 * Stable MCP transport plus a CLI operation and its opaque parameter bag.
 * Operation-specific shape and validation belong to the command interface and
 * imported CLI runner, not this MCP schema.
 */
function mutationSuiteSchema<K extends string>(table: Record<K, { withhold?: readonly string[] }>) {
  const operations = operationNames(table);
  return z.object({
    ...ArtifactInputSchema,
    operation: z.enum(operations).describe(`CLI command to run: ${operations.map((name) => `"${name}"`).join(' | ')}.`),
    opts: OptsSchema.describe(
      'Parameters for the selected CLI command, keyed exactly as pathfinder_help returns them.'
    ),
  });
}

const ManageBlockOperationSchema = z.object({
  operation: z.enum(operationNames(MANAGE_BLOCK_OPERATIONS)),
  opts: OptsSchema,
});

const ManageBlockInputSchema = mutationSuiteSchema(MANAGE_BLOCK_OPERATIONS)
  .partial({ operation: true, opts: true })
  .extend({
    operations: z
      .array(ManageBlockOperationSchema)
      .min(1)
      .max(MAX_BATCH_OPERATIONS)
      .optional()
      .describe(
        `Batch: 1-${MAX_BATCH_OPERATIONS} operations applied in order, all or nothing. Pass explicit \`id\`s on blocks a later one will address. Use instead of \`operation\` + \`opts\`, never with them.`
      ),
  });
const ManageGuideInputSchema = mutationSuiteSchema(MANAGE_GUIDE_OPERATIONS);

/**
 * Shared dispatch for every mutation tool's two-mode input. Validates
 * "exactly one of {artifact} / {sessionToken}", dispatches to the right
 * branch, maps the result onto a wire-shaped response.
 *
 * The `runner` argument is the same per-call runner closure each tool
 * already builds for `withArtifact` — no per-tool duplication of the
 * dispatch logic.
 */
async function dispatchMutation(
  store: AuthoringSessionStore,
  mcpSessionId: string | undefined,
  envelopeName: string,
  inputs: {
    artifact?: {
      content: Record<string, unknown>;
      manifest?: Record<string, unknown>;
      __etag?: string;
    };
    sessionToken?: string;
    expectedGeneration?: number;
  },
  runner: (dir: string) => Promise<CommandOutcome> | CommandOutcome
): Promise<ToolResult> {
  const classified = classifyTwoModeInput({ artifact: inputs.artifact, sessionToken: inputs.sessionToken });
  if (classified.kind === 'error') {
    return classified.response;
  }

  // Capture the (possibly invalid) token for error responses before any
  // throw can escape, so the catch-all envelope can echo it back.
  const rawToken = classified.kind === 'session' ? classified.token : undefined;

  return withToolErrorEnvelope(rawToken, envelopeName, async () => {
    if (classified.kind === 'session') {
      const resolution = await resolveAndPinToken(store, classified.token, mcpSessionId);
      if (!resolution.ok) {
        return resolution.response;
      }
      const { token } = resolution;
      const r = await dispatchSessionMutation(token, store, runner, {
        expectedGeneration: inputs.expectedGeneration,
      });
      if (isSessionNotFound(r)) {
        return sessionNotFoundResult(token);
      }
      if (isConcurrentModification(r)) {
        return concurrentModificationResult(token, r);
      }
      if (isSessionTooLarge(r)) {
        return sessionTooLargeResult(token, r);
      }
      const qualityHints =
        r.generation === undefined
          ? undefined
          : mutationQualityHints(r.before, r.artifact.content, getVerifiedSelectors(), r.kind);
      return mutationAckResult(r.outcome, r.artifact.content, qualityHints, {
        sessionToken: token,
        generation: r.generation,
        summary: r.summary,
      });
    }

    // Stateless mode — unchanged behavior from before P7.
    const artifact = classified.artifact;
    const mismatch = verifyArtifactEtag(artifact);
    if (mismatch) {
      return mismatch;
    }
    const result = await withArtifact(asArtifact(artifact), runner);
    const qualityHints =
      result.outcome.status === 'ok'
        ? mutationQualityHints(result.before, result.artifact.content, getVerifiedSelectors())
        : undefined;
    return mutationAckResult(result.outcome, result.artifact.content, qualityHints, {
      artifact: result.artifact,
      summary: result.summary,
    });
  });
}

/**
 * The CLI's CONTAINER_HAS_CHILDREN remedy names `--orphan-children`, a parameter
 * this surface withholds because the authoring procedure is append-only. Re-word
 * the remedy in MCP terms so agents are not told to retry with a parameter the
 * validator will reject as unsupported.
 */
function adaptContainerHasChildren(outcome: CommandOutcome): CommandOutcome {
  if (outcome.status !== 'error' || outcome.code !== 'CONTAINER_HAS_CHILDREN') {
    return outcome;
  }
  // The CLI message's first clause is surface-neutral ('Block "x" has N
  // child(ren)'); everything after the semicolon is CLI-flag advice.
  const factClause = outcome.message.split(';')[0];
  return {
    ...outcome,
    message:
      `${factClause}. Pass \`cascade: true\` to remove the block and its entire subtree — destructive, no undo. ` +
      'To keep the children, read them first (pathfinder_read_session with operation "get-block", or pathfinder_inspect), ' +
      'then cascade-remove and re-add them under the parent in display order.',
  };
}

/**
 * The whole MCP adapter for a §8 command: add the tmpdir the bridge created, parse,
 * run. The bag is not rekeyed, coerced, or filtered, because the schema the agent
 * was shown is the schema the runner is parsed against.
 */
function runSpec<S extends z.ZodObject>(
  spec: CommandSpec<S>,
  dir: string,
  opts: Record<string, unknown>
): Promise<CommandOutcome> | CommandOutcome {
  const parsed = parseCommandInput(spec, { ...opts, dir });
  return parsed.ok ? spec.run(parsed.value) : parsed.outcome;
}

/**
 * Outcomes this surface re-words on the way out, because a remedy written for a
 * command line can name a parameter agents are not offered. Translating here lets
 * the runner keep saying the CLI-true thing.
 */
const OUTCOME_ADAPTERS: Partial<Record<MutationOperation, (outcome: CommandOutcome) => CommandOutcome>> = {
  'remove-block': adaptContainerHasChildren,
};

/**
 * Resolve an `operation` to the spec that will parse the bag, from the CLI registry
 * rather than a table here — so the dispatch knows nothing about any command beyond
 * its name.
 *
 * A group resolves through its discriminator: the block type selects one variant and
 * `parseCommandInput` validates against that schema alone. The union is never
 * exposed; see `contracts/group.ts`.
 */
function resolveOperationSpec(
  operation: MutationOperation,
  opts: Record<string, unknown>
): CommandSpec | { error: CommandOutcome } {
  const group = COMMAND_GROUPS.get(operation);
  if (group) {
    const selected = opts[group.discriminator];
    const variant = group.variants.get(String(selected));
    return (
      variant ?? {
        error: {
          status: 'error',
          code: 'SCHEMA_VALIDATION',
          message: `${operation}: unknown ${group.discriminator} "${String(selected)}". Expected one of: ${variantNames(group).join(', ')}.`,
        },
      }
    );
  }
  const spec = COMMAND_SPECS.get(operation);
  return (
    spec ?? {
      error: {
        status: 'error',
        code: 'UNKNOWN_COMMAND',
        message: `${operation}: no command spec registered.`,
      },
    }
  );
}

/** Bind a validated command-interface bag to its CLI runner. */
function mutationRunner(
  operation: MutationOperation,
  opts: Record<string, unknown>
): (dir: string) => Promise<CommandOutcome> | CommandOutcome {
  return async (dir) => {
    const resolved = resolveOperationSpec(operation, opts);
    if ('error' in resolved) {
      return resolved.error;
    }
    const adapt = OUTCOME_ADAPTERS[operation] ?? ((outcome: CommandOutcome) => outcome);
    return adapt(await runSpec(resolved, dir, opts));
  };
}

/**
 * Runs the operations in order against one working directory. The first failure
 * stops the run and `withArtifact` then writes nothing. A warning is located
 * while the directory still matches the op that raised it, and dropped once a
 * later op removes its block.
 */
function operationsRunner(
  ops: ReadonlyArray<{ operation: MutationOperation; opts: Record<string, unknown> }>,
  batch: boolean
): (dir: string) => Promise<CommandOutcome> {
  return async (dir) => {
    const results: string[] = [];
    let warnings: LocatedWarning[] = [];
    let last: CommandOutcome | undefined;
    for (const [index, { operation, opts }] of ops.entries()) {
      const rejected = commandArgViolations(operation, opts);
      const outcome = rejected ?? (await mutationRunner(operation, opts)(dir));
      if (outcome.status !== 'ok') {
        return batch ? { ...outcome, data: { ...outcome.data, index, operation } } : outcome;
      }
      const { id, parent } = outcome.data ?? {};
      const touched = [id, parent].find((value): value is string => typeof value === 'string');
      if (warnings.length > 0 || outcome.warnings?.length) {
        const content = readPackage(dir).content;
        const present = blockKeys(content);
        warnings = warnings.filter(({ blockId }) => !blockId || present.has(blockId));
        const kept = dropVerifiedSelectorWarnings(outcome, content, getVerifiedSelectors());
        for (const warning of kept.status === 'ok' ? (kept.warnings ?? []) : []) {
          const blockId = (warning.path && ownerBlockId(content, warning.path)) || touched;
          warnings.push({
            ...warning,
            blockId,
            ...(warning.path ? { path: hintPath(content, warning.path, blockId) } : {}),
          });
        }
      }
      results.push(`${index} ${operation}${touched ? ` ${touched}` : ''}`);
      last = outcome;
    }
    if (!batch && last?.status === 'ok') {
      return { ...last, warnings: warnings.length > 0 ? warnings : undefined };
    }
    return {
      status: 'ok',
      summary: `Applied ${results.length} operations`,
      data: { results },
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  };
}

export function registerMutationTools(
  server: McpServer,
  options: { sessionStore: AuthoringSessionStore; mcpSessionId?: string }
): void {
  const { sessionStore, mcpSessionId } = options;

  // These commands are addressable through `pathfinder_help` because this tool asked
  // for them by name. `dir` needs no mention: the agent view drops `io` plumbing.
  for (const [command, policy] of [
    ...Object.entries(MANAGE_BLOCK_OPERATIONS),
    ...Object.entries(MANAGE_GUIDE_OPERATIONS),
  ]) {
    bindCommandInterface(command, policy);
  }

  const runSuite = async (args: {
    operation?: MutationOperation;
    opts?: Record<string, unknown>;
    operations?: Array<{ operation: MutationOperation; opts: Record<string, unknown> }>;
    artifact?: {
      content: Record<string, unknown>;
      manifest?: Record<string, unknown>;
      __etag?: string;
    };
    sessionToken?: string;
    expectedGeneration?: number;
  }) => {
    const batch = args.operations !== undefined;
    const ops =
      args.operations ?? (args.operation && args.opts ? [{ operation: args.operation, opts: args.opts }] : []);
    // Rejections go through `dispatchMutation` so they carry the same envelope, tree summary included.
    const invalid = batch
      ? args.operation !== undefined || args.opts !== undefined
      : args.operation === undefined || args.opts === undefined;
    const misuse: CommandOutcome | undefined = invalid
      ? {
          status: 'error',
          code: 'INVALID_OPERATIONS',
          message:
            'Pass `operation` with `opts`, or `operations` alone: `operations` cannot be combined with `operation` or `opts`, and `operation` needs `opts`.',
        }
      : undefined;
    return dispatchMutation(
      sessionStore,
      mcpSessionId,
      // Faulted mutations log e.g. `mutation:add-block`, not a suite-wide name.
      `mutation:${batch ? 'batch' : (args.operation ?? 'none')}`,
      { artifact: args.artifact, sessionToken: args.sessionToken, expectedGeneration: args.expectedGeneration },
      misuse ? () => misuse : operationsRunner(ops, batch)
    );
  };

  // Tree writes share one resource-focused tool. `operation` is the CLI
  // command name; `opts` is the help-derived bag for that command.
  server.registerTool(
    'pathfinder_manage_block',
    {
      description: [
        'Use this tool when the user wants to add, edit, or remove blocks, or append steps, quiz choices, or challenge hints, in a Pathfinder guide.',
        'Scope: blocks addressed by id inside the guide tree. Guide-level metadata (description, category, language, targeting) is NOT a block operation — use pathfinder_manage_guide for that.',
        'Pass `operation` as the CLI command name: "add-block" | "edit-block" | "remove-block" | "add-step" | "add-choice" | "add-hint". To do several at once, pass `operations: [{ operation, opts }, ...]` (up to 20, applied in order, all or nothing; pass explicit `id`s on any block a later operation will address) instead. Prefer one batch per section.',
        'Adds append under the parent (reorder = remove-block + add-block). Duplicate ids → DUPLICATE_ID.',
        'Steps, choices, and hints are not individually editable or removable; cascade-remove their parent block and rebuild it instead.',
        'Call pathfinder_help({ command: <operation> }) for the `opts` interface; for add-block, call help again with the chosen block type as `subcommand`.',
        'Returns a session ack (or the updated artifact in stateless mode). Read its `attention` list first: every warning and quality hint, with the `blockId` to fix. They never fail an edit.',
      ].join(' '),
      // Deliberately NOT destructive: MCP hints are per-tool (no per-operation
      // hints), and every operation here mutates an in-flight authoring
      // artifact, never live Grafana data. Marking the suite destructive
      // would make hint-respecting clients confirm every append.
      annotations: writeAppend('Manage Pathfinder block'),
      inputSchema: ManageBlockInputSchema,
    },
    runSuite
  );

  server.registerTool(
    'pathfinder_manage_guide',
    {
      description: [
        'Use this tool when the user wants to set or update the guide as a whole — top-level Pathfinder metadata on the package manifest (description, category, language, tags, targeting).',
        'Scope: guide-level only, and the usual home for the final metadata pass before validate and finalize. For individual blocks, steps, or choices, use pathfinder_manage_block instead.',
        'Pass `operation` as the CLI command name: "set-manifest".',
        'Call pathfinder_help({ command: "set-manifest" }) for the `opts` interface.',
        'Returns a session ack (or the updated artifact in stateless mode).',
      ].join(' '),
      annotations: writeAppend('Manage Pathfinder guide'),
      inputSchema: ManageGuideInputSchema,
    },
    runSuite
  );
}

function asArtifact(input: { content: Record<string, unknown>; manifest?: Record<string, unknown> }): {
  content: import('../../../types/package.types').ContentJson;
  manifest?: import('../../../types/package.types').ManifestJson;
} {
  return {
    content: input.content as unknown as import('../../../types/package.types').ContentJson,
    manifest: input.manifest as unknown as import('../../../types/package.types').ManifestJson | undefined,
  };
}
