import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { V1RecommenderResponse } from '../../../src/types/v1-recommender.types';
import type { Task } from './audit';

export async function preparePair(task: Task, order: string, output: string, experiment?: 'cloud-xy') {
  const dir = await mkdtemp(join(tmpdir(), 'pathfinder-pair-'));
  try {
    for (const name of ['repository.json', 'spotlights.json']) {
      await copyFile(join(process.env.AUDIT_CATALOG!, name), join(dir, name));
    }
    await writeFile(join(dir, 'input.json'), JSON.stringify({ ...task, order, experiment }), { mode: 0o600 });
    await promisify(execFile)('go', ['test', './cmd/recommender', '-run', '^TestVisibilityPair$', '-count=1'], {
      cwd: process.env.AUDIT_RECOMMENDER!,
      env: { ...process.env, GOPROXY: 'off', PATHFINDER_AUDIT_DIR: dir },
      timeout: 90000,
    });
    async function response(side: string): Promise<V1RecommenderResponse> {
      await copyFile(join(dir, side + '-reasons.json'), join(output, side + '-reasons.json'));
      return JSON.parse(await readFile(join(dir, side + '.json'), 'utf8'));
    }
    return { before: await response('before'), after: await response('after') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type Rule = {
  id: string;
  origin: string;
  conditions: unknown;
  rank?: number;
  score: number;
  status: string;
  uncertain?: boolean;
};
type Diagnostics = { limit: number; inputOrder: Rule[]; full: V1RecommenderResponse };

export async function explainPair(output: string, before: string[], after: string[], include: string[] = []) {
  async function read(side: string): Promise<Diagnostics> {
    return JSON.parse(await readFile(join(output, side + '-reasons.json'), 'utf8'));
  }
  const first = await read('before');
  const second = await read('after');
  const items = [...first.full.recommendations, ...second.full.recommendations];
  function evidence(data: Diagnostics, id: string, visible: string[]) {
    const candidates = data.inputOrder.filter((r) => r.id === id);
    const ranked = candidates.filter((r) => r.rank);
    const rules = ranked.length ? ranked : candidates;
    if (!rules.length) {
      throw new Error('No matching rule in handler diagnostics for ' + id);
    }
    const position = visible.indexOf(id) + 1;
    const status = rules[0]!.status;
    return {
      position: position || null,
      status: position ? 'visible' : status === 'returned' ? 'returned but not visible' : status,
      rules,
    };
  }
  return Array.from(new Set([...before, ...after, ...include]), (id) => {
    const title = items.find((item) => (item.manifest?.id ?? item.url) === id)?.title;
    return { id, title, before: evidence(first, id, before), after: evidence(second, id, after) };
  });
}
