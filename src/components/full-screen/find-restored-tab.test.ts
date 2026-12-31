import type { LearningJourneyTab } from '../../types/content-panel.types';
import { findRestoredTab } from './find-restored-tab';

const cover = 'https://grafana.com/docs/learning-journeys/foo/';
const milestone = `${cover}milestone-2/`;

function makeTab(id: string, overrides: Partial<LearningJourneyTab> = {}): LearningJourneyTab {
  return {
    id,
    title: id,
    baseUrl: `bundled:${id}`,
    currentUrl: `bundled:${id}`,
    content: null,
    isLoading: false,
    error: null,
    type: 'interactive',
    ...overrides,
  };
}

describe('findRestoredTab', () => {
  it('finds a guide by the URL it was opened with', () => {
    const tabs = [makeTab('a'), makeTab('b')];

    expect(findRestoredTab({ tabs, activeTabId: 'a' }, 'bundled:b', false)?.id).toBe('b');
    expect(findRestoredTab({ tabs, activeTabId: 'a' }, 'bundled:c', false)).toBeUndefined();
  });

  it('finds a journey by its cover and by its current milestone', () => {
    const tabs = [makeTab('foo', { type: 'learning-journey', baseUrl: cover, currentUrl: milestone })];

    expect(findRestoredTab({ tabs, activeTabId: 'foo' }, cover, true)?.id).toBe('foo');
    expect(findRestoredTab({ tabs, activeTabId: 'foo' }, milestone, true)?.id).toBe('foo');
  });

  it('prefers the active tab when several tabs have the same guide', () => {
    const tabs = [makeTab('first', { baseUrl: cover }), makeTab('second', { baseUrl: cover })];

    expect(findRestoredTab({ tabs, activeTabId: 'second' }, cover, false)?.id).toBe('second');
    expect(findRestoredTab({ tabs, activeTabId: 'other' }, cover, false)?.id).toBe('first');
  });

  it('does not reuse a flat docs tab for a journey link', () => {
    const tabs = [makeTab('flat', { type: 'docs', baseUrl: cover, currentUrl: cover })];

    expect(findRestoredTab({ tabs, activeTabId: 'flat' }, cover, true)).toBeUndefined();
    expect(findRestoredTab({ tabs, activeTabId: 'flat' }, cover, false)?.id).toBe('flat');
  });
});
