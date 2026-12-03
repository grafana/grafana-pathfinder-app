import type { JsonBlock } from '../../../../types/json-guide.types';
import { firstActionUnit, hasOnPage, isAnchorAction, suite, walk, type Flag } from './suite';

const H2_LINE = /^##\s/m;

export const MIN_SECTION_STEPS = 2;
export const MAX_CALLOUTS_PER_TOPIC = 1;

/** Leaf steps, seeing through the wrappers a section may hold: a conditional counts its larger branch. */
const stepCount = (blocks: JsonBlock[] | undefined): number =>
  (blocks ?? []).reduce((total, block) => {
    if (block.type === 'conditional') {
      return total + Math.max(stepCount(block.whenTrue), stepCount(block.whenFalse));
    }
    return total + (block.type === 'assistant' ? stepCount(block.blocks) : 1);
  }, 0);

/** Callouts counted per topic: a section (or display:'section' conditional) is its own topic, another conditional continues with its larger branch. */
function scanTopics(blocks: unknown, prefix: string, start: number, resets: boolean, flags: Flag[]): number {
  let count = start;
  (Array.isArray(blocks) ? (blocks as JsonBlock[]) : []).forEach((block, i) => {
    const path = `${prefix}[${i}]`;
    if (block.type === 'markdown' && resets && H2_LINE.test(block.content)) {
      count = 0;
    } else if (block.type === 'callout' && ++count > MAX_CALLOUTS_PER_TOPIC) {
      flags.push({ blockId: block.id, path });
    } else if (block.type === 'section') {
      scanTopics(block.blocks, `${path}.blocks`, 0, true, flags);
    } else if (block.type === 'conditional' && block.display === 'section') {
      scanTopics(block.whenTrue, `${path}.whenTrue`, 0, true, flags);
      scanTopics(block.whenFalse, `${path}.whenFalse`, 0, true, flags);
    } else if (block.type === 'conditional') {
      count = Math.max(
        scanTopics(block.whenTrue, `${path}.whenTrue`, count, false, flags),
        scanTopics(block.whenFalse, `${path}.whenFalse`, count, false, flags)
      );
    } else if (block.type === 'assistant' || block.type === 'collapsible') {
      count = scanTopics(block.blocks, `${path}.blocks`, count, false, flags);
    }
  });
  return count;
}

export const GUIDE_SUITE = suite('guide', 'guide', [
  {
    code: 'CLOSING_SUMMARY',
    check: (content) => {
      const blocks = content.blocks ?? [];
      const last = blocks[blocks.length - 1];
      return last?.type === 'markdown'
        ? []
        : [{ blockId: last?.id, path: `blocks[${Math.max(blocks.length - 1, 0)}]` }];
    },
    steer: 'End the guide with a top-level `markdown` block summarizing what the reader now knows, with next steps.',
  },
  {
    code: 'SMALL_SECTION',
    check: (content, kind) => {
      const flags: Flag[] = [];
      for (const { block, path } of walk(content.blocks)) {
        if (block.type !== 'section' || !Array.isArray(block.blocks)) {
          continue;
        }
        const body =
          kind !== 'reference' && block.blocks[0]?.type === 'markdown' ? block.blocks.slice(1) : block.blocks;
        if (stepCount(body) < MIN_SECTION_STEPS) {
          flags.push({ blockId: block.id, path });
        }
      }
      return flags;
    },
    steer: `Give each section at least ${MIN_SECTION_STEPS} steps besides its lead-in, or make the lone action a top-level block and carry the section's requirements onto it.`,
  },
  {
    code: 'CALLOUTS_PER_TOPIC',
    check: (content) => {
      const flags: Flag[] = [];
      scanTopics(content.blocks, 'blocks', 0, true, flags);
      return flags;
    },
    steer: `Keep to ${MAX_CALLOUTS_PER_TOPIC} callout per topic (a section, a conditional shown as a section, or the text between \`##\` headings); merge or drop the extra.`,
  },
  {
    code: 'UNANCHORED_FIRST_STEP',
    check: (content) => {
      const first = firstActionUnit(content);
      return !first || isAnchorAction(first.unit) || hasOnPage(first.unit, first.block, first.ancestors)
        ? []
        : [{ blockId: first.block.id, path: first.path }];
    },
    steer:
      'Anchor the first interactive step with an `on-page:/path` requirement or a `navigate` step. A permanent screen fixture present on every page (nav menu, app chrome) needs no navigate; keep this hint with a reason if that is the first target. Page-specific steps with neither a navigate nor an on-page are the bug.',
  },
]);
