import type { LearningJourneyTab } from '../../../types/content-panel.types';
import privateFields from '../../../test-utils/private-cdn-retention.json';
import {
  closeTabState,
  projectPersistedTabs,
  pruneGatedTabState,
  restoredTrackGuideIds,
  type TabStateSnapshot,
} from './tab-state-transitions';

function tab(id: string, type: LearningJourneyTab['type'] = 'docs'): LearningJourneyTab {
  return {
    id,
    type,
    title: id,
    baseUrl: '',
    currentUrl: '',
    content: null,
    isLoading: false,
    error: null,
  };
}

const recommendations = tab('recommendations', 'recommendations');
const devTools = tab('devtools', 'devtools');
const editor = tab('editor', 'editor');

describe('closeTabState', () => {
  it.each([
    {
      name: 'selects the right strip neighbor',
      state: {
        tabs: [recommendations, tab('guide-1'), devTools, editor],
        activeTabId: 'guide-1',
      },
      closed: 'guide-1',
      expectedTabs: ['recommendations', 'devtools', 'editor'],
      expectedActive: 'devtools',
    },
    {
      name: 'selects the left strip neighbor when the last guide closes',
      state: {
        tabs: [recommendations, devTools, tab('guide-1')],
        activeTabId: 'guide-1',
      },
      closed: 'guide-1',
      expectedTabs: ['recommendations', 'devtools'],
      expectedActive: 'devtools',
    },
    {
      name: 'falls back to recommendations when the strip becomes empty',
      state: {
        tabs: [recommendations, tab('guide-1')],
        activeTabId: 'guide-1',
      },
      closed: 'guide-1',
      expectedTabs: ['recommendations'],
      expectedActive: 'recommendations',
    },
    {
      name: 'preserves focus when a background tab closes',
      state: {
        tabs: [recommendations, devTools, tab('guide-1')],
        activeTabId: 'devtools',
      },
      closed: 'guide-1',
      expectedTabs: ['recommendations', 'devtools'],
      expectedActive: 'devtools',
    },
    {
      name: 'selects the previous guide when the active final strip tab closes',
      state: {
        tabs: [recommendations, tab('guide-1'), tab('guide-2'), devTools],
        activeTabId: 'devtools',
      },
      closed: 'devtools',
      expectedTabs: ['recommendations', 'guide-1', 'guide-2'],
      expectedActive: 'guide-2',
    },
  ])('$name', ({ state, closed, expectedTabs, expectedActive }) => {
    const result = closeTabState(state, closed);

    expect(result.changed).toBe(true);
    expect(result.tabs.map((item) => item.id)).toEqual(expectedTabs);
    expect(result.activeTabId).toBe(expectedActive);
  });

  it.each([
    { name: 'missing tab', state: { tabs: [recommendations, tab('guide-1')], activeTabId: 'guide-1' }, id: 'missing' },
    {
      name: 'recommendations-kind tab',
      state: { tabs: [tab('custom-home', 'recommendations'), tab('guide-1')], activeTabId: 'guide-1' },
      id: 'custom-home',
    },
  ])('preserves references for a $name no-op', ({ state, id }) => {
    const result = closeTabState(state, id);

    expect(result).toEqual({ ...state, changed: false });
    expect(result.tabs).toBe(state.tabs);
  });

  it('does not mutate the input array or tab objects', () => {
    const guide = tab('guide-1');
    const state: TabStateSnapshot = { tabs: [recommendations, guide, devTools], activeTabId: 'guide-1' };
    const originalTabs = [...state.tabs];

    const result = closeTabState(state, guide.id);

    expect(state.tabs).toEqual(originalTabs);
    expect(state.tabs[1]).toBe(guide);
    expect(result.tabs[1]).toBe(devTools);
  });
});

