import { readJsonGuideAliasedField } from '../../../../types/json-guide-aliases';
import type { JsonBlock } from '../../../../types/json-guide.types';
import type { ContentJson } from '../../../../types/package.types';
import { CONTAINER_CHILD_KEYS } from '../../../utils/package-io/tree';

export type BlockType = JsonBlock['type'];
export type GuideKind = 'reference' | 'teach' | 'walkthrough';
export type SuiteScope = 'guide' | GuideKind;

export interface BlockContext {
  parent: JsonBlock | undefined;
  ancestors: JsonBlock[];
  index: number;
  siblings: JsonBlock[];
}

export interface RuleContext extends BlockContext {
  kind?: GuideKind;
  /** The guide's first action unit, which may anchor itself. */
  firstAction?: ActionUnit['node'];
  /** `undefined` while the step index is not loaded. */
  verifiedSelectors: ReadonlySet<string> | undefined;
}

export interface Flag {
  blockId?: string;
  path?: string;
}

export interface BlockRule<B extends JsonBlock = JsonBlock> {
  code: string;
  /** `true` flags the block, an array flags sub-paths of it (`''` is the block itself). */
  check: (block: B, ctx: RuleContext) => boolean | string[];
  steer: string;
}

export interface GuideRule {
  code: string;
  check: (content: ContentJson, kind?: GuideKind) => Flag[];
  steer: string;
}

export interface BlockSuite {
  name: string;
  appliesTo: ReadonlySet<BlockType>;
  rules: BlockRule[];
}

export interface GuideSuite {
  name: string;
  appliesTo: SuiteScope;
  rules: GuideRule[];
}

interface SuiteFn {
  <T extends BlockType>(
    name: string,
    appliesTo: readonly T[],
    rules: Array<BlockRule<Extract<JsonBlock, { type: T }>>>
  ): BlockSuite;
  (name: string, appliesTo: SuiteScope, rules: GuideRule[]): GuideSuite;
}

export const suite = ((name: string, appliesTo: readonly BlockType[] | SuiteScope, rules: unknown[]) =>
  typeof appliesTo === 'string'
    ? { name, appliesTo, rules }
    : { name, appliesTo: new Set<BlockType>(appliesTo), rules }) as SuiteFn;

export interface BlockEntry extends BlockContext {
  block: JsonBlock;
  path: string;
}

export function* walk(blocks: unknown, prefix = 'blocks', ancestors: JsonBlock[] = []): Generator<BlockEntry> {
  if (!Array.isArray(blocks)) {
    return;
  }
  const siblings = blocks as JsonBlock[];
  for (let index = 0; index < siblings.length; index++) {
    const block = siblings[index];
    if (typeof block !== 'object' || block === null) {
      continue;
    }
    const path = `${prefix}[${index}]`;
    yield { block, path, parent: ancestors[ancestors.length - 1], ancestors, index, siblings };
    for (const key of CONTAINER_CHILD_KEYS[block.type] ?? []) {
      yield* walk((block as unknown as Record<string, unknown>)[key], `${path}.${key}`, [...ancestors, block]);
    }
  }
}

export interface ActionUnit {
  path: string;
  node: Record<string, unknown>;
}

/** The blocks that carry an action: an interactive block itself, or each step of a multistep or guided block. */
export function actionUnits(block: JsonBlock): ActionUnit[] {
  if (block.type === 'multistep' || block.type === 'guided') {
    return (Array.isArray(block.steps) ? block.steps : []).map((step, i) => ({
      path: `steps[${i}]`,
      node: step as unknown as Record<string, unknown>,
    }));
  }
  return [{ path: '', node: block as unknown as Record<string, unknown> }];
}

export const ACTION_BLOCK_TYPES: ReadonlySet<string> = new Set(['interactive', 'multistep', 'guided']);

export const isAnchorAction = (unit: ActionUnit): boolean =>
  ['navigate', 'highlight'].includes(String(unitField(unit, 'action')));

/** The first action unit in document order, with the block holding it. */
export function firstActionUnit(
  content: ContentJson
): { unit: ActionUnit; block: JsonBlock; path: string; ancestors: JsonBlock[] } | undefined {
  for (const { block, path, ancestors } of walk(content.blocks)) {
    const [unit] = ACTION_BLOCK_TYPES.has(block.type) ? actionUnits(block) : [];
    if (unit) {
      return { unit, block, path, ancestors };
    }
  }
  return undefined;
}

export const unitField = (unit: ActionUnit, key: string): unknown => readJsonGuideAliasedField(unit.node, key);

export const joinPath = (...parts: string[]): string => parts.filter(Boolean).join('.');

const hasOnPageRequirement = (node: object): boolean => {
  const requirements = (node as { requirements?: unknown }).requirements;
  return Array.isArray(requirements) && requirements.some((r) => typeof r === 'string' && r.startsWith('on-page:'));
};

/** The section config a conditional applies to the branch holding `child`. */
function branchConfig(conditional: JsonBlock, child: JsonBlock): object | undefined {
  const { display, whenTrue, whenTrueSectionConfig, whenFalse, whenFalseSectionConfig } = conditional as {
    display?: string;
    whenTrue?: unknown;
    whenTrueSectionConfig?: object;
    whenFalse?: unknown;
    whenFalseSectionConfig?: object;
  };
  if (display !== 'section') {
    return undefined;
  }
  if (Array.isArray(whenTrue) && whenTrue.includes(child)) {
    return whenTrueSectionConfig;
  }
  return Array.isArray(whenFalse) && whenFalse.includes(child) ? whenFalseSectionConfig : undefined;
}

export function hasOnPage(unit: ActionUnit, block: JsonBlock, ancestors: JsonBlock[]): boolean {
  const chain = [...ancestors, block];
  const configs = chain.flatMap((node, i) => {
    const child = chain[i + 1];
    const config = node.type === 'conditional' && child ? branchConfig(node, child) : undefined;
    return config ? [config] : [];
  });
  return [unit.node, ...chain, ...configs].some(hasOnPageRequirement);
}
