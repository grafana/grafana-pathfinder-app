import {
  isConditionalBlock,
  isInteractiveBlock,
  type JsonBlock,
  type JsonGuide,
  type JsonInteractiveBlock,
} from '../types/json-guide.types';

export interface ToggleTargetStateIssue {
  message: string;
  path: Array<string | number>;
}

const TOGGLE_STATE_ATTRIBUTE_PATTERN = /\baria-(expanded|selected|pressed)\b/i;
const EXACT_TRUE_PATTERN = /\[\s*([\w-]+)\s*[\^$*~|]?=\s*true\s*(?:[is]\s*)?\]/gi;
const CASE_INSENSITIVE_FLAG_PATTERN = /i\s*\]$/i;
const OPEN_STATE_ATTRIBUTES = ['aria-expanded', 'aria-pressed'];
const QUOTED_VALUE_PATTERN = /"([^"]*)"|'([^']*)'/g;
const COMBINATOR_PATTERN = /[\s>+~]/;
const SIBLING_PATTERN = /^\s*[+~]/;
const FUNCTIONAL_PSEUDO_CLASS_PATTERN = /^([\w-]+)\((.*)\)([^)]*)$/s;
const TOGGLE_LABEL_PATTERN = /aria-label\s*[\^*~|]?=\s*["']?\s*(expand|collapse|toggle)\b/i;
const QUERY_ROW_PATTERN = /query row["'\])\s]*$/i;

export function looksLikeToggleTarget(reftarget: string): boolean {
  return (
    TOGGLE_STATE_ATTRIBUTE_PATTERN.test(reftarget) ||
    TOGGLE_LABEL_PATTERN.test(reftarget) ||
    QUERY_ROW_PATTERN.test(reftarget)
  );
}

interface StateSelectors {
  own: string;
  descendants: string;
}

function splitAtTopLevel(selector: string, separator: RegExp): string[] {
  const { parts } = [...selector].reduce(
    ({ parts, depth }, char) => {
      if (depth === 0 && separator.test(char)) {
        return { parts: [...parts, ''], depth };
      }
      const nextDepth = depth + (/[([]/.test(char) ? 1 : /[)\]]/.test(char) ? -1 : 0);
      return { parts: [...parts.slice(0, -1), `${parts[parts.length - 1]}${char}`], depth: nextDepth };
    },
    { parts: [''], depth: 0 }
  );
  return parts.map((part) => part.trim()).filter(Boolean);
}

function mergeStates(states: StateSelectors[]): StateSelectors {
  return {
    own: states.map((state) => state.own).join(' '),
    descendants: states.map((state) => state.descendants).join(' '),
  };
}

function readClickedElement(selector: string): StateSelectors {
  const compounds = splitAtTopLevel(selector, COMBINATOR_PATTERN);
  return readCompound(compounds[compounds.length - 1] ?? '');
}

function readDescendants(selector: string): string {
  if (SIBLING_PATTERN.test(selector)) {
    return '';
  }
  const { own, descendants } = mergeStates(splitAtTopLevel(selector, COMBINATOR_PATTERN).map(readCompound));
  return `${own} ${descendants}`;
}

function readCompound(compound: string): StateSelectors {
  return mergeStates(
    splitAtTopLevel(compound, /:/).map((piece) => {
      const [, name, argument = '', rest = ''] = FUNCTIONAL_PSEUDO_CLASS_PATTERN.exec(piece) ?? [];
      if (!name) {
        return { own: piece, descendants: '' };
      }
      const selectors = splitAtTopLevel(argument, /,/);
      switch (name.toLowerCase()) {
        case 'is':
        case 'where':
          return mergeStates([...selectors.map(readClickedElement), { own: rest, descendants: '' }]);
        case 'has':
          return { own: rest, descendants: selectors.map(readDescendants).join(' ') };
        default:
          return { own: rest, descendants: '' };
      }
    })
  );
}

function openAttributes(selector: string): string[] {
  return [...selector.matchAll(EXACT_TRUE_PATTERN)]
    .filter(([match]) => match.includes('true') || CASE_INSENSITIVE_FLAG_PATTERN.test(match))
    .map(([, attribute = '']) => attribute.toLowerCase())
    .filter((attribute) => OPEN_STATE_ATTRIBUTES.includes(attribute));
}

function openAttribute({ own, descendants }: StateSelectors): string | undefined {
  return (
    openAttributes(own)[0] ??
    openAttributes(descendants).find((attribute) => !own.toLowerCase().includes(`[${attribute}`))
  );
}

function suggestedTargetState(reftarget: string): string {
  const unquoted = reftarget.replace(QUOTED_VALUE_PATTERN, (_, double?: string, single?: string) =>
    (double ?? single ?? '').replace(/[^\w-]/g, '_')
  );
  const clicked = splitAtTopLevel(unquoted, /,/).map(readClickedElement);
  const open = clicked.map(openAttribute).find(Boolean);
  if (open) {
    return `${open}:false`;
  }
  const { own, descendants } = mergeStates(clicked);
  const attribute = [own, descendants, reftarget]
    .map((selector) => TOGGLE_STATE_ATTRIBUTE_PATTERN.exec(selector)?.[1])
    .find(Boolean);
  return attribute ? `aria-${attribute.toLowerCase()}:true` : 'true';
}

function checkInteractiveBlock(
  block: JsonInteractiveBlock,
  path: Array<string | number>
): ToggleTargetStateIssue | undefined {
  const action = block.action ?? block.targetAction;
  if (action !== 'button' && action !== 'highlight') {
    return undefined;
  }
  const reftarget = block.reftarget ?? block.refTarget;
  if (!reftarget || !looksLikeToggleTarget(reftarget)) {
    return undefined;
  }
  const targetstate = block.targetstate ?? block.targetState;
  if (targetstate !== undefined && String(targetstate).trim() !== '') {
    return undefined;
  }
  return {
    message: `This ${action} step targets a control that opens and closes. Section recovery can only restore it if the step says which state it leaves the control in, for example \`"targetstate": "${suggestedTargetState(reftarget)}"\`.`,
    path: [...path, 'targetstate'],
  };
}

function checkBlocks(blocks: readonly JsonBlock[], base: Array<string | number>): ToggleTargetStateIssue[] {
  return blocks.flatMap((block, i) => {
    const path = [...base, i];
    const own = isInteractiveBlock(block) ? checkInteractiveBlock(block, path) : undefined;
    const issues = own ? [own] : [];
    if ('blocks' in block && Array.isArray(block.blocks)) {
      issues.push(...checkBlocks(block.blocks, [...path, 'blocks']));
    }
    if (isConditionalBlock(block)) {
      issues.push(...checkBlocks(block.whenTrue ?? [], [...path, 'whenTrue']));
      issues.push(...checkBlocks(block.whenFalse ?? [], [...path, 'whenFalse']));
    }
    return issues;
  });
}

export function findTogglesWithoutTargetState(guide: JsonGuide): ToggleTargetStateIssue[] {
  return checkBlocks(guide.blocks, ['blocks']);
}