describe('pruneGatedTabState', () => {
  it('preserves references when both gated kinds are allowed', () => {
    const state = { tabs: [recommendations, editor, devTools, tab('guide-1')], activeTabId: 'editor' };

    const result = pruneGatedTabState(state, { allowEditor: true, allowDevTools: true, allowBrowse: true });

    expect(result).toEqual({ ...state, changed: false });
    expect(result.tabs).toBe(state.tabs);
  });

  it.each([
    {
      name: 'editor only',
      gates: { allowEditor: false, allowDevTools: true, allowBrowse: true },
      expected: ['recommendations', 'devtools', 'guide-1'],
    },
    {
      name: 'Dev Tools only',
      gates: { allowEditor: true, allowDevTools: false, allowBrowse: true },
      expected: ['recommendations', 'editor', 'guide-1'],
    },
    {
      name: 'both gated kinds',
      gates: { allowEditor: false, allowDevTools: false, allowBrowse: true },
      expected: ['recommendations', 'guide-1'],
    },
  ])('removes $name while preserving other order', ({ gates, expected }) => {
    const state = {
      tabs: [recommendations, editor, devTools, tab('guide-1')],
      activeTabId: 'guide-1',
    };

    const result = pruneGatedTabState(state, gates);

    expect(result.changed).toBe(true);
    expect(result.tabs.map((item) => item.id)).toEqual(expected);
    expect(result.activeTabId).toBe('guide-1');
  });

  it.each([
    { activeTabId: 'editor', expected: 'recommendations' },
    { activeTabId: 'devtools', expected: 'recommendations' },
    { activeTabId: 'guide-1', expected: 'guide-1' },
  ])('uses $expected when pruning with active tab $activeTabId', ({ activeTabId, expected }) => {
    const state = {
      tabs: [
        recommendations,
        tab('guide-1', 'learning-journey'),
        tab('interactive-1', 'interactive'),
        editor,
        devTools,
      ],
      activeTabId,
    };

    const result = pruneGatedTabState(state, { allowEditor: false, allowDevTools: false, allowBrowse: true });

    expect(result.activeTabId).toBe(expected);
    expect(result.tabs.map((item) => item.id)).toEqual(['recommendations', 'guide-1', 'interactive-1']);
  });

  it('falls back to Recommendations when Browse is disabled while active', () => {
    const state = { tabs: [recommendations, tab('browse', 'browse'), tab('guide-1')], activeTabId: 'browse' };
    const result = pruneGatedTabState(state, { allowEditor: true, allowDevTools: true, allowBrowse: false });
    expect(result.changed).toBe(true);
    expect(result.activeTabId).toBe('recommendations');
    expect(result.tabs.map((item) => item.id)).toEqual(['recommendations', 'guide-1']);
  });

  it('does not mutate the input array or tabs', () => {
    const guide = tab('guide-1');
    const state = { tabs: [recommendations, editor, guide, devTools], activeTabId: guide.id };
    const originalTabs = [...state.tabs];

    const result = pruneGatedTabState(state, { allowEditor: false, allowDevTools: false, allowBrowse: true });

    expect(state.tabs).toEqual(originalTabs);
    expect(state.tabs[2]).toBe(guide);
    expect(result.tabs[1]).toBe(guide);
  });
});

