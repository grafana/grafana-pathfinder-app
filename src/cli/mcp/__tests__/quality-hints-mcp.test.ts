/**
 * @jest-environment node
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { runAddBlock } from '../../commands/add-block';
import { runCreate } from '../../commands/create';
import { readPackage } from '../../utils/package-io';
import { MAX_KEEPS } from '../lib/kept-hints';
import { InMemorySessionStore, SESSION_GENERATION_ABSENT } from '../lib/session-store';
import { buildServer } from '../server';
import { getVerifiedSelectors } from '../../utils/step-index/cache';
import { useStepIndexFixture, VERIFIED_SELECTOR } from '../../../test-utils/mcp-step-index';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ungroupFeedback } from '../../../test-utils/ungroup-feedback';

type Payload = Record<string, any>;

jest.mock('../../utils/step-index/cache', () => {
  const actual = jest.requireActual('../../utils/step-index/cache');
  return { ...actual, getVerifiedSelectors: jest.fn(actual.getVerifiedSelectors) };
});
const mockedSelectors = getVerifiedSelectors as jest.MockedFunction<typeof getVerifiedSelectors>;

const TOKEN = 'aaaaaaaaaaaaaaaaaaaaaa';

describe('quality hints over MCP', () => {
  useStepIndexFixture();
  let client: Client;
  let server: ReturnType<typeof buildServer>;

  const callRaw = async (name: string, args: Record<string, unknown>): Promise<Payload> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text: string }>).find((b) => b.type === 'text')?.text;
    return JSON.parse(text ?? '{}') as Payload;
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<Payload> =>
    ungroupFeedback(await callRaw(name, args));
  const add = (opts: Record<string, unknown>) =>
    call('pathfinder_manage_block', { operations: [{ operation: 'add-block', opts: opts }], sessionToken: TOKEN });

  beforeEach(async () => {
    const store = new InMemorySessionStore();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-quality-hints-'));
    try {
      const outcome = await runCreate({
        dir: path.join(dir, 'pkg'),
        id: 'fixture-pkg',
        title: 'Fixture',
        type: 'guide',
      });
      expect(outcome.status).toBe('ok');
      const state = readPackage(path.join(dir, 'pkg'));
      await store.save(TOKEN, { content: state.content, manifest: state.manifest }, SESSION_GENERATION_ABSENT);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    server = buildServer({ sessionStore: store });
    const [serverT, clientT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    client = new Client({ name: 'hints-test', version: '0' }, { capabilities: {} });
    await client.connect(clientT);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  const flaggedOf = (payload: Payload): Array<{ code: string }> => [
    ...(payload.warnings ?? []),
    ...(payload.qualityHints?.blocks ?? []),
  ];
  const codesOf = (payload: Payload): string[] => flaggedOf(payload).map((h) => h.code);

  it('reports a single-step multistep once, not on the next unrelated add', async () => {
    await add({ type: 'multistep', id: 'ms', content: 'Do it' });
    const step = await call('pathfinder_manage_block', {
      operations: [
        { operation: 'add-step', opts: { parent: 'ms', action: 'highlight', reftarget: '[data-testid="x"]' } },
      ],
      sessionToken: TOKEN,
    });
    expect(step.status).toBe('ok');
    expect(codesOf(step)).toContain('SINGLE_STEP_MULTISTEP');
    expect(codesOf(await add({ type: 'markdown', content: 'Next' }))).not.toContain('SINGLE_STEP_MULTISTEP');
  });

  it('flags a callout added right after a callout', async () => {
    await add({ type: 'callout', id: 'c1', title: 'A', content: 'a' });
    const second = await add({ type: 'callout', id: 'c2', title: 'B', content: 'b' });
    expect(second.qualityHints.blocks).toEqual([expect.objectContaining({ blockId: 'c1', code: 'ADJACENT_VISUALS' })]);
  });

  describe('grouped feedback', () => {
    const addTwoHtml = () =>
      callRaw('pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'html', id: 'h1', content: '<p>x</p>' } },
          { operation: 'add-block', opts: { type: 'html', id: 'h2', content: '<p>y</p>' } },
        ],
        sessionToken: TOKEN,
      });
    const expectGrouped = (groups: Payload[]) => {
      const keys = groups.map((g) => JSON.stringify([g.code, g.message ?? g.steer]));
      expect(new Set(keys).size).toBe(keys.length);
      for (const group of groups) {
        expect(Array.isArray(group.locations)).toBe(true);
      }
    };

    it('acks one entry per kind with each block as a location', async () => {
      const ack = await callRaw('pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'multistep', id: 'ms', content: 'Do it' } },
          { operation: 'add-step', opts: { parent: 'ms', action: 'highlight', reftarget: '[data-testid="a"]' } },
          { operation: 'add-step', opts: { parent: 'ms', action: 'highlight', reftarget: '[data-testid="b"]' } },
        ],
        sessionToken: TOKEN,
      });
      const unverified = ack.qualityHints.blocks.filter((g: Payload) => g.code === 'UNVERIFIED_SELECTOR');
      expect(unverified).toHaveLength(1);
      expect(unverified[0].locations).toHaveLength(2);
      expect(unverified[0].locations.map((l: Payload) => l.blockId)).toEqual(['ms', 'ms']);
      expect(unverified[0].blockId).toBeUndefined();
      expectGrouped(ack.qualityHints.blocks);
    });

    it('groups validate hints', async () => {
      await addTwoHtml();
      const validated = await callRaw('pathfinder_validate', { sessionToken: TOKEN });
      expectGrouped(validated.qualityHints.blocks);
      const flat = ungroupFeedback(await callRaw('pathfinder_validate', { sessionToken: TOKEN }));
      expect(flat.qualityHints.blocks.length).toBeGreaterThan(validated.qualityHints.blocks.length);
      expect(validated.qualityHints.blocks.some((g: Payload) => g.locations.length === 2)).toBe(true);
    });

    it('groups the guide-level hints of validate with a location per block', async () => {
      await callRaw('pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-block',
            opts: {
              type: 'interactive',
              id: 'i1',
              action: 'highlight',
              reftarget: '[data-testid="a"]',
              content: 'Click',
            },
          },
          {
            operation: 'add-block',
            opts: {
              type: 'interactive',
              id: 'i2',
              action: 'highlight',
              reftarget: '[data-testid="b"]',
              content: 'Click',
            },
          },
        ],
        sessionToken: TOKEN,
      });
      const validated = await callRaw('pathfinder_validate', { sessionToken: TOKEN });
      expectGrouped(validated.qualityHints.guide);
      expect(validated.qualityHints.guide.length).toBeGreaterThan(0);
      for (const group of validated.qualityHints.guide) {
        expect(group.locations.every((l: Payload) => typeof l.blockId === 'string')).toBe(true);
      }
    });

    it('groups the finalize review, and accepts a keep built from a grouped location', async () => {
      await addTwoHtml();
      const review = await callRaw('pathfinder_finalize_for_app_platform', { sessionToken: TOKEN });
      expect(review.status).toBe('review');
      expectGrouped(review.qualityHints.blocks);
      const keep = [...review.qualityHints.guide, ...review.qualityHints.blocks].flatMap((group: Payload) =>
        group.locations.length > 0
          ? group.locations.map((l: Payload) => ({ code: group.code, blockId: l.blockId, reason: 'deliberate' }))
          : [{ code: group.code, reason: 'deliberate' }]
      );
      const ready = await callRaw('pathfinder_finalize_for_app_platform', { sessionToken: TOKEN, keep });
      expect(ready.status).toBe('ready');
      expect(ready.qualityHints).toBeUndefined();
      expect(ready.keptHints.length).toBeGreaterThan(0);
      expect(ready.ignoredKeep).toBeUndefined();
    });

    it('collapses keeps built from repeated blockIds in grouped locations by code and blockId', async () => {
      await callRaw('pathfinder_manage_block', {
        operations: [
          { operation: 'add-block', opts: { type: 'multistep', id: 'ms', content: 'Do it' } },
          { operation: 'add-step', opts: { parent: 'ms', action: 'highlight', reftarget: '[data-testid="a"]' } },
          { operation: 'add-step', opts: { parent: 'ms', action: 'highlight', reftarget: '[data-testid="b"]' } },
        ],
        sessionToken: TOKEN,
      });
      const review = await callRaw('pathfinder_finalize_for_app_platform', { sessionToken: TOKEN });
      const repeated = review.qualityHints.blocks.find(
        (g: Payload) => g.code === 'UNVERIFIED_SELECTOR' && g.locations.length === 2
      );
      expect(repeated.locations.map((l: Payload) => l.blockId)).toEqual(['ms', 'ms']);
      const keep = [...review.qualityHints.guide, ...review.qualityHints.blocks].flatMap((group: Payload) =>
        group.locations.length > 0
          ? group.locations.map((l: Payload) => ({ code: group.code, blockId: l.blockId, reason: 'deliberate' }))
          : [{ code: group.code, reason: 'deliberate' }]
      );
      const ready = await callRaw('pathfinder_finalize_for_app_platform', { sessionToken: TOKEN, keep });
      expect(ready.status).toBe('ready');
      expect(ready.ignoredKeep).toBeUndefined();
      const keys = ready.keptHints.map((k: Payload) => JSON.stringify([k.code, k.blockId]));
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toContain(JSON.stringify(['UNVERIFIED_SELECTOR', 'ms']));
    });
  });

  it('leaves warnings and qualityHints out of a failed mutation and of a clean one', async () => {
    const failed = await add({ type: 'nonsense' });
    expect(failed.status).toBe('error');
    expect(failed.warnings).toBeUndefined();
    expect(failed.qualityHints).toBeUndefined();
    const clean = await add({ type: 'markdown', content: 'fine' });
    expect(clean.warnings).toBeUndefined();
    expect(clean.qualityHints).toBeUndefined();
  });

  it('puts warnings and qualityHints right after status on acks, and qualityHints after the short fields on validate and finalize', async () => {
    await add({ type: 'html', content: '<p>x</p>' });
    const validated = await call('pathfinder_validate', { sessionToken: TOKEN });
    const second = await add({ type: 'html', content: '<p>y</p>' });
    const finalized = await call('pathfinder_finalize_for_app_platform', { artifact: validated.artifact });
    expect(finalized.status).toBe('ready');
    const order = (payload: Payload, short: string, large: string[]) => {
      const keys = Object.keys(payload);
      expect(keys.indexOf('qualityHints')).toBeGreaterThan(keys.indexOf(short));
      for (const key of large.filter((k) => keys.includes(k))) {
        expect(keys.indexOf('qualityHints')).toBeLessThan(keys.indexOf(key));
      }
    };
    expect(Object.keys(second).slice(0, 2)).toEqual(['status', 'qualityHints']);
    expect(Object.keys(second).at(-1)).toBe('summary');
    order(validated, 'status', ['summary', 'artifact']);
    expect(Object.keys(finalized)).toEqual(
      expect.arrayContaining(['validation', 'qualityHints', 'appPlatform', 'resource'])
    );
    order(finalized, 'validation', ['appPlatform', 'resource']);
  });

  it('validate returns more than five hints in full', async () => {
    for (let i = 0; i < 7; i++) {
      await add({ type: 'html', content: `<p>${i}</p>` });
    }
    const validated = await call('pathfinder_validate', { sessionToken: TOKEN });
    expect(validated.qualityHints.blocks.length).toBeGreaterThan(5);
  });

  it('validate reads the kind declared at creation and flags a quiz-less guide that stays valid', async () => {
    const created = await call('pathfinder_create_package', { opts: { title: 'Taught' }, kind: 'teach' });
    const token = created.sessionToken as string;
    await call('pathfinder_manage_block', {
      operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Title\n\nIntro' } }],
      sessionToken: token,
    });
    const validated = await call('pathfinder_validate', { sessionToken: token });
    expect(validated.status).toBe('ok');
    const codes = validated.qualityHints.guide.map((h: { code: string }) => h.code);
    expect(codes).toContain('TEACH_NO_QUIZ');
    expect(codes).not.toContain('KIND_NOT_GIVEN');
  });

  it('reports a kind passed with a sessionToken as ignored', async () => {
    const created = await call('pathfinder_create_package', { opts: { title: 'Taught' }, kind: 'teach' });
    const token = created.sessionToken as string;
    await call('pathfinder_manage_block', {
      operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Title\n\nIntro' } }],
      sessionToken: token,
    });
    const validated = await call('pathfinder_validate', { sessionToken: token, kind: 'reference' });
    const codes = validated.qualityHints.guide.map((h: { code: string }) => h.code);
    expect(codes).toContain('TEACH_NO_QUIZ');
    expect(validated.ignoredParams).toEqual([expect.objectContaining({ param: 'kind' })]);
    const finalized = await call('pathfinder_finalize_for_app_platform', { sessionToken: token, kind: 'reference' });
    expect(finalized.ignoredParams).toEqual([expect.objectContaining({ param: 'kind' })]);
  });

  it('stateless validate still takes kind', async () => {
    const created = await call('pathfinder_create_package', { kind: 'reference', opts: { title: 'Plain' } });
    const withBlock = await call('pathfinder_manage_block', {
      operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Title\n\nIntro' } }],
      artifact: created.artifact,
    });
    const validated = await call('pathfinder_validate', { artifact: withBlock.artifact, kind: 'teach' });
    const codes = validated.qualityHints.guide.map((h: { code: string }) => h.code);
    expect(codes).toContain('TEACH_NO_QUIZ');
  });

  it('keeps the kind out of the finalize resource and artifact', async () => {
    const created = await call('pathfinder_create_package', { opts: { title: 'Taught' }, kind: 'teach' });
    await call('pathfinder_manage_block', {
      operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Title\n\nIntro' } }],
      sessionToken: created.sessionToken,
    });
    const review = await call('pathfinder_finalize_for_app_platform', { sessionToken: created.sessionToken });
    const keep = [...review.qualityHints.guide, ...review.qualityHints.blocks].map((h: Payload) => ({
      code: h.code,
      ...(h.blockId ? { blockId: h.blockId } : {}),
      reason: 'test',
    }));
    const finalized = await call('pathfinder_finalize_for_app_platform', { sessionToken: created.sessionToken, keep });
    expect(finalized.status).toBe('ready');
    expect(JSON.stringify(finalized.resource)).not.toContain('teach');
    expect(finalized.resource.spec).not.toHaveProperty('kind');
    expect(created.artifact.content).not.toHaveProperty('kind');
    expect(created.artifact.manifest ?? {}).not.toHaveProperty('kind');
  });

  it('does not raise KIND_NOT_GIVEN in session mode, where kind was required at creation', async () => {
    const created = await call('pathfinder_create_package', { opts: { title: 'Kinded' }, kind: 'reference' });
    await call('pathfinder_manage_block', {
      operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Title\n\nIntro' } }],
      sessionToken: created.sessionToken,
    });
    const validated = await call('pathfinder_validate', { sessionToken: created.sessionToken });
    expect(JSON.stringify(validated.qualityHints ?? {})).not.toContain('KIND_NOT_GIVEN');
    expect((await call('pathfinder_finalize_for_app_platform', { sessionToken: created.sessionToken })).status).toBe(
      'ready'
    );
  });

  it('keeps KIND_NOT_GIVEN as an advisory in stateless validate and never gates stateless finalize on it', async () => {
    const created = await call('pathfinder_create_package', { opts: { title: 'Plain' }, kind: 'reference' });
    const withBlock = await call('pathfinder_manage_block', {
      operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Title\n\nIntro' } }],
      artifact: created.artifact,
    });
    const validated = await call('pathfinder_validate', { artifact: withBlock.artifact });
    expect(validated.qualityHints.guide.map((h: Payload) => h.code)).toContain('KIND_NOT_GIVEN');
    const finalized = await call('pathfinder_finalize_for_app_platform', { artifact: withBlock.artifact });
    expect(finalized.status).toBe('ready');
  });

  it('finalize carries the full list without a cap', async () => {
    for (let i = 0; i < 4; i++) {
      await add({ type: 'html', content: `<p>${i}</p>` });
    }
    await add({ type: 'divider' });
    await add({ type: 'divider' });
    const reviewed = await call('pathfinder_finalize_for_app_platform', { sessionToken: TOKEN });
    expect(reviewed.status).toBe('review');
    const keep = [...reviewed.qualityHints.guide, ...reviewed.qualityHints.blocks].map((hint: Payload) => ({
      code: hint.code,
      ...(hint.blockId ? { blockId: hint.blockId } : {}),
      reason: 'test',
    }));
    expect(keep.length).toBeGreaterThan(5);
    const finalized = await call('pathfinder_finalize_for_app_platform', { sessionToken: TOKEN, keep });
    expect(finalized.status).toBe('ready');
    expect(finalized.keptHints).toHaveLength(keep.length);
  });

  describe('UNVERIFIED_SELECTOR', () => {
    const unverified = (payload: Payload) =>
      ((payload.warnings ?? []) as Array<{ code: string }>).filter((w) => w.code === 'UNVERIFIED_SELECTOR');
    const interactive = (action: string, reftarget: string) =>
      add({ type: 'interactive', action, reftarget, content: 'Do it' });

    it('is dropped for a placeholder, a navigate target and a verified selector', async () => {
      expect(unverified(await interactive('highlight', '[data-testid="TODO-save"]'))).toEqual([]);
      expect(unverified(await interactive('navigate', '/dashboards'))).toEqual([]);
      expect(unverified(await interactive('highlight', VERIFIED_SELECTOR))).toEqual([]);
    });

    it('is dropped for a verified selector on a step', async () => {
      await add({ type: 'multistep', id: 'ms', content: 'Do it' });
      const step = await call('pathfinder_manage_block', {
        operations: [
          { operation: 'add-step', opts: { parent: 'ms', action: 'highlight', reftarget: VERIFIED_SELECTOR } },
        ],
        sessionToken: TOKEN,
      });
      expect(unverified(step)).toEqual([]);
    });

    it('takes one selector snapshot per call, so the warning and the hint never both appear', async () => {
      mockedSelectors.mockClear();
      mockedSelectors.mockImplementationOnce(() => undefined);
      const ack = await interactive('highlight', '[data-testid="invented"]');
      expect(mockedSelectors).toHaveBeenCalledTimes(1);
      const hinted = (ack.qualityHints?.blocks ?? []).some((h: { code: string }) => h.code === 'UNVERIFIED_SELECTOR');
      expect(unverified(ack).length > 0 && hinted).toBe(false);
    });

    it('is dropped for a guessed selector once the index is loaded, where UNVERIFIED_SELECTOR takes over', async () => {
      const guessed = await interactive('highlight', '[data-testid="guess"]');
      expect(unverified(guessed)).toEqual([]);
      expect(guessed.qualityHints.blocks).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'UNVERIFIED_SELECTOR' })])
      );
    });

    it('is dropped in stateless mode too, with the hint for a guess and nothing for a placeholder', async () => {
      const created = await call('pathfinder_create_package', { kind: 'reference', opts: { title: 'Plain' } });
      const addStateless = (reftarget: string) =>
        call('pathfinder_manage_block', {
          operations: [
            { operation: 'add-block', opts: { type: 'interactive', action: 'highlight', reftarget, content: 'Do it' } },
          ],
          artifact: created.artifact,
        });
      const guessed = await addStateless('[data-testid="guess"]');
      expect(unverified(guessed)).toEqual([]);
      expect(guessed.qualityHints.blocks).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'UNVERIFIED_SELECTOR' })])
      );
      expect(unverified(await addStateless('[data-testid="TODO-x"]'))).toEqual([]);
    });

    it('still comes out of the CLI for all of them', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-unverified-cli-'));
      try {
        await runCreate({ dir, id: 'cli-pkg', title: 'CLI', type: 'guide' });
        for (const [action, reftarget] of [
          ['highlight', '[data-testid="TODO-save"]'],
          ['navigate', '/dashboards'],
          ['highlight', VERIFIED_SELECTOR],
        ]) {
          const outcome = await runAddBlock({
            dir,
            type: 'interactive',
            fields: { action, reftarget, content: reftarget },
          });
          expect(outcome.status === 'ok' && outcome.warnings?.some((w) => w.code === 'UNVERIFIED_SELECTOR')).toBe(true);
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('finalize review pass', () => {
    const finalize = (args: Record<string, unknown> = { sessionToken: TOKEN }) =>
      call('pathfinder_finalize_for_app_platform', args);
    it('returns review while hints are open and keeps the session', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      expect(first.status).toBe('review');
      expect(first.message).toContain('Nothing was saved and the session is still open.');
      expect(first.qualityHints.blocks.length).toBeGreaterThan(0);
      expect(first.resource).toBeUndefined();
      expect((await call('pathfinder_validate', { sessionToken: TOKEN })).status).toBe('ok');
    });

    const keepAll = (payload: Payload, reason = 'deliberate') =>
      [...payload.qualityHints.guide, ...payload.qualityHints.blocks].map((hint: Payload) => ({
        code: hint.code,
        ...(hint.blockId ? { blockId: hint.blockId } : {}),
        reason,
      }));

    it('stays in review for a code-block with a TODO- reftarget, even with the lead present', async () => {
      await add({
        type: 'code-block',
        id: 'c',
        code: 'up',
        content: '**⚠️ TODO: add the selector for editor**',
        reftarget: '[data-testid="TODO-editor"]',
      });
      const reviewed = await finalize();
      expect(reviewed.status).toBe('review');
      expect(reviewed.qualityHints.blocks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'PLACEHOLDER_UNRESOLVED', blockId: 'c', path: 'blocks[0].reftarget' }),
        ])
      );
    });

    it('stays in review on an immediate second call with no edits', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const second = await finalize();
      expect(second.status).toBe('review');
      expect(second.qualityHints).toEqual(first.qualityHints);
    });

    it('drops a fixed hint from the review, and goes ready once the rest are decided', async () => {
      await add({ type: 'markdown', content: '# Title\n\nIntro' });
      await add({ type: 'html', content: '<p>x</p>' });
      await add({ type: 'html', content: '<p>y</p>' });
      const first = await finalize();
      const fixedId = first.qualityHints.blocks[0].blockId;
      await call('pathfinder_manage_block', {
        operations: [{ operation: 'remove-block', opts: { id: fixedId } }],
        sessionToken: TOKEN,
      });
      const second = await finalize();
      expect(second.status).toBe('review');
      expect(second.qualityHints.blocks.length).toBeGreaterThan(0);
      expect(second.qualityHints.blocks.map((h: Payload) => h.blockId)).not.toContain(fixedId);
      const third = await finalize({ sessionToken: TOKEN, keep: keepAll(second) });
      expect(third.status).toBe('ready');
      expect(third.keptHints.map((k: Payload) => k.blockId)).not.toContain(fixedId);
    });

    it('goes ready with keep, returns keptHints without repeating qualityHints, and spends the session', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const keep = keepAll(first, '  user asked for raw html  ');
      const second = await finalize({ sessionToken: TOKEN, keep });
      expect(second.status).toBe('ready');
      expect(second.qualityHints).toBeUndefined();
      expect(second.keptHints).toEqual(keep.map((k: Payload) => ({ ...k, reason: 'user asked for raw html' })));
      expect(JSON.stringify(second.artifact)).not.toContain('user asked for raw html');
      expect((await finalize()).code).toBe('SESSION_NOT_FOUND');
    });

    it('asks only UNANCHORED_FIRST_STEP of a first highlight on a permanent fixture, and a keep reaches ready', async () => {
      await add({ type: 'interactive', action: 'highlight', reftarget: VERIFIED_SELECTOR, content: 'Open the menu' });
      await add({ type: 'markdown', content: 'You opened the menu. Next, explore the other pages.' });
      const first = await finalize();
      expect(first.status).toBe('review');
      expect(first.qualityHints.blocks).toEqual([]);
      expect(first.qualityHints.guide.map((h: Payload) => h.code)).toEqual(['UNANCHORED_FIRST_STEP']);
      const second = await finalize({ sessionToken: TOKEN, keep: keepAll(first, 'permanent nav fixture') });
      expect(second.status).toBe('ready');
    });

    it('rejects an empty reason', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const keep = keepAll(first, '   ');
      const result = await client.callTool({
        name: 'pathfinder_finalize_for_app_platform',
        arguments: { sessionToken: TOKEN, keep },
      });
      expect(result.isError).toBe(true);
    });

    it('lists only the undecided hints after a partial keep, and remembers the decision', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const all = keepAll(first);
      expect(all.length).toBeGreaterThan(1);
      const partial = await finalize({ sessionToken: TOKEN, keep: [all[0]] });
      expect(partial.status).toBe('review');
      const left = [...partial.qualityHints.guide, ...partial.qualityHints.blocks];
      expect(left).toHaveLength(all.length - 1);
      expect(left.map((h: Payload) => h.code)).not.toContain(all[0]!.code);
      const done = await finalize({ sessionToken: TOKEN, keep: all.slice(1) });
      expect(done.status).toBe('ready');
      expect(done.keptHints).toHaveLength(all.length);
    });

    describe('a keep is voided by an edit to the block it judged', () => {
      const edit = (id: string, content: string) =>
        call('pathfinder_manage_block', {
          operations: [{ operation: 'edit-block', opts: { id, content } }],
          sessionToken: TOKEN,
        });
      const keepFor = (payload: Payload, blockId: string) =>
        keepAll(payload).filter((k: Payload) => k.blockId === blockId);
      const openFor = (payload: Payload, blockId: string) =>
        [...payload.qualityHints.guide, ...payload.qualityHints.blocks].filter((h: Payload) => h.blockId === blockId);

      beforeEach(async () => {
        await add({ type: 'html', id: 'html-a', content: '<p>a</p>' });
        await add({ type: 'html', id: 'html-b', content: '<p>b</p>' });
      });

      it('keeps the decision while the block is untouched, even if another block changes', async () => {
        const first = await finalize();
        const kept = await finalize({ sessionToken: TOKEN, keep: keepFor(first, 'html-a') });
        expect(kept.status).toBe('review');
        expect(openFor(kept, 'html-a')).toEqual([]);
        await edit('html-b', '<p>b changed</p>');
        const again = await finalize();
        expect(openFor(again, 'html-a')).toEqual([]);
        expect(openFor(again, 'html-b').length).toBeGreaterThan(0);
      });

      it('reopens the hint once the kept block is edited, so the agent must re-assert', async () => {
        const first = await finalize();
        const keep = keepFor(first, 'html-a');
        expect(keep.length).toBeGreaterThan(0);
        await finalize({ sessionToken: TOKEN, keep });
        await edit('html-a', '<p>a, rewritten</p>');
        const again = await finalize();
        expect(again.status).toBe('review');
        expect(openFor(again, 'html-a').map((h: Payload) => h.code)).toEqual(keep.map((k: Payload) => k.code));
        const reasserted = await finalize({ sessionToken: TOKEN, keep: [...keep, ...keepFor(first, 'html-b')] });
        expect(reasserted.status).toBe('ready');
        expect(reasserted.keptHints.map((k: Payload) => k.blockId)).toContain('html-a');
      });

      it('does not revive a voided keep when the block is edited back', async () => {
        const first = await finalize();
        const keep = keepFor(first, 'html-a');
        await finalize({ sessionToken: TOKEN, keep });
        await edit('html-a', '<p>a, rewritten</p>');
        await finalize();
        await edit('html-a', '<p>a</p>');
        const back = await finalize();
        expect(openFor(back, 'html-a').length).toBeGreaterThan(0);
      });

      it('never lets the stored fingerprint reach the response', async () => {
        const first = await finalize();
        const done = await finalize({ sessionToken: TOKEN, keep: keepAll(first) });
        expect(done.status).toBe('ready');
        expect(JSON.stringify(done)).not.toContain('fingerprint');
      });
    });

    it('voids a guide-wide keep when the guide changes', async () => {
      const created = await call('pathfinder_create_package', { kind: 'teach', opts: { title: 'Taught' } });
      const token = created.sessionToken as string;
      const addTo = (opts: Record<string, unknown>) =>
        call('pathfinder_manage_block', { operations: [{ operation: 'add-block', opts: opts }], sessionToken: token });
      await addTo({ type: 'markdown', id: 'intro', content: '# Title\n\nIntro' });
      await addTo({ type: 'html', id: 'raw', content: '<p>x</p>' });
      const open = await finalize({ sessionToken: token });
      const keepGuide = open.qualityHints.guide
        .filter((h: Payload) => !h.blockId)
        .map((h: Payload) => ({ code: h.code, reason: 'no quiz wanted' }));
      expect(keepGuide.map((k: Payload) => k.code)).toContain('TEACH_NO_QUIZ');
      const partial = await finalize({ sessionToken: token, keep: keepGuide });
      expect(partial.status).toBe('review');
      expect(partial.qualityHints.guide.map((h: Payload) => h.code)).not.toContain('TEACH_NO_QUIZ');
      const unchanged = await finalize({ sessionToken: token });
      expect(unchanged.qualityHints.guide.map((h: Payload) => h.code)).not.toContain('TEACH_NO_QUIZ');
      await call('pathfinder_manage_block', {
        operations: [{ operation: 'edit-block', opts: { id: 'intro', content: '# Title\n\nIntro, reworded' } }],
        sessionToken: token,
      });
      const reopened = await finalize({ sessionToken: token });
      expect(reopened.qualityHints.guide.map((h: Payload) => h.code)).toContain('TEACH_NO_QUIZ');
    });

    it('keys hints by a stable id even when a seeded block had none', async () => {
      const store = new InMemorySessionStore();
      const token = 'bbbbbbbbbbbbbbbbbbbbbb';
      await store.save(
        token,
        { content: { id: 'seed', title: 'Seed', blocks: [{ type: 'html', content: '<p>x</p>' }] } as never },
        SESSION_GENERATION_ABSENT
      );
      const seeded = buildServer({ sessionStore: store });
      const [serverT, clientT] = InMemoryTransport.createLinkedPair();
      await seeded.connect(serverT);
      const seededClient = new Client({ name: 'seed-test', version: '0' }, { capabilities: {} });
      await seededClient.connect(clientT);
      try {
        const run = async (name: string, args: Record<string, unknown>): Promise<Payload> => {
          const result = await seededClient.callTool({ name, arguments: args });
          const text = (result.content as Array<{ type: string; text: string }>).find((b) => b.type === 'text')?.text;
          return ungroupFeedback(JSON.parse(text ?? '{}') as Payload);
        };
        await run('pathfinder_manage_block', {
          operations: [{ operation: 'add-block', opts: { type: 'markdown', content: 'more' } }],
          sessionToken: token,
        });
        const review = await run('pathfinder_finalize_for_app_platform', { sessionToken: token });
        const ids = review.qualityHints.blocks.map((h: Payload) => h.blockId);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.filter((id: string) => id.startsWith('blocks['))).toEqual([]);
      } finally {
        await seededClient.close();
        await seeded.close();
      }
    });

    it('drops a stale keep even when finalize returns invalid, so editing back cannot revive it', async () => {
      const store = new InMemorySessionStore();
      const token = 'cccccccccccccccccccccc';
      await store.save(
        token,
        { content: { id: 'seed', title: 'Seed', blocks: [{ type: 'not-a-block', id: 'html-a' }] } as never },
        SESSION_GENERATION_ABSENT,
        'teach'
      );
      await store.recordKeptHints(token, [
        { code: 'NO_LONGER_VALID', blockId: 'html-a', reason: 'kept once', fingerprint: 'stale' },
      ]);
      const seeded = buildServer({ sessionStore: store });
      const [serverT, clientT] = InMemoryTransport.createLinkedPair();
      await seeded.connect(serverT);
      const seededClient = new Client({ name: 'prune-test', version: '0' }, { capabilities: {} });
      await seededClient.connect(clientT);
      try {
        const result = await seededClient.callTool({
          name: 'pathfinder_finalize_for_app_platform',
          arguments: { sessionToken: token },
        });
        const text = (result.content as Array<{ type: string; text: string }>).find((b) => b.type === 'text')?.text;
        expect(JSON.parse(text ?? '{}').status).toBe('invalid');
        expect((await store.load(token))?.keptHints).toEqual([]);
      } finally {
        await seededClient.close();
        await seeded.close();
      }
    });

    it('rejects a finalize call with more keep entries than the cap', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const keep = Array.from({ length: MAX_KEEPS + 1 }, (_, i) => ({
        code: 'HTML_BLOCK',
        blockId: `b${i}`,
        reason: 'r',
      }));
      const result = await client.callTool({
        name: 'pathfinder_finalize_for_app_platform',
        arguments: { sessionToken: TOKEN, keep },
      });
      expect(result.isError).toBe(true);
    });

    it('reports a keep entry for a hint that is not open as ignoredKeep', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const result = await finalize({ sessionToken: TOKEN, keep: [{ code: 'NOT_A_HINT', reason: 'nope' }] });
      expect(result.status).toBe('review');
      expect(result.ignoredKeep).toEqual([{ code: 'NOT_A_HINT', reason: 'no open hint matches' }]);
    });

    it('does not let a code-only keep decide a block hint', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const blockCodes = new Set(first.qualityHints.blocks.map((hint: Payload) => hint.code));
      const guideOnly = first.qualityHints.guide.filter((hint: Payload) => !blockCodes.has(hint.code));
      const keep = [...blockCodes].map((code) => ({ code, reason: 'by code' }));
      const result = await finalize({ sessionToken: TOKEN, keep });
      expect(result.status).toBe('review');
      expect(result.qualityHints.blocks).toEqual(first.qualityHints.blocks);
      expect(result.ignoredKeep).toEqual(
        keep.map((k) => ({
          code: k.code,
          reason: 'blockId required for a block hint',
          message: expect.stringContaining('Pass the blockId'),
        }))
      );
      expect(guideOnly).toBeDefined();
    });

    it('does not let one code-only keep cover two sections flagged SMALL_SECTION', async () => {
      await add({ type: 'section', id: 'sec-a', title: 'A' });
      await add({ type: 'section', id: 'sec-b', title: 'B' });
      const first = await finalize();
      const small = first.qualityHints.guide.filter((h: Payload) => h.code === 'SMALL_SECTION');
      expect(small.map((h: Payload) => h.blockId).sort()).toEqual(['sec-a', 'sec-b']);

      const untargeted = await finalize({ sessionToken: TOKEN, keep: [{ code: 'SMALL_SECTION', reason: 'both' }] });
      expect(untargeted.status).toBe('review');
      expect(untargeted.qualityHints.guide.filter((h: Payload) => h.code === 'SMALL_SECTION')).toHaveLength(2);
      expect(untargeted.ignoredKeep).toEqual([
        {
          code: 'SMALL_SECTION',
          reason: 'blockId required for a block hint',
          message: expect.stringMatching(/sec-a, sec-b.*Pass the blockId/),
        },
      ]);

      const targeted = await finalize({
        sessionToken: TOKEN,
        keep: [{ code: 'SMALL_SECTION', blockId: 'sec-a', reason: 'only a' }],
      });
      expect(targeted.status).toBe('review');
      expect(
        targeted.qualityHints.guide.filter((h: Payload) => h.code === 'SMALL_SECTION').map((h: Payload) => h.blockId)
      ).toEqual(['sec-b']);
    });

    it('decides a block hint with a keep naming its code and blockId', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const ready = await finalize({ sessionToken: TOKEN, keep: keepAll(first) });
      expect(ready.status).toBe('ready');
      expect(ready.ignoredKeep).toBeUndefined();
    });

    it('decides a guide-wide hint with a code-only keep and treats mixed entries per entry', async () => {
      const created = await call('pathfinder_create_package', { kind: 'teach', opts: { title: 'Taught' } });
      const token = created.sessionToken as string;
      await call('pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'html', content: '<p>x</p>' } }],
        sessionToken: token,
      });
      const first = await finalize({ sessionToken: token });
      const guideWide = first.qualityHints.guide.find((hint: Payload) => hint.code === 'TEACH_NO_QUIZ');
      expect(guideWide?.blockId).toBeUndefined();
      const blockHint = first.qualityHints.blocks[0];
      const result = await finalize({
        sessionToken: token,
        keep: [
          { code: 'TEACH_NO_QUIZ', reason: 'guide' },
          { code: blockHint.code, reason: 'code only' },
        ],
      });
      expect(result.status).toBe('review');
      expect(result.qualityHints.guide.map((h: Payload) => h.code)).not.toContain('TEACH_NO_QUIZ');
      expect(result.qualityHints.blocks).toEqual(first.qualityHints.blocks);
      expect(result.ignoredKeep).toEqual([
        {
          code: blockHint.code,
          reason: 'blockId required for a block hint',
          message: expect.stringContaining(blockHint.blockId),
        },
      ]);
    });

    it('stores the expanded decisions so a later call stays decided', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const { code, blockId } = first.qualityHints.blocks[0];
      const partial = await finalize({ sessionToken: TOKEN, keep: [{ code, blockId, reason: 'by code' }] });
      const left = [...(partial.qualityHints?.guide ?? []), ...(partial.qualityHints?.blocks ?? [])];
      expect(left.map((hint: Payload) => hint.code)).not.toContain(code);
      const again = await finalize();
      const stillLeft = [...(again.qualityHints?.guide ?? []), ...(again.qualityHints?.blocks ?? [])];
      expect(stillLeft.map((hint: Payload) => hint.code)).not.toContain(code);
    });

    it('returns ignoredKeep on ready too', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      const keep = [...keepAll(first), { code: 'NOT_A_HINT', reason: 'nope' }];
      const ready = await finalize({ sessionToken: TOKEN, keep });
      expect(ready.status).toBe('ready');
      expect(ready.ignoredKeep).toEqual([{ code: 'NOT_A_HINT', reason: 'no open hint matches' }]);
    });

    it('returns ignoredKeep on ready when no hints are open', async () => {
      await add({ type: 'markdown', content: '# Title\n\nIntro' });
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      for (const hint of first.qualityHints.blocks) {
        await call('pathfinder_manage_block', {
          operations: [{ operation: 'remove-block', opts: { id: hint.blockId } }],
          sessionToken: TOKEN,
        });
      }
      const ready = await finalize({ sessionToken: TOKEN, keep: [{ code: 'NOT_A_HINT', reason: 'nope' }] });
      expect(ready.status).toBe('ready');
      expect(ready.ignoredKeep).toEqual([{ code: 'NOT_A_HINT', reason: 'no open hint matches' }]);
    });

    it('reviews again when a hint appears after the decisions', async () => {
      await add({ type: 'html', content: '<p>x</p>' });
      const first = await finalize();
      await add({ type: 'divider' });
      await add({ type: 'divider' });
      const again = await finalize({ sessionToken: TOKEN, keep: keepAll(first) });
      expect(again.status).toBe('review');
    });

    it('goes ready straight away with no hints', async () => {
      const created = await call('pathfinder_create_package', { opts: { title: 'Clean' }, kind: 'reference' });
      await call('pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Clean\n\nIntro' } }],
        sessionToken: created.sessionToken,
      });
      await call('pathfinder_manage_block', {
        operations: [
          {
            operation: 'add-block',
            opts: { type: 'markdown', content: 'You now know the basics. Next, read the docs.' },
          },
        ],
        sessionToken: created.sessionToken,
      });
      const finalized = await finalize({ sessionToken: created.sessionToken });
      expect(finalized.qualityHints).toBeUndefined();
      expect(finalized.status).toBe('ready');
    });

    it('leaves stateless finalize unchanged and reports keep as ignored', async () => {
      const created = await call('pathfinder_create_package', { kind: 'reference', opts: { title: 'Plain' } });
      const withBlock = await call('pathfinder_manage_block', {
        operations: [{ operation: 'add-block', opts: { type: 'markdown', content: '# Title\n\nIntro' } }],
        artifact: created.artifact,
      });
      expect((await finalize({ artifact: withBlock.artifact })).status).toBe('ready');
      const kept = await finalize({ artifact: withBlock.artifact, keep: [{ code: 'KIND_NOT_GIVEN', reason: 'x' }] });
      expect(kept.status).toBe('ready');
      expect(kept.keptHints).toBeUndefined();
      expect(kept.ignoredParams).toEqual([expect.objectContaining({ param: 'keep' })]);
    });
  });

  it('does not add qualityHints to the CLI outcome of the same command', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-quality-hints-cli-'));
    try {
      await runCreate({ dir, id: 'cli-pkg', title: 'CLI', type: 'guide' });
      const outcome = await runAddBlock({ dir, type: 'html', content: '<p>x</p>' } as never);
      expect(JSON.stringify(outcome)).not.toContain('qualityHints');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
