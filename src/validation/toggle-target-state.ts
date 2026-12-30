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
const OPEN_CONTROL_PATTERN = /\[\s*aria-(expanded|pressed)\s*[\^$*~|]?=\s*true\b/i;
const QUOTED_VALUE_PATTERN = /"([^"]*)"|'([^']*)'/g;
const COMBINATOR_PATTERN = /[\s>+~,]+(?![^[]*\])/;
const PSEUDO_CLASS_ARGUMENT_PATTERN = /(:is|:where)?\(([^()]*)\)/gi;
const TOGGLE_LABEL_PATTERN = /aria-label\s*[\^*~|]?=\s*["']?\s*(expand|collapse|toggle)\b/i;
const QUERY_ROW_PATTERN = /query row["'\])\s]*$/i;

export function looksLikeToggleTarget(reftarget: string): boolean {
  return (
    TOGGLE_STATE_ATTRIBUTE_PATTERN.test(reftarget) ||
    TOGGLE_LABEL_PATTERN.test(reftarget) ||
    QUERY_ROW_PATTERN.test(reftarget)
  );
}

function resolvePseudoClassArguments(selector: string): string {
  const shorter = selector.replace(PSEUDO_CLASS_ARGUMENT_PATTERN, (_, sameElement?: string, argument = '') => {
    const ownSelector = argument.trim();
    return sameElement && !COMBINATOR_PATTERN.test(ownSelector) ? ownSelector : '';
  });
  return shorter === selector ? selector : resolvePseudoClassArguments(shorter);
}

function clickedElementSelector(reftarget: string): string {
  const unquoted = reftarget.replace(QUOTED_VALUE_PATTERN, (_, double?: string, single?: string) =>
    (double ?? single ?? '').replace(/[^\w-]/g, '_')
  );
  return resolvePseudoClassArguments(unquoted.trim()).split(COMBINATOR_PATTERN).at(-1) ?? '';
}

function suggestedTargetState(reftarget: string): string {
  const clicked = clickedElementSelector(reftarget);
  const openAttribute = OPEN_CONTROL_PATTERN.exec(clicked)?.[1];
  if (openAttribute) {
    return `aria-${openAttribute.toLowerCase()}:false`;
  }
  const attribute = (TOGGLE_STATE_ATTRIBUTE_PATTERN.exec(clicked) ??
    TOGGLE_STATE_ATTRIBUTE_PATTERN.exec(reftarget))?.[1];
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
    message: `This ${action} step targets a control that opens and closes. Section recovery can only reopen it if the step says which state it leaves the control in, for example \`"targetstate": "${suggestedTargetState(reftarget)}"\`.`,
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
