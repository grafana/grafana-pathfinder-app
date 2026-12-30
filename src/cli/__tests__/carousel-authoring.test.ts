/** @jest-environment node */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { runCreate } from '../commands/create';
import { exportSchema } from '../commands/schema';
import { runSetManifest } from '../commands/set-manifest';
import { readPackage } from '../utils/package-io';

function runCli(...args: string[]) {
  const result = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/cli/index.ts', ...args], {
    cwd: resolve(__dirname, '../../..'),
    encoding: 'utf-8',
  });
  if (result.error) {
    throw result.error;
  }
  return result;
}

const overview = { src: 'https://example.com/overview.png', alt: 'Alert list', caption: 'Overview' };
const detail = { src: 'https://example.com/detail.png', alt: 'An alert rule with a fixed threshold' };

describe('CLI carousel authoring', () => {
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cli-carousel-'));
    await runCreate({ dir, id: 'carousel-fixture', title: 'Carousel fixture', type: 'guide' });
    await runSetManifest({ dir, category: 'onboarding' });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('documents one JSON array flag and replaces ordered items on edit', () => {
    const help = runCli('--format', 'json', 'add-block', 'carousel', '--help');
    expect(help.status).toBe(0);
    const { required, optional } = JSON.parse(help.stdout);
    expect(required).toContainEqual({
      name: 'items',
      valueType: 'array',
      itemType: 'object',
      required: true,
      description: expect.stringContaining('Pass as a single JSON array.'),
    });
    expect(optional).toContainEqual(expect.objectContaining({ name: 'id', required: false }));

    const added = runCli('add-block', 'carousel', dir, '--items', JSON.stringify([overview, detail]));
    expect(added.status).toBe(0);
    const original = { type: 'carousel', id: 'carousel-1', items: [overview, detail] };
    expect(readPackage(dir).content.blocks).toEqual([original]);

    const rejected = runCli('edit-block', dir, 'carousel-1', '--items', JSON.stringify([{ src: overview.src }]));
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('items.0.alt');
    expect(readPackage(dir).content.blocks).toEqual([original]);

    const replacement = [detail, { ...overview, caption: 'Updated overview' }];
    const edited = runCli('edit-block', dir, 'carousel-1', '--items', JSON.stringify(replacement));
    expect(edited.status).toBe(0);
    expect(readPackage(dir).content.blocks).toEqual([{ type: 'carousel', id: 'carousel-1', items: replacement }]);
    expect(runCli('validate', '--package', dir).status).toBe(0);
  });

  it('rejects a malformed JSON argument and an empty list without changing the package', () => {
    const file = join(dir, 'content.json');
    const before = readFileSync(file, 'utf8');
    const malformed = runCli('add-block', 'carousel', dir, '--items', '[{');
    expect(malformed.status).toBe(1);
    expect(malformed.stderr).toContain('--items must be a valid JSON array');

    const empty = runCli('--format', 'json', 'add-block', 'carousel', dir, '--items', '[]');
    expect(empty.status).toBe(1);
    expect(JSON.parse(empty.stderr)).toMatchObject({
      code: 'SCHEMA_VALIDATION',
      data: { issues: [expect.objectContaining({ path: 'items' })] },
    });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('reports the item path when validate reads an unsafe image source from disk', () => {
    const { content } = readPackage(dir);
    writeFileSync(
      join(dir, 'content.json'),
      JSON.stringify({
        ...content,
        blocks: [{ type: 'carousel', items: [{ ...overview, src: 'javascript:alert(1)' }] }],
      })
    );

    const result = runCli('--format', 'json', 'validate', '--package', dir);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      isValid: false,
      errors: [expect.objectContaining({ path: ['content.json', 'blocks', '0', 'items', '0', 'src'] })],
    });
  });
});

it('exports carousel item constraints in the CLI block schema', () => {
  const schema = exportSchema('block', false);
  const defs = schema?.$defs as Record<
    string,
    { properties?: { type?: { const?: string }; items?: { items: { $ref: string } } } }
  >;
  const carousel = Object.values(defs).find(({ properties }) => properties?.type?.const === 'carousel');
  expect(carousel?.properties?.items).toMatchObject({ type: 'array', minItems: 1 });
  const itemRef = carousel!.properties!.items!.items.$ref;
  expect(defs[itemRef.replace('#/$defs/', '')]).toMatchObject({
    required: ['src', 'alt'],
    properties: { src: expect.any(Object), alt: expect.any(Object), caption: expect.any(Object) },
  });
});