describe('projectPersistedTabs', () => {
  it.each(['baseUrl', 'currentUrl'])('does not persist private tabs identified by %s', (field) => {
    const privateTab = {
      ...tab('private'),
      title: 'Private guide title',
      [field]: 'private-cdn:builders-observability-foundations',
      content: {
        content: JSON.stringify(privateFields),
        metadata: { title: 'Private guide title' },
        type: 'learning-journey' as const,
        url: privateFields.signedUrl,
        lastFetched: '2026-10-08T10:00:00Z',
      },
    };
    const persisted = projectPersistedTabs([privateTab, tab('public')]);
    expect(persisted.map((item) => item.id)).toEqual(['public']);
    for (const marker of Object.values(privateFields)) {
      expect(JSON.stringify(privateTab)).toContain(marker);
      expect(JSON.stringify(persisted)).not.toContain(marker);
    }
  });

  it('projects only persisted fields in input order without mutating runtime state', () => {
    const packageInfo = { packageId: 'package-1', packageManifest: { id: 'package-1' } };
    const content = {
      content: '{}',
      metadata: { title: 'Guide one' },
      type: 'learning-journey' as const,
      url: 'https://example.com/guide/milestone-2',
      lastFetched: '2026-08-27T00:00:00.000Z',
    };
    const guide: LearningJourneyTab = {
      ...tab('guide-1', 'learning-journey'),
      title: 'Guide one',
      baseUrl: 'https://example.com/guide',
      currentUrl: content.url,
      packageInfo,
      content,
      isLoading: true,
      error: 'runtime-only',
      pathContext: {
        learningJourney: {
          currentMilestone: 1,
          totalMilestones: 1,
          milestones: [],
          baseUrl: 'https://example.com/guide',
        },
      },
      pendingAlignment: {
        startingLocation: '/connections',
        currentPath: '/explore',
        launchSource: 'home_page',
        decidedAt: 123,
      },
    };
    const docs = { ...tab('docs-1'), title: 'Docs one', baseUrl: 'https://example.com/docs' };
    const tabs = [recommendations, guide, docs];

    const result = projectPersistedTabs(tabs);

    expect(result).toEqual([
      {
        id: guide.id,
        title: guide.title,
        baseUrl: guide.baseUrl,
        currentUrl: guide.currentUrl,
        type: guide.type,
        packageInfo,
      },
      {
        id: docs.id,
        title: docs.title,
        baseUrl: docs.baseUrl,
        currentUrl: docs.currentUrl,
        type: docs.type,
        packageInfo: undefined,
      },
    ]);
    const persistedGuide = result[0];
    expect(persistedGuide).toBeDefined();
    if (!persistedGuide) {
      throw new Error('Expected the guide projection');
    }
    expect(persistedGuide.packageInfo).toBe(packageInfo);
    expect(Object.keys(persistedGuide).sort()).toEqual(['baseUrl', 'currentUrl', 'id', 'packageInfo', 'title', 'type']);
    expect(persistedGuide).not.toHaveProperty('content');
    expect(persistedGuide).not.toHaveProperty('isLoading');
    expect(persistedGuide).not.toHaveProperty('error');
    expect(persistedGuide).not.toHaveProperty('pathContext');
    expect(persistedGuide).not.toHaveProperty('pendingAlignment');
    expect(tabs).toEqual([recommendations, guide, docs]);
    expect(guide.content).toBe(content);
    expect(guide.packageInfo).toBe(packageInfo);
  });

  it('persists the selected track and its path identity, but not the derived milestones', () => {
    const selected: LearningJourneyTab = {
      ...tab('path-1', 'learning-journey'),
      activeTrackId: 'builder',
      activeTrackPathId: 'path-a',
      activeTrackMilestones: [],
    };
    const foundations: LearningJourneyTab = { ...tab('path-2', 'learning-journey'), activeTrackId: null };

    const [persistedSelected, persistedFoundations] = projectPersistedTabs([selected, foundations]);

    expect(persistedSelected).toMatchObject({ activeTrackId: 'builder', activeTrackPathId: 'path-a' });
    expect(persistedSelected).not.toHaveProperty('activeTrackMilestones');
    expect(persistedFoundations).not.toHaveProperty('activeTrackId');
    expect(persistedFoundations).not.toHaveProperty('activeTrackPathId');
  });

  it("leaves a track's resolved guides out of the persisted package info", () => {
    const trackMilestones = [{ id: 'ops-1', number: 1, title: 'Ops 1', url: 'backend-guide:ops-1', isActive: false }];
    const opened: LearningJourneyTab = {
      ...tab('member', 'docs'),
      packageInfo: { packageId: 'path-a', trackId: 'ops', trackMilestones },
      activeTrackId: 'ops',
      activeTrackPathId: 'path-a',
      activeTrackMilestones: trackMilestones,
    };

    const [persisted] = projectPersistedTabs([opened]);

    expect(persisted!.packageInfo).toEqual({ packageId: 'path-a', trackId: 'ops' });
    expect(opened.packageInfo!.trackMilestones).toBe(trackMilestones);
  });

  it.each([{ tabs: [] }, { tabs: [recommendations] }])(
    'returns an empty array for non-persistable input %#',
    ({ tabs }) => {
      expect(projectPersistedTabs(tabs)).toEqual([]);
    }
  );
});

describe('restoredTrackGuideIds', () => {
  const manifest = {
    id: 'path-a',
    type: 'path',
    milestones: ['intro'],
    tracks: [{ trackId: 'ops', label: 'Ops', guides: ['ops-1', 'ops-2'] }],
  };
  const restored = (extra: Partial<LearningJourneyTab> = {}): LearningJourneyTab => ({
    ...tab('member', 'docs'),
    packageInfo: { packageId: 'path-a', packageManifest: manifest },
    activeTrackId: 'ops',
    activeTrackPathId: 'path-a',
    ...extra,
  });

  it("returns the active track's guides for a restored tab that lost its resolved sequence", () => {
    expect(restoredTrackGuideIds(restored())).toEqual(['ops-1', 'ops-2']);
  });

  it.each([
    ['no track is selected', { activeTrackId: null }],
    ['the sequence is already resolved', { activeTrackMilestones: [] }],
    ['the track was recorded for another path', { activeTrackPathId: 'path-b' }],
    ['the manifest has no such track', { activeTrackId: 'sales' }],
    ['the tab has no path manifest', { packageInfo: { packageId: 'path-a' } }],
  ])('returns nothing when %s', (_case, extra) => {
    expect(restoredTrackGuideIds(restored(extra))).toBeUndefined();
  });
});
