import type { ContentJson } from '../../../types/package.types';
import type { OutcomeWarning } from '../../utils/output';
import type { QualityHints } from './quality-hints';
import { walk } from './quality-hints/suite';

export interface LocatedWarning extends OutcomeWarning {
  blockId?: string;
}

export interface AttentionItem {
  blockId?: string;
  path?: string;
  code: string;
  message: string;
}

const ID_PATH = /^<id:(.+)>\/\w+$/;
const PATH_TOKEN = /([^.[\]/]+)|\[(\d+)\]/g;

/** The nearest block id on a warning `path`, else the path with its field dropped; undefined for a path that is not a block locator. */
export function ownerBlockId(content: ContentJson, path: string): string | undefined {
  const idMatch = ID_PATH.exec(path);
  if (idMatch) {
    return idMatch[1]!;
  }
  if (!path.startsWith('blocks[')) {
    return undefined;
  }
  const locus = path.replace(/\/\w+$/, '');
  let node: unknown = content;
  let id: string | undefined;
  for (const [, key, index] of locus.matchAll(PATH_TOKEN)) {
    node = (node as Record<string, unknown> | undefined)?.[key ?? Number(index)];
    const found = (node as { id?: unknown } | undefined)?.id;
    id = typeof found === 'string' ? found : id;
  }
  return id ?? locus;
}

/** The ids and positional paths of every block in the guide, as `blockId` values a warning can carry. */
export function blockKeys(content: ContentJson): Set<string> {
  const keys = new Set<string>();
  for (const { block, path } of walk(content.blocks)) {
    keys.add(path);
    keys.add(block.id ?? path);
  }
  return keys;
}

/** A warning `path` in the hint format (`blocks[i].steps[j].field`); a bare field is placed under its owning block. */
export function hintPath(content: ContentJson, path: string, blockId: string | undefined): string {
  const field = /^(.*)\/(\w+)$/.exec(path);
  const idMatch = ID_PATH.exec(path);
  if (idMatch) {
    const located = [...walk(content.blocks)].find(({ block }) => block.id === idMatch[1]);
    return located ? `${located.path}.${field![2]}` : path;
  }
  if (field && path.startsWith('blocks[')) {
    return `${field[1]}.${field[2]}`;
  }
  if (!field && !path.startsWith('blocks[') && blockId) {
    const located = [...walk(content.blocks)].find(({ block, path: at }) => (block.id ?? at) === blockId);
    return located ? `${located.path}.${path}` : path;
  }
  return path;
}

/** Every warning and block hint in one list, in guide display order, one entry per `blockId` + `code` + `path`. */
export function buildAttention(
  warnings: readonly LocatedWarning[],
  hints: QualityHints | undefined,
  content: ContentJson
): AttentionItem[] {
  const order = new Map<string, number>();
  let position = 0;
  for (const { block, path } of walk(content.blocks)) {
    order.set(path, position);
    order.set(block.id ?? path, position++);
  }
  const items: AttentionItem[] = [
    ...warnings.map(({ blockId, path, code, message }) => ({ blockId, path, code, message })),
    ...[...(hints?.guide ?? []), ...(hints?.blocks ?? [])].map(({ blockId, path, code, steer }) => ({
      blockId,
      path,
      code,
      message: steer,
    })),
  ];
  const seen = new Set<string>();
  return items
    .filter((item) => {
      const key = `${item.blockId ?? ''}:${item.code}:${item.path ?? ''}`;
      return !seen.has(key) && seen.add(key);
    })
    .map((item, i) => ({ item, rank: order.get(item.blockId ?? '') ?? (item.blockId ? Infinity : -1), i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ item: { blockId, path, code, message } }) => ({
      ...(blockId ? { blockId } : {}),
      ...(path ? { path } : {}),
      code,
      message,
    }));
}
