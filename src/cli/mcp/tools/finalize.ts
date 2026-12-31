/**
 * Contract: mcp-native
 *
 * `pathfinder_finalize_for_app_platform` — produces the publish handoff
 * payload defined in `docs/design/APP-PLATFORM-PUBLISH-HANDOFF.md`.
 *
 * The shape of this payload is the contract Assistant and other MCP
 * clients read verbatim. Snapshot test in __tests__/finalize.test.ts
 * asserts the shape so any drift is loud.
 *
 * The `clientGuidance` field carries three branches keyed by client
 * capability — `grafanaAppPlatform`, `grafanaOss`, `nonGrafanaClient` —
 * so the agent can route deterministically instead of self-classifying
 * from prose. The top-level `instructions` array is a routing preamble
 * pointing at those branches; it does not duplicate their content.
 *
 * Validation precedes shape construction. A failing validation returns
 * `status: "invalid"` with the structured CLI errors and **omits** the App
 * Platform write payload — clients must not be tempted to publish an
 * invalid artifact.
 *
 * Accepts `{sessionToken}` in place of `{artifact}` using
 * `resolveReadOnlyInput`. On a successful finalize the server deletes the
 * session — the token is single-use through here. A failed delete logs but
 * does not fail the response: the sliding session TTL is the safety net.
 *
 * While quality hints are open, a session-mode call returns `status: "review"`
 * with the undecided hints and leaves the session in place. A hint is decided
 * by fixing it or by a `keep` entry with a reason; kept decisions are echoed
 * back as `keptHints` on the ready response and never enter the guide.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { readGitUserName } from '../../utils/local-identity';
import { withManifestAuthor } from '../../utils/manifest-author';
import { runValidate } from '../../commands/validate';
import { renderMachineJson } from '../../utils/output';
import { placeholderSelectorWarnings } from '../../utils/warnings';
import { getVerifiedSelectors } from '../../utils/step-index/cache';
import {
  expandKeptHints,
  hintKey,
  KeptHintSchema,
  MAX_KEEPS,
  mergeKeptHints,
  validKeptHints,
  withFingerprint,
  withoutFingerprint,
  type IgnoredKeep,
  type KeptHint,
} from '../lib/kept-hints';
import { currentQualityHints, KindSchema, type GuideKind, type QualityHints } from '../lib/quality-hints';
import { groupFeedback, groupQualityHints } from '../lib/group-feedback';
import { projectManifestForCrd } from '../lib/crd-manifest';
import { PLUGIN_VIEWER_BASE } from '../lib/constants';
import { tokenLogPrefix } from '../lib/session-token';
import { encodeAppPlatformGuideBlocks } from '../../../types/app-platform-guide-compat';
import { stripAuthorNotes } from '../../../types/author-notes';
import type { JsonBlock, JsonGuide } from '../../../types/json-guide.types';
import type { AuthoringSessionStore } from '../lib/session-store';
import { readOnly } from './annotations';
import { ignoredParams, resolveReadOnlyInput } from './read-input';
import { groupIssues, textResult, withToolErrorEnvelope, type ToolResult } from './result';
import { ArtifactInputBase, SessionTokenBase } from './two-mode-input';

const APP_PLATFORM_API_VERSION = 'pathfinderbackend.ext.grafana.app/v1alpha1';
const APP_PLATFORM_KIND = 'InteractiveGuide';
const APP_PLATFORM_RESOURCE = 'interactiveguides';
const NAMESPACE_PLACEHOLDER = '{namespace}';
const REVIEW_MESSAGE =
  'Quality hints are open. Fix each listed hint with pathfinder_manage_block, or pass `keep: [{ code, blockId, reason }]` for each one you deliberately keep (take `blockId` from the hint `locations`; pass it whenever the hint lists one, and omit it only when `locations` is empty), then call pathfinder_finalize_for_app_platform again. Calling again without either returns this review. Nothing was saved and the session is still open.';

const ArtifactSchema = ArtifactInputBase.describe(
  'STATELESS MODE. Pass an in-flight artifact directly. Pass EITHER `artifact` OR `sessionToken`, not both.'
);

const SessionTokenSchema = SessionTokenBase.describe(
  'SESSION MODE. Token returned by pathfinder_create_package or a previous mutation ack. On a successful finalize the session is deleted server-side and the token becomes unusable.'
);

export function registerFinalizeTool(
  server: McpServer,
  options: { sessionStore: AuthoringSessionStore; mcpSessionId?: string; identityFromEnvironment?: boolean }
): void {
  const { sessionStore, mcpSessionId, identityFromEnvironment } = options;
  server.registerTool(
    'pathfinder_finalize_for_app_platform',
    {
      description:
        'Use this tool when the user wants to publish a finished Pathfinder guide to Grafana. Validates the artifact, then returns the App Platform write payload (resource, path templates, viewer link) and a localExport fallback. The MCP does not perform the write — the controlling agent (e.g. Grafana Assistant) does. Pass `artifact` for stateless mode or `sessionToken` for session mode; the session is deleted on a successful finalize. In session mode, open `qualityHints` return `status: "review"` with nothing saved until each is fixed or listed in `keep` with a reason. Session mode checks the kind declared at pathfinder_create_package; `kind` applies only to stateless mode. Hints never fail validation or an edit, but session-mode finalize needs each open hint fixed or listed in `keep: [{ code, blockId, reason }]`; each `keep` names a `blockId` from the hint `locations` (omit it only for a guide-wide hint with none), so one reason covers every instance of that code in that block; a `keep` that matches no open hint, or that omits a `blockId` the hint has, is not applied and comes back in `ignoredKeep` (with a `message` naming the blockIds to pass).',
      annotations: readOnly('Finalize Pathfinder artifact'),
      inputSchema: {
        artifact: ArtifactSchema,
        sessionToken: SessionTokenSchema,
        status: z
          .enum(['draft', 'published'])
          .default('draft')
          .describe(
            'Resource status. Defaults to draft; clients should only set published after explicit user confirmation.'
          ),
        kind: KindSchema,
        keep: z
          .array(KeptHintSchema)
          .max(MAX_KEEPS)
          .optional()
          .describe(
            'SESSION MODE only. Hints you deliberately keep, each with the hint `code`, its `blockId` from the hint `locations` (pass it whenever the hint lists one, omit it only when `locations` is empty) and a short `reason`.'
          ),
      },
    },
    async ({ artifact, sessionToken, status, kind, keep }) =>
      withToolErrorEnvelope(typeof sessionToken === 'string' ? sessionToken : undefined, 'finalize', () =>
        finalizeImpl({
          artifact,
          sessionToken,
          status,
          kind,
          keep,
          sessionStore,
          mcpSessionId,
          identityFromEnvironment,
        })
      )
  );
}

async function finalizeImpl(args: {
  artifact?: { content: Record<string, unknown>; manifest?: Record<string, unknown> };
  sessionToken?: string;
  status: 'draft' | 'published';
  kind?: GuideKind;
  keep?: KeptHint[];
  sessionStore: AuthoringSessionStore;
  mcpSessionId: string | undefined;
  identityFromEnvironment?: boolean;
}): Promise<ToolResult> {
  const { artifact, sessionToken, status, kind, keep, sessionStore, mcpSessionId, identityFromEnvironment } = args;
  const resolved = await resolveReadOnlyInput(sessionStore, { artifact, sessionToken }, mcpSessionId);
  if (!resolved.ok) {
    return resolved.response;
  }
  const content = resolved.content;

  // Prune before validation can return, so a finalize that sees an edit always drops the keeps it voided.
  const validKept = validKeptHints(content, resolved.sessionKeptHints);
  if (resolved.sessionToken !== undefined && validKept.length !== (resolved.sessionKeptHints?.length ?? 0)) {
    await sessionStore.recordKeptHints(resolved.sessionToken, validKept);
  }

  const validation = runValidate({
    content,
    manifest: resolved.manifest,
    manifestSchemaVersionAuthored: resolved.manifestAuthored,
  });

  if (validation.status !== 'ok') {
    const grouped = groupIssues(validation);
    return textResult(
      renderMachineJson({
        status: 'invalid',
        validation: {
          isValid: false,
          code: grouped.code,
          message: grouped.message,
          issues: (grouped.data?.issues as unknown) ?? [],
        },
      }),
      true
    );
  }

  const qualityHints = currentQualityHints(
    content,
    resolved.sessionToken ? resolved.sessionKind : kind,
    getVerifiedSelectors(),
    resolved.sessionToken !== undefined
  );

  let keptHints: KeptHint[] = [];
  let ignoredKeep: IgnoredKeep[] = [];
  if (resolved.sessionToken !== undefined && !qualityHints && keep?.length) {
    ignoredKeep = expandKeptHints({ guide: [], blocks: [] }, keep).ignored;
  }
  if (resolved.sessionToken !== undefined && qualityHints) {
    const openHints = [...qualityHints.guide, ...qualityHints.blocks];
    const open = new Set(openHints.map(hintKey));
    const expanded = expandKeptHints(qualityHints, keep ?? []);
    ignoredKeep = expanded.ignored;
    // A keep holds only while the block it judged is unchanged; an edited block must be re-asserted.
    const stored = mergeKeptHints(
      validKept,
      expanded.decisions.map((decision) => withFingerprint(content, decision))
    );
    const decisions = stored.filter((kept) => open.has(hintKey(kept)));
    const decided = new Set(decisions.map(hintKey));
    if (decided.size < open.size) {
      await sessionStore.recordKeptHints(resolved.sessionToken, stored);
      const undecided: QualityHints = {
        guide: qualityHints.guide.filter((hint) => !decided.has(hintKey(hint))),
        blocks: qualityHints.blocks.filter((hint) => !decided.has(hintKey(hint))),
      };
      return textResult(
        renderMachineJson({
          status: 'review',
          message: REVIEW_MESSAGE,
          qualityHints: groupQualityHints(undecided),
          ...ignoredParams({ sessionToken: resolved.sessionToken, kind }),
          ...(ignoredKeep.length > 0 ? { ignoredKeep } : {}),
        })
      );
    }
    keptHints = decisions.map(withoutFingerprint);
  }

  // Filled after validation, so missing metadata can never make a guide invalid.
  const manifest = withManifestAuthor(resolved.manifest as Record<string, unknown> | undefined, content, {
    localName: identityFromEnvironment ? readGitUserName : undefined,
  });

  const id = String(content.id);
  const title = String(content.title ?? '');
  const collectionPathTemplate = `/apis/${APP_PLATFORM_API_VERSION}/namespaces/${NAMESPACE_PLACEHOLDER}/${APP_PLATFORM_RESOURCE}`;
  const itemPathTemplate = `${collectionPathTemplate}/${id}`;
  const docParam = `api:${id}`;
  const encodedDoc = encodeURIComponent(docParam);
  const viewerPath = `${PLUGIN_VIEWER_BASE}?doc=${encodedDoc}`;
  const floatingPath = `${viewerPath}&panelMode=floating`;

  const confirmationPrompt = `Publish guide "${title}" to <namespace> as <status>?`;

  // The artifact was authored as a package, so it still carries manifest-level
  // fields. Emit the manifest the CRD understands rather than dropping it: a
  // package authored as a `path` must not publish as a flat guide.
  //
  // `type` is not declared on `ContentJson`, but clients send it alongside the
  // typed fields, so it has to be stripped through a widened view.
  const cleanContent = stripAuthorNotes(content as unknown as JsonGuide) as unknown as typeof content;
  const { type: _packageType, ...specContent } = cleanContent as unknown as Record<string, unknown>;
  const persistedSpecContent = {
    ...specContent,
    blocks: encodeAppPlatformGuideBlocks(specContent.blocks as JsonBlock[]),
  };
  const crdManifest = projectManifestForCrd(manifest);

  const handoff = {
    status: 'ready',
    id,
    title,
    validation: {
      isValid: true,
      errors: [],
      warnings: groupFeedback(placeholderSelectorWarnings(content.blocks), 'message'),
    },
    ...(qualityHints && resolved.sessionToken === undefined ? { qualityHints: groupQualityHints(qualityHints) } : {}),
    ...(keptHints.length > 0 ? { keptHints } : {}),
    ...ignoredParams({ sessionToken: resolved.sessionToken, kind, keep }),
    ...(ignoredKeep.length > 0 ? { ignoredKeep } : {}),
    appPlatform: {
      apiVersion: APP_PLATFORM_API_VERSION,
      kind: APP_PLATFORM_KIND,
      resource: APP_PLATFORM_RESOURCE,
      namespacePlaceholder: NAMESPACE_PLACEHOLDER,
      collectionPathTemplate,
      itemPathTemplate,
      createMethod: 'POST',
      updateMethod: 'PUT',
    },
    resource: {
      apiVersion: APP_PLATFORM_API_VERSION,
      kind: APP_PLATFORM_KIND,
      metadata: {
        name: id,
      },
      // `type` belongs to the package manifest, not the guide spec — the CRD
      // declares no `spec.type`, so leaving it in earns a pruning warning on
      // every write. `manifest` carries it, projected onto the CRD's shape.
      spec: {
        ...persistedSpecContent,
        status,
        ...(crdManifest ? { manifest: crdManifest } : {}),
      },
    },
    viewer: {
      docParam,
      path: viewerPath,
      floatingPath,
    },
    clientGuidance: {
      grafanaAppPlatform: {
        appliesWhen:
          'You are a Grafana-aware client (e.g., Grafana Assistant) running inside a Grafana instance that has the Pathfinder backend aggregator enabled (featureToggles["aggregation.pathfinderbackend-ext-grafana-app.enabled"] === true). If you are unsure, try this branch first; on a 404 from the collection POST, switch to grafanaOss.',
        confirmationPrompt,
        preferredTools: {
          drafts: {
            name: 'pathfinder_manage_guide_drafts',
            operations: ['list', 'get', 'apply', 'delete'],
            note: "Saves the draft: pass this response's `resource` as `guide` on op=apply. The tool's own description and results govern confirmation, resourceVersion, conflicts, and published or deleted guides.",
          },
          publish: {
            name: 'pathfinder_publish_guide',
            operations: ['publish', 'unpublish'],
            note: "Publishes or unpublishes a saved draft, only when the user asks. The tool's own description and results govern confirmation and resourceVersion.",
          },
          availability:
            'These are Grafana Assistant frontend tools (web sidebar / Workspace surfaces). Grafana Assistant registers them when its own feature flag `assistant.frontend.tools.pathfinder` is on AND the user holds Editor or Admin role. The Pathfinder backend aggregator toggle does not control them, so check whether the tools themselves are present. If absent from your environment, fall through to the "generic-write fallback" step below.',
        },
        steps: [
          'Resolve the current Grafana namespace from your runtime config.',
          'Save the guide as a draft right after this response, without asking; the user needs the draft to see the guide. Publish only if the user asks to. A draft is private authoring state; a published guide is visible to every user on this Grafana instance.',
          'Preferred path — save the draft. If pathfinder_manage_guide_drafts is available, call it with op=apply, namespace=<resolved namespace>, guide=<resource object from this response>. On success you have a saved draft regardless of what status field you sent.',
          'Preferred path — publish if requested. If the user then asks to publish AND pathfinder_publish_guide is available, call it as its description directs after the draft save succeeds.',
          'Generic-write fallback — only if the preferred tools above are not registered in your environment. POST resource to appPlatform.collectionPathTemplate (substitute {namespace}) using appPlatform.createMethod (POST). To overwrite an existing resource, GET appPlatform.itemPathTemplate first, copy metadata.resourceVersion into resource.metadata.resourceVersion, merge the response metadata.annotations into resource.metadata.annotations so existing annotations survive the whole-object PUT, then PUT to appPlatform.itemPathTemplate using appPlatform.updateMethod (PUT). Create the new draft without asking; set resource.spec.status to "draft", or to "published" only if the user asked to publish. Show the user the confirmationPrompt copy only before publishing or before overwriting an existing guide, and proceed only on explicit yes.',
          "On success (either path), resolve viewer.floatingPath against the user's Grafana instance origin to produce an absolute URL (e.g., https://example.grafana.net + /a/grafana-pathfinder-app?...) and surface that URL to the user. Do NOT surface a relative path.",
        ],
        errorHandling: [
          "Preferred tools (pathfinder_manage_guide_drafts, pathfinder_publish_guide): for conflicts, refusals, missing drafts and any other 4xx except 403, follow the result's own text; it is authoritative for that write. If that leaves the guide unsaved, tell the user and offer localExport; this response's `artifact` still holds the full guide.",
          'Either preferred tool returning 403 or a "requires Editor or Admin role" error: the user lacks the role on this Grafana instance. Tell the user, then offer localExport. Do not retry.',
          'Generic-write 404 on collection POST: the InteractiveGuide CRD or the aggregator is not installed in this instance. Switch to the grafanaOss branch (localExport). Do not retry.',
          'Generic-write 403: the user lacks interactiveguides.create permission. Tell the user, then offer localExport. Do not retry.',
          'Generic-write 409 on PUT: stale resourceVersion. Re-GET the resource, copy the new metadata.resourceVersion, merge the current metadata.annotations into the outgoing resource so the retry preserves them, ask the user to confirm overwrite, and retry once. A second 409 means concurrent edits — tell the user and offer localExport.',
          '5xx, network error, or timeout (any path): retry once with short backoff. If it still fails, surface the error and offer localExport.',
          'Any other 4xx (generic-write path): surface the error verbatim to the user and offer localExport. Do not retry.',
        ],
      },
      grafanaOss: {
        appliesWhen:
          'You are a Grafana-aware client running inside a Grafana instance without App Platform (Grafana OSS, or Cloud with the aggregator toggle off), or you previously attempted the grafanaAppPlatform branch and got a 404 on the collection path.',
        steps: [
          'Follow the localExport instructions below to write content.json and manifest.json to a directory the user can locate.',
          'Tell the user where the files were written.',
          'Tell the user how to load these files into a Grafana instance later: open Pathfinder in any Grafana → open the block editor → click Import → paste the contents of content.json or upload the file. The block editor accepts both paste and file upload of the JSON guide format.',
          'Do NOT surface the viewer link from this response — it only resolves after a successful App Platform write, which did not happen on this branch.',
        ],
      },
      nonGrafanaClient: {
        appliesWhen:
          'You are an MCP client that has no Grafana session (e.g., Cursor, Claude Desktop, a CI runner). You cannot reach App Platform from here.',
        steps: [
          'Do NOT attempt the App Platform write — you have no Grafana instance to write to.',
          "Follow the localExport instructions below to write content.json and manifest.json to the user's workspace.",
          'Tell the user where the files were written.',
          'Tell the user how to load these files into a Grafana instance later: open Pathfinder in any Grafana → open the block editor → click Import → paste the contents of content.json or upload the file.',
          'Do NOT surface the viewer link from this response — it only resolves after a successful App Platform write.',
        ],
      },
    },
    localExport: {
      summary:
        'Fallback used by the grafanaOss and nonGrafanaClient branches to preserve the authored guide as files on disk that the user can later import via the block editor.',
      files: [
        { path: '<dir>/content.json', source: 'artifact.content' },
        { path: '<dir>/manifest.json', source: 'artifact.manifest' },
      ],
      instructions: [
        'Choose a directory the user can locate (project workspace, downloads folder, or a path the user names).',
        'Write artifact.content to <dir>/content.json and artifact.manifest to <dir>/manifest.json — both as pretty-printed JSON.',
        'Tell the user the directory you wrote to.',
        'Tell the user how to load these files into a Grafana instance later: open Pathfinder in any Grafana → open the block editor → click Import → paste the contents of content.json or upload the file. The block editor accepts both paste and file upload of the JSON guide format.',
        'Do NOT surface the viewer link from this response — it only resolves after a successful App Platform write, not for local-export.',
      ],
    },
    instructions: [
      'This response contains structured guidance under clientGuidance, keyed by client capability. Pick the branch whose appliesWhen matches your environment:',
      '  - clientGuidance.grafanaAppPlatform: you are running inside Grafana with App Platform available. Prefer the named tools in clientGuidance.grafanaAppPlatform.preferredTools (pathfinder_manage_guide_drafts, pathfinder_publish_guide) when they are registered; otherwise follow the generic-write fallback step.',
      '  - clientGuidance.grafanaOss: you are running inside Grafana without App Platform (OSS, or aggregator off).',
      '  - clientGuidance.nonGrafanaClient: you have no Grafana session (Cursor, Claude Desktop, CI).',
      "If validation.warnings lists a PLACEHOLDER_SELECTOR entry, still save the draft, then list each of its `locations` as a step for the user and say they need verified selectors before the guide will run. When the user replaces a placeholder selector, they must also delete that step's `**⚠️ TODO: add the selector for <target>**` lead from the block content.",
      'If unsure, try grafanaAppPlatform first; on a 404 from the collection POST, fall through to grafanaOss. The localExport block at the end of this response is the fallback used by both grafanaOss and nonGrafanaClient.',
    ],
    artifact: {
      content: cleanContent,
      manifest,
    },
  };

  // Session-mode only: evict the session on success. The handoff
  // already shipped to the agent, so a delete failure is not a
  // user-visible failure — the sliding session TTL catches stranded
  // sessions. Log so it's diagnosable, then return.
  if (resolved.sessionToken !== undefined) {
    try {
      await sessionStore.delete(resolved.sessionToken);
    } catch (err) {
      console.warn(
        `pathfinder_finalize_for_app_platform: session delete failed for ${tokenLogPrefix(
          resolved.sessionToken
        )}; the idle session will be evicted by the sliding TTL`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return textResult(renderMachineJson(handoff));
}
