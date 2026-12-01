import type { ContentJson } from '../../../../types/package.types';
import { buildAttention, trackWarnings } from '../attention';
import type { QualityHints } from '../quality-hints';

const content = {
  id: 'g',
  title: 'G',
  blocks: [
    { type: 'markdown', id: 'intro', content: 'x' },
    { type: 'section', id: 'sec', blocks: [{ type: 'multistep', id: 'ms', content: 'y', steps: [{}, {}] }] },
  ],
} as unknown as ContentJson;

const hints = (blocks: QualityHints['blocks']): QualityHints => ({ guide: [], blocks });

describe('attention', () => {
  describe('trackWarnings', () => {
    const op = (operation: string, opts: Record<string, unknown>, touched?: string) => ({ operation, opts, touched });
    const empty = { id: 'g', title: 'G', blocks: [] } as unknown as ContentJson;

    it('locates an op warning on its block and writes its path in the hint format', () => {
      const located = trackWarnings([], op('add-step', {}, 'ms'), undefined, content, [
        { code: 'A', message: 'm', path: 'blocks[1].blocks[0].steps[1]/reftarget' },
        { code: 'B', message: 'm', path: '<id:ms>/content' },
        { code: 'C', message: 'm' },
      ]);
      expect(located.map(({ blockId, path }) => ({ blockId, path }))).toEqual([
        { blockId: 'ms', path: 'blocks[1].blocks[0].steps[1].reftarget' },
        { blockId: 'ms', path: 'blocks[1].blocks[0].content' },
        { blockId: 'ms', path: undefined },
      ]);
      const bare = trackWarnings([], op('add-block', {}, 'intro'), undefined, content, [
        { code: 'D', message: 'm', path: 'src' },
      ]);
      expect(bare[0]).toEqual(expect.objectContaining({ blockId: 'intro', path: 'blocks[0].src' }));
    });

    it('drops the warnings of a removed subtree and renumbers later siblings', () => {
      const warning = (blockId: string, path: string) => ({ blockId, path, code: 'W', message: 'm' });
      const after = { ...content, blocks: [content.blocks[1]] } as ContentJson;
      const tracked = trackWarnings(
        [
          warning('intro', 'blocks[0].src'),
          warning('ms', 'blocks[1].blocks[0].content'),
          warning('blocks[1].blocks[1]', 'blocks[1].blocks[1].src'),
        ],
        op('remove-block', { id: 'intro' }),
        content,
        after,
        []
      );
      expect(tracked.map(({ blockId, path }) => ({ blockId, path }))).toEqual([
        { blockId: 'ms', path: 'blocks[0].blocks[0].content' },
      ]);
    });

    it('keeps a guide-level warning when the removed subtree has an id-less block', () => {
      const before = {
        id: 'g',
        title: 'G',
        blocks: [{ type: 'section', id: 'sec', blocks: [{ type: 'markdown', content: 'x' }] }],
      } as unknown as ContentJson;
      const tracked = trackWarnings(
        [
          { code: 'GUIDE', message: 'm' },
          { blockId: 'blocks[0].blocks[0]', path: 'blocks[0].blocks[0].src', code: 'CHILD', message: 'm' },
        ],
        op('remove-block', { id: 'sec' }),
        before,
        empty,
        []
      );
      expect(tracked.map(({ code }) => code)).toEqual(['GUIDE']);
    });

    it('keeps and renumbers blocks[10] when blocks[1] is removed', () => {
      const wide = {
        ...empty,
        blocks: Array.from({ length: 12 }, (_, i) => ({ type: 'markdown', id: `b${i}`, content: 'x' })),
      } as unknown as ContentJson;
      const after = { ...wide, blocks: wide.blocks.filter((_, i) => i !== 1) } as ContentJson;
      const tracked = trackWarnings(
        [{ blockId: 'blocks[10]', path: 'blocks[10].src', code: 'W', message: 'm' }],
        op('remove-block', { id: 'b1' }),
        wide,
        after,
        []
      );
      expect(tracked.map(({ blockId, path }) => ({ blockId, path }))).toEqual([
        { blockId: 'blocks[9]', path: 'blocks[9].src' },
      ]);
    });

    it('drops the warnings on fields an edit set, and keeps those on other fields', () => {
      const warning = (path: string) => ({ blockId: 'intro', path, code: 'W', message: 'm' });
      const tracked = trackWarnings(
        [warning('blocks[0].content'), warning('blocks[0].src')],
        op('edit-block', { id: 'intro', content: 'plain' }),
        undefined,
        content,
        []
      );
      expect(tracked.map(({ path }) => path)).toEqual(['blocks[0].src']);
    });

    it('drops warnings whose block no longer exists', () => {
      expect(
        trackWarnings([{ blockId: 'gone', code: 'W', message: 'm' }], op('add-block', {}), undefined, empty, [])
      ).toEqual([]);
    });
  });

  it('keeps same-code items with different paths and collapses identical ones', () => {
    const warning = (path: string) => ({ blockId: 'ms', code: 'UNVERIFIED_SELECTOR', message: 'm', path });
    const attention = buildAttention(
      [
        warning('blocks[1].blocks[0].steps[0].reftarget'),
        warning('blocks[1].blocks[0].steps[1].reftarget'),
        warning('blocks[1].blocks[0].steps[1].reftarget'),
      ],
      undefined,
      content
    );
    expect(attention.map((item) => item.path)).toEqual([
      'blocks[1].blocks[0].steps[0].reftarget',
      'blocks[1].blocks[0].steps[1].reftarget',
    ]);
  });

  it('keeps a warning and a hint of different paths, omitting an absent path', () => {
    const attention = buildAttention(
      [{ blockId: 'intro', code: 'C', message: 'warn' }],
      hints([{ blockId: 'intro', path: 'blocks[0]', code: 'C', steer: 'hint' }]),
      content
    );
    expect(attention).toHaveLength(2);
    expect(attention[0]).not.toHaveProperty('path');
  });

  it('collapses a warning and a hint with the same block, code and path', () => {
    const attention = buildAttention(
      [{ blockId: 'intro', path: 'blocks[0].content', code: 'C', message: 'warn' }],
      hints([{ blockId: 'intro', path: 'blocks[0].content', code: 'C', steer: 'hint' }]),
      content
    );
    expect(attention).toEqual([{ blockId: 'intro', path: 'blocks[0].content', code: 'C', message: 'warn' }]);
  });

  it('orders by guide position, guide-level items first', () => {
    const attention = buildAttention(
      [
        { blockId: 'ms', code: 'A', message: 'a' },
        { blockId: 'intro', code: 'B', message: 'b' },
        { code: 'G', message: 'g' },
      ],
      undefined,
      content
    );
    expect(attention.map((item) => item.code)).toEqual(['G', 'B', 'A']);
  });
});
