import type { ContentJson } from '../../../../types/package.types';
import {
  KeptHintSchema,
  MAX_KEEP_REASON,
  expandKeptHints,
  keepFingerprint,
  validKeptHints,
  withFingerprint,
  withoutFingerprint,
} from '../kept-hints';

const open = (
  guide: Array<{ code: string; blockId?: string }>,
  blocks: Array<{ code: string; blockId?: string }> = []
) => ({
  guide,
  blocks,
});

describe('KeptHintSchema caps', () => {
  const keep = { code: 'SMALL_SECTION', blockId: 'a', reason: 'r' };

  it('accepts a long block id, which the guide schema does not cap', () => {
    expect(KeptHintSchema.safeParse({ ...keep, blockId: 'b'.repeat(300) }).success).toBe(true);
  });

  it('rejects an over-long reason and an over-long code', () => {
    expect(KeptHintSchema.safeParse({ ...keep, reason: 'r'.repeat(MAX_KEEP_REASON + 1) }).success).toBe(false);
    expect(KeptHintSchema.safeParse({ ...keep, code: 'C'.repeat(101) }).success).toBe(false);
  });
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

describe('expandKeptHints at scale', () => {
  it('keeps the result small and fast for many bare keeps against many open hints', () => {
    const blocks = Array.from({ length: 2000 }, (_, i) => ({
      code: 'MISSING_ON_PAGE',
      blockId: `block-${i}-${'x'.repeat(50)}`,
    }));
    const keep = Array.from({ length: 200 }, () => ({ code: 'MISSING_ON_PAGE', reason: 'r' }));
    const start = Date.now();
    const { ignored } = expandKeptHints(open([], blocks), keep);
    expect(Date.now() - start).toBeLessThan(500);
    expect(ignored).toHaveLength(1);
    expect(JSON.stringify(ignored).length).toBeLessThan(2000);
    expect(ignored[0]?.message).toContain('and 1990 more');
  });
});

describe('keep fingerprints', () => {
  const guide = (...blocks: unknown[]) => ({ id: 'g', title: 'G', blocks }) as unknown as ContentJson;
  const html = (id: string, content: string) => ({ type: 'html', id, content });

  it('changes when the kept block changes and not when a sibling does', () => {
    const base = keepFingerprint(guide(html('a', 'x'), html('b', 'y')), { blockId: 'a' });
    expect(keepFingerprint(guide(html('a', 'x'), html('b', 'changed')), { blockId: 'a' })).toBe(base);
    expect(keepFingerprint(guide(html('a', 'edited'), html('b', 'y')), { blockId: 'a' })).not.toBe(base);
  });

  it('covers a container keep through its children', () => {
    const section = (inner: string) => ({ type: 'section', id: 's', blocks: [html('c', inner)] });
    expect(keepFingerprint(guide(section('1')), { blockId: 's' })).not.toBe(
      keepFingerprint(guide(section('2')), { blockId: 's' })
    );
  });

  it('finds an id-less block by the path its hint is keyed on, so a reorder voids the keep', () => {
    const idless = (content: string) => ({ type: 'html', content });
    const before = guide(idless('x'), idless('y'));
    const kept = withFingerprint(before, { code: 'C', blockId: 'blocks[1]', reason: 'r' });
    expect(validKeptHints(before, [kept])).toHaveLength(1);
    expect(validKeptHints(guide(idless('y'), idless('x')), [kept])).toEqual([]);
  });

  it('covers the whole guide for a guide-wide keep', () => {
    const kept = withFingerprint(guide(html('a', 'x')), { code: 'TEACH_NO_QUIZ', reason: 'r' });
    expect(validKeptHints(guide(html('a', 'x')), [kept])).toHaveLength(1);
    expect(validKeptHints(guide(html('a', 'x'), html('b', 'y')), [kept])).toEqual([]);
  });

  it('drops a keep that names a block the guide does not have', () => {
    const content = guide(html('a', 'x'));
    const ghost = withFingerprint(content, { code: 'C', blockId: 'nope', reason: 'r' });
    expect(validKeptHints(content, [ghost])).toEqual([]);
    expect(validKeptHints(guide(html('a', 'edited')), [ghost])).toEqual([]);
  });

  it('is not fooled by key order and strips cleanly', () => {
    const one = guide({ type: 'html', id: 'a', content: 'x' });
    const two = guide({ content: 'x', id: 'a', type: 'html' });
    expect(keepFingerprint(one, { blockId: 'a' })).toBe(keepFingerprint(two, { blockId: 'a' }));
    expect(withoutFingerprint(withFingerprint(one, { code: 'C', blockId: 'a', reason: 'r' }))).toEqual({
      code: 'C',
      blockId: 'a',
      reason: 'r',
    });
  });
});
