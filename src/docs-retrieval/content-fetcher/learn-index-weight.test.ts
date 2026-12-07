import { parseIndexWeight } from './learn-index-weight';
import { selectLearnHomeEntries } from './learn-home';

describe('parseIndexWeight', () => {
  it.each([
    [5, 5],
    ['5', 5],
    [' 12 ', 12],
    ['', undefined],
    ['abc', undefined],
    [Number.NaN, undefined],
    [null, undefined],
    [undefined, undefined],
  ])('parses %p as %p', (input, expected) => {
    expect(parseIndexWeight(input)).toBe(expected);
  });

  it('orders the home directory by a numeric-string weight', () => {
    const entry = (slug: string, weight: unknown) => ({
      permalink: `/docs/learning-hub/${slug}/`,
      params: { title: slug, layout: 'journey', weight },
    });
    const urls = selectLearnHomeEntries([entry('c', undefined), entry('b', '20'), entry('a', 10)]).map((e) => e.title);
    expect(urls).toEqual(['a', 'b', 'c']);
  });
});
