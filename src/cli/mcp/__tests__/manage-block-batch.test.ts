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
import { ungroupFeedback } from '../../../test-utils/ungroup-feedback';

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

  const callRaw = async (args: Record<string, unknown>): Promise<Payload> => {
    const result = await client.callTool({ name: 'pathfinder_manage_block', arguments: args });
    const text = (result.content as Array<{ type: string; text: string }>).find((b) => b.type === 'text')?.text;
    return JSON.parse(text ?? '{}') as Payload;
  };
  const call = async (args: Record<string, unknown>): Promise<Payload> => ungroupFeedback(await callRaw(args));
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

  describe('reporting every failing operation', () => {
    const md = (id: string, extra: Record<string, unknown> = {}) =>
      add({ type: 'markdown', id, content: id, ...extra });

    it('reports every operation with a bad argument before applying anything', async () => {
      const before = (await store.load(TOKEN))!.generation;
      const result = await batch([
        md('a'),
        add({ type: 'markdown', id: 'b', content: 'b', bogus: 1 }),
        md('c'),
        add({ type: 'markdown', id: 'd', content: 'd', alsoBogus: 1 }),
      ]);
      expect(result.status).toBe('error');
      expect(result.data.errors.map((e: Payload) => e.index)).toEqual([1, 3]);
      expect(result.data).toEqual(expect.objectContaining({ index: 1, operation: 'add-block' }));
      expect(result.code).toBe(result.data.errors[0].code);
      expect(result.message).toBe(result.data.errors[0].message);
      expect((await store.load(TOKEN))!.generation).toBe(before);
      expect(await blockCount()).toBe(0);
    });

    it('keeps applying after a failure and reports each failing operation, writing nothing', async () => {
      const before = (await store.load(TOKEN))!.generation;
      const result = await batch([
        md('orphan', { parent: 'ghost' }),
        md('child', { parent: 'orphan' }),
        md('ok'),
        md('ok'),
        { operation: 'edit-block', opts: { id: 'missing', content: 'x' } },
      ]);
      expect(result.status).toBe('error');
      expect(result.data.errors.map((e: Payload) => [e.index, e.operation, e.code, e.dependsOn])).toEqual([
        [0, 'add-block', 'CONTAINER_NOT_FOUND', undefined],
        [1, 'add-block', 'CONTAINER_NOT_FOUND', 0],
        [3, 'add-block', 'DUPLICATE_ID', undefined],
        [4, 'edit-block', 'BLOCK_NOT_FOUND', undefined],
      ]);
      expect(result.code).toBe('CONTAINER_NOT_FOUND');
      expect(result.data).toEqual(expect.objectContaining({ index: 0, operation: 'add-block' }));
      expect(result.warnings).toBeUndefined();
      expect(result.qualityHints).toBeUndefined();
      expect((await store.load(TOKEN))!.generation).toBe(before);
      expect(await blockCount()).toBe(0);
    });

    it('reports an apply-time schema failure as SCHEMA_VALIDATION alone and inside a batch', async () => {
      const alone = await batch([md('m', { content: '' })]);
      expect(alone.status).toBe('error');
      expect(alone.code).toBe('SCHEMA_VALIDATION');
      expect(alone.data.issues[0].locations[0].path).toBe('content');
      const mixed = await batch([md('m', { content: '' }), md('ok'), add({ type: 'quiz', id: 'q', question: '' })]);
      expect(mixed.code).toBe('SCHEMA_VALIDATION');
      expect(mixed.data.errors.map((e: Payload) => [e.index, e.code])).toEqual([
        [0, 'SCHEMA_VALIDATION'],
        [2, 'SCHEMA_VALIDATION'],
      ]);
      expect(await blockCount()).toBe(0);
    });

    it('reports argument problems and apply failures together in index order', async () => {
      const result = await batch([
        md('a', { parent: 'ghost' }),
        add({ type: 'markdown', id: 'b', content: 'b', bogus: 1 }),
        md('c'),
      ]);
      expect(result.data.errors.map((e: Payload) => [e.index, e.code])).toEqual([
        [0, 'CONTAINER_NOT_FOUND'],
        [1, 'UNSUPPORTED_PARAMETER'],
      ]);
      expect(result.code).toBe('CONTAINER_NOT_FOUND');
      expect(result.data).toEqual(expect.objectContaining({ index: 0, operation: 'add-block' }));
      expect(await blockCount()).toBe(0);
    });

    it('does not mark two failures on the same missing parent as dependent', async () => {
      const result = await batch([md('a', { parent: 'ghost' }), md('b', { parent: 'ghost' })]);
      expect(result.data.errors.map((e: Payload) => e.dependsOn)).toEqual([undefined, undefined]);
    });

    it('marks an edit of an id a failed add would have created as dependent', async () => {
      const result = await batch([
        md('a', { parent: 'ghost' }),
        { operation: 'edit-block', opts: { id: 'a', content: 'x' } },
      ]);
      expect(result.data.errors.map((e: Payload) => [e.index, e.dependsOn])).toEqual([
        [0, undefined],
        [1, 0],
      ]);
    });

    it('points dependsOn at the operation that declared the missing id along a chain', async () => {
      const result = await batch([
        add({ type: 'section', id: 'a', bogus: 1 }),
        add({ type: 'section', id: 'b', parent: 'a' }),
        { operation: 'add-step', opts: { parent: 'b', action: 'highlight', reftarget: '[data-testid="x"]' } },
      ]);
      expect(result.data.errors.map((e: Payload) => [e.index, e.code, e.dependsOn])).toEqual([
        [0, 'UNSUPPORTED_PARAMETER', undefined],
        [1, 'CONTAINER_NOT_FOUND', 0],
        [2, 'CONTAINER_NOT_FOUND', 1],
      ]);
    });

    it('does not mark a retry that reuses a failed id but fails on a missing parent as dependent', async () => {
      const result = await batch([md('a', { parent: 'ghost' }), md('a', { parent: 'elsewhere' })]);
      expect(result.data.errors.map((e: Payload) => [e.index, e.code, e.dependsOn])).toEqual([
        [0, 'CONTAINER_NOT_FOUND', undefined],
        [1, 'CONTAINER_NOT_FOUND', undefined],
      ]);
    });

    describe('dependsOn names only unsettled block ids a failed add-block would have declared', () => {
      const edit = (id: string) => ({ operation: 'edit-block', opts: { id, content: 'x' } });
      const remove = (id: string) => ({ operation: 'remove-block', opts: { id } });
      const dependsOnOf = (result: Payload) =>
        result.data.errors.map((e: Payload) => [e.index, e.code, e.dependsOn] as const);

      it('drops the entry once a later add of that id succeeds and is removed', async () => {
        const result = await batch([md('x', { parent: 'ghost' }), md('x'), remove('x'), edit('x')]);
        expect(dependsOnOf(result)).toEqual([
          [0, 'CONTAINER_NOT_FOUND', undefined],
          [3, 'BLOCK_NOT_FOUND', undefined],
        ]);
      });

      it('never registers an add that failed as a duplicate of an existing id', async () => {
        const result = await batch([md('s'), md('s'), remove('s'), md('later', { parent: 's' })]);
        expect(dependsOnOf(result)).toEqual([
          [1, 'DUPLICATE_ID', undefined],
          [3, 'CONTAINER_NOT_FOUND', undefined],
        ]);
      });

      it('drops the entry when the failed id is added later, whatever else failed between', async () => {
        const result = await batch([
          md('a', { parent: 'ghost' }),
          add({ type: 'section', id: 'ghost' }),
          md('a', { parent: 'ghost' }),
          remove('a'),
          edit('a'),
        ]);
        expect(dependsOnOf(result)).toEqual([
          [0, 'CONTAINER_NOT_FOUND', undefined],
          [4, 'BLOCK_NOT_FOUND', undefined],
        ]);
      });

      it('does not treat an add-choice id as a block address', async () => {
        const result = await batch([
          { operation: 'add-choice', opts: { parent: 'ghost', id: 'a', text: 'A' } },
          edit('a'),
        ]);
        expect(dependsOnOf(result)).toEqual([
          [0, 'CONTAINER_NOT_FOUND', undefined],
          [1, 'BLOCK_NOT_FOUND', undefined],
        ]);
      });

      it('keeps pointing at the failed add-block when a child add under it also names the id', async () => {
        const result = await batch([
          add({ type: 'quiz', id: 'q', question: '' }),
          { operation: 'add-choice', opts: { parent: 'q', id: 'q', text: 'A' } },
          edit('q'),
        ]);
        expect(dependsOnOf(result)).toEqual([
          [0, 'SCHEMA_VALIDATION', undefined],
          [1, 'CONTAINER_NOT_FOUND', 0],
          [2, 'BLOCK_NOT_FOUND', 0],
        ]);
      });

      it('points at the latest failed declarer of a still-unsettled id', async () => {
        const result = await batch([md('a', { parent: 'ghost' }), md('a', { parent: 'ghost2' }), edit('a')]);
        expect(dependsOnOf(result).at(-1)).toEqual([2, 'BLOCK_NOT_FOUND', 1]);
      });
    });

    it('does not mark edits or removes that name the same missing id as dependent', async () => {
      const edits = await batch([
        { operation: 'edit-block', opts: { id: 'nope', content: 'x' } },
        { operation: 'edit-block', opts: { id: 'nope', content: 'y' } },
      ]);
      expect(edits.data.errors.map((e: Payload) => e.dependsOn)).toEqual([undefined, undefined]);
      const mixed = await batch([
        { operation: 'edit-block', opts: { id: 'nope', content: 'x' } },
        { operation: 'remove-block', opts: { id: 'nope' } },
      ]);
      expect(mixed.data.errors.map((e: Payload) => e.dependsOn)).toEqual([undefined, undefined]);
    });

    it('keeps the first failure detail only in errors[0] and drops warnings of earlier successful operations', async () => {
      const result = await batch([
        add({ type: 'multistep', id: 'ms', content: 'Do it' }),
        add({ type: 'markdown', id: 'e', content: '' }),
        md('dup', { id: 'ms' }),
      ]);
      expect(result.status).toBe('error');
      expect(Object.keys(result.data).sort()).toEqual(['errors', 'index', 'operation']);
      expect(result.data.errors[0].data.issues).toBeDefined();
      expect(result.warnings).toBeUndefined();
      expect(result.qualityHints).toBeUndefined();
    });

    it('groups the validation issues inside each reported failure', async () => {
      const result = await batch([
        md('a'),
        add({ type: 'interactive', id: 'i1', action: 'button', content: 'x' }),
        add({ type: 'interactive', id: 'i2', action: 'button', content: 'y' }),
      ]);
      expect(result.status).toBe('error');
      for (const entry of result.data.errors as Payload[]) {
        for (const group of entry.data?.issues ?? []) {
          expect(Array.isArray(group.locations)).toBe(true);
        }
      }
      expect(await blockCount()).toBe(0);
    });

    it('leaves a successful batch and a one-entry failure in their existing shapes', async () => {
      const ok = await batch([md('a'), md('b')]);
      expect(ok.status).toBe('ok');
      expect(ok.data.errors).toBeUndefined();
      const failed = await batch([{ operation: 'edit-block', opts: { id: 'missing', content: 'x' } }]);
      expect(failed.status).toBe('error');
      expect(failed.data).toEqual({ index: 0, operation: 'edit-block' });
    });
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
    it('sends one entry per warning kind with a location per block', async () => {
      const ops = ['a', 'b', 'c'].map((id) =>
        add({ type: 'interactive', id, action: 'highlight', reftarget: `[data-testid="${id}"]`, content: 'Click' })
      );
      const ack = await callRaw({ sessionToken: TOKEN, operations: ops });
      const unverified = ack.warnings.filter((g: Payload) => g.code === 'UNVERIFIED_SELECTOR');
      expect(unverified).toHaveLength(1);
      expect(unverified[0].locations.map((l: Payload) => l.blockId)).toEqual(['a', 'b', 'c']);
    });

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

    it('groups two rewritten video URLs into one entry with a from and to per location', async () => {
      const ack = await callRaw({
        sessionToken: TOKEN,
        operations: [
          add({ type: 'video', id: 'v1', src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
          add({ type: 'video', id: 'v2', src: 'https://youtu.be/9bZkp7q19f0' }),
        ],
      });
      const normalized = ack.warnings.filter((g: Payload) => g.code === 'INPUT_NORMALIZED');
      expect(normalized).toHaveLength(1);
      expect(normalized[0].locations).toEqual([
        expect.objectContaining({
          blockId: 'v1',
          from: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          to: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
        }),
        expect.objectContaining({
          blockId: 'v2',
          from: 'https://youtu.be/9bZkp7q19f0',
          to: 'https://www.youtube.com/embed/9bZkp7q19f0',
        }),
      ]);
    });

    it('groups a validation message repeated across blocks into one entry listed once', async () => {
      const artifact = (await store.load(TOKEN))!.artifact;
      const content = {
        ...artifact.content,
        blocks: [1, 2, 3].map((n) => ({ type: 'markdown', id: `m${n}` })),
      };
      const result = await client.callTool({
        name: 'pathfinder_validate',
        arguments: { artifact: { ...artifact, content } },
      });
      const text = (result.content as Array<{ type: string; text: string }>).find((b) => b.type === 'text')?.text;
      const payload = JSON.parse(text ?? '{}') as Payload;
      expect(payload.status).toBe('error');
      expect(payload.code).toBe('SCHEMA_VALIDATION');
      const groups = payload.data.issues as Payload[];
      expect(groups.length).toBeLessThan(3 * 2);
      expect(groups.some((g) => g.locations.length === 3)).toBe(true);
      expect(JSON.stringify(payload.data.issues)).not.toContain('content.json: ');
      expect(payload.message).not.toContain('\n');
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
