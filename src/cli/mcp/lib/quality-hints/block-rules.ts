import type { JsonBlock } from '../../../../types/json-guide.types';
import { conditionAlternatives } from '../../../../types/requirements.types';
import { containsSelector } from '../../../utils/step-index/normalize-selector';
import {
  actionUnits,
  ACTION_BLOCK_TYPES,
  hasOnPage,
  joinPath,
  suite,
  unitField,
  type ActionUnit,
  type BlockRule,
  type BlockSuite,
  type RuleContext,
} from './suite';

export const MAX_PARAGRAPH_WORDS = 130;
export const MAX_PLAIN_PARAGRAPH_RUN = 3;

const ACTION_BLOCKS = [...ACTION_BLOCK_TYPES] as ['interactive', 'multistep', 'guided'];
const VISUAL_BLOCKS: ReadonlySet<string> = new Set(['callout', 'divider', 'image', 'video']);
const PLACEHOLDER_REFTARGET = /TODO-/;
const PLACEHOLDER_LEAD = '**⚠️ TODO:';
const TRANSLATED_TARGET = /placeholder=|title=|:contains\(|:text\(/;
const EXTERNAL_URL = /^https?:\/\//;
const PLAIN_TEXT_TARGET = /^[A-Z][^#.[\]:>=*~+()]*$/;
const NUMBERED_TITLE = /^\s*(?:\d+\s*[.)]|step\s*\d+)/i;
const SENTENCE_START_VERB =
  /^\W*(?:click|select|enter|type|set|open|choose|switch|toggle|fill|pick|check|expand|add)\b/i;
const BOLD_LABEL = /\*\*[^*]+\*\*/;
const STATE_CHANGING = /\b(?:save|create)\b/i;
const FENCE_OPEN = /^[ \t]*(?:```|~~~)/m;
const EDITOR_LEAD_IN = /\b(?:enter|type|paste|write)\b[^.]{0,200}\b(?:query|code|expression|editor)\b/i;
const STYLED_HTML = /<[a-z][^>]{0,200}\s(?:class|style)\s*=/i;
const INLINE_CODE = /`[^`\n]*`/g;

type MarkdownChunk =
  { kind: 'plain' | 'heading' | 'list' | 'table' | 'quote'; text: string } | { kind: 'fence'; lang: string };

const lineKind = (line: string): Exclude<MarkdownChunk['kind'], 'fence'> => {
  if (/^#{1,6}\s/.test(line)) {
    return 'heading';
  }
  if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) {
    return 'list';
  }
  if (line.trimStart().startsWith('|')) {
    return 'table';
  }
  return line.trimStart().startsWith('>') ? 'quote' : 'plain';
};

const LAZY_CONTINUATION: ReadonlySet<string> = new Set(['plain', 'list', 'quote']);

function markdownChunks(content: unknown): MarkdownChunk[] {
  const chunks: MarkdownChunk[] = [];
  let open: { kind: Exclude<MarkdownChunk['kind'], 'fence'>; lines: string[] } | undefined;
  let fenceOpener: { char: string; length: number } | undefined;
  const flush = () => {
    if (open) {
      chunks.push({ kind: open.kind, text: open.lines.join('\n') });
      open = undefined;
    }
  };
  for (const line of typeof content === 'string' ? content.split('\n') : []) {
    const fence = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(line);
    if (fenceOpener) {
      const closer = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (closer && closer[0] === fenceOpener.char && closer.length >= fenceOpener.length) {
        fenceOpener = undefined;
      }
    } else if (fence) {
      flush();
      fenceOpener = { char: fence[1]![0]!, length: fence[1]!.length };
      chunks.push({ kind: 'fence', lang: fence[2] ?? '' });
    } else if (line.trim() === '') {
      flush();
    } else {
      const kind = lineKind(line);
      if (open && (kind === open.kind || (kind === 'plain' && LAZY_CONTINUATION.has(open.kind)))) {
        open.lines.push(line);
      } else {
        flush();
        open = { kind, lines: [line] };
      }
    }
  }
  flush();
  return chunks;
}

const unitPaths = (block: JsonBlock, flagged: (unit: ActionUnit) => boolean): string[] =>
  actionUnits(block)
    .filter(flagged)
    .map((unit) => unit.path);

const actionOf = (unit: ActionUnit) => unitField(unit, 'action');
const reftargetOf = (unit: ActionUnit) => {
  const value = unitField(unit, 'reftarget');
  return typeof value === 'string' ? value : '';
};

const isSectionLike = (block: JsonBlock | undefined) =>
  block?.type === 'section' || (block?.type === 'conditional' && block.display === 'section');

const inSection = (ctx: RuleContext) => ctx.ancestors.some(isSectionLike);

const proseText = (content: unknown) =>
  markdownChunks(content)
    .flatMap((chunk) => (chunk.kind === 'fence' ? [] : [chunk.text.replace(INLINE_CODE, '')]))
    .join('\n');

const actionRules: BlockRule[] = [
  {
    code: 'NOOP_STEP',
    check: (block, ctx) =>
      block.type === 'interactive' && !inSection(ctx) ? unitPaths(block, (unit) => actionOf(unit) === 'noop') : [],
    steer:
      'An unnumbered `noop` has no step to number; replace it with a `markdown` block describing what the reader would do.',
  },
  {
    code: 'MISSING_ON_PAGE',
    check: (block, ctx) =>
      unitPaths(
        block,
        (unit) =>
          !['navigate', 'noop', 'popout'].includes(String(actionOf(unit))) &&
          unit.node !== ctx.firstAction &&
          !hasOnPage(unit, block, ctx.ancestors)
      ),
    steer: 'Add an `on-page:/path` entry to the step `requirements`.',
  },
  {
    code: 'MISSING_VERIFY',
    check: (block) =>
      unitPaths(block, (unit) => {
        if (block.type !== 'interactive' || unitField(unit, 'doIt') === false) {
          return false;
        }
        const action = actionOf(unit);
        if (unitField(unit, 'verify') || PLACEHOLDER_REFTARGET.test(reftargetOf(unit))) {
          return false;
        }
        const text = action === 'button' ? [unit.node.content, reftargetOf(unit)] : [unit.node.content];
        return (
          (action === 'navigate' && !EXTERNAL_URL.test(reftargetOf(unit))) ||
          ((action === 'button' || action === 'highlight') &&
            text.some((t) => typeof t === 'string' && STATE_CHANGING.test(t)))
        );
      }),
    steer:
      "Add `verify` (e.g. `on-page:/path` for a step that navigates) so the next step can't run against a half-finished action.",
  },
];

const placeholderUnresolvedRule: BlockRule = {
  code: 'PLACEHOLDER_UNRESOLVED',
  check: (block) =>
    actionUnits(block)
      .filter((unit) => PLACEHOLDER_REFTARGET.test(reftargetOf(unit)))
      .map((unit) => joinPath(unit.path, 'reftarget')),
  steer:
    'Placeholder selector. Do not keep this until a further search comes back empty: look for the step in the procedures you already have, including steps labelled differently (a "Save" step may be your "Save rule and exit"); fetch the result\'s `nextProcedure` and `previousProcedure` with pathfinder_find_steps `procedureId`; and search again in the words Grafana\'s UI uses. Keep it only if all of these find nothing (skip this search in a reference guide), and name what you tried in the keep reason.',
};

const blockLeadOf = (block: JsonBlock) => {
  const text = (block as { content?: unknown }).content;
  return typeof text === 'string' ? text.trimStart() : '';
};

const hasNoSteps = (block: JsonBlock) =>
  (block.type === 'multistep' || block.type === 'guided') && (block.steps ?? []).length === 0;

const hasPlaceholder = (block: JsonBlock) =>
  actionUnits(block).some((unit) => PLACEHOLDER_REFTARGET.test(reftargetOf(unit)));

// Multistep never renders step descriptions, so the lead lives in the content of the block that holds the step.
const leadRules: BlockRule[] = [
  {
    code: 'PLACEHOLDER_LEAD_MISSING',
    check: (block) => (hasPlaceholder(block) && !blockLeadOf(block).startsWith(PLACEHOLDER_LEAD) ? ['content'] : []),
    steer:
      "Start the block's `content` with `**⚠️ TODO: add the selector for <target>**` (for a `multistep` or `guided` step, this block's `content`).",
  },
  {
    code: 'PLACEHOLDER_LEAD_ORPHANED',
    check: (block) =>
      !hasPlaceholder(block) && blockLeadOf(block).startsWith(PLACEHOLDER_LEAD) && !hasNoSteps(block)
        ? ['content']
        : [],
    steer:
      "No step in this block has a `TODO-` selector any more but its `content` still starts with the TODO lead. Remove the lead so it doesn't reach learners.",
  },
];

const isTextTarget = (unit: ActionUnit) => {
  const target = reftargetOf(unit);
  return TRANSLATED_TARGET.test(target) || (actionOf(unit) !== 'button' && PLAIN_TEXT_TARGET.test(target));
};

const isExemptTarget = (target: string) => !target || PLACEHOLDER_REFTARGET.test(target);

const textSelectorRule: BlockRule = {
  code: 'TEXT_SELECTOR',
  check: (block, ctx) =>
    actionUnits(block)
      .filter((unit) => {
        const target = reftargetOf(unit);
        return (
          !isExemptTarget(target) &&
          actionOf(unit) !== 'navigate' &&
          !target.startsWith('grafana:') &&
          !(ctx.verifiedSelectors && containsSelector(ctx.verifiedSelectors, target)) &&
          isTextTarget(unit)
        );
      })
      .map((unit) => joinPath(unit.path, 'reftarget')),
  steer:
    'Target a `grafana:` path or `data-testid` that pathfinder_find_steps returned, else a `TODO-` placeholder; keep it if the user gave it.',
};

const selectorNotVerifiedRule: BlockRule = {
  code: 'UNVERIFIED_SELECTOR',
  check: (block, ctx) =>
    ctx.verifiedSelectors === undefined
      ? []
      : actionUnits(block)
          .filter((unit) => {
            const target = reftargetOf(unit);
            return (
              !isExemptTarget(target) &&
              actionOf(unit) !== 'navigate' &&
              !isTextTarget(unit) &&
              !containsSelector(ctx.verifiedSelectors!, target)
            );
          })
          .map((unit) => joinPath(unit.path, 'reftarget')),
  steer:
    "This selector is unverified: it is not in the step index. Replace it with one from pathfinder_find_steps or a TODO- placeholder; keep it only if the user gave it or it is a find_steps selector adapted to the user's names.",
};

export const BLOCK_SUITES: BlockSuite[] = [
  suite('interactive, multistep and guided steps', ACTION_BLOCKS, actionRules),
  suite(
    'blocks with a reftarget',
    [...ACTION_BLOCKS, 'code-block'],
    [textSelectorRule, selectorNotVerifiedRule, placeholderUnresolvedRule, ...leadRules]
  ),
  suite(
    'multistep',
    ['multistep'],
    [
      {
        code: 'SINGLE_STEP_MULTISTEP',
        check: (block) => Array.isArray(block.steps) && block.steps.length === 1,
        steer: 'Replace the one-step block with an `interactive` block.',
      },
    ]
  ),
  suite(
    'markdown',
    ['markdown'],
    [
      {
        code: 'HTML_STYLING',
        check: (block) => STYLED_HTML.test(proseText(block.content)),
        steer: 'Remove the HTML and style with markdown headings, lists, tables, quotes and bold lead-ins.',
      },
      {
        code: 'LONG_PARAGRAPH',
        check: (block) =>
          markdownChunks(block.content).some(
            (chunk) => chunk.kind === 'plain' && chunk.text.split(/\s+/).length > MAX_PARAGRAPH_WORDS
          ),
        steer: `Split paragraphs over ${MAX_PARAGRAPH_WORDS} words under \`##\` headings, or use a list or table.`,
      },
      {
        code: 'PARAGRAPH_RUN',
        check: (block) => {
          let run = 0;
          return markdownChunks(block.content).some((chunk) => {
            run = chunk.kind === 'plain' ? run + 1 : 0;
            return run > MAX_PLAIN_PARAGRAPH_RUN;
          });
        },
        steer: `Break up more than ${MAX_PLAIN_PARAGRAPH_RUN} plain paragraphs in a row with a heading, list, table, quote or code fence.`,
      },
      {
        code: 'PROSE_UI_STEP',
        check: (block, ctx) => {
          if (ctx.kind === 'reference' || !inSection(ctx) || typeof block.content !== 'string') {
            return false;
          }
          return block.content
            .split(/(?<=[.!?])\s+|\n+/)
            .some((sentence) => SENTENCE_START_VERB.test(sentence) && BOLD_LABEL.test(sentence));
        },
        steer:
          'This describes Grafana UI actions in prose. Make each one an interactive step with a placeholder selector where none is verified; keep it for a step in another tool or with no target.',
      },
      {
        code: 'EDITOR_CODE_IN_MARKDOWN',
        check: (block, ctx) => {
          const fence = typeof block.content === 'string' ? FENCE_OPEN.exec(block.content) : null;
          return (
            ctx.kind !== 'reference' &&
            inSection(ctx) &&
            fence !== null &&
            EDITOR_LEAD_IN.test((block.content as string).slice(0, fence.index))
          );
        },
        steer:
          'Code the reader types into a Grafana editor belongs in a `code-block` targeting that editor, not a fenced block in `markdown`.',
      },
      {
        code: 'CODE_FENCE_NO_LANG',
        check: (block) => markdownChunks(block.content).some((chunk) => chunk.kind === 'fence' && chunk.lang === ''),
        steer: 'Add a language tag to the opening code fence.',
      },
    ]
  ),
  suite(
    'html',
    ['html'],
    [
      {
        code: 'HTML_STYLING',
        check: () => true,
        steer: 'Replace the `html` block with `markdown`, `section`, `callout` or `divider` blocks.',
      },
    ]
  ),
  suite(
    'section',
    ['section'],
    [
      {
        code: 'NUMBERED_SECTION_TITLE',
        check: (block) => typeof block.title === 'string' && NUMBERED_TITLE.test(block.title),
        steer: 'Remove the number from the section title; the section numbers its own children.',
      },
      {
        code: 'ADJACENT_SECTIONS',
        check: (_block, ctx) => ctx.siblings[ctx.index + 1]?.type === 'section',
        steer:
          'Sections render as long vertical runs of steps, so two in a row read as one wall of steps with no visual break. Put a `markdown` block between them that recaps what the last section achieved and sets up the next. Sequential phases of one procedure are exactly where this bridge belongs; that is not a reason to keep them adjacent.',
      },
    ]
  ),
  suite(
    'conditional',
    ['conditional'],
    [
      {
        code: 'CONDITIONAL_NO_REFTARGET',
        check: (block) =>
          !block.reftarget &&
          (block.conditions ?? []).some((condition) =>
            conditionAlternatives(condition).some(({ requirement }) => requirement === 'exists-reftarget')
          ),
        steer:
          "An `exists-reftarget` condition checks the conditional's own `reftarget`, and this one has none, so the condition can never pass. Add the `reftarget` to test, or use `exists:<selector>` in the condition.",
      },
      {
        code: 'CONDITIONAL_EMPTY_BRANCHES',
        check: (block) => (block.whenTrue ?? []).length === 0 && (block.whenFalse ?? []).length === 0,
        steer: 'Both branches are empty, so this conditional never shows anything. Fill a branch or remove the block.',
      },
    ]
  ),
  suite(
    'visual blocks',
    ['callout', 'divider', 'image', 'video'],
    [
      {
        code: 'ADJACENT_VISUALS',
        check: (_block, ctx) => VISUAL_BLOCKS.has(ctx.siblings[ctx.index + 1]?.type ?? ''),
        steer: 'For two callouts, merge or drop one; otherwise put a short `markdown` paragraph between them.',
      },
    ]
  ),
];
