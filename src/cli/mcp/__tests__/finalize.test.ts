/**
 * Snapshot test for the `pathfinder_finalize_for_app_platform` payload.
 *
 * The shape of this payload is the contract P4 (Assistant handoff) reads
 * verbatim. Any change here is a contract change — failing this snapshot
 * means update P4's parser too. Keep the artifact deterministic (fixed id,
 * single markdown block) so the snapshot stays stable.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { CURRENT_SCHEMA_VERSION } from '../../../types/json-guide.schema';
import { useStepIndexFixture } from '../../../test-utils/mcp-step-index';
import { PERSISTED_DIVIDER_MARKDOWN } from '../../../types/app-platform-guide-compat';
import { InMemorySessionStore, SESSION_GENERATION_ABSENT } from '../lib/session-store';
import { generateSessionToken } from '../lib/session-token';
import { buildServer } from '../server';

interface ToolPayload {
  status?: string;
  artifact?: { content: Record<string, unknown>; manifest?: Record<string, unknown> };
  [key: string]: unknown;
}

async function callFinalize(contentOverrides: Record<string, unknown> = {}): Promise<ToolPayload> {
  const server = buildServer();
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'finalize-test', version: '0' }, { capabilities: {} });
  await client.connect(clientTransport);

  try {
    const artifact = {
      content: {
        id: 'snapshot-fixture',
        schemaVersion: CURRENT_SCHEMA_VERSION,
        title: 'Snapshot Fixture',
        type: 'guide',
        blocks: [{ type: 'markdown', id: 'm-1', content: 'hello' }],
        ...contentOverrides,
      },
      manifest: {
        id: 'snapshot-fixture',
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: 'guide',
        repository: 'interactive-tutorials',
      },
    };

    const result = await client.callTool({
      name: 'pathfinder_finalize_for_app_platform',
      arguments: { artifact, status: 'draft' },
    });
    const blocks = result.content as Array<{ type: string; text: string }>;
    const text = blocks.find((b) => b.type === 'text')?.text;
    if (!text) {
      throw new Error('finalize returned no text');
    }
    return JSON.parse(text) as ToolPayload;
  } finally {
    await client.close();
    await server.close();
  }
}

const fixtureContent = {
  id: 'session-fixture',
  schemaVersion: CURRENT_SCHEMA_VERSION,
  title: 'Session Fixture',
  type: 'guide' as const,
  blocks: [{ type: 'markdown' as const, id: 'm-1', content: 'hello' }],
};
const fixtureManifest = {
  id: 'session-fixture',
  schemaVersion: CURRENT_SCHEMA_VERSION,
  type: 'guide' as const,
  repository: 'interactive-tutorials',
};

async function callFinalizeWithStore(store: InMemorySessionStore, args: Record<string, unknown>): Promise<ToolPayload> {
  const server = buildServer({ sessionStore: store });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'finalize-session-test', version: '0' }, { capabilities: {} });
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: 'pathfinder_finalize_for_app_platform',
      arguments: args,
    });
    const blocks = result.content as Array<{ type: string; text: string }>;
    const text = blocks.find((b) => b.type === 'text')?.text;
    if (!text) {
      throw new Error('finalize returned no text');
    }
    return JSON.parse(text) as ToolPayload;
  } finally {
    await client.close();
    await server.close();
  }
}

describe('pathfinder_finalize_for_app_platform contract', () => {
  useStepIndexFixture();
  it('matches the App Platform handoff snapshot', async () => {
    const payload = await callFinalize();
    expect(payload).toMatchInlineSnapshot(`
      {
        "appPlatform": {
          "apiVersion": "pathfinderbackend.ext.grafana.app/v1alpha1",
          "collectionPathTemplate": "/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/{namespace}/interactiveguides",
          "createMethod": "POST",
          "itemPathTemplate": "/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/{namespace}/interactiveguides/snapshot-fixture",
          "kind": "InteractiveGuide",
          "namespacePlaceholder": "{namespace}",
          "resource": "interactiveguides",
          "updateMethod": "PUT",
        },
        "artifact": {
          "content": {
            "blocks": [
              {
                "content": "hello",
                "id": "m-1",
                "type": "markdown",
              },
            ],
            "id": "snapshot-fixture",
            "schemaVersion": "1.1.0",
            "title": "Snapshot Fixture",
            "type": "guide",
          },
          "manifest": {
            "author": {
              "name": "pathfinder-mcp",
            },
            "id": "snapshot-fixture",
            "repository": "interactive-tutorials",
            "schemaVersion": "1.1.0",
            "type": "guide",
          },
        },
        "clientGuidance": {
          "grafanaAppPlatform": {
            "appliesWhen": "You are a Grafana-aware client (e.g., Grafana Assistant) running inside a Grafana instance that has the Pathfinder backend aggregator enabled (featureToggles["aggregation.pathfinderbackend-ext-grafana-app.enabled"] === true). If you are unsure, try this branch first; on a 404 from the collection POST, switch to grafanaOss.",
            "confirmationPrompt": "Publish guide "Snapshot Fixture" to <namespace> as <status>?",
            "errorHandling": [
              "Preferred tools (pathfinder_manage_guide_drafts, pathfinder_publish_guide): for conflicts, refusals, missing drafts and any other 4xx except 403, follow the result's own text; it is authoritative for that write. If that leaves the guide unsaved, tell the user and offer localExport; this response's \`artifact\` still holds the full guide.",
              "Either preferred tool returning 403 or a "requires Editor or Admin role" error: the user lacks the role on this Grafana instance. Tell the user, then offer localExport. Do not retry.",
              "Generic-write 404 on collection POST: the InteractiveGuide CRD or the aggregator is not installed in this instance. Switch to the grafanaOss branch (localExport). Do not retry.",
              "Generic-write 403: the user lacks interactiveguides.create permission. Tell the user, then offer localExport. Do not retry.",
              "Generic-write 409 on PUT: stale resourceVersion. Re-GET the resource, copy the new metadata.resourceVersion, merge the current metadata.annotations into the outgoing resource so the retry preserves them, ask the user to confirm overwrite, and retry once. A second 409 means concurrent edits — tell the user and offer localExport.",
              "5xx, network error, or timeout (any path): retry once with short backoff. If it still fails, surface the error and offer localExport.",
              "Any other 4xx (generic-write path): surface the error verbatim to the user and offer localExport. Do not retry.",
            ],
            "preferredTools": {
              "availability": "These are Grafana Assistant frontend tools (web sidebar / Workspace surfaces). Grafana Assistant registers them when its own feature flag \`assistant.frontend.tools.pathfinder\` is on AND the user holds Editor or Admin role. The Pathfinder backend aggregator toggle does not control them, so check whether the tools themselves are present. If absent from your environment, fall through to the "generic-write fallback" step below.",
              "drafts": {
                "name": "pathfinder_manage_guide_drafts",
                "note": "Saves the draft: pass this response's \`resource\` as \`guide\` on op=apply. The tool's own description and results govern confirmation, resourceVersion, conflicts, and published or deleted guides.",
                "operations": [
                  "list",
                  "get",
                  "apply",
                  "delete",
                ],
              },
              "publish": {
                "name": "pathfinder_publish_guide",
                "note": "Publishes or unpublishes a saved draft, only when the user asks. The tool's own description and results govern confirmation and resourceVersion.",
                "operations": [
                  "publish",
                  "unpublish",
                ],
              },
            },
            "steps": [
              "Resolve the current Grafana namespace from your runtime config.",
              "Save the guide as a draft right after this response, without asking; the user needs the draft to see the guide. Publish only if the user asks to. A draft is private authoring state; a published guide is visible to every user on this Grafana instance.",
              "Preferred path — save the draft. If pathfinder_manage_guide_drafts is available, call it with op=apply, namespace=<resolved namespace>, guide=<resource object from this response>. On success you have a saved draft regardless of what status field you sent.",
              "Preferred path — publish if requested. If the user then asks to publish AND pathfinder_publish_guide is available, call it as its description directs after the draft save succeeds.",
              "Generic-write fallback — only if the preferred tools above are not registered in your environment. POST resource to appPlatform.collectionPathTemplate (substitute {namespace}) using appPlatform.createMethod (POST). To overwrite an existing resource, GET appPlatform.itemPathTemplate first, copy metadata.resourceVersion into resource.metadata.resourceVersion, merge the response metadata.annotations into resource.metadata.annotations so existing annotations survive the whole-object PUT, then PUT to appPlatform.itemPathTemplate using appPlatform.updateMethod (PUT). Create the new draft without asking; set resource.spec.status to "draft", or to "published" only if the user asked to publish. Show the user the confirmationPrompt copy only before publishing or before overwriting an existing guide, and proceed only on explicit yes.",
              "On success (either path), resolve viewer.floatingPath against the user's Grafana instance origin to produce an absolute URL (e.g., https://example.grafana.net + /a/grafana-pathfinder-app?...) and surface that URL to the user. Do NOT surface a relative path.",
            ],
          },
          "grafanaOss": {
            "appliesWhen": "You are a Grafana-aware client running inside a Grafana instance without App Platform (Grafana OSS, or Cloud with the aggregator toggle off), or you previously attempted the grafanaAppPlatform branch and got a 404 on the collection path.",
            "steps": [
              "Follow the localExport instructions below to write content.json and manifest.json to a directory the user can locate.",
              "Tell the user where the files were written.",
              "Tell the user how to load these files into a Grafana instance later: open Pathfinder in any Grafana → open the block editor → click Import → paste the contents of content.json or upload the file. The block editor accepts both paste and file upload of the JSON guide format.",
              "Do NOT surface the viewer link from this response — it only resolves after a successful App Platform write, which did not happen on this branch.",
            ],
          },
          "nonGrafanaClient": {
            "appliesWhen": "You are an MCP client that has no Grafana session (e.g., Cursor, Claude Desktop, a CI runner). You cannot reach App Platform from here.",
            "steps": [
              "Do NOT attempt the App Platform write — you have no Grafana instance to write to.",
              "Follow the localExport instructions below to write content.json and manifest.json to the user's workspace.",
              "Tell the user where the files were written.",
              "Tell the user how to load these files into a Grafana instance later: open Pathfinder in any Grafana → open the block editor → click Import → paste the contents of content.json or upload the file.",
              "Do NOT surface the viewer link from this response — it only resolves after a successful App Platform write.",
            ],
          },
        },
        "id": "snapshot-fixture",
        "instructions": [
          "This response contains structured guidance under clientGuidance, keyed by client capability. Pick the branch whose appliesWhen matches your environment:",
          "  - clientGuidance.grafanaAppPlatform: you are running inside Grafana with App Platform available. Prefer the named tools in clientGuidance.grafanaAppPlatform.preferredTools (pathfinder_manage_guide_drafts, pathfinder_publish_guide) when they are registered; otherwise follow the generic-write fallback step.",
          "  - clientGuidance.grafanaOss: you are running inside Grafana without App Platform (OSS, or aggregator off).",
          "  - clientGuidance.nonGrafanaClient: you have no Grafana session (Cursor, Claude Desktop, CI).",
          "If validation.warnings lists a PLACEHOLDER_SELECTOR entry, still save the draft, then list each of its \`locations\` as a step for the user and say they need verified selectors before the guide will run. When the user replaces a placeholder selector, they must also delete that step's \`**⚠️ TODO: add the selector for <target>**\` lead from the block content.",
          "If unsure, try grafanaAppPlatform first; on a 404 from the collection POST, fall through to grafanaOss. The localExport block at the end of this response is the fallback used by both grafanaOss and nonGrafanaClient.",
        ],
        "localExport": {
          "files": [
            {
              "path": "<dir>/content.json",
              "source": "artifact.content",
            },
            {
              "path": "<dir>/manifest.json",
              "source": "artifact.manifest",
            },
          ],
          "instructions": [
            "Choose a directory the user can locate (project workspace, downloads folder, or a path the user names).",
            "Write artifact.content to <dir>/content.json and artifact.manifest to <dir>/manifest.json — both as pretty-printed JSON.",
            "Tell the user the directory you wrote to.",
            "Tell the user how to load these files into a Grafana instance later: open Pathfinder in any Grafana → open the block editor → click Import → paste the contents of content.json or upload the file. The block editor accepts both paste and file upload of the JSON guide format.",
            "Do NOT surface the viewer link from this response — it only resolves after a successful App Platform write, not for local-export.",
          ],
          "summary": "Fallback used by the grafanaOss and nonGrafanaClient branches to preserve the authored guide as files on disk that the user can later import via the block editor.",
        },
        "qualityHints": {
          "blocks": [],
          "guide": [
            {
              "code": "KIND_NOT_GIVEN",
              "locations": [],
              "steer": "No guide kind was given, so kind checks were skipped. Pass \`kind\` to check against it.",
            },
          ],
        },
        "resource": {
          "apiVersion": "pathfinderbackend.ext.grafana.app/v1alpha1",
          "kind": "InteractiveGuide",
          "metadata": {
            "name": "snapshot-fixture",
          },
          "spec": {
            "blocks": [
              {
                "content": "hello",
                "id": "m-1",
                "type": "markdown",
              },
            ],
            "id": "snapshot-fixture",
            "manifest": {
              "additionalFields": {
                "schemaVersion": "1.1.0",
              },
              "author": {
                "name": "pathfinder-mcp",
              },
              "repository": "interactive-tutorials",
              "type": "guide",
            },
            "schemaVersion": "1.1.0",
            "status": "draft",
            "title": "Snapshot Fixture",
          },
        },
        "status": "ready",
        "title": "Snapshot Fixture",
        "validation": {
          "errors": [],
          "isValid": true,
          "warnings": [],
        },
        "viewer": {
          "docParam": "api:snapshot-fixture",
          "floatingPath": "/a/grafana-pathfinder-app?doc=api%3Asnapshot-fixture&panelMode=floating",
          "path": "/a/grafana-pathfinder-app?doc=api%3Asnapshot-fixture",
        },
      }
    `);
  });

  it('warns about a placeholder selector nested in a multistep step without blocking finalize', async () => {
    const payload = await callFinalize({
      blocks: [
        {
          type: 'multistep',
          id: 'ms',
          content: 'Do it',
          authorNote: 'private note',
          steps: [{ action: 'highlight', reftarget: '[data-testid="TODO-save-button"]' }],
        },
      ],
    });
    expect(payload.status).toBe('ready');
    expect(JSON.stringify(payload.artifact)).not.toContain('authorNote');
    expect(JSON.stringify(payload.resource)).not.toContain('authorNote');
    expect((payload.validation as { warnings: unknown[] }).warnings).toEqual([
      expect.objectContaining({
        code: 'PLACEHOLDER_SELECTOR',
        locations: [{ path: 'blocks[0].steps[0]/reftarget' }],
      }),
    ]);
  });

  it('also warns about an unquoted placeholder selector', async () => {
    const payload = await callFinalize({
      blocks: [{ type: 'interactive', action: 'highlight', reftarget: '[data-testid=TODO-x]', content: 'Click' }],
    });
    expect((payload.validation as { warnings: Array<{ code: string }> }).warnings).toEqual([
      expect.objectContaining({ code: 'PLACEHOLDER_SELECTOR' }),
    ]);
  });

  it('encodes dividers in the App Platform resource without changing the export artifact', async () => {
    const payload = await callFinalize({ blocks: [{ type: 'divider', id: 'divider-1' }] });

    expect((payload.resource as { spec: { blocks: unknown[] } }).spec.blocks).toEqual([
      { type: 'markdown', id: 'divider-1', content: PERSISTED_DIVIDER_MARKDOWN },
    ]);
    expect((payload.artifact as { content: { blocks: unknown[] } }).content.blocks).toEqual([
      { type: 'divider', id: 'divider-1' },
    ]);
  });

  it('carries the manifest onto spec so a path does not publish as a flat guide', async () => {
    const payload = await callFinalizeWithStore(new InMemorySessionStore(), {
      artifact: {
        content: {
          id: 'alerting-path',
          schemaVersion: CURRENT_SCHEMA_VERSION,
          title: 'Alerting enablement',
          type: 'path',
          blocks: [{ type: 'markdown', id: 'm-1', content: 'hello' }],
        },
        manifest: {
          id: 'alerting-path',
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: 'path',
          repository: 'interactive-tutorials',
          description: 'Alerting enablement',
          milestones: ['alerting-intro', 'alerting-rules'],
          depends: ['grafana-basics'],
        },
      },
      status: 'draft',
    });

    const spec = (payload.resource as { spec: Record<string, unknown> }).spec;

    expect(spec.manifest).toEqual({
      type: 'path',
      repository: 'interactive-tutorials',
      description: 'Alerting enablement',
      milestones: ['alerting-intro', 'alerting-rules'],
      depends: [['grafana-basics']],
      author: { name: 'pathfinder-mcp' },
      additionalFields: { schemaVersion: CURRENT_SCHEMA_VERSION },
    });
    // `spec.type` is not in the CRD — the API server prunes it with a warning.
    expect(spec).not.toHaveProperty('type');
  });

  it('keeps the path type when a path artifact carries no manifest', async () => {
    const payload = await callFinalizeWithStore(new InMemorySessionStore(), {
      artifact: {
        content: {
          id: 'alerting-path',
          schemaVersion: CURRENT_SCHEMA_VERSION,
          title: 'Alerting enablement',
          type: 'path',
          blocks: [{ type: 'markdown', id: 'm-1', content: 'hello' }],
        },
      },
      status: 'draft',
    });

    expect(payload.status).toBe('ready');
    expect((payload.artifact as { manifest: Record<string, unknown> }).manifest.type).toBe('path');
    const spec = (payload.resource as { spec: { manifest: Record<string, unknown> } }).spec;
    expect(spec.manifest.type).toBe('path');
    expect(spec.manifest.author).toEqual({ name: 'pathfinder-mcp' });
  });
});

describe('pathfinder_finalize_for_app_platform — session mode', () => {
  useStepIndexFixture();
  it('loads the artifact from the session store and returns the same shape as stateless mode', async () => {
    const store = new InMemorySessionStore();
    const token = generateSessionToken();
    await store.save(
      token,
      { content: fixtureContent, manifest: fixtureManifest },
      SESSION_GENERATION_ABSENT,
      'reference'
    );

    const payload = await callFinalizeWithStore(store, { sessionToken: token, status: 'draft' });

    expect(payload.status).toBe('ready');
    expect(payload.id).toBe('session-fixture');
    expect(payload.artifact?.content.id).toBe('session-fixture');
  });

  it('deletes the session on a successful finalize so the token becomes unusable', async () => {
    const store = new InMemorySessionStore();
    const token = generateSessionToken();
    await store.save(
      token,
      { content: fixtureContent, manifest: fixtureManifest },
      SESSION_GENERATION_ABSENT,
      'reference'
    );
    expect(await store.load(token)).not.toBeNull();

    const payload = await callFinalizeWithStore(store, { sessionToken: token, status: 'draft' });
    expect(payload.status).toBe('ready');

    // Load-bearing invariant: the session is gone after a successful
    // finalize. Subsequent calls with the same token will surface
    // SESSION_NOT_FOUND, which is the agent's signal to start over.
    expect(await store.load(token)).toBeNull();
  });

  it('does NOT delete the session when validation fails (token stays usable for retry)', async () => {
    const store = new InMemorySessionStore();
    const token = generateSessionToken();
    // Invalid: a markdown block without `content` fails schema validation.
    await store.save(
      token,
      {
        content: {
          ...fixtureContent,
          blocks: [{ type: 'markdown', id: 'm-bad' } as unknown as (typeof fixtureContent.blocks)[number]],
        },
        manifest: fixtureManifest,
      },
      SESSION_GENERATION_ABSENT
    );

    const payload = await callFinalizeWithStore(store, { sessionToken: token, status: 'draft' });
    expect(payload.status).toBe('invalid');

    // Caller still has a usable session to fix and re-finalize.
    expect(await store.load(token)).not.toBeNull();
  });

  it('groups the issues of an invalid finalize like validate does', async () => {
    const store = new InMemorySessionStore();
    const token = generateSessionToken();
    const bad = ['a', 'b', 'c'].map(
      (id) => ({ type: 'markdown', id }) as unknown as (typeof fixtureContent.blocks)[number]
    );
    await store.save(
      token,
      { content: { ...fixtureContent, blocks: bad }, manifest: fixtureManifest },
      SESSION_GENERATION_ABSENT
    );

    const payload = (await callFinalizeWithStore(store, { sessionToken: token, status: 'draft' })) as {
      status: string;
      validation: { message: string; issues: Array<{ message: string; locations: unknown[] }> };
    };
    expect(payload.status).toBe('invalid');
    expect(payload.validation.message).not.toContain('\n');
    expect(JSON.stringify(payload.validation.issues)).not.toContain('content.json: ');
    expect(payload.validation.issues.some((group) => group.locations.length === 3)).toBe(true);
  });

  it('rejects ambiguous input (both artifact and sessionToken)', async () => {
    const store = new InMemorySessionStore();
    const token = generateSessionToken();
    await store.save(token, { content: fixtureContent, manifest: fixtureManifest }, SESSION_GENERATION_ABSENT);

    const payload = await callFinalizeWithStore(store, {
      sessionToken: token,
      artifact: { content: fixtureContent, manifest: fixtureManifest },
      status: 'draft',
    });
    expect(payload.code).toBe('INPUT_MODE_AMBIGUOUS');
  });

  it('rejects missing input (neither artifact nor sessionToken)', async () => {
    const store = new InMemorySessionStore();
    const payload = await callFinalizeWithStore(store, { status: 'draft' });
    expect(payload.code).toBe('INPUT_MODE_MISSING');
  });

  it('returns SESSION_NOT_FOUND for an unknown token', async () => {
    const store = new InMemorySessionStore();
    const token = generateSessionToken();
    const payload = await callFinalizeWithStore(store, { sessionToken: token, status: 'draft' });
    expect(payload.code).toBe('SESSION_NOT_FOUND');
  });
});
