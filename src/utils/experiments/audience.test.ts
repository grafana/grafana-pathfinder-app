import { isAudience, matchesAudience } from './audience';

it.each([
  null,
  [],
  {},
  { mode: 'include-any', cohorts: [] },
  { mode: 'exclude-any', cohorts: [''] },
  { mode: 'include-any', cohorts: ['a', 'a'] },
  { mode: 'include', cohorts: ['a'] },
  { mode: 'exclude-any', cohorts: [' a'] },
  { mode: 'include-any', cohorts: ['a'], cohort: 'a' },
])('rejects malformed audience %p', (value) => expect(isAudience(value)).toBe(false));

it.each(['include-any', 'exclude-any'] as const)('requires a resolved result for %s', (mode) => {
  const rule = { mode, cohorts: ['first', 'second'] };
  expect(isAudience(rule)).toBe(true);
  const has = jest.fn((name: string) => name === 'second');
  expect(matchesAudience(rule)).toBe(false);
  expect(matchesAudience(rule, { isResolved: () => false, has })).toBe(false);
  expect(has).not.toHaveBeenCalled();
  expect(matchesAudience(rule, { isResolved: () => true, has })).toBe(mode === 'include-any');
  expect(matchesAudience(rule, { isResolved: () => true, has: () => false })).toBe(mode === 'exclude-any');
});
it('omits the lookup for an unrestricted audience', () => {
  const isResolved = jest.fn();
  expect(matchesAudience(undefined, { isResolved, has: jest.fn() })).toBe(true);
  expect(isResolved).not.toHaveBeenCalled();
});
