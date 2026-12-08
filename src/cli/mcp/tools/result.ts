/**
 * Helpers for shaping CallToolResult payloads consistently across tools.
 *
 * Every authoring tool returns its outcome JSON as a single text block. The
 * MCP spec allows mixed content; we pick text-only because:
 *   - JSON in a `text` block is the lowest-common-denominator that every
 *     model client renders sanely;
 *   - `outputSchema` would force us to declare the full CommandOutcome and
 *     handoff shapes in the tool registry, multiplying schema maintenance
 *     for no client win;
 *   - clients that want structured access can JSON.parse the text block —
 *     identical fidelity, simpler contract.
 *
 * Error wire shape is consistent across every code:
 *   `{ status: 'error', code, message, sessionToken?, data? }`
 * Built via the shared `errorResult` factory; the named wrappers below
 * exist so call sites read as the intent (`sessionNotFoundResult(token)`)
 * rather than open-coded code strings.
 *
 * `CommandOutcome` is the CLI's own shape and reaches the agent verbatim apart
 * from argv-shaped hints; see `authoring_start`'s `interfaceContract`.
 */

import type { TreeNode } from '../../utils/package-io';
import { ARTIFACT_ETAG_FIELD, computeArtifactEtag } from '../../utils/etag';
import { type CommandOutcome, type ErrorOutcome, type OutcomeWarning, renderMachineJson } from '../../utils/output';
import { spellOutcome } from '../../utils/param-spelling';
import { groupFeedback, groupQualityHints } from '../lib/group-feedback';
import type { QualityHints } from '../lib/quality-hints';
import { type ConcurrentModificationResult, type SessionTooLargeResult } from './state-bridge';

export type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

/**
 * MCP agents get their command interface from `pathfinder_help`; CLI argv
 * recipes only teach them positional syntax and `--flag` names they cannot
 * send. Keep the structured outcome and omit those CLI-only next-step hints.
 * `warnings` are grouped by kind: one entry per code and message, each listing its locations.
 */
export function sanitizeOutcomeForMcp(outcome: CommandOutcome) {
  // Parameter references land as the names this surface published — `id`, not `--id`.
  const { warnings, ...spelled } = spellOutcome(outcome, (name) => name) as CommandOutcome & {
    warnings?: OutcomeWarning[];
  };
  const grouped = spelled.status === 'error' ? groupIssues(spellBatchErrors(spelled)) : spelled;
  const structured = { ...grouped, ...(warnings ? { warnings: groupFeedback(warnings, 'message') } : {}) } as Omit<
    CommandOutcome,
    'warnings'
  > & { warnings?: unknown[]; hints?: string[]; remedy?: unknown };
  delete structured.hints;
  // A remedy names a command line, and the commands it names are not bound as tools.
  // Passing it through would tell an agent to shell out; the tool descriptions already
  // say what to call instead.
  delete structured.remedy;
  return structured;
}

/** `spellOutcome` reads only the top level of an error, so each batch failure in `data.errors` is spelled on its own. */
function spellBatchErrors(outcome: ErrorOutcome): ErrorOutcome {
  const errors = outcome.data?.errors;
  if (!Array.isArray(errors)) {
    return outcome;
  }
  const spelledErrors = errors.map((entry: { code: string; message: string; data?: Record<string, unknown> }) => {
    const { message, data } = spellOutcome({ status: 'error', ...entry }, (name) => name) as ErrorOutcome;
    return { ...entry, message, ...(data ? { data } : {}) };
  });
  return { ...outcome, data: { ...outcome.data, errors: spelledErrors } };
}

const FILE_PREFIX = /^(?:content|manifest)\.json: /;

type IssuePath = string | readonly string[];

/**
 * Drops the `blocks[2].steps[0]: ` prefix some validators put on a message that its `path` already carries.
 * Only the array form (`['content.json', 'blocks', '2']`) is rewritable; the dotted string some producers use is left alone.
 */
function withoutOwnPath(message: string, path: IssuePath): string {
  if (typeof path === 'string') {
    return message;
  }
  const segments = path[0]?.endsWith('.json') ? path.slice(1) : path;
  const locus = segments.reduce(
    (acc, segment) => (/^\d+$/.test(segment) ? `${acc}[${segment}]` : `${acc ? `${acc}.` : ''}${segment}`),
    ''
  );
  return locus && message.startsWith(`${locus}: `) ? message.slice(locus.length + 2) : message;
}

