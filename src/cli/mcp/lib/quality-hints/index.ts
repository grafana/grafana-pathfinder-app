import { readJsonGuideAliasedField } from '../../../../types/json-guide-aliases';
import type { JsonBlock } from '../../../../types/json-guide.types';
import type { ContentJson } from '../../../../types/package.types';
import { BLOCK_SUITES } from './block-rules';
import { GUIDE_SUITE } from './guide-rules';
import { KIND_SUITES } from './kind-rules';
import { firstActionUnit, joinPath, walk, type GuideKind, type GuideSuite } from './suite';

export { suite } from './suite';
export type { GuideKind } from './suite';
export { KindSchema, RequiredKindSchema } from './kind-schema';

/** Stateless only: a session always carries the kind `pathfinder_create_package` required, and no stateless call is ever gated. */
const KIND_NOT_GIVEN = {
  code: 'KIND_NOT_GIVEN',
  steer: 'No guide kind was given, so kind checks were skipped. Pass `kind` to check against it.',
};

export interface BlockHint {
  blockId: string;
  path: string;
  code: string;
  steer: string;
}

export interface GuideHint {
  code: string;
  steer: string;
  blockId?: string;
  path?: string;
}

export interface QualityHints {
  guide: GuideHint[];
  blocks: BlockHint[];
}

const SUB_PATH_TOKEN = /([^.[\]]+)|\[(\d+)\]/g;

/** The string a sub-path such as `steps[1].reftarget` points at, so an edit to that value reads as a new hint; `''` for the block itself. */
function subjectAt(block: JsonBlock, sub: string): string {
  const tokens = [...sub.matchAll(SUB_PATH_TOKEN)].map(([, key, index]) => key ?? Number(index));
  const last = tokens.pop();
  if (typeof last !== 'string') {
    return '';
  }
  let node: unknown = block;
  for (const token of tokens) {
    node = (node as Record<string | number, unknown> | undefined)?.[token];
  }
  if (typeof node !== 'object' || node === null) {
    return '';
  }
  const value = readJsonGuideAliasedField(node as Record<string, unknown>, last);
  return typeof value === 'string' ? value : '';
}

interface KeyedBlockHint {
  hint: BlockHint;
  /** Identifies the flagged site and, for a field-level hint, the value flagged. */
  key: string;
}

function keyedBlockHints(
  content: ContentJson,
  verifiedSelectors?: ReadonlySet<string>,
  kind?: GuideKind
): KeyedBlockHint[] {
  const hints: KeyedBlockHint[] = [];
  const firstAction = firstActionUnit(content)?.unit.node;
  for (const { block, path, ...ctx } of walk(content.blocks)) {
    for (const { appliesTo, rules } of BLOCK_SUITES) {
      if (!appliesTo.has(block.type)) {
        continue;
      }
      for (const rule of rules) {
        const result = rule.check(block, { ...ctx, verifiedSelectors, kind, firstAction });
        const subPaths = result === true ? [''] : result === false ? [] : result;
        for (const sub of subPaths) {
          const hint = { blockId: block.id ?? path, path: joinPath(path, sub), code: rule.code, steer: rule.steer };
          hints.push({ hint, key: JSON.stringify([hint.blockId, hint.code, sub, subjectAt(block, sub)]) });
        }
      }
    }
  }
  return hints;
}

export function blockHints(
  content: ContentJson,
  verifiedSelectors?: ReadonlySet<string>,
  kind?: GuideKind
): BlockHint[] {
  return keyedBlockHints(content, verifiedSelectors, kind).map(({ hint }) => hint);
}

export function guideHints(content: ContentJson, kind?: GuideKind, session = false): GuideHint[] {
  const suites: GuideSuite[] = kind ? [GUIDE_SUITE, KIND_SUITES[kind]] : [GUIDE_SUITE];
  const hints = suites.flatMap(({ rules }) =>
    rules.flatMap((rule) => rule.check(content, kind).map((flag) => ({ code: rule.code, steer: rule.steer, ...flag })))
  );
  return kind || session ? hints : [...hints, KIND_NOT_GIVEN];
}

export function mutationQualityHints(
  before: ContentJson,
  after: ContentJson,
  verifiedSelectors?: ReadonlySet<string>,
  kind?: GuideKind
): QualityHints | undefined {
  const seen = new Set(keyedBlockHints(before, verifiedSelectors, kind).map(({ key }) => key));
  const added = keyedBlockHints(after, verifiedSelectors, kind)
    .filter(({ key }) => !seen.has(key))
    .map(({ hint }) => hint);
  return added.length === 0 ? undefined : { guide: [], blocks: added };
}

export function currentQualityHints(
  content: ContentJson,
  kind?: GuideKind,
  verifiedSelectors?: ReadonlySet<string>,
  session = false
): QualityHints | undefined {
  const guide = guideHints(content, kind, session);
  const blocks = blockHints(content, verifiedSelectors, kind);
  return guide.length + blocks.length === 0 ? undefined : { guide, blocks };
}
