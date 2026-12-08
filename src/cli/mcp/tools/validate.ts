/**
 * Contract: mcp-native
 *
 * Reuses the canonical `runValidate` runner, but the input is an in-memory
 * artifact (or session token), not the disk-oriented CLI `validate` interface.
 * Explicit top-level Zod is authoritative; agents do not use pathfinder_help
 * or an `opts` bag.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { runValidate } from '../../commands/validate';
import { getVerifiedSelectors } from '../../utils/step-index/cache';
import { currentQualityHints, KindSchema } from '../lib/quality-hints';
import { buildArtifactSummary } from '../../utils/package-io';
import type { AuthoringSessionStore } from '../lib/session-store';
import { readOnly } from './annotations';
import { ignoredParams, resolveReadOnlyInput } from './read-input';
import { outcomeResult, withToolErrorEnvelope } from './result';
import { ArtifactInputBase, SessionTokenBase } from './two-mode-input';

const ArtifactSchema = ArtifactInputBase.describe(
  'STATELESS MODE. Pass an in-flight artifact directly. Pass EITHER `artifact` OR `sessionToken`, not both.'
);

const SessionTokenSchema = SessionTokenBase.describe(
  'SESSION MODE. Token returned by pathfinder_create_package. The server loads the artifact from session storage.'
);

export function registerValidateTool(
  server: McpServer,
  options: { sessionStore: AuthoringSessionStore; mcpSessionId?: string }
): void {
  const { sessionStore, mcpSessionId } = options;
  server.registerTool(
    'pathfinder_validate',
    {
      description:
        'Use this tool when you need to confirm an in-flight Pathfinder authoring artifact is publishable before calling finalize. Runs the canonical Pathfinder validation pipeline (Zod + cross-file checks + condition syntax). Read-only. Pass `artifact` or `sessionToken`. Session mode checks the kind declared at pathfinder_create_package; `kind` applies only to stateless mode. Returns `qualityHints` when there are any, one entry per kind with its sites under `locations`: they never fail validation, but session-mode finalize needs each open hint fixed or listed in `keep: [{ code, blockId, reason }]`.',
      annotations: readOnly('Validate Pathfinder artifact'),
      inputSchema: {
        artifact: ArtifactSchema,
        sessionToken: SessionTokenSchema,
        kind: KindSchema,
      },
    },
    async ({ artifact, sessionToken, kind }) =>
      withToolErrorEnvelope(sessionToken, 'validate', async () => {
        const resolved = await resolveReadOnlyInput(sessionStore, { artifact, sessionToken }, mcpSessionId);
        if (!resolved.ok) {
          return resolved.response;
        }
        const outcome = runValidate({
          content: resolved.content,
          manifest: resolved.manifest,
          manifestSchemaVersionAuthored: resolved.manifestAuthored,
        });
        return outcomeResult(
          outcome,
          { content: resolved.content, manifest: resolved.manifest },
          buildArtifactSummary(resolved.content),
          outcome.status === 'ok'
            ? currentQualityHints(
                resolved.content,
                resolved.sessionToken ? resolved.sessionKind : kind,
                getVerifiedSelectors(),
                resolved.sessionToken !== undefined
              )
            : undefined,
          ignoredParams({ sessionToken: resolved.sessionToken, kind })
        );
      })
  );
}