/** The one-line summary of a multi-issue message, in either shape the producers write; undefined when neither fits. */
function issuesHeader(message: string): string | undefined {
  if (message.includes('\n')) {
    return message.split('\n', 1)[0]!.replace(/:$/, '');
  }
  return /^(.*? \d+ problems) — /.exec(message)?.[1];
}

type IssueData = { issues?: unknown; errors?: unknown } & Record<string, unknown>;

/**
 * Validation issues arrive one per path, so the same message repeats across blocks. For MCP the multi-issue
 * `message` is cut to its header and `data.issues` becomes `{ code, message, locations: [{ path }] }` groups,
 * so no issue is sent twice. The CLI keeps the full text. Batch failures in `data.errors` get the same
 * treatment, and the top-level message of a batch (the first failure's) follows `errors[0]`.
 */
export function groupIssues<T extends { code: string; message: string; data?: Record<string, unknown> }>(
  outcome: T
): T {
  const data = outcome.data as IssueData | undefined;
  if (!data) {
    return outcome;
  }
  if (Array.isArray(data.errors)) {
    const errors = data.errors.map((entry: T) => groupIssues(entry));
    return { ...outcome, message: errors[0]?.message ?? outcome.message, data: { ...data, errors } };
  }
  if (!Array.isArray(data.issues)) {
    return outcome;
  }
  const issues = (data.issues as Array<{ code?: string; message: string; path: IssuePath }>).map(
    ({ code, message, path }) => ({
      code: code ?? outcome.code,
      message: withoutOwnPath(message.replace(FILE_PREFIX, ''), path),
      path,
    })
  );
  const header = issues.length > 1 ? issuesHeader(outcome.message) : undefined;
  return {
    ...outcome,
    ...(header ? { message: header } : {}),
    data: { ...data, issues: groupFeedback(issues, 'message') },
  };
}

export function textResult(text: string, isError = false): ToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * Single error-envelope factory. Every named wrapper below calls this.
 * `sessionToken` is omitted from the payload when undefined; `data` is
 * omitted when undefined. Both are common cases — stateless errors have
 * no token; not every error has structured data.
 */
function errorResult(
  code: string,
  message: string,
  opts: { sessionToken?: string; data?: Record<string, unknown> } = {}
): ToolResult {
  const payload: Record<string, unknown> = { status: 'error', code, message };
  if (opts.sessionToken !== undefined) {
    payload.sessionToken = opts.sessionToken;
  }
  if (opts.data !== undefined) {
    payload.data = opts.data;
  }
  return textResult(renderMachineJson(payload), /* isError */ true);
}

/**
 * Render a CommandOutcome (plus an optional artifact echo) as the MCP tool
 * result. The CLI's structured `CommandOutcome` shape is the wire shape;
 * only CLI-specific next-step `hints` are omitted. Error codes, paths, and
 * structured `data` flow through verbatim.
 *
 * When `artifact` is present, the response wraps it with an `__etag` field
 * (issue #1 — see `src/cli/utils/etag.ts`) sibling to `content` / `manifest`.
 * The agent is expected to echo the artifact back verbatim on subsequent
 * mutation calls including `__etag`; mutation tools check the hash to
 * detect agent-side reformatting before the schema validator runs.
 */
export function outcomeResult(
  outcome: CommandOutcome,
  artifact?: { content: unknown; manifest?: unknown },
  summary?: TreeNode[],
  qualityHints?: QualityHints,
  extra?: Record<string, unknown>
): ToolResult {
  const payload: Record<string, unknown> = {
    ...sanitizeOutcomeForMcp(outcome),
    ...extra,
    ...(qualityHints ? { qualityHints: groupQualityHints(qualityHints) } : {}),
  };
  if (artifact) {
    payload.artifact = {
      ...artifact,
      [ARTIFACT_ETAG_FIELD]: computeArtifactEtag(artifact),
    };
  }
  if (summary) {
    delete payload.summary;
    payload.summary = summary;
  }
  return textResult(renderMachineJson(payload), outcome.status === 'error');
}

