/**
 * @jest-environment node
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { InMemorySessionStore, SESSION_GENERATION_ABSENT } from '../lib/session-store';
import { buildServer } from '../server';
import { operationLabel } from '../tools/mutation-tools';
import { runCreate } from '../../commands/create';
import { computeArtifactEtag } from '../../utils/etag';
import { readPackage } from '../../utils/package-io';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

jest.mock('../../utils/step-index/cache', () => ({
  ...jest.requireActual('../../utils/step-index/cache'),
  getVerifiedSelectors: jest.fn(() => undefined),
}));

type Payload = Record<string, any>;

const TOKEN = 'aaaaaaaaaaaaaaaaaaaaaa';

describe('operationLabel', () => {
  const ops = (...verbs: string[]) => verbs.map((operation) => ({ operation, opts: {} })) as never;

  it('names up to three distinct verbs and marks more with +...', () => {
    expect(operationLabel(ops('add-block'))).toBe('add-block');
    expect(operationLabel(ops('add-block', 'add-block', 'add-step'))).toBe('add-block+add-step');
    expect(operationLabel(ops('add-block', 'edit-block', 'remove-block', 'add-step'))).toBe(
      'add-block+edit-block+remove-block+...'
    );
  });
});

describe('pathfinder_manage_block batch', () => {
  let client: Client;
  let server: ReturnType<typeof buildServer>;
  let store: InMemorySessionStore;

  const call = async (args: Record<string, unknown>): Promise<Payload> => {
    const result = await client.callTool({ name: 'pathfinder_manage_block', arguments: args });
    const text = (result.content as Array<{ type: string; text: string }>).find((b) => b.type === 'text')?.text;
    return JSON.parse(text ?? '{}') as Payload;
  };
  const batch = (operations: unknown[]) => call({ sessionToken: TOKEN, operations });
  const add = (opts: Record<string, unknown>) => ({ operation: 'add-block', opts });
  const blockCount = async () => (await store.load(TOKEN))!.artifact.content.blocks.length;

  beforeEach(async () => {
    store = new InMemorySessionStore();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-batch-'));
    try {
      await runCreate({ dir: path.join(dir, 'pkg'), id: 'fixture-pkg', title: 'Fixture', type: 'guide' });
      const state = readPackage(path.join(dir, 'pkg'));
      await store.save(TOKEN, { content: state.content, manifest: state.manifest }, SESSION_GENERATION_ABSENT);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    server = buildServer({ sessionStore: store });
    const [serverT, clientT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    client = new Client({ name: 'batch-test', version: '0' }, { capabilities: {} });
    await client.connect(clientT);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('applies operations in order in one write, addressing ids an earlier one created', async () => {
    const before = (await store.load(TOKEN))!.generation;
    const ack = await batch([
      add({ type: 'section', id: 'sec' }),
      add({ type: 'markdown', id: 'intro', content: 'Intro', parent: 'sec' }),
      add({ type: 'multistep', id: 'ms', content: 'Do it', parent: 'sec' }),
      { operation: 'add-step', opts: { parent: 'ms', action: 'highlight', reftarget: '[data-testid="x"]' } },
    ]);
    expect(ack.status).toBe('ok');
    expect(ack.data.results.map((r: Payload) => `${r.index} ${r.operation} ${r.id ?? r.parent}`)).toEqual([
      '0 add-block sec',
      '1 add-block intro',
      '2 add-block ms',
      '3 add-step ms',
    ]);
    expect(ack.generation).toBe(before + 1);
    const stored = (await store.load(TOKEN))!.artifact.content.blocks as Array<{ id: string; blocks?: unknown[] }>;
    expect(stored.map((b) => b.id)).toEqual(['sec']);
    expect(stored[0]!.blocks).toHaveLength(2);
  });

  it('writes nothing and names the failing operation when the third one fails', async () => {
    const before = (await store.load(TOKEN))!.generation;
    const ack = await batch([
      add({ type: 'markdown', id: 'a', content: 'A' }),
      add({ type: 'markdown', id: 'b', content: 'B' }),
      add({ type: 'markdown', id: 'a', content: 'duplicate' }),
    ]);
    expect(ack.status).toBe('error');
    expect(ack.code).toBe('DUPLICATE_ID');
    expect(ack.data).toEqual(expect.objectContaining({ index: 2, operation: 'add-block' }));
    expect((await store.load(TOKEN))!.generation).toBe(before);
    expect(await blockCount()).toBe(0);
  });

  it('rejects more than 20 operations', async () => {
    const result = await client.callTool({
      name: 'pathfinder_manage_block',
      arguments: {
        sessionToken: TOKEN,
        operations: Array.from({ length: 21 }, (_, i) => add({ type: 'markdown', id: `m${i}`, content: 'x' })),
      },
    });
    expect(result.isError).toBe(true);
    expect(await blockCount()).toBe(0);
  });

  it('rejects the old top-level operation and opts shape at the schema', async () => {
    const result = await client.callTool({
      name: 'pathfinder_manage_block',
      arguments: { sessionToken: TOKEN, operation: 'add-block', opts: { type: 'markdown', content: 'x' } },
    });
    expect(result.isError).toBe(true);
    expect(await blockCount()).toBe(0);
  });

  it('puts warnings and qualityHints right after status, once, with the tree summary last', async () => {
    const ack = await batch([
      add({ type: 'section', id: 'a' }),
      add({ type: 'section', id: 'b' }),
      add({ type: 'multistep', id: 'm2', content: 'Two', parent: 'b' }),
      add({ type: 'multistep', id: 'm1', content: 'One', parent: 'a' }),
    ]);
    expect(ack.status).toBe('ok');
    expect(Object.keys(ack).slice(0, 3)).toEqual(['status', 'warnings', 'qualityHints']);
    expect(Object.keys(ack).indexOf('data')).toBeGreaterThan(2);
    expect(Object.keys(ack).at(-1)).toBe('summary');
    expect(JSON.stringify(ack.data)).not.toContain('MULTISTEP_COMPOSITION_HINT');
    const composition = ack.warnings.filter((item: Payload) => item.code === 'MULTISTEP_COMPOSITION_HINT');
    expect(composition.map((item: Payload) => item.blockId).sort()).toEqual(['m1', 'm2']);
    expect(ack.qualityHints.guide).toEqual([]);
  });

  it('keeps each operation data so an ignored field shows up as missing from changed', async () => {
    const ack = await batch([
      add({ type: 'markdown', id: 'm1', content: 'a' }),
      {
        operation: 'edit-block',
        opts: { id: 'm1', content: 'b', reftarget: '[data-testid="x"]' },
      },
    ]);
    expect(ack.status).toBe('ok');
    expect(ack.data.results[1]).toEqual(expect.objectContaining({ index: 1, operation: 'edit-block', id: 'm1' }));
    expect(ack.data.results[1].changed).toContain('content');
    expect(ack.data.results[1].changed).not.toContain('reftarget');
  });

  describe('warnings and quality hints', () => {
    const multistep = (id: string, parent?: string) =>
      add({ type: 'multistep', id, content: 'Do it', ...(parent ? { parent } : {}) });
    const step = (parent: string, reftarget: string) => ({
      operation: 'add-step',
      opts: { parent, action: 'highlight', reftarget },
    });
    const flagged = (ack: Payload): Payload[] => [...(ack.warnings ?? []), ...(ack.qualityHints?.blocks ?? [])];
    const forBlock = (ack: Payload, blockId: string, code: string) =>
      flagged(ack).filter((item: Payload) => item.blockId === blockId && item.code === code);

    it('keeps two same-code items on one block when their paths differ', async () => {
      const ack = await batch([multistep('ms'), step('ms', '[data-testid="one"]'), step('ms', '[data-testid="two"]')]);
      const items = forBlock(ack, 'ms', 'UNVERIFIED_SELECTOR');
      expect(items.length).toBeGreaterThanOrEqual(2);
      const paths = items.map((item: Payload) => item.path);
      expect(paths.every(Boolean)).toBe(true);
      expect(new Set(paths).size).toBe(paths.length);
    });

    it('drops the warning of a block a later operation removed', async () => {
      const ack = await batch([multistep('gone'), { operation: 'remove-block', opts: { id: 'gone' } }]);
      expect(ack.status).toBe('ok');
      expect(flagged(ack)).toEqual([]);
    });

    it('drops the warnings of children of a removed section', async () => {
      const ack = await batch([
        add({ type: 'section', id: 'sec' }),
        multistep('child', 'sec'),
        { operation: 'remove-block', opts: { id: 'sec', cascade: true } },
      ]);
      expect(ack.status).toBe('ok');
      expect(flagged(ack).filter((item: Payload) => item.blockId === 'child')).toEqual([]);
    });

    it('keeps one warning when a block is removed and re-added under the same id', async () => {
      const ack = await batch([
        multistep('again'),
        { operation: 'remove-block', opts: { id: 'again' } },
        multistep('again'),
      ]);
      expect(forBlock(ack, 'again', 'MULTISTEP_COMPOSITION_HINT')).toHaveLength(1);
    });

    it('clears a warning that a later edit-block fixed', async () => {
      const ack = await batch([
        add({ type: 'section', id: 'sec' }),
        add({ type: 'markdown', id: 'md', content: '1. one\n2. two', parent: 'sec' }),
        { operation: 'edit-block', opts: { id: 'md', content: 'plain prose' } },
      ]);
      expect(ack.status).toBe('ok');
      expect(forBlock(ack, 'md', 'SECTION_STEP_LIST')).toEqual([]);
    });

    it('keeps a warning on another field when an edit-block sets a different one', async () => {
      const ack = await batch([
        multistep('ms'),
        step('ms', '[data-testid="one"]'),
        { operation: 'edit-block', opts: { id: 'ms', content: 'Changed' } },
      ]);
      const paths = (ack.warnings as Payload[]).filter((item) => item.blockId === 'ms' && item.path);
      expect(paths.some((item) => item.path.endsWith('/reftarget'))).toBe(true);
    });

    it('reports warning paths at their final-tree position after an earlier sibling is removed', async () => {
      const ack = await batch([
        add({ type: 'markdown', id: 'first', content: 'x' }),
        multistep('ms'),
        step('ms', '[data-testid="one"]'),
        { operation: 'remove-block', opts: { id: 'first' } },
      ]);
      const paths = (ack.warnings as Payload[]).filter((item) => item.blockId === 'ms' && item.path).map((i) => i.path);
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.every((p: string) => p.startsWith('blocks[0]'))).toBe(true);
    });

    it('renumbers warning paths in stateless mode when an earlier sibling is removed', async () => {
      const artifact = (await store.load(TOKEN))!.artifact;
      const ack = await call({
        artifact,
        operations: [
          add({ type: 'markdown', id: 'first', content: 'x' }),
          add({ type: 'interactive', action: 'highlight', reftarget: '[data-testid="one"]', content: 'Click' }),
          { operation: 'remove-block', opts: { id: 'first' } },
        ],
      });
      expect(ack.status).toBe('ok');
      const warned = (ack.warnings as Payload[]).filter((item) => item.code === 'UNVERIFIED_SELECTOR');
      expect(warned).toHaveLength(1);
      expect(warned[0]?.path).toMatch(/^blocks\[0\]/);
    });

    it('tracks an unwarned op after a warned one, and a one-entry failure carries index 0', async () => {
      const ack = await batch([
        add({ type: 'markdown', id: 'a', content: 'A' }),
        multistep('ms'),
        add({ type: 'markdown', id: 'b', content: 'B' }),
      ]);
      expect(forBlock(ack, 'ms', 'MULTISTEP_COMPOSITION_HINT')).toHaveLength(1);
      const failed = await batch([{ operation: 'remove-block', opts: { id: 'missing' } }]);
      expect(failed.status).toBe('error');
      expect(failed.data).toEqual({ index: 0, operation: 'remove-block' });
    });

    it('acks a one-entry batch with warnings first and the tree summary last', async () => {
      const ack = await batch([multistep('solo')]);
      expect(ack).toEqual(
        expect.objectContaining({
          status: 'ok',
          sessionToken: TOKEN,
          generation: expect.any(Number),
          summary: expect.any(Array),
        })
      );
      expect(ack.data.results).toEqual([expect.objectContaining({ index: 0, operation: 'add-block', id: 'solo' })]);
      expect(Object.keys(ack).slice(0, 2)).toEqual(['status', 'warnings']);
      expect(Object.keys(ack).at(-1)).toBe('summary');
      expect(forBlock(ack, 'solo', 'MULTISTEP_COMPOSITION_HINT')).toHaveLength(1);
    });

    it('runs a batch in stateless mode, echoing the artifact and leaving it unchanged on failure', async () => {
      const artifact = (await store.load(TOKEN))!.artifact;
      const ok = await call({ artifact, operations: [add({ type: 'markdown', id: 'a', content: 'A' })] });
      expect(ok.status).toBe('ok');
      expect(ok.artifact.content.blocks.map((b: Payload) => b.id)).toEqual(['a']);
      expect(ok.artifact.__etag).toBe(
        computeArtifactEtag({ content: ok.artifact.content, manifest: ok.artifact.manifest })
      );
      const failed = await call({
        artifact: ok.artifact,
        operations: [
          add({ type: 'markdown', id: 'b', content: 'B' }),
          add({ type: 'markdown', id: 'a', content: 'dup' }),
        ],
      });
      expect(failed.status).toBe('error');
      expect(failed.data).toEqual(expect.objectContaining({ index: 1 }));
      expect(failed.artifact.content).toEqual(ok.artifact.content);
      expect(failed.artifact.__etag).toBe(ok.artifact.__etag);
    });
  });
});
