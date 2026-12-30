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
const TRUE_VALUE_PATTERN = /^\s*[\^$*~|]?=\s*["']?\s*true\b/i;
const OPEN_NEGATION_PATTERN = /:not\([^)]*$/i;
const TOGGLE_LABEL_PATTERN = /aria-label\s*[\^*~|]?=\s*["']?\s*(expand|collapse|toggle)\b/i;
const QUERY_ROW_PATTERN = /query row["'\])\s]*$/i;

export function looksLikeToggleTarget(reftarget: string): boolean {
  return (
    TOGGLE_STATE_ATTRIBUTE_PATTERN.test(reftarget) ||
    TOGGLE_LABEL_PATTERN.test(reftarget) ||
    QUERY_ROW_PATTERN.test(reftarget)
  );
}

function suggestedTargetState(reftarget: string): string {
  const match = TOGGLE_STATE_ATTRIBUTE_PATTERN.exec(reftarget);
  const attribute = match?.[1]?.toLowerCase();
  if (!match || !attribute) {
    return 'true';
  }
  const selectsOpenControl =
    attribute !== 'selected' &&
    TRUE_VALUE_PATTERN.test(reftarget.slice(match.index + match[0].length)) &&
    !OPEN_NEGATION_PATTERN.test(reftarget.slice(0, match.index));
  return `aria-${attribute}:${!selectsOpenControl}`;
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
