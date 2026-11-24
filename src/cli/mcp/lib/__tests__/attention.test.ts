import type { ContentJson } from '../../../../types/package.types';
import { blockKeys, buildAttention, hintPath, ownerBlockId } from '../attention';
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
  it('lists block ids and positional paths', () => {
    expect(blockKeys(content)).toEqual(
      new Set(['blocks[0]', 'intro', 'blocks[1]', 'sec', 'blocks[1].blocks[0]', 'ms'])
    );
  });

  it('resolves the owning block of a warning path', () => {
    expect(ownerBlockId(content, '<id:ms>/reftarget')).toBe('ms');
    expect(ownerBlockId(content, 'blocks[1].blocks[0].steps[1]/reftarget')).toBe('ms');
    expect(ownerBlockId(content, 'src')).toBeUndefined();
  });

  it('writes warning paths in the hint format', () => {
    expect(hintPath(content, 'blocks[1].blocks[0].steps[1]/reftarget', 'ms')).toBe(
      'blocks[1].blocks[0].steps[1].reftarget'
    );
    expect(hintPath(content, '<id:ms>/content', 'ms')).toBe('blocks[1].blocks[0].content');
    expect(hintPath(content, 'src', 'intro')).toBe('blocks[0].src');
    expect(hintPath(content, 'src', undefined)).toBe('src');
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

  it('collapses a warning and a hint of the same code, block and path, and omits an absent path', () => {
    const attention = buildAttention(
      [{ blockId: 'intro', code: 'C', message: 'warn' }],
      hints([{ blockId: 'intro', path: 'blocks[0]', code: 'C', steer: 'hint' }]),
      content
    );
    expect(attention).toHaveLength(2);
    expect(attention[0]).not.toHaveProperty('path');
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
