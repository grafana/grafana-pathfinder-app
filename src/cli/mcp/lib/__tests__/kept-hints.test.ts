import { expandKeptHints } from '../kept-hints';

const open = (
  guide: Array<{ code: string; blockId?: string }>,
  blocks: Array<{ code: string; blockId?: string }> = []
) => ({
  guide,
  blocks,
});

describe('expandKeptHints', () => {
  it('decides only the hint a keep names by blockId', () => {
    const hints = open([
      { code: 'SMALL_SECTION', blockId: 'a' },
      { code: 'SMALL_SECTION', blockId: 'b' },
    ]);
    const { decisions, ignored } = expandKeptHints(hints, [{ code: 'SMALL_SECTION', blockId: 'a', reason: 'r' }]);
    expect(decisions).toEqual([{ code: 'SMALL_SECTION', blockId: 'a', reason: 'r' }]);
    expect(ignored).toEqual([]);
  });

  it('rejects an untargeted keep when every matching hint has a blockId, naming the blockIds', () => {
    const hints = open([
      { code: 'SMALL_SECTION', blockId: 'a' },
      { code: 'SMALL_SECTION', blockId: 'b' },
    ]);
    const { decisions, ignored } = expandKeptHints(hints, [{ code: 'SMALL_SECTION', reason: 'r' }]);
    expect(decisions).toEqual([]);
    expect(ignored).toEqual([
      {
        code: 'SMALL_SECTION',
        reason: 'blockId required for a block hint',
        message: 'SMALL_SECTION is open on a, b. Pass the blockId of each one you are keeping, with its own reason.',
      },
    ]);
  });

  it('lets an untargeted keep decide a guide-wide hint that has no blockId', () => {
    const { decisions, ignored } = expandKeptHints(open([{ code: 'TEACH_NO_QUIZ' }]), [
      { code: 'TEACH_NO_QUIZ', reason: 'r' },
    ]);
    expect(decisions).toEqual([{ code: 'TEACH_NO_QUIZ', reason: 'r' }]);
    expect(ignored).toEqual([]);
  });

  it('lets an untargeted keep decide only the blockless hints of a code that also has blockId-bearing ones', () => {
    const hints = open([{ code: 'CLOSING_SUMMARY' }, { code: 'CLOSING_SUMMARY', blockId: 'last' }]);
    const { decisions } = expandKeptHints(hints, [{ code: 'CLOSING_SUMMARY', reason: 'r' }]);
    expect(decisions).toEqual([{ code: 'CLOSING_SUMMARY', reason: 'r' }]);
  });

  it('reports a keep for a code that is not open', () => {
    const { ignored } = expandKeptHints(open([]), [{ code: 'NOPE', blockId: 'x', reason: 'r' }]);
    expect(ignored).toEqual([{ code: 'NOPE', blockId: 'x', reason: 'no open hint matches' }]);
  });
});
