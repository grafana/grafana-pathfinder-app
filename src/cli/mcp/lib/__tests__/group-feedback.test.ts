import { groupFeedback } from '../group-feedback';

describe('groupFeedback', () => {
  const warn = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ code, message, ...extra });

  it('merges items with the same code and text into one group', () => {
    const groups = groupFeedback(
      [
        warn('A', 'same', { blockId: 'b1' }),
        warn('A', 'same', { blockId: 'b2' }),
        warn('B', 'same', { blockId: 'b3' }),
      ],
      'message'
    );
    expect(groups).toEqual([
      { code: 'A', message: 'same', locations: [{ blockId: 'b1' }, { blockId: 'b2' }] },
      { code: 'B', message: 'same', locations: [{ blockId: 'b3' }] },
    ]);
  });

  it('does not turn an undefined location field into a location', () => {
    const groups = groupFeedback(
      [warn('A', 'same', { blockId: undefined }), warn('A', 'same', { blockId: undefined, path: 'p' })],
      'message'
    );
    expect(groups).toEqual([{ code: 'A', message: 'same', locations: [{ path: 'p' }] }]);
  });

  it('splits a code whose text differs', () => {
    const groups = groupFeedback(
      [warn('N', 'rewrote x', { path: 'p1' }), warn('N', 'rewrote y', { path: 'p2' })],
      'message'
    );
    expect(groups.map((g) => g.message)).toEqual(['rewrote x', 'rewrote y']);
  });

  it('orders groups by first occurrence and keeps location order', () => {
    const groups = groupFeedback(
      [
        { code: 'B', steer: 's', blockId: '1' },
        { code: 'A', steer: 's', blockId: '2' },
        { code: 'B', steer: 's', blockId: '3' },
        { code: 'A', steer: 's', blockId: '4' },
      ],
      'steer'
    );
    expect(groups.map((g) => g.code)).toEqual(['B', 'A']);
    expect(groups[0]!.locations.map((l) => l.blockId)).toEqual(['1', '3']);
    expect(groups[1]!.locations.map((l) => l.blockId)).toEqual(['2', '4']);
  });

  it('keeps every field other than code and text in the location', () => {
    const [group] = groupFeedback([{ code: 'A', steer: 's', blockId: 'b', path: 'p', extra: 7 }], 'steer');
    expect(group!.locations).toEqual([{ blockId: 'b', path: 'p', extra: 7 }]);
  });

  it('lists no location for an item that has nothing but code and text', () => {
    expect(groupFeedback([{ code: 'G', steer: 's' }], 'steer')).toEqual([{ code: 'G', steer: 's', locations: [] }]);
  });
});
