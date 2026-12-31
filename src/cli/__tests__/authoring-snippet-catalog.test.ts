import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { runAddBlock } from '../commands/add-block';
import { runAddChoice } from '../commands/add-choice';
import { runAddHint } from '../commands/add-hint';
import { runAddStep } from '../commands/add-step';
import { runEditBlock } from '../commands/edit-block';
import { runMoveBlock } from '../commands/move-block';
import { runRemoveBlock } from '../commands/remove-block';
import { runRenameBlock } from '../commands/rename-block';
import { runRenameId } from '../commands/rename-id';
import { runSetManifest } from '../commands/set-manifest';
import { runStampIds } from '../commands/stamp-ids';
import type { CommandOutcome } from '../utils/output';

const CLI_ENTRY = path.resolve(__dirname, '../index.ts');
const MISSING_PATH = 'blocks[0].whenTrue[0].snippetId';

const DANGLING = {
  type: 'conditional',
  conditions: ['is-admin'],
  whenTrue: [{ type: 'snippet-ref', snippetId: 'missing' }],
  whenFalse: [],
};

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, JSON.stringify(value), 'utf-8');
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', CLI_ENTRY, ...args], {
    cwd: path.resolve(__dirname, '../../..'),
    encoding: 'utf-8',
  });
}

let tmpDir: string;
let catalogPath: string;
let contentPath: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-authoring-snippets-'));
  catalogPath = path.join(tmpDir, 'index.json');
  contentPath = path.join(tmpDir, 'content.json');
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('rename-id --snippets-catalog', () => {
  beforeEach(() => {
    writeJson(contentPath, { id: 'guide', title: 'Guide', blocks: [DANGLING] });
    writeJson(catalogPath, {});
  });

  it('rejects a missing nested snippet ID and writes nothing', () => {
    const before = fs.readFileSync(contentPath);

    const result = runCli(['rename-id', tmpDir, 'new-id', '--snippets-catalog', catalogPath]);

    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(MISSING_PATH);
    expect(result.stdout + result.stderr).toContain('missing');
    expect(fs.readFileSync(contentPath).equals(before)).toBe(true);
  });

  it('stays snippet-blind when the flag is absent', () => {
    const result = runCli(['rename-id', tmpDir, 'new-id']);

    expect(result.status).toBe(0);
  });

  it('rejects an invalid catalog and writes nothing', () => {
    writeJson(catalogPath, { broken: true });
    const before = fs.readFileSync(contentPath);

    const result = runCli(['rename-id', tmpDir, 'new-id', '--snippets-catalog', catalogPath]);

    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('Cannot use snippets catalog');
    expect(fs.readFileSync(contentPath).equals(before)).toBe(true);
  });
});

describe('a guide with an unfinished block', () => {
  const unfinished: Array<[string, Record<string, unknown>]> = [
    ['multistep without steps', { type: 'multistep', content: 'Do it', steps: [] }],
    ['guided without steps', { type: 'guided', content: 'Do it', steps: [] }],
    ['quiz without choices', { type: 'quiz', question: 'Which?', choices: [] }],
    ['quiz without a correct choice', { type: 'quiz', question: 'Which?', choices: [{ id: 'a', text: 'A' }] }],
    ['conditional without conditions', { type: 'conditional', conditions: [], whenTrue: [], whenFalse: [] }],
  ];

  it.each(unfinished)('still checks snippets next to a %s', async (_name, block) => {
    writeJson(contentPath, { id: 'guide', title: 'Guide', blocks: [DANGLING, block] });
    writeJson(catalogPath, {});
    const before = fs.readFileSync(contentPath);

    const rejected = await runRenameId({ dir: tmpDir, snippetsCatalog: catalogPath, newId: 'new-id' });

    expect(rejected).toMatchObject({ status: 'error', message: expect.stringContaining(MISSING_PATH) });
    expect(fs.readFileSync(contentPath).equals(before)).toBe(true);

    writeJson(catalogPath, { missing: { id: 'missing', title: 'Found', description: 'A snippet' } });
    const accepted = await runRenameId({ dir: tmpDir, snippetsCatalog: catalogPath, newId: 'new-id' });

    expect(accepted).toMatchObject({ status: 'ok' });
  });
});

