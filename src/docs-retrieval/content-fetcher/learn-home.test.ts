import { fetchContent } from '../content-fetcher';
import { parseHTMLToComponents } from '../html-parser';
import type { ParsedElement } from '../../types/content.types';
import { LEARN_HOME_URL, readLearnFixture } from '../../test-utils/learn-presentation-fixtures';
import { appendLearnHomeDirectory, renderLearnHomeDirectoryHtml, selectLearnHomeEntries } from './learn-home';

// home.unstyled.html and home.index.json are the published Grafana Learn home page and its index.json
// (see SOURCES.json in the fixture directory; the index keeps only the fields the directory reads).

if (!AbortSignal.timeout) {
  (AbortSignal as any).timeout = jest.fn(() => new AbortController().signal);
}

jest.mock('../../lib/telemetry', () => ({
  ...jest.requireActual('../../lib/telemetry'),
  recordContentFetch: jest.fn(),
  recordContentFetchFallback: jest.fn(),
}));

const HOME_INDEX_URL = 'https://grafana.com/docs/learning-hub/index.json';
const homeIndex = (): unknown => JSON.parse(readLearnFixture('home.index.json'));

const entry = (permalink: string, params: Record<string, unknown>) => ({
  permalink,
  params: { layout: 'journey', ...params },
});

function respond(body: string, url: string, ok = true) {
  return { ok, status: ok ? 200 : 500, url, text: async () => body, json: async () => JSON.parse(body) };
}

describe('selectLearnHomeEntries', () => {
  it('drops the search entry and lists every published journey', () => {
    const raw = homeIndex() as Array<{ permalink: string; params: { layout: string } }>;
    const entries = selectLearnHomeEntries(raw);

    expect(raw.some((item) => item.permalink.endsWith('/search/'))).toBe(true);
    expect(entries.some((item) => item.url.endsWith('/search/'))).toBe(false);
    expect(entries).toHaveLength(raw.filter((item) => item.params.layout === 'journey').length);
  });

  it('orders by weight, keeping index order for ties and for the listing as published', () => {
    const entries = selectLearnHomeEntries(homeIndex());
    const weights = (homeIndex() as Array<{ permalink: string; params: { weight?: number } }>)
      .filter((item) => !item.permalink.endsWith('/search/'))
      .map((item) => [item.permalink, item.params.weight] as const);

    const expected = weights
      .map(([permalink, weight], position) => ({ permalink, weight: weight ?? Infinity, position }))
      .sort((a, b) => a.weight - b.weight || a.position - b.position)
      .map(({ permalink }) => `https://grafana.com${permalink}`);

    expect(entries.map((item) => item.url)).toEqual(expected);
    expect(entries[0]!.title).toBe('Get started with Grafana Cloud');
    expect(entries[entries.length - 1]!.title).toBe('Investigate metrics and logs with Drilldown');
  });

  it('keeps array order among equal weights and puts a missing weight last', () => {
    const entries = selectLearnHomeEntries([
      entry('/docs/learning-hub/last/', { title: 'No weight' }),
      entry('/docs/learning-hub/b/', { title: 'B', weight: 20 }),
      entry('/docs/learning-hub/a1/', { title: 'A first', weight: 10 }),
      entry('/docs/learning-hub/a2/', { title: 'A second', weight: '10' }),
      entry('/docs/learning-hub/zero/', { title: 'Zero', weight: 0 }),
    ]);

    expect(entries.map((item) => item.title)).toEqual(['Zero', 'A first', 'A second', 'B', 'No weight']);
  });

  it('carries the description and duration, and tolerates their absence', () => {
    const [full, bare] = selectLearnHomeEntries([
      entry('/docs/learning-hub/full/', {
        title: 'Full',
        weight: 1,
        description: ' About it ',
        journey: { duration: '10-15 minutes' },
      }),
      entry('/docs/learning-hub/bare/', { title: 'Bare', weight: 2 }),
    ]);

    expect(full).toEqual({
      title: 'Full',
      url: 'https://grafana.com/docs/learning-hub/full/',
      description: 'About it',
      duration: '10-15 minutes',
    });
    expect(bare).toEqual({ title: 'Bare', url: 'https://grafana.com/docs/learning-hub/bare/' });
  });

  it('falls back to the menu title and skips entries that cannot be shown', () => {
    const entries = selectLearnHomeEntries([
      entry('/docs/learning-hub/menu/', { menutitle: 'Menu title' }),
      entry('/docs/learning-hub/untitled/', {}),
      entry('/docs/learning-hub/skipped/', { title: 'Skipped', grafana: { skip: true } }),
      entry('/docs/learning-hub/section/', { title: 'A section', layout: 'section' }),
      entry('/docs/learning-hub/search/', { title: 'Search', layout: 'journey' }),
      entry('/docs/learning-hub/too/deep/er/', { title: 'Too deep' }),
      entry('https://evil.example/docs/learning-hub/x/', { title: 'Elsewhere' }),
      entry('https://grafana.com.evil.example/docs/learning-hub/x/', { title: 'Look-alike' }),
      entry('/docs/grafana/latest/', { title: 'Not Learn' }),
      entry('/docs/learning-hub/dup/', { title: 'First' }),
      entry('/docs/learning-hub/dup/', { title: 'Second' }),
      { permalink: 5, params: null },
      null,
      'text',
    ]);

    expect(entries.map((item) => item.title)).toEqual(['Menu title', 'First']);
  });

  it.each([null, undefined, {}, 'index', 7, []])('returns no entries for a malformed index: %p', (index) => {
    expect(selectLearnHomeEntries(index)).toEqual([]);
  });
});

