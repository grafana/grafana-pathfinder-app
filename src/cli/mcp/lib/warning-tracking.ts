import type { ContentJson } from '../../../types/package.types';
import type { OutcomeWarning } from '../../utils/output';
import { walk } from './quality-hints/suite';

export interface LocatedWarning extends OutcomeWarning {
  blockId?: string;
}

const ID_PATH = /^<id:(.+)>\/\w+$/;
const PATH_TOKEN = /([^.[\]/]+)|\[(\d+)\]/g;

/** The nearest block id on a warning `path`, else the path with its field dropped; undefined for a path that is not a block locator. */
function ownerBlockId(content: ContentJson, path: string): string | undefined {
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
  let inSteps = false;
  for (const [, key, index] of locus.matchAll(PATH_TOKEN)) {
    node = (node as Record<string, unknown> | undefined)?.[key ?? Number(index)];
    const found = (node as { id?: unknown } | undefined)?.id;
    id = !inSteps && typeof found === 'string' ? found : id;
    inSteps = key === undefined ? inSteps : key === 'steps';
  }
  return id ?? locus;
}

/**
 * The warnings still standing after one successful operation. A removal drops
 * the removed subtree's warnings and renumbers later siblings; an edit drops
 * the warnings of the fields it set; `opWarnings` are then located in `after`.
 */
export function trackWarnings(
  collected: readonly LocatedWarning[],
  { operation, opts, touched }: { operation: string; opts: Record<string, unknown>; touched?: string },
  before: ContentJson | undefined,
  after: ContentJson,
  opWarnings: readonly OutcomeWarning[]
): LocatedWarning[] {
  let tracked = [...collected];
  const removed = operation === 'remove-block' && before ? [...walk(before.blocks)] : [];
  const gone = removed.find(({ block }) => block.id === opts.id);
  if (gone) {
    const under = (value?: string) => value?.startsWith(gone.path) ?? false;
    const ids = new Set(
      removed
        .filter(({ path }) => under(path))
        .map(({ block }) => block.id)
        .filter((id): id is string => typeof id === 'string')
    );
    const prefix = gone.path.slice(0, gone.path.lastIndexOf('['));
    const shift = (value?: string) =>
      value?.startsWith(`${prefix}[`)
        ? prefix + value.slice(prefix.length).replace(/^\[(\d+)\]/, (m, j) => (+j > gone.index ? `[${+j - 1}]` : m))
        : value;
    tracked = tracked
      .filter(({ blockId, path }) => !((blockId && ids.has(blockId)) || under(blockId) || under(path)))
      .map((w) => ({ ...w, blockId: shift(w.blockId), ...(w.path ? { path: shift(w.path) } : {}) }));
  }
  const entries = [...walk(after.blocks)];
  const edited = operation === 'edit-block' ? entries.find(({ block }) => block.id === opts.id) : undefined;
  if (edited) {
    tracked = tracked.filter(
      ({ blockId, path }) =>
        !Object.keys(opts).some(
          (field) =>
            path === `${edited.path}/${field}` ||
            path === `<id:${opts.id}>/${field}` ||
            (blockId === opts.id && path === field)
        )
    );
  }
  const present = new Set(entries.flatMap(({ block, path }) => [path, block.id ?? path]));
  tracked = tracked.filter(({ blockId }) => !blockId || present.has(blockId));
  for (const warning of opWarnings) {
    const blockId = (warning.path && ownerBlockId(after, warning.path)) || touched;
    tracked.push({ ...warning, blockId });
  }
  return tracked;
}
