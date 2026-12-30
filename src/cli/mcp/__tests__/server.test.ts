/**
 * Integration tests for the Pathfinder authoring MCP server.
 *
 * Drives the real server through `InMemoryTransport.createLinkedPair()` so
 * tests exercise the same registration + dispatch path that production
 * stdio/HTTP transports use, without spawning a subprocess.
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import {
  CURRENT_SCHEMA_VERSION,
  JsonCodeBlockBlockSchema,
  JsonConditionalBlockSchema,
  JsonInteractiveBlockSchema,
  JsonStepSchema,
} from '../../../types/json-guide.schema';
import { mockStepIndexFetch } from '../../../test-utils/step-index-fixtures';
import { useStepIndexFixture } from '../../../test-utils/mcp-step-index';
import { CONTAINER_BLOCK_TYPES } from '../../utils/block-registry';
import { __resetRepositoryClientForTests } from '../../utils/repository-client';
import { __resetStepIndexForTests } from '../../utils/step-index/cache';
import { SERVER_INSTRUCTIONS } from '../lib/server-instructions';
import { buildServer } from '../server';
import { KNOWN_TOOL_OPERATIONS } from '../transports/access-log';
import { ungroupFeedback } from '../../../test-utils/ungroup-feedback';

interface ToolPayload {
  status?: string;
  code?: string;
  message?: string;
  artifact?: { content: Record<string, unknown>; manifest?: Record<string, unknown> };
  [key: string]: unknown;
}

async function spinUp(): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = buildServer();
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({ name: 'mcp-test-client', version: '0' }, { capabilities: {} });
  await client.connect(clientTransport);

  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolPayload> {
  const result = await client.callTool({ name, arguments: args });
  const blocks = result.content as Array<{ type: string; text: string }>;
  const text = blocks.find((b) => b.type === 'text')?.text;
  if (!text) {
    throw new Error(`tool ${name} returned no text content`);
  }
  return ungroupFeedback(JSON.parse(text) as ToolPayload);
}

describe('MCP server', () => {
  useStepIndexFixture();
  it('surfaces non-empty server `instructions` on the initialize handshake (M1 layer 3)', async () => {
    const { client, close } = await spinUp();
    try {
      const instructions = client.getInstructions();
      expect(typeof instructions).toBe('string');
      expect(instructions!.length).toBeGreaterThan(0);
      // Routing vocabulary (#7) — at least one canonical trigger phrase must
      // make it through so MCP-aware clients have a concrete handle.
      expect(instructions).toMatch(/create a pathfinder/i);
      // Selector discipline (#3) — the layer-3 surface is the only hint that
      // reaches the model BEFORE tool selection, so the "never invent
      // selectors" rule has to land here, not just in field descriptions.
      expect(instructions).toMatch(/reftarget/i);
      expect(instructions).toMatch(/never invent/i);
      // Composition rule (#8) — same reasoning. The model must see "prefer
      // siblings over multistep, no noop filler" before it picks a tool.
      expect(instructions).toMatch(/multistep/i);
      expect(instructions).toMatch(/noop/i);
      // Workflow anchor — every flow starts with `pathfinder_authoring_start`,
      // so the instructions must point there explicitly.
      expect(instructions).toContain('pathfinder_authoring_start');
    } finally {
      await close();
    }
  });

  it('surfaces routing vocabulary in pathfinder_authoring_start (issue #7, layer 2)', async () => {
    const { client, close } = await spinUp();
    try {
      const ctx = await callTool(client, 'pathfinder_authoring_start');
      // `triggers`, `notFor`, and `domains` reaffirm routing for agents that
      // already reached the MCP, including clients that don't render the
      // layer-3 server `instructions`. All three come from
      // `lib/agent-routing.ts` — see the matching layer-3 assertions
      // earlier in this file.
      expect(Array.isArray(ctx.triggers)).toBe(true);
      expect((ctx.triggers as string[]).length).toBeGreaterThan(0);
      expect(ctx.triggers).toContain('create a pathfinder');
      // Slice 3 — verb × asset-noun expansion. The looser phrases must
      // land so any write/edit/create verb + content/guide/tutorial noun
      // routes here.
      expect(ctx.triggers).toContain('write content');
      expect(ctx.triggers).toContain('create a tutorial');
      expect(ctx.triggers).toContain('author a guide');
      expect(Array.isArray(ctx.notFor)).toBe(true);
      expect((ctx.notFor as string[]).length).toBeGreaterThan(0);
      // Slice 3 — domain vocabulary so an agent already in the MCP can
      // reaffirm routing when product-area followups come in.
      expect(Array.isArray(ctx.domains)).toBe(true);
      expect(ctx.domains).toContain('Prometheus');
      expect(ctx.domains).toContain('Loki');
    } finally {
      await close();
    }
  });

  it('sequences the procedure lookup as one search, then fetch by procedureId, then write', async () => {
    const { client, close } = await spinUp();
    try {
      const ctx = await callTool(client, 'pathfinder_authoring_start');
      const step3 = (ctx.workflow as string[]).find((step) => step.startsWith('3. '));
      expect(step3).toContain('send the independent sub-tasks in one call (up to 8 queries)');
      expect(step3).toContain('skip it for a `reference` guide');
      expect(step3).toContain('naming third-party products by the Grafana process');
      expect(step3).toContain('Gaps and weak matches: see `interactiveRules`.');
    } finally {
      await close();
    }
  });

  it('leads with version, product and a workflow that fits the client preview', async () => {
    const { client, close } = await spinUp();
    try {
      const result = await client.callTool({ name: 'pathfinder_authoring_start', arguments: {} });
      const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
      const ctx = JSON.parse(text) as Record<string, unknown>;
      expect(Object.keys(ctx)).toEqual([
        'version',
        'product',
        'workflow',
        'interactiveRules',
        'rules',
        'guideShape',
        'sessionMode',
        'statelessModeFallback',
        'interfaceContract',
        'discovery',
        'triggers',
        'notFor',
        'domains',
      ]);
      const { version, product, workflow } = ctx;
      expect(JSON.stringify({ version, product, workflow }).length).toBeLessThanOrEqual(2420);
    } finally {
      await close();
    }
  });

  it('surfaces distilled interactiveRules in pathfinder_authoring_start (issue #8, OQ7 inline variant)', async () => {
    const { client, close } = await spinUp();
    try {
      const ctx = await callTool(client, 'pathfinder_authoring_start');
      const rules = ctx.interactiveRules as string[];
      expect(Array.isArray(rules)).toBe(true);
      // Budget guard — distilled from grafana/interactive-tutorials, hard
      // ceiling per the slice plan is 25 rules. If a future edit pushes the
      // list past 20, that's the signal to consider shipping a separate
      // `pathfinder_authoring_best_practices` tool (OQ7) instead.
      expect(rules.length).toBeGreaterThanOrEqual(3);
      expect(rules.length).toBeLessThanOrEqual(20);
      const joined = rules.join('\n');
      // The three load-bearing anchors from the slice plan — must always
      // ship together (#3 selector hallucination, #8 multistep over-use,
      // #8 noop-as-defense).
      expect(joined).toMatch(/multistep/i);
      expect(joined).toMatch(/sibling/i);
      expect(joined).toMatch(/noop/i);
      expect(joined).toMatch(/reftarget/i);
      expect(joined).toMatch(/never invent|do not invent|do not guess/i);
    } finally {
      await close();
    }
  });

  it('surfaces guideShape with a top-level preamble and per-kind guidance in pathfinder_authoring_start', async () => {
    const { client, close } = await spinUp();
    try {
      const ctx = await callTool(client, 'pathfinder_authoring_start');
      const shape = ctx.guideShape as { skeleton: string[]; kinds: Record<string, string> };
      expect(shape.skeleton.join('\n')).toMatch(/preamble/i);
      expect(Object.keys(shape.kinds).sort()).toEqual(['reference', 'teach', 'walkthrough']);
      expect(shape.kinds.teach).toMatch(/quiz/);
      expect(shape.kinds.walkthrough).toMatch(/placeholder/i);
      const placeholder = '[data-testid="TODO-<target>"]';
      const rules = (ctx.interactiveRules as string[]).join('\n');
      expect(rules).toContain(placeholder);
      expect(rules).toContain('pathfinder_find_steps');
      expect(JsonStepSchema.shape.reftarget.description).toContain(placeholder);
      expect(JsonInteractiveBlockSchema.shape.reftarget.description).toContain(placeholder);
      expect(JsonCodeBlockBlockSchema.shape.reftarget.description).toContain('pathfinder_find_steps');
      expect(JsonConditionalBlockSchema.shape.reftarget.description).toContain('pathfinder_find_steps');
      expect(JsonStepSchema.shape.reftarget.description).toContain('pathfinder_find_steps');
      expect(JsonInteractiveBlockSchema.shape.reftarget.description).toContain('pathfinder_find_steps');
      expect(JsonStepSchema.shape.reftarget.description).toContain(
        "start the enclosing `multistep` or `guided` block's `content` with"
      );
      expect(rules).toContain("the enclosing block's `content`");
      expect(JsonInteractiveBlockSchema.shape.reftarget.description).toContain("start the block's `content` with");
      expect(JsonCodeBlockBlockSchema.shape.reftarget.description).toContain("start the block's `content` with");
      expect(JsonConditionalBlockSchema.shape.reftarget.description).toContain(
        'conditionals have no visible text to carry a lead'
      );
      expect(JsonConditionalBlockSchema.shape.reftarget.description).toContain(placeholder);
      expect(JsonConditionalBlockSchema.shape.reftarget.description).not.toContain('authorNote');
    } finally {
      await close();
    }
  });

  it('steers reftarget away from English UI text in the step schemas and the interactive rules', async () => {
    const { client, close } = await spinUp();
    try {
      const ctx = await callTool(client, 'pathfinder_authoring_start');
      const guidance = [
        (ctx.interactiveRules as string[]).join('\n'),
        JsonStepSchema.shape.reftarget.description,
        JsonInteractiveBlockSchema.shape.reftarget.description,
      ];
      for (const text of guidance) {
        expect(text).toContain('Prefer a `grafana:` selector path');
        expect(text).toContain('not allowed in a guide that ships a translation');
        expect(text).not.toMatch(/with the visible button text/i);
      }
    } finally {
      await close();
    }
  });

  it('describes every tool with a use-case-led opener so MCP clients can route on description-time hints (issue #7)', async () => {
    const { client, close } = await spinUp();
    try {
      const { tools } = await client.listTools();
      // The hardening slice (task 3) rewrites every registerTool description
      // to lead with "Use this tool when the user wants to ..." or, for
      // meta/introspection tools, "Use this when you need ...". This guard
      // catches a future edit that reverts to behavior-led prose.
      const offenders = tools
        .filter((t) => !/^Use this (tool )?(when|to)\b/i.test(t.description ?? ''))
        .map((t) => ({ name: t.name, description: t.description }));
      expect(offenders).toEqual([]);
      expect(tools.find((t) => t.name === 'pathfinder_find_steps')?.description).toMatch(
        /^Use this tool to find verified Grafana procedures \(ordered steps with the exact selector, action and value that passed live tests\) when authoring a guide\. /
      );
    } finally {
      await close();
    }
  });

  it('lists every authoring tool', async () => {
    const { client, close } = await spinUp();
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual(
        [
          'pathfinder_authoring_start',
          'pathfinder_create_package',
          'pathfinder_finalize_for_app_platform',
          'pathfinder_find_guides',
          'pathfinder_find_steps',
          'pathfinder_get_schema',
          'pathfinder_help',
          'pathfinder_inspect',
          'pathfinder_launch_package',
          'pathfinder_manage_block',
          'pathfinder_manage_guide',
          'pathfinder_read_session',
          'pathfinder_read_repository',
          'pathfinder_validate',
        ].sort()
      );
    } finally {
      await close();
    }
  });

  it('publishes resource-focused mutation schemas', async () => {
    const { client, close } = await spinUp();
    try {
      const { tools } = await client.listTools();
      const manage = tools.find((tool) => tool.name === 'pathfinder_manage_block');
      expect(manage).toBeDefined();
      const schema = manage!.inputSchema as {
        properties?: Record<string, { enum?: string[]; description?: string }>;
        required?: string[];
      };
      expect(schema.properties?.operation).toBeUndefined();
      expect(schema.properties?.opts).toBeUndefined();
      expect(schema.required).toContain('operations');
      expect(schema.properties?.resource).toBeUndefined();
      expect(schema.properties?.operations).toBeDefined();
      expect(manage!.description).toMatch(/pathfinder_help.*add-block/);
      expect(manage!.description).toMatch(/edit-block/);
      expect(manage!.description).toMatch(/remove-block/);
      expect(manage!.description).toMatch(/add-step/);
      expect(manage!.description).toMatch(/add-choice/);
      expect(manage!.description).toMatch(/add-hint/);
      for (const oldOpt of ['type', 'parentId', 'branch', 'id', 'cascade']) {
        expect(schema.properties?.[oldOpt]).toBeUndefined();
      }

      const guide = tools.find((tool) => tool.name === 'pathfinder_manage_guide');
      expect(guide).toBeDefined();
      const guideSchema = guide!.inputSchema as {
        properties?: Record<string, { enum?: string[]; description?: string }>;
        required?: string[];
      };
      expect(guideSchema.properties?.operation?.enum).toEqual(['set-manifest']);
      expect(guideSchema.required).toEqual(expect.arrayContaining(['operation', 'opts']));
      expect(guide!.description).toContain('set-manifest');
    } finally {
      await close();
    }
  });

  it('publishes help-derived opts bags for 1:1 CLI tools', async () => {
    const { client, close } = await spinUp();
    try {
      const { tools } = await client.listTools();
      for (const [toolName, legacyOpts, optsRequired] of [
        ['pathfinder_create_package', ['title', 'id', 'type', 'description'], true],
        ['pathfinder_inspect', ['blockId', 'at'], false],
        ['pathfinder_get_schema', ['name', 'mode', 'includeVersion'], true],
      ] as const) {
        const tool = tools.find((candidate) => candidate.name === toolName);
        const schema = tool!.inputSchema as {
          properties?: Record<string, unknown>;
          required?: string[];
        };
        if (optsRequired) {
          expect(schema.required).toContain('opts');
        } else {
          expect(schema.required ?? []).not.toContain('opts');
        }
        expect(schema.properties?.opts).toBeDefined();
        for (const legacy of legacyOpts) {
          expect(schema.properties?.[legacy]).toBeUndefined();
        }
      }

      const expectedByCommand = {
        create: ['title', 'id', 'type', 'description'],
        inspect: ['block', 'at'],
        schema: ['name', 'list', 'all', 'includeVersion'],
      };
      for (const [command, expected] of Object.entries(expectedByCommand)) {
        const help = await callTool(client, 'pathfinder_help', { command });
        const names = [
          ...(help.required as Array<{ name: string }>),
          ...(help.optional as Array<{ name: string }>),
          ...((help.addressing as Array<{ name: string }> | undefined) ?? []),
        ].map((field) => field.name);
        expect(names).toEqual(expect.arrayContaining(expected));
        expect(names).not.toContain('dir');
      }

      const schemaHelp = await callTool(client, 'pathfinder_help', { command: 'schema' });
      const schemaFlags = [
        ...(schemaHelp.required as Array<{ name: string; valueType: string }>),
        ...(schemaHelp.optional as Array<{ name: string; valueType: string }>),
      ];
      expect(schemaFlags.find((flag) => flag.name === 'list')).toMatchObject({ valueType: 'boolean' });
      expect(schemaFlags.find((flag) => flag.name === 'all')).toMatchObject({ valueType: 'boolean' });
      expect(schemaFlags.find((flag) => flag.name === 'includeVersion')).toMatchObject({ valueType: 'boolean' });

      const rejected = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'Nope', unsupported: true },
      });
      expect(rejected.code).toBe('UNSUPPORTED_PARAMETER');
    } finally {
      await close();
    }
  });

  // MCP reaches the runners without Commander's parser, so the adapter has to
  // replicate the checks the parser would have made before the runner ran.
  it('rejects a bag missing a Commander-mandatory option', async () => {
    const { client, close } = await spinUp();
    try {
      const missing = await callTool(client, 'pathfinder_create_package', { kind: 'reference', opts: {} });
      expect(missing.status).toBe('error');
      expect(missing.code).toBe('SCHEMA_VALIDATION');
      expect(missing.message).toMatch(/missing required parameter: title/);

      const badEnum = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'Guide', type: 'not-a-type' },
      });
      expect(badEnum.status).toBe('error');
      expect(badEnum.message).toMatch(/type expected guide\|path\|journey/);
    } finally {
      await close();
    }
  });

  it('publishes explicit top-level schemas for MCP-native read suites', async () => {
    const { client, close } = await spinUp();
    try {
      const { tools } = await client.listTools();
      for (const [toolName, nativeParameters] of [
        ['pathfinder_read_session', ['sessionToken', 'operation', 'blockId']],
        ['pathfinder_read_repository', ['operation', 'id', 'type', 'category', 'q']],
      ] as const) {
        const tool = tools.find((candidate) => candidate.name === toolName);
        const schema = tool!.inputSchema as {
          properties?: Record<string, unknown>;
        };
        expect(schema.properties?.opts).toBeUndefined();
        for (const parameter of nativeParameters) {
          expect(schema.properties?.[parameter]).toBeDefined();
        }
      }
    } finally {
      await close();
    }
  });

  it('runs two-mode validation for a dedicated child mutation tool', async () => {
    const { client, close } = await spinUp();
    try {
      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-step', opts: { parent: 'ms-1', action: 'noop', description: 'look' } }],
      });
      expect(result.status).toBe('error');
      expect(result.code).toBe('INPUT_MODE_MISSING');
    } finally {
      await close();
    }
  });

  it('drives a full authoring flow end-to-end', async () => {
    const { client, close } = await spinUp();
    try {
      // 1. authoring_start — context.
      const ctx = await callTool(client, 'pathfinder_authoring_start');
      expect(ctx.version).toBe(CURRENT_SCHEMA_VERSION);

      // 2. create_package — fresh artifact.
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'MCP Smoke Test', type: 'guide' },
      });
      expect(created.status).toBe('ok');
      expect(created.hints).toBeUndefined();
      expect(created.artifact?.content.id).toBeDefined();
      let artifact = created.artifact!;

      // 3. add_block — markdown leaf.
      const added = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'markdown', content: 'Hello from the MCP test.' } }],
        artifact,
      });
      expect(added.status).toBe('ok');
      expect(added.hints).toBeUndefined();
      artifact = added.artifact!;
      expect(Array.isArray(artifact.content.blocks) && (artifact.content.blocks as unknown[]).length).toBe(1);

      // 4. inspect — tree summary.
      const inspected = await callTool(client, 'pathfinder_inspect', { artifact });
      expect(inspected.status).toBe('ok');
      const blockId = (artifact.content.blocks as Array<{ id: string }>)[0]!.id;
      const inspectedBlock = await callTool(client, 'pathfinder_inspect', {
        artifact,
        opts: { block: blockId },
      });
      expect((inspectedBlock.data as { block?: { id?: string } })?.block?.id).toBe(blockId);

      // 5. validate — must pass.
      const validated = await callTool(client, 'pathfinder_validate', { artifact });
      expect(validated.status).toBe('ok');

      // 6. finalize — handoff payload.
      const finalized = await callTool(client, 'pathfinder_finalize_for_app_platform', {
        artifact,
        status: 'draft',
      });
      expect(finalized.status).toBe('ready');
      expect(finalized.id).toBe(artifact.content.id);
      expect((finalized.appPlatform as Record<string, unknown>).itemPathTemplate).toContain(
        String(artifact.content.id)
      );
      expect((finalized.viewer as Record<string, unknown>).floatingPath).toContain('panelMode=floating');
      expect(finalized.localExport).toBeDefined();
    } finally {
      await close();
    }
  });

  it('requires kind on pathfinder_create_package at the MCP schema boundary', async () => {
    const { client, close } = await spinUp();
    try {
      const missing = await client.callTool({
        name: 'pathfinder_create_package',
        arguments: { opts: { title: 'No kind' } },
      });
      expect(missing.isError).toBe(true);
      expect(JSON.stringify(missing.content)).toMatch(/kind/);

      const invalid = await client.callTool({
        name: 'pathfinder_create_package',
        arguments: { opts: { title: 'Bad kind' }, kind: 'tutorial' },
      });
      expect(invalid.isError).toBe(true);

      const tool = (await client.listTools()).tools.find((t) => t.name === 'pathfinder_create_package');
      expect((tool?.inputSchema as { required?: string[] }).required).toEqual(expect.arrayContaining(['opts', 'kind']));
    } finally {
      await close();
    }
  });

  it('rejects pathfinder_manage_block add-block without type at the MCP schema boundary', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'op check', type: 'guide' },
      });
      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { content: 'missing type' } }],
        artifact: created.artifact!,
      });
      expect(result.status).toBe('error');
      expect(result.code).toBe('SCHEMA_VALIDATION');
      expect((result.data as { missing?: string[] })?.missing).toEqual(['type']);
      expect(result.message).toContain('pathfinder_help');
    } finally {
      await close();
    }
  });

  // Table-driven over every container type so the MCP-visible behavior and
  // the CLI's isContainerBlockType predicate cannot drift apart silently.
  it.each([...CONTAINER_BLOCK_TYPES])(
    'surfaces the CLI CONTAINER_REQUIRES_ID error for a "%s" block added without id',
    async (type) => {
      const { client, close } = await spinUp();
      try {
        const created = await callTool(client, 'pathfinder_create_package', {
          kind: 'reference',
          opts: { title: 'container check', type: 'guide' },
        });
        // `conditional` gates on non-empty conditions before the id check.
        const extra = type === 'conditional' ? { conditions: ['has-datasource:prometheus'] } : {};
        const result = await callTool(client, 'pathfinder_manage_block', {
          operations: [{ operation: 'add-block', opts: { type, ...extra } }],
          artifact: created.artifact!,
        });
        expect(result.status).toBe('error');
        expect(result.code).toBe('CONTAINER_REQUIRES_ID');
      } finally {
        await close();
      }
    }
  );

  it('makes a retried add-block a no-op via ifAbsent instead of duplicating content', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'retry check', type: 'guide' },
      });
      const first = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'section', id: 'sec-1', title: 'Section', ifAbsent: true } },
        ],
        artifact: created.artifact!,
      });
      expect(first.status).toBe('ok');
      // Simulates a crashed-and-retried call: same opts against the updated
      // artifact must not mint a second block.
      const retry = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'section', id: 'sec-1', title: 'Section', ifAbsent: true } },
        ],
        artifact: first.artifact!,
      });
      expect(retry.status).toBe('ok');
      const blocks = retry.artifact?.content.blocks as Array<Record<string, unknown>>;
      expect(blocks.filter((block) => block.id === 'sec-1')).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it('re-words CONTAINER_HAS_CHILDREN in MCP terms instead of CLI-only flag advice', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'remove check', type: 'guide' },
      });
      const withSection = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'section', id: 'sec-1', title: 'Section' } }],
        artifact: created.artifact!,
      });
      const withChild = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'markdown', parent: 'sec-1', content: 'child' } }],
        artifact: withSection.artifact!,
      });
      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'remove-block', opts: { id: 'sec-1' } }],
        artifact: withChild.artifact!,
      });
      expect(result.status).toBe('error');
      expect(result.code).toBe('CONTAINER_HAS_CHILDREN');
      // The remedy must be phrased in MCP parameters — `--orphan-children`
      // is withheld from this surface and would be rejected on retry.
      expect(result.message).toContain('cascade: true');
      expect(result.message).not.toContain('--orphan-children');
      expect(result.message).not.toContain('--cascade');
    } finally {
      await close();
    }
  });

  it('accepts a leaf block added without id at the MCP schema boundary', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'leaf check', type: 'guide' },
      });
      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'markdown', content: 'auto-minted id' } }],
        artifact: created.artifact!,
      });
      expect(result.status).not.toBe('error');
    } finally {
      await close();
    }
  });

  it('exposes Commander camelCase names and filters unsupported add-block parameters from help', async () => {
    const { client, close } = await spinUp();
    try {
      const result = await callTool(client, 'pathfinder_help', {
        command: 'add-block',
        subcommand: 'section',
      });
      const parameters = [
        ...(result.required as Array<{ name: string }>),
        ...(result.optional as Array<{ name: string }>),
        ...((result.addressing as Array<{ name: string }> | undefined) ?? []),
      ].map((parameter) => parameter.name);
      expect(parameters).toContain('autoCollapse');
      expect(parameters).not.toContain('auto-collapse');
      // ifAbsent is deliberately published: it is the retry-idempotency
      // mechanism (a crashed-and-retried add duplicates content without it).
      expect(parameters).toEqual(expect.arrayContaining(['type', 'parent', 'branch', 'id', 'ifAbsent']));
      // Placement stays a CLI power tool; the MCP procedure is append-only.
      // Per-key: a negated `arrayContaining` passes when any single member is
      // absent, so it would not catch one placement flag leaking on its own.
      for (const withheld of ['dir', 'before', 'after', 'position']) {
        expect(parameters).not.toContain(withheld);
      }
      const parent = [
        ...(result.required as Array<{ name: string; description: string }>),
        ...(result.optional as Array<{ name: string; description: string }>),
        ...((result.addressing as Array<{ name: string; description: string }> | undefined) ?? []),
      ].find((parameter) => parameter.name === 'parent');
      expect(parent?.description).toMatch(/container/i);

      const rootHelp = await callTool(client, 'pathfinder_help', { command: 'add-block' });
      const requiredByType = rootHelp.requiredByType as Record<string, string[]> | undefined;
      expect(requiredByType?.input).toEqual(expect.arrayContaining(['prompt', 'inputType', 'variableName']));
      expect(requiredByType?.input).not.toContain('input-type');
      expect(requiredByType?.input).not.toContain('variable-name');

      // Buckets follow declared roles: `id` is the address, requiredness rides on the
      // parameter rather than the bucket, and `orphanChildren` and `pruneTranslations` are withheld.
      const remove = await callTool(client, 'pathfinder_help', { command: 'remove-block' });
      expect(remove.addressing).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'id', required: true })])
      );
      expect(remove.optional).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'cascade', required: false })])
      );
      const removeParameters = [
        ...(remove.required as Array<{ name: string }>),
        ...(remove.optional as Array<{ name: string }>),
        ...((remove.addressing as Array<{ name: string }> | undefined) ?? []),
      ].map((parameter) => parameter.name);
      for (const withheld of ['dir', 'orphanChildren', 'pruneTranslations']) {
        expect(removeParameters).not.toContain(withheld);
      }

      // Why `required` is stated per parameter: bucket membership cannot distinguish
      // `add-step`'s mandatory parent from `add-block`'s optional one.
      const addStep = await callTool(client, 'pathfinder_help', { command: 'add-step' });
      expect(addStep.addressing).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'parent', required: true })])
      );
    } finally {
      await close();
    }
  });

  it('rejects a parameter filtered from the MCP command interface', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'filtered parameter', type: 'guide' },
      });
      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-block',
            opts: { type: 'section', id: 'section-1', title: 'Section', 'auto-collapse': true },
          },
        ],
        artifact: created.artifact!,
      });

      expect(result.status).toBe('error');
      expect(result.code).toBe('UNSUPPORTED_PARAMETER');
      expect((result.data as { unsupported?: string[] })?.unsupported).toEqual(['auto-collapse']);

      const accepted = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'section', id: 'section-1', title: 'Section', autoCollapse: true } },
        ],
        artifact: created.artifact!,
      });
      expect(accepted.status).toBe('ok');
      const blocks = accepted.artifact?.content.blocks as Array<Record<string, unknown>>;
      expect(blocks[0]?.autoCollapse).toBe(true);
    } finally {
      await close();
    }
  });

  it('resolves the add-block subcommand from the type field', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'subcommand selector', type: 'guide' },
      });

      const unknownType = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'not-a-block-type', content: 'hi' } }],
        artifact: created.artifact!,
      });
      expect(unknownType.status).toBe('error');
      expect(unknownType.code).toBe('UNKNOWN_SUBCOMMAND');

      const missingType = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { content: 'hi' } }],
        artifact: created.artifact!,
      });
      expect(missingType.status).toBe('error');
      expect((missingType.data as { missing?: string[] })?.missing).toEqual(['type']);
    } finally {
      await close();
    }
  });

  // The regexes below pin the hand-written superRefine messages, not the
  // SDK's generic "invalid arguments" prefix — they must fail if the custom
  // message disappears.
  it.each(['get-package', 'get-manifest'] as const)(
    'rejects pathfinder_read_repository %s without id at the MCP schema boundary',
    async (operation) => {
      const { client, close } = await spinUp();
      try {
        const result = await client.callTool({
          name: 'pathfinder_read_repository',
          arguments: { operation },
        });
        expect(result.isError).toBe(true);
        const content = result.content as Array<{ type: string; text?: string }>;
        const text = content.find((part) => part.type === 'text');
        expect(text?.text ?? '').toMatch(new RegExp(`operation "${operation}" requires \`id\``));
        expect(text?.text ?? '').not.toMatch(/--id/);
      } finally {
        await close();
      }
    }
  );

  it('rejects pathfinder_read_session get-block without blockId at the MCP schema boundary', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'read check', type: 'guide' },
      });
      expect(created.sessionToken).toBeDefined();
      const result = await client.callTool({
        name: 'pathfinder_read_session',
        arguments: {
          operation: 'get-block',
          sessionToken: created.sessionToken,
        },
      });
      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text?: string }>;
      const text = content.find((part) => part.type === 'text');
      expect(text?.text ?? '').toMatch(/operation "get-block" requires `blockId`/);
    } finally {
      await close();
    }
  });

  it('every pathfinder_* name referenced by an agent-facing surface resolves in tools/list', async () => {
    const { client, close } = await spinUp();
    try {
      const tools = await client.listTools();
      const registered = new Set(tools.tools.map((tool) => tool.name));
      // The three surfaces agents actually read: the authoring index, the
      // initialize-handshake instructions, and every tool description. A
      // rename that updates the registry but not these would strand agents
      // on a dead index with all other tests green.
      const surfaces = [
        JSON.stringify(await callTool(client, 'pathfinder_authoring_start')),
        SERVER_INSTRUCTIONS,
        ...tools.tools.map((tool) => tool.description ?? ''),
      ].join('\n');
      const mentioned = [...new Set(surfaces.match(/pathfinder_[a-z_]+/g) ?? [])];
      // Sanity floor: guards against the regex or the index going empty.
      expect(mentioned.length).toBeGreaterThanOrEqual(5);
      expect(mentioned.filter((name) => !registered.has(name))).toEqual([]);
    } finally {
      await close();
    }
  });

  it('KNOWN_TOOL_OPERATIONS stays in sync with the operation enums the tools publish', async () => {
    const { client, close } = await spinUp();
    try {
      const tools = await client.listTools();
      const published = new Set<string>();
      for (const tool of tools.tools) {
        const properties = (
          tool.inputSchema as {
            properties?: Record<
              string,
              { enum?: string[]; items?: { properties?: Record<string, { enum?: string[] }> } }
            >;
          }
        ).properties;
        const enums = [properties?.operation?.enum, properties?.operations?.items?.properties?.operation?.enum];
        for (const value of enums.flat()) {
          if (value) {
            published.add(value);
          }
        }
      }
      // The access log extracts `operation` (or each `operations` entry's) from the raw body before Zod
      // runs, so its allowlist must mirror exactly what the tools publish.
      expect([...published].sort()).toEqual([...KNOWN_TOOL_OPERATIONS].sort());
    } finally {
      await close();
    }
  });

  it('surfaces CLI-detected schema violations verbatim through pathfinder_manage_block', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'bad', type: 'guide' },
      });
      const artifact = created.artifact!;

      // Conditional blocks require at least one --conditions value (CLI-strict
      // guard in runAddBlock). The MCP must surface the CLI's structured
      // error verbatim instead of accepting the call.
      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'conditional', id: 'cond-1' } }],
        artifact,
      });
      expect(result.status).toBe('error');
      expect(result.code).toBe('SCHEMA_VALIDATION');
    } finally {
      await close();
    }
  });

  it('normalizes a YouTube watch URL through pathfinder_manage_block and surfaces INPUT_NORMALIZED (issue #2)', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'video test', type: 'guide' },
      });
      const artifact = created.artifact!;

      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'video', src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } },
        ],
        artifact,
      });
      // M3 — the CLI rewrites the non-canonical form before validation, so
      // the call succeeds in one round-trip and the agent gets a warning
      // naming the rewrite. The persisted artifact carries the embed form.
      expect(result.status).toBe('ok');
      const warnings = result.warnings as Array<{ code: string; to?: string }> | undefined;
      const normalized = warnings?.find((w) => w.code === 'INPUT_NORMALIZED');
      expect(normalized).toBeDefined();
      expect(normalized?.to).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ');
      const blocks = result.artifact?.content.blocks as Array<{ src?: string }>;
      expect(blocks?.[0]?.src).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ');
    } finally {
      await close();
    }
  });

  it('publishes video start as a number and rejects a string', async () => {
    const { client, close } = await spinUp();
    try {
      const help = await callTool(client, 'pathfinder_help', { command: 'add-block', subcommand: 'video' });
      const flags = [
        ...(help.required as Array<{ name: string; valueType: string }>),
        ...(help.optional as Array<{ name: string; valueType: string }>),
      ];
      expect(flags.find((flag) => flag.name === 'start')).toMatchObject({ valueType: 'number' });

      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'video start type', type: 'guide' },
      });
      const asString = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-block',
            opts: { type: 'video', src: 'https://www.youtube.com/embed/dQw4w9WgXcQ', start: '10' },
          },
        ],
        artifact: created.artifact!,
      });
      expect(asString).toMatchObject({ status: 'error', code: 'SCHEMA_VALIDATION' });

      const applied = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-block',
            opts: { type: 'video', src: 'https://www.youtube.com/embed/dQw4w9WgXcQ', start: 10 },
          },
        ],
        artifact: created.artifact!,
      });
      expect(applied.status).toBe('ok');
      const blocks = applied.artifact?.content.blocks as Array<{ start?: number }> | undefined;
      expect(blocks?.[0]?.start).toBe(10);
    } finally {
      await close();
    }
  });

  it('returns the CLI command list from pathfinder_help when called with no command', async () => {
    const { client, close } = await spinUp();
    try {
      const result = await callTool(client, 'pathfinder_help');
      expect(Array.isArray(result.commands)).toBe(true);
      const names = (result.commands as Array<{ name: string }>).map((c) => c.name);
      expect(names).toEqual([
        'create',
        'add-block',
        'add-step',
        'add-choice',
        'add-hint',
        'set-manifest',
        'inspect',
        'edit-block',
        'remove-block',
        'schema',
        'find-guides',
        'find-steps',
      ]);

      const { tools } = await client.listTools();
      const helpTool = tools.find((tool) => tool.name === 'pathfinder_help');
      expect(helpTool?.description).toMatch(/camelCase name/);
      expect(helpTool?.description).toMatch(/JSON value types/);
      expect(helpTool?.description).toMatch(/booleans are `true`\/`false`/);
    } finally {
      await close();
    }
  });

  it('returns per-command help shape from pathfinder_help when given a command', async () => {
    const { client, close } = await spinUp();
    try {
      const result = await callTool(client, 'pathfinder_help', { command: 'add-block' });
      // `command` and `summary` are the minimum; the full per-command shape is
      // pinned by `command-interface.test.ts` and the CLI-side wrapper by
      // `help-json.test.ts`, not here.
      expect(result.command).toBe('add-block');
      expect(typeof result.summary).toBe('string');
    } finally {
      await close();
    }
  });

  it('publishes only CLI commands an MCP tool has bound', async () => {
    const { client, close } = await spinUp();
    try {
      // `validate` exists on the CLI, but MCP exposes an artifact-native
      // validation tool instead of dispatching that disk-oriented command.
      const validate = await callTool(client, 'pathfinder_help', { command: 'validate' });
      expect(validate.status).toBe('error');
      expect(validate.code).toBe('UNKNOWN_COMMAND');

      const unknown = await callTool(client, 'pathfinder_help', { command: 'not-a-command' });
      expect(unknown.status).toBe('error');
      expect(unknown.code).toBe('UNKNOWN_COMMAND');

      const unknownSub = await callTool(client, 'pathfinder_help', {
        command: 'add-block',
        subcommand: 'not-a-type',
      });
      expect(unknownSub.status).toBe('error');
      expect(unknownSub.code).toBe('UNKNOWN_SUBCOMMAND');
    } finally {
      await close();
    }
  });

  it('surfaces UNVERIFIED_SELECTOR through pathfinder_manage_block add-step (issue #3, M2 outcome-time)', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'selector test', type: 'guide' },
      });
      let artifact = created.artifact!;
      const withMs = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'multistep', id: 'ms-1', content: 'walk' } }],
        artifact,
      });
      artifact = withMs.artifact!;
      const stepped = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-step',
            opts: { parent: 'ms-1', action: 'button', reftarget: '[data-testid="save"]', description: 'Click Save' },
          },
        ],
        artifact,
      });
      expect(stepped.status).toBe('ok');
      // End-to-end: warning is emitted by `runAddStep`, rides on the CLI's
      // `CommandOutcome`, and the MCP forwards it via `outcomeResult` so a
      // connected client sees it in the tool response.
      const warnings = stepped.warnings as Array<{ code: string; blockId?: string }> | undefined;
      const unverified = warnings?.find((w) => w.code === 'UNVERIFIED_SELECTOR');
      expect(unverified).toBeUndefined();
      const hints = stepped.qualityHints as { blocks: Array<{ code: string; blockId?: string }> } | undefined;
      expect(hints?.blocks.find((h) => h.code === 'UNVERIFIED_SELECTOR')?.blockId).toBe('ms-1');
    } finally {
      await close();
    }
  });

  it('surfaces MULTISTEP_COMPOSITION_HINT through pathfinder_manage_block (issue #8, M2 outcome-time)', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'hint test', type: 'guide' },
      });
      const artifact = created.artifact!;
      const result = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'multistep', id: 'ms-1', content: 'walkthrough heading' } },
        ],
        artifact,
      });
      expect(result.status).toBe('ok');
      // The CLI's `warnings[]` field rides on `CommandOutcome` and the MCP
      // forwards it verbatim via `outcomeResult` — no transformation. This
      // assertion closes the loop end-to-end: warning emitted by the runner,
      // serialized by the renderer, surfaced through the wire.
      const warnings = result.warnings as Array<{ code: string }> | undefined;
      expect(warnings?.[0]?.code).toBe('MULTISTEP_COMPOSITION_HINT');
    } finally {
      await close();
    }
  });

  it('appends a step to a multistep block via pathfinder_manage_block add-step', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'step test', type: 'guide' },
      });
      let artifact = created.artifact!;

      // Need a multistep container before add-step has somewhere to land.
      const withMs = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'multistep', id: 'ms-1', content: 'walkthrough heading' } },
        ],
        artifact,
      });
      expect(withMs.status).toBe('ok');
      artifact = withMs.artifact!;

      const stepped = await callTool(client, 'pathfinder_manage_block', {
        artifact,
        operations: [{ operation: 'add-step', opts: { parent: 'ms-1', action: 'noop', description: 'just look' } }],
      });
      expect(stepped.status).toBe('ok');
      const ms = (stepped.artifact!.content.blocks as Array<{ id: string; steps?: unknown[] }>).find(
        (b) => b.id === 'ms-1'
      );
      expect(ms?.steps?.length).toBe(1);
    } finally {
      await close();
    }
  });

  it('appends a choice to a quiz block via pathfinder_manage_block add-choice', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'quiz test', type: 'guide' },
      });
      let artifact = created.artifact!;

      const withQuiz = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-block',
            opts: {
              type: 'quiz',
              id: 'q-1',
              question: 'Is this a test?',
              completionMode: 'correct-only',
            },
          },
        ],
        artifact,
      });
      expect(withQuiz.status).toBe('ok');
      artifact = withQuiz.artifact!;

      const choiced = await callTool(client, 'pathfinder_manage_block', {
        artifact,
        operations: [{ operation: 'add-choice', opts: { parent: 'q-1', id: 'a', text: 'Yes', correct: true } }],
      });
      expect(choiced.status).toBe('ok');
      const quiz = (choiced.artifact!.content.blocks as Array<{ id: string; choices?: unknown[] }>).find(
        (b) => b.id === 'q-1'
      );
      expect(quiz?.choices?.length).toBe(1);
    } finally {
      await close();
    }
  });

  it('appends a progressive hint to a challenge via pathfinder_manage_block add-hint', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'challenge test', type: 'guide' },
      });
      const withChallenge = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-block',
            opts: {
              type: 'challenge',
              id: 'repair-dashboard',
              mode: 'standard',
              title: 'Repair the dashboard',
              brief: 'Find and fix the broken dashboard.',
              successCriteria: 'is-admin',
            },
          },
        ],
        artifact: created.artifact!,
      });
      expect(withChallenge.status).toBe('ok');

      const hinted = await callTool(client, 'pathfinder_manage_block', {
        operations: [
          { operation: 'add-hint', opts: { parent: 'repair-dashboard', text: 'Check the dashboard variables.' } },
        ],
        artifact: withChallenge.artifact!,
      });
      expect(hinted.status).toBe('ok');
      const challenge = (
        hinted.artifact!.content.blocks as Array<{ id: string; hintLevels?: Array<{ text: string }> }>
      ).find((block) => block.id === 'repair-dashboard');
      expect(challenge?.hintLevels).toEqual([{ text: 'Check the dashboard variables.' }]);
    } finally {
      await close();
    }
  });

  it('updates an existing block in place via pathfinder_manage_block edit-block', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'edit test', type: 'guide' },
      });
      let artifact = created.artifact!;

      const added = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'markdown', id: 'md-1', content: 'before' } }],
        artifact,
      });
      expect(added.status).toBe('ok');
      artifact = added.artifact!;

      const edited = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'edit-block', opts: { id: 'md-1', content: 'after' } }],
        artifact,
      });
      expect(edited.status).toBe('ok');
      const block = (edited.artifact!.content.blocks as Array<{ id: string; content?: string }>).find(
        (b) => b.id === 'md-1'
      );
      expect(block?.content).toBe('after');
    } finally {
      await close();
    }
  });

  it('publishes, adds, and replaces carousel items as a native array through MCP', async () => {
    const { client, close } = await spinUp();
    try {
      const addHelp = await callTool(client, 'pathfinder_help', { command: 'add-block', subcommand: 'carousel' });
      expect(addHelp.requiredParams).toEqual(['type', 'items']);
      expect(addHelp.required).toContainEqual(
        expect.objectContaining({ name: 'items', valueType: 'array', itemType: 'object', required: true })
      );
      const editHelp = await callTool(client, 'pathfinder_help', { command: 'edit-block' });
      expect(editHelp.optional).toContainEqual(
        expect.objectContaining({ name: 'items', valueType: 'array', itemType: 'object', required: false })
      );

      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'Carousel fixture', type: 'guide' },
      });
      const type = 'carousel';
      const id = 'screenshots';
      const overview = { src: 'https://example.com/overview.png', alt: 'Alert list', caption: 'Overview' };
      const detail = { src: 'https://example.com/detail.png', alt: 'A fixed threshold rule' };
      const items = [overview, detail];
      const added = await callTool(client, 'pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type, id, items } }],
        artifact: created.artifact!,
      });
      expect(added.status).toBe('ok');
      expect(added.artifact?.content.blocks).toEqual([{ type, id, items }]);

      const editItems = (value: unknown) =>
        callTool(client, 'pathfinder_manage_block', {
          operations: [{ operation: 'edit-block', opts: { id, items: value } }],
          artifact: added.artifact!,
        });
      const wrongType = await editItems(JSON.stringify(items));
      expect(wrongType).toMatchObject({ status: 'error', code: 'SCHEMA_VALIDATION' });
      expect(wrongType.message).toContain('items expected object[]');
      const missingAlt = await editItems([{ src: overview.src }]);
      expect(missingAlt).toMatchObject({ status: 'error', code: 'SCHEMA_VALIDATION' });
      expect(missingAlt.message).toContain('items.0.alt');

      const replacement = [detail];
      const edited = await editItems(replacement);
      expect(edited.status).toBe('ok');
      expect(edited.artifact?.content.blocks).toEqual([{ type, id, items: replacement }]);
    } finally {
      await close();
    }
  });

  it('updates manifest fields via pathfinder_manage_guide set-manifest', async () => {
    const { client, close } = await spinUp();
    try {
      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'manifest test', type: 'guide' },
      });
      const artifact = created.artifact!;

      const updated = await callTool(client, 'pathfinder_manage_guide', {
        artifact,
        operation: 'set-manifest',
        opts: { description: 'a brand-new description' },
      });
      expect(updated.status).toBe('ok');
      expect(updated.artifact?.manifest?.description).toBe('a brand-new description');
    } finally {
      await close();
    }
  });

  it('publishes, validates, and applies set-manifest targeting arrays', async () => {
    const { client, close } = await spinUp();
    try {
      const help = await callTool(client, 'pathfinder_help', { command: 'set-manifest' });
      const flags = [
        ...(help.required as Array<{ name: string; valueType: string; enum?: string[] }>),
        ...(help.optional as Array<{ name: string; valueType: string; enum?: string[] }>),
      ];
      expect(flags.find((flag) => flag.name === 'targetUrlPrefix')).toMatchObject({ valueType: 'array' });
      expect(flags.find((flag) => flag.name === 'targetPlatform')).toMatchObject({
        valueType: 'array',
        enum: ['oss', 'cloud', 'enterprise'],
      });

      const created = await callTool(client, 'pathfinder_create_package', {
        kind: 'reference',
        opts: { title: 'targeting test', type: 'guide' },
      });

      const scalar = await callTool(client, 'pathfinder_manage_guide', {
        artifact: created.artifact!,
        operation: 'set-manifest',
        opts: { targetUrlPrefix: '/dashboards' },
      });
      expect(scalar).toMatchObject({ status: 'error', code: 'SCHEMA_VALIDATION' });

      const invalidPlatform = await callTool(client, 'pathfinder_manage_guide', {
        artifact: created.artifact!,
        operation: 'set-manifest',
        opts: { targetPlatform: ['invalid'] },
      });
      expect(invalidPlatform).toMatchObject({ status: 'error', code: 'SCHEMA_VALIDATION' });

      const applied = await callTool(client, 'pathfinder_manage_guide', {
        artifact: created.artifact!,
        operation: 'set-manifest',
        opts: { targetUrlPrefix: ['/dashboards'], targetPlatform: ['cloud'] },
      });
      expect(applied.status).toBe('ok');
      const targeting = applied.artifact?.manifest?.targeting as
        { match?: { and?: Array<Record<string, unknown>> } } | undefined;
      expect(targeting?.match?.and).toEqual([{ urlPrefix: '/dashboards' }, { targetPlatform: 'cloud' }]);
    } finally {
      await close();
    }
  });

  it('refuses finalize with status invalid when validation fails', async () => {
    const { client, close } = await spinUp();
    try {
      // Fabricate an artifact with a content/manifest id mismatch — fails the
      // cross-file check the CLI runs.
      const result = await callTool(client, 'pathfinder_finalize_for_app_platform', {
        artifact: {
          content: { id: 'one', schemaVersion: '1.1.0', title: 'X', type: 'guide', blocks: [] },
          manifest: { id: 'two', schemaVersion: '1.1.0', repository: 'interactive-tutorials' },
        },
      });
      expect(result.status).toBe('invalid');
      expect((result.validation as Record<string, unknown>).isValid).toBe(false);
      expect(result.appPlatform).toBeUndefined();
    } finally {
      await close();
    }
  });
});

describe('pathfinder_find_steps through the server', () => {
  let cacheRoot: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    cacheRoot = mkdtempSync(join(tmpdir(), 'find-steps-mcp-'));
    process.env.XDG_CACHE_HOME = cacheRoot;
    __resetRepositoryClientForTests();
    __resetStepIndexForTests();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.XDG_CACHE_HOME;
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  async function findSteps(opts: Record<string, unknown>) {
    const { client, close } = await spinUp();
    try {
      const result = await client.callTool({ name: 'pathfinder_find_steps', arguments: { opts } });
      const text = (result.content as Array<{ type: string; text: string }>).find((b) => b.type === 'text')!.text;
      return { isError: result.isError === true, payload: ungroupFeedback(JSON.parse(text) as ToolPayload) };
    } finally {
      await close();
    }
  }

  it('searches by queries', async () => {
    global.fetch = mockStepIndexFetch() as unknown as typeof fetch;
    const { isError, payload } = await findSteps({ queries: ['dependent service filter'], limit: 1 });
    expect(isError).toBe(false);
    expect((payload.groups as Array<{ results: Array<{ procedureId: string }> }>)[0]!.results[0]!.procedureId).toBe(
      'grafana-quickpizza-working-filters#2'
    );
  });

  it('fetches by procedureId', async () => {
    global.fetch = mockStepIndexFetch() as unknown as typeof fetch;
    const { isError, payload } = await findSteps({ procedureId: 'grafana-quickpizza-working-filters#2' });
    expect(isError).toBe(false);
    expect((payload.results as Array<{ procedureId: string }>)[0]!.procedureId).toBe(
      'grafana-quickpizza-working-filters#2'
    );
  });

  it('rejects the removed expand key as an unsupported parameter', async () => {
    global.fetch = mockStepIndexFetch() as unknown as typeof fetch;
    const { isError, payload } = await findSteps({ expand: { procedureId: 'grafana-quickpizza-working-filters#2' } });
    expect(isError).toBe(true);
    expect(payload.code).toBe('UNSUPPORTED_PARAMETER');
  });

  it('reports an unreadable health report as an error', async () => {
    global.fetch = mockStepIndexFetch({ healthStatus: 404 }) as unknown as typeof fetch;
    const { isError, payload } = await findSteps({ queries: ['dependent service filter'] });
    expect(isError).toBe(true);
    expect(payload.status).toBe('error');
    expect(payload.code).toBe('HTTP_ERROR');
  });
});