describe('renderLearnHomeDirectoryHtml', () => {
  it('escapes published text and renders an ordered list', () => {
    const html = renderLearnHomeDirectoryHtml([
      { title: '<img src=x onerror=alert(1)>', url: 'https://grafana.com/docs/learning-hub/x/', description: 'a & b' },
    ]);

    expect(html).toBe(
      '<ol class="learn-directory"><li><a href="https://grafana.com/docs/learning-hub/x/">&lt;img src=x onerror=alert(1)&gt;</a>' +
        '<p class="learn-directory-description">a &amp; b</p></li></ol>'
    );
  });

  it('renders nothing for an empty directory', () => {
    expect(renderLearnHomeDirectoryHtml([])).toBe('');
  });
});

describe('appendLearnHomeDirectory', () => {
  const home = readLearnFixture('home.unstyled.html');

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  it('adds the ordered directory inside the home article', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(respond(readLearnFixture('home.index.json'), HOME_INDEX_URL));

    const result = await appendLearnHomeDirectory(home, `${LEARN_HOME_URL}unstyled.html`, {});

    expect(global.fetch).toHaveBeenCalledWith(HOME_INDEX_URL, expect.objectContaining({ method: 'GET' }));
    expect(result.startsWith(home.slice(0, home.lastIndexOf('</article>')))).toBe(true);
    expect(result.trimEnd().endsWith('</ol></article>')).toBe(true);
    expect(result.match(/<li>/g)).toHaveLength(24);
    expect(result).not.toContain('/search/');
  });

  it.each([`${LEARN_HOME_URL}unstyled.html`, LEARN_HOME_URL.slice(0, -1), `${LEARN_HOME_URL}?utm=1#top`])(
    'finds the index beside the page for %s',
    async (pageUrl) => {
      (global.fetch as jest.Mock).mockResolvedValue(respond(readLearnFixture('home.index.json'), HOME_INDEX_URL));

      await appendLearnHomeDirectory(home, pageUrl, {});

      expect(global.fetch).toHaveBeenCalledWith(HOME_INDEX_URL, expect.anything());
    }
  );

  it('shows the present document when the index request fails, is not OK, or is not JSON', async () => {
    const failures = [
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(respond('{}', HOME_INDEX_URL, false)),
      () => Promise.resolve(respond('<html>', HOME_INDEX_URL)),
      () => Promise.resolve(respond('[]', HOME_INDEX_URL)),
      () => Promise.resolve(respond(readLearnFixture('home.index.json'), 'https://evil.example/index.json')),
    ];

    for (const failure of failures) {
      (global.fetch as jest.Mock).mockImplementationOnce(failure);
      await expect(appendLearnHomeDirectory(home, LEARN_HOME_URL, {})).resolves.toBe(home);
    }
  });

  it.each([
    ['a Learn journey', 'https://grafana.com/docs/learning-hub/which-grafana/'],
    ['a docs page', 'https://grafana.com/docs/grafana/latest/'],
    ['the Learn search page', 'https://grafana.com/docs/learning-hub/search/'],
    ['a look-alike host', 'https://grafana.com.evil.example/docs/learning-hub/'],
  ])('does not request an index for %s', async (_name, url) => {
    await expect(appendLearnHomeDirectory(home, url, {})).resolves.toBe(home);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('appends after the document when it has no article element', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(respond(readLearnFixture('home.index.json'), HOME_INDEX_URL));

    const result = await appendLearnHomeDirectory('<h1>Grafana Learn</h1>', LEARN_HOME_URL, {});

    expect(result.startsWith('<h1>Grafana Learn</h1><ol class="learn-directory">')).toBe(true);
  });
});

