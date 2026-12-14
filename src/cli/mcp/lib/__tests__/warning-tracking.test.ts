import type { ContentJson } from '../../../../types/package.types';
import { trackWarnings } from '../warning-tracking';

const content = {
  id: 'g',
  title: 'G',
  blocks: [
    { type: 'markdown', id: 'intro', content: 'x' },
    { type: 'section', id: 'sec', blocks: [{ type: 'multistep', id: 'ms', content: 'y', steps: [{}, {}] }] },
  ],
} as unknown as ContentJson;

describe('trackWarnings', () => {
  const op = (operation: string, opts: Record<string, unknown>, touched?: string) => ({ operation, opts, touched });
  const empty = { id: 'g', title: 'G', blocks: [] } as unknown as ContentJson;

  it('locates an op warning on its block and keeps its path as the runner wrote it', () => {
    const located = trackWarnings([], op('add-step', {}, 'ms'), undefined, content, [
      { code: 'A', message: 'm', path: 'blocks[1].blocks[0].steps[1]/reftarget' },
      { code: 'B', message: 'm', path: '<id:ms>/content' },
      { code: 'C', message: 'm' },
    ]);
    expect(located.map(({ blockId, path }) => ({ blockId, path }))).toEqual([
      { blockId: 'ms', path: 'blocks[1].blocks[0].steps[1]/reftarget' },
      { blockId: 'ms', path: '<id:ms>/content' },
      { blockId: 'ms', path: undefined },
    ]);
    const bare = trackWarnings([], op('add-block', {}, 'intro'), undefined, content, [
      { code: 'D', message: 'm', path: 'src' },
    ]);
    expect(bare[0]).toEqual(expect.objectContaining({ blockId: 'intro', path: 'src' }));
  });

  it('drops the warnings of a removed subtree and renumbers later siblings', () => {
    const warning = (blockId: string, path: string) => ({ blockId, path, code: 'W', message: 'm' });
    const after = { ...content, blocks: [content.blocks[1]] } as ContentJson;
    const tracked = trackWarnings(
      [
        warning('intro', 'blocks[0]/src'),
        warning('ms', 'blocks[1].blocks[0]/content'),
        warning('blocks[1].blocks[1]', 'blocks[1].blocks[1]/src'),
      ],
      op('remove-block', { id: 'intro' }),
      content,
      after,
      []
    );
    expect(tracked.map(({ blockId, path }) => ({ blockId, path }))).toEqual([
      { blockId: 'ms', path: 'blocks[0].blocks[0]/content' },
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
        { blockId: 'blocks[0].blocks[0]', path: 'blocks[0].blocks[0]/src', code: 'CHILD', message: 'm' },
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
      [{ blockId: 'blocks[10]', path: 'blocks[10]/src', code: 'W', message: 'm' }],
      op('remove-block', { id: 'b1' }),
      wide,
      after,
      []
    );
    expect(tracked.map(({ blockId, path }) => ({ blockId, path }))).toEqual([
      { blockId: 'blocks[9]', path: 'blocks[9]/src' },
    ]);
  });

  it('drops the warnings on fields an edit set, and keeps those on other fields', () => {
    const warning = (path: string) => ({ blockId: 'intro', path, code: 'W', message: 'm' });
    const tracked = trackWarnings(
      [warning('blocks[0]/content'), warning('<id:intro>/content'), warning('blocks[0]/src')],
      op('edit-block', { id: 'intro', content: 'plain' }),
      undefined,
      content,
      []
    );
    expect(tracked.map(({ path }) => path)).toEqual(['blocks[0]/src']);
  });

  it('drops a bare-path warning on the edited block for a field the edit set, and keeps other blocks', () => {
    const bare = (blockId: string) => ({ blockId, path: 'reftarget', code: 'W', message: 'm' });
    const tracked = trackWarnings(
      [bare('intro'), bare('ms')],
      op('edit-block', { id: 'intro', reftarget: '[data-testid="x"]' }),
      undefined,
      content,
      []
    );
    expect(tracked.map(({ blockId }) => blockId)).toEqual(['ms']);
  });

  it('owns a step warning by its parent block even when the step has an id, and keeps it past a later add-block', () => {
    const withStepId = {
      id: 'g',
      title: 'G',
      blocks: [{ type: 'multistep', id: 'ms', content: 'y', steps: [{ id: 'step-a' }, { id: 'step-b' }] }],
    } as unknown as ContentJson;
    const [warning] = trackWarnings([], op('add-step', {}, 'ms'), undefined, withStepId, [
      { code: 'W', message: 'm', path: 'blocks[0].steps[1]/reftarget' },
    ]);
    expect(warning?.blockId).toBe('ms');
    const later = {
      ...withStepId,
      blocks: [...(withStepId.blocks as unknown[]), { type: 'markdown', id: 'next', content: 'z' }],
    } as unknown as ContentJson;
    const kept = trackWarnings([warning!], op('add-block', {}, 'next'), undefined, later, []);
    expect(kept.map(({ blockId }) => blockId)).toEqual(['ms']);
  });

  it('drops warnings whose block no longer exists', () => {
    expect(
      trackWarnings([{ blockId: 'gone', code: 'W', message: 'm' }], op('add-block', {}), undefined, empty, [])
    ).toEqual([]);
  });
});
