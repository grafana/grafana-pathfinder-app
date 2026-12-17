import { WHATS_NEW_AREAS, areaForPath, type WhatsNewArea } from './areas';
import { WHATS_NEW_MAX_CARDS, selectWhatsNewEntries } from './eligibility';
import { WHATS_NEW_WINDOW_DAYS, type WhatsNewEntry } from './feed';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-17T12:00:00Z');

function entry(guid: string, daysAgo: number, tags: string[] = ['Dashboards and visualizations']): WhatsNewEntry {
  return { guid, title: guid, description: '', publishedAt: NOW - daysAgo * DAY_MS, tags };
}

function select(entries: WhatsNewEntry[], path = '/dashboards', dismissed: string[] = [], areas?: WhatsNewArea[]) {
  return selectWhatsNewEntries({ entries, path, now: NOW, dismissed: new Set(dismissed), areas });
}

function guids(entries: WhatsNewEntry[], path?: string, dismissed?: string[], areas?: WhatsNewArea[]) {
  return select(entries, path, dismissed, areas)?.entries.map(({ guid }) => guid);
}

describe('areaForPath', () => {
  it.each([
    ['/dashboards', 'dashboards'],
    ['/dashboard/new', 'dashboards'],
    ['/d/abc123/my-dashboard', 'dashboards'],
    ['/alerting/list', 'alerting'],
    ['/a/grafana-irm-app/incidents', 'irm'],
    ['/a/grafana-oncall-app', 'irm'],
    ['/a/grafana-k8s-app/home', 'kubernetes'],
    ['/a/grafana-kowalski-app/apps', 'frontend_observability'],
  ])('maps %s to %s', (path, id) => {
    expect(areaForPath(path)?.id).toBe(id);
  });

  it.each(['/', '/explore', '/datasources', '/alertingx', '/dashboardsfoo', '/a/grafana-k8s-appx'])(
    'maps %s to no area',
    (path) => {
      expect(areaForPath(path)).toBeUndefined();
    }
  );

  it('opts no area out by default', () => {
    expect(WHATS_NEW_AREAS.map(({ id, optedOut }) => [id, optedOut])).toEqual([
      ['dashboards', false],
      ['alerting', false],
      ['irm', false],
      ['kubernetes', false],
      ['frontend_observability', false],
    ]);
  });
});

describe('selectWhatsNewEntries', () => {
  it('returns nothing on a page outside every area', () => {
    expect(select([entry('a', 1)], '/explore')).toBeUndefined();
  });

  it('keeps entries inside the publish window and drops older and future ones', () => {
    const entries = [
      entry('today', 0),
      entry('edge', WHATS_NEW_WINDOW_DAYS),
      entry('too-old', WHATS_NEW_WINDOW_DAYS + 1),
      entry('scheduled', -1),
    ];
    expect(guids(entries)).toEqual(['today', 'edge']);
  });

  it('shows at most the three most recent eligible entries, newest first', () => {
    const entries = [entry('d', 4), entry('a', 1), entry('c', 3), entry('e', 5), entry('b', 2)];
    expect(WHATS_NEW_MAX_CARDS).toBe(3);
    expect(guids(entries)).toEqual(['a', 'b', 'c']);
  });

  it('keeps only entries tagged for the current page area', () => {
    const entries = [
      entry('dash', 1),
      entry('alert', 2, ['Alerting']),
      entry('both', 3, ['Alerting', 'Dashboards and visualizations']),
      entry('untagged', 4, []),
    ];
    expect(guids(entries, '/dashboards')).toEqual(['dash', 'both']);
    expect(guids(entries, '/alerting')).toEqual(['alert', 'both']);
  });

  it('leaves out dismissed entries and fills the cap from the next eligible ones', () => {
    const entries = [entry('a', 1), entry('b', 2), entry('c', 3), entry('d', 4)];
    expect(guids(entries, '/dashboards', ['a'])).toEqual(['b', 'c', 'd']);
  });

  it('shows nothing on an opted-out area page', () => {
    const areas = WHATS_NEW_AREAS.map((area) => (area.id === 'dashboards' ? { ...area, optedOut: true } : area));
    expect(select([entry('a', 1)], '/dashboards', [], areas)).toBeUndefined();
  });

  it("drops an opted-out area's entries from other areas' pages too", () => {
    const areas = WHATS_NEW_AREAS.map((area) => (area.id === 'alerting' ? { ...area, optedOut: true } : area));
    const entries = [entry('dash', 1), entry('both', 2, ['Alerting', 'Dashboards and visualizations'])];
    expect(guids(entries, '/dashboards', [], areas)).toEqual(['dash']);
  });
});