describe('every authoring command', () => {
  type Run = (dir: string, snippetsCatalog: string) => Promise<CommandOutcome>;

  const commands: Array<[string, Run]> = [
    [
      'add-block',
      (dir, snippetsCatalog) => runAddBlock({ dir, snippetsCatalog, type: 'markdown', fields: { content: 'Added' } }),
    ],
    [
      'add-step',
      (dir, snippetsCatalog) =>
        runAddStep({ dir, snippetsCatalog, parent: 'steps', action: 'highlight', reftarget: 'button' }),
    ],
    [
      'add-choice',
      (dir, snippetsCatalog) => runAddChoice({ dir, snippetsCatalog, parent: 'quiz', id: 'b', text: 'B' }),
    ],
    ['add-hint', (dir, snippetsCatalog) => runAddHint({ dir, snippetsCatalog, parent: 'challenge', text: 'Hint' })],
    ['edit-block', (dir, snippetsCatalog) => runEditBlock({ dir, snippetsCatalog, id: 'text', content: 'Edited' })],
    ['move-block', (dir, snippetsCatalog) => runMoveBlock({ dir, snippetsCatalog, id: 'text', position: 1 })],
    ['remove-block', (dir, snippetsCatalog) => runRemoveBlock({ dir, snippetsCatalog, id: 'text', cascade: false })],
    ['rename-block', (dir, snippetsCatalog) => runRenameBlock({ dir, snippetsCatalog, id: 'text', newId: 'renamed' })],
    ['rename-id', (dir, snippetsCatalog) => runRenameId({ dir, snippetsCatalog, newId: 'new-id' })],
    ['set-manifest', (dir, snippetsCatalog) => runSetManifest({ dir, snippetsCatalog, description: 'Changed' })],
    ['stamp-ids', (dir, snippetsCatalog) => runStampIds({ dir, snippetsCatalog, check: false })],
  ];

  beforeEach(() => {
    writeJson(contentPath, {
      id: 'guide',
      title: 'Guide',
      blocks: [
        DANGLING,
        { type: 'multistep', id: 'steps', content: 'Do it', steps: [{ action: 'highlight', reftarget: 'a' }] },
        { type: 'quiz', id: 'quiz', question: 'Which?', choices: [{ id: 'a', text: 'A', correct: true }] },
        { type: 'challenge', id: 'challenge', title: 'Try', brief: 'Do', successCriteria: 'on-page:/explore' },
        { type: 'markdown', id: 'text', content: 'Text' },
        { type: 'markdown', content: 'No id yet' },
      ],
    });
    writeJson(path.join(tmpDir, 'manifest.json'), { id: 'guide', type: 'guide' });
  });

  it.each(commands)('%s passes the catalog to the write gate', async (_name, run) => {
    writeJson(catalogPath, {});
    const before = fs.readFileSync(contentPath);

    const outcome = await run(tmpDir, catalogPath);

    expect(outcome).toMatchObject({ status: 'error', message: expect.stringContaining(MISSING_PATH) });
    expect(fs.readFileSync(contentPath).equals(before)).toBe(true);
  });

  it.each(commands)('%s reports an unusable catalog as INVALID_OPTIONS', async (_name, run) => {
    const before = fs.readFileSync(contentPath);

    const outcome = await run(tmpDir, path.join(tmpDir, 'absent.json'));

    expect(outcome).toMatchObject({
      status: 'error',
      code: 'INVALID_OPTIONS',
      message: expect.stringContaining('Cannot use snippets catalog'),
    });
    expect(fs.readFileSync(contentPath).equals(before)).toBe(true);
  });
});
