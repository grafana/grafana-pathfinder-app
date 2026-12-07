/**
 * Shared "exactly one of {artifact} | {sessionToken}" resolver for
 * read-only tools (inspect, validate, finalize).
 *
 * Mutation tools use a parallel path in `mutation-tools.ts` that also
 * threads `expectedGeneration` and post-mutation writeback.
 */

import type { ContentJson, ManifestJson } from '../../../types/package.types';
import type { StoredKeptHint } from '../lib/kept-hints';
import type { GuideKind } from '../lib/quality-hints';
import { enforceMcpSessionPin } from '../lib/session-pin';
import { normalizeSessionToken } from '../lib/session-token';
import { type AuthoringSessionStore } from '../lib/session-store';
import { invalidSessionTokenResult, sessionNotFoundResult, type ToolResult } from './result';
import { classifyTwoModeInput } from './two-mode-input';

export type ReadInputResolution =
  | {
      ok: true;
      content: ContentJson;
      manifest: ManifestJson | undefined;
      manifestAuthored: boolean;
      /**
       * Present in session-mode only. Surfaced for callers that need to
       * delete or reference the session after the read — finalize becomes
       * the first such caller in the next stack layer.
       */
      sessionToken: string | undefined;
      /** Session mode only: the kind declared at creation. */
      sessionKind?: GuideKind;
      /** Session mode only: hints already kept with a reason. */
      sessionKeptHints?: StoredKeptHint[];
    }
  | {
      ok: false;
      response: ToolResult;
    };

export type TokenResolution = { ok: true; token: string } | { ok: false; response: ToolResult };

/**
 * Normalize a raw token string, then enforce the optional Mcp-Session-Id
 * pin. Returns the canonical (lowercased) token, or a wire-shape error
 * response when the token is invalid or the pin check fails.
 *
 * Shared by every session-mode entry point (read-input.ts's read-only
 * resolver, session-read-tools.ts's fine-grained read tools) so the two
 * stay in lockstep on validation order and error shapes.
 */
export async function resolveAndPinToken(
  store: AuthoringSessionStore,
  rawToken: unknown,
  mcpSessionId: string | undefined
): Promise<TokenResolution> {
  const token = normalizeSessionToken(rawToken);
  if (!token) {
    return { ok: false, response: invalidSessionTokenResult() };
  }
  const pinFailure = await enforceMcpSessionPin({ store, mcpSessionId }, token);
  if (pinFailure) {
    return { ok: false, response: pinFailure };
  }
  return { ok: true, token };
}

/** Inputs a call accepted but could not use, so a caller that sends them is told rather than ignored. */
export function ignoredParams(inputs: { sessionToken?: string; kind?: string; keep?: unknown[] }) {
  const ignored: Array<{ param: string; reason: string }> = [];
  if (inputs.sessionToken !== undefined && inputs.kind !== undefined) {
    ignored.push({ param: 'kind', reason: 'session mode reads the kind declared at pathfinder_create_package' });
  }
  if (inputs.sessionToken === undefined && inputs.keep?.length) {
    ignored.push({
      param: 'keep',
      reason: 'keep applies to session mode only; stateless finalize never gates on hints',
    });
  }
  return ignored.length > 0 ? { ignoredParams: ignored } : {};
}

export async function resolveReadOnlyInput(
  store: AuthoringSessionStore,
  inputs: {
    artifact?: { content: Record<string, unknown>; manifest?: Record<string, unknown> };
    sessionToken?: string;
  },
  mcpSessionId?: string
): Promise<ReadInputResolution> {
  const classified = classifyTwoModeInput({ artifact: inputs.artifact, sessionToken: inputs.sessionToken });
  if (classified.kind === 'error') {
    return { ok: false, response: classified.response };
  }
  if (classified.kind === 'session') {
    const resolution = await resolveAndPinToken(store, classified.token, mcpSessionId);
    if (!resolution.ok) {
      return { ok: false, response: resolution.response };
    }
    const { token } = resolution;
    const loaded = await store.load(token);
    if (loaded === null) {
      return { ok: false, response: sessionNotFoundResult(token) };
    }
    return {
      ok: true,
      content: loaded.artifact.content,
      manifest: loaded.artifact.manifest,
      manifestAuthored: loaded.artifact.manifest !== undefined,
      sessionToken: token,
      sessionKind: loaded.kind,
      sessionKeptHints: loaded.keptHints,
    };
  }
  const a = classified.artifact;
  return {
    ok: true,
    content: a.content as unknown as ContentJson,
    manifest: a.manifest as unknown as ManifestJson | undefined,
    manifestAuthored: a.manifest !== undefined,
    sessionToken: undefined,
  };
}