describe('Learn home through fetchContent', () => {
  function route(urls: Record<string, ReturnType<typeof respond>>) {
    global.fetch = jest.fn((url: string) => {
      const found = urls[url];
      return Promise.resolve(found ?? { ...respond('', url, false), status: 404 });
    }) as unknown as typeof fetch;
  }

  const links = (elements: Array<ParsedElement | string>): string[] =>
    elements.flatMap((element) =>
      typeof element === 'string'
        ? []
        : [
            ...(element.type === 'a' || element.type === 'learn-directory-item' ? [String(element.props.href)] : []),
            ...links(element.children),
          ]
    );

  it('serves the home as a single document with the directory, not as a learning journey', async () => {
    route({
      [LEARN_HOME_URL]: respond(readLearnFixture('home.unstyled.html'), LEARN_HOME_URL),
      [`${LEARN_HOME_URL}unstyled.html`]: respond(
        readLearnFixture('home.unstyled.html'),
        `${LEARN_HOME_URL}unstyled.html`
      ),
      [HOME_INDEX_URL]: respond(readLearnFixture('home.index.json'), HOME_INDEX_URL),
    });

    const { content } = await fetchContent(LEARN_HOME_URL);
    const guide = JSON.parse(content!.content) as { blocks: Array<{ content: string }> };
    const parsed = parseHTMLToComponents(guide.blocks[0]!.content, content!.url);

    expect(content!.type).toBe('single-doc');
    expect(content!.metadata.learningJourney).toBeUndefined();
    const hrefs = links(parsed.data!.elements);
    expect(hrefs).toHaveLength(24);
    expect(hrefs[0]).toBe('https://grafana.com/docs/learning-hub/get-started-grafana-cloud/');
  });

  it('serves the present document when the index is unavailable', async () => {
    route({
      [LEARN_HOME_URL]: respond(readLearnFixture('home.unstyled.html'), LEARN_HOME_URL),
      [`${LEARN_HOME_URL}unstyled.html`]: respond(
        readLearnFixture('home.unstyled.html'),
        `${LEARN_HOME_URL}unstyled.html`
      ),
    });

    const { content, error } = await fetchContent(LEARN_HOME_URL);

    expect(error).toBeUndefined();
    expect(content!.content).toContain('Grafana Learn');
    expect(content!.content).not.toContain('learn-directory');
  });
});