/** Agents truncate long results, so `warnings` and `qualityHints` follow `status` and the tree `summary` trails. A session ack never carries the artifact body. */
export function mutationAckResult(
  outcome: CommandOutcome,
  qualityHints: QualityHints | undefined,
  tail: {
    sessionToken?: string;
    generation?: number;
    artifact?: { content: unknown; manifest?: unknown };
    summary: TreeNode[];
  }
): ToolResult {
  const { sessionToken, generation, artifact, summary } = tail;
  const {
    status,
    warnings,
    summary: _outcomeSummary,
    ...rest
  } = sanitizeOutcomeForMcp(outcome) as ReturnType<typeof sanitizeOutcomeForMcp> & { summary?: unknown };
  const ok = status === 'ok';
  const payload: Record<string, unknown> = {
    status,
    ...(ok && warnings?.length ? { warnings } : {}),
    ...(ok && qualityHints ? { qualityHints: groupQualityHints(qualityHints) } : {}),
    ...rest,
    ...(sessionToken !== undefined ? { sessionToken } : {}),
    ...(generation !== undefined ? { generation } : {}),
    ...(artifact ? { artifact: { ...artifact, [ARTIFACT_ETAG_FIELD]: computeArtifactEtag(artifact) } } : {}),
    summary,
  };
  return textResult(renderMachineJson(payload), !ok);
}

// ── Error wire shapes ────────────────────────────────────────────────────

export function sessionNotFoundResult(sessionToken: string): ToolResult {
  return errorResult(
    'SESSION_NOT_FOUND',
    'No session exists for the provided token. Either the token is wrong, the session expired after a period of inactivity, or it was deleted on finalize. Call pathfinder_create_package to start a new session.',
    { sessionToken }
  );
}

export function concurrentModificationResult(sessionToken: string, result: ConcurrentModificationResult): ToolResult {
  return errorResult(result.code, result.message, {
    sessionToken,
    data: { expected: result.expected, actual: result.actual },
  });
}

export function sessionTooLargeResult(sessionToken: string, result: SessionTooLargeResult): ToolResult {
  return errorResult(result.code, result.message, {
    sessionToken,
    data: { artifactBytes: result.artifactBytes, maxBytes: result.maxBytes },
  });
}

export function invalidSessionTokenResult(): ToolResult {
  return errorResult(
    'INVALID_SESSION_TOKEN',
    'sessionToken is not in the expected format (22 chars, Crockford base32, lowercase). Pass the value you received from pathfinder_create_package or a previous mutation ack verbatim.'
  );
}

export function inputModeAmbiguousResult(): ToolResult {
  return errorResult(
    'INPUT_MODE_AMBIGUOUS',
    'Pass exactly one of `artifact` (stateless mode) or `sessionToken` (session mode). Both were provided.'
  );
}

export function inputModeMissingResult(): ToolResult {
  return errorResult(
    'INPUT_MODE_MISSING',
    'Pass exactly one of `artifact` (stateless mode) or `sessionToken` (session mode). Neither was provided.'
  );
}

/**
 * Last-line-of-defense envelope for an uncaught throw inside a tool
 * handler. Keeps the wire response a well-formed CommandOutcome so
 * clients can JSON.parse unconditionally; the original error is logged
 * to stderr by the caller.
 */
export function internalErrorResult(sessionToken: string | undefined): ToolResult {
  return errorResult(
    'INTERNAL_ERROR',
    'The server hit an unexpected error handling this request. Retry the operation; if it persists, the server logs contain the underlying cause.',
    { sessionToken }
  );
}

/**
 * Defense-in-depth envelope for tool handlers. Runs `fn` and converts any
 * thrown error into a well-formed `INTERNAL_ERROR` CommandOutcome (logged to
 * stderr), so clients see structured JSON even when something the dispatch
 * layer missed throws. Pass the inbound `sessionToken` so the envelope can
 * echo it back; pass `undefined` for stateless tools.
 */
export async function withToolErrorEnvelope(
  sessionToken: string | undefined,
  toolName: string,
  fn: () => Promise<ToolResult>
): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    console.error(`[${toolName}] uncaught error in tool handler:`, err);
    return internalErrorResult(sessionToken);
  }
}
