import { logger } from '../logging';
import { StorageKeys } from '../storage-keys';
import {
  WHATS_NEW_FEED_URL,
  loadWhatsNewEntries,
  parseWhatsNewFeed,
  pickDocsUrl,
  resetWhatsNewFeedForTests,
} from './feed';

const CLOUD_DOCS = 'https://grafana.com/docs/grafana-cloud/visualizations/example/';
const OSS_DOCS = 'https://grafana.com/docs/grafana/latest/visualizations/example/';

const NOW = Date.parse('2026-12-17T12:00:00Z');

function rawEntry(overrides: Record<string, unknown> = {}) {
  return {
    guid: 'https://grafana.com/whats-new/2026-12-04-example',
    title: 'Example entry',
    description: '<p>The table&rsquo;s <strong>nested rows</strong> improved.</p>',
    release_date: '2026-12-04T17:00:00+00:00',
    tags: ['Dashboards and visualizations'],
    documentation_urls: [{ text: 'Docs', url: 'https://grafana.com/docs/grafana/latest/example/' }],
    internal_only: false,
    ...overrides,
  };
}

describe('parseWhatsNewFeed', () => {
  it('turns a feed entry into a card entry with plain-text description', () => {
    expect(parseWhatsNewFeed([rawEntry()], 'oss')).toEqual([
      {
        guid: 'https://grafana.com/whats-new/2026-12-04-example',
        title: 'Example entry',
        description: 'The table\u2019s nested rows improved.',
        publishedAt: Date.parse('2026-12-04T17:00:00+00:00'),
        tags: ['Dashboards and visualizations'],
        docsUrl: 'https://grafana.com/docs/grafana/latest/example/',
      },
    ]);
  });

  it('never keeps markup from the description', () => {
    const [parsed] = parseWhatsNewFeed(
      [rawEntry({ description: '<img src=x onerror="alert(1)"><script>x()</script>Hi' })],
      'oss'
    );
    expect(parsed?.description).toBe('Hi');
  });

  it('shortens long descriptions at a word boundary', () => {
    const [parsed] = parseWhatsNewFeed([rawEntry({ description: `<p>${'word '.repeat(100)}</p>` })], 'oss');
    expect(parsed?.description.length).toBeLessThanOrEqual(281);
    expect(parsed?.description.endsWith('word\u2026')).toBe(true);
  });

  it.each([
    ['no documentation URLs', []],
    ['an untrusted first URL', [{ url: 'https://example.com/docs/x/' }]],
    ['a non-docs grafana.com URL', [{ url: 'https://grafana.com/blog/x/' }]],
    ['an http docs URL', [{ url: 'http://grafana.com/docs/x/' }]],
  ])('omits the docs URL when the entry has %s', (_label, documentation_urls) => {
    const [parsed] = parseWhatsNewFeed([rawEntry({ documentation_urls })], 'oss');
    expect(parsed).toBeDefined();
    expect(parsed?.docsUrl).toBeUndefined();
  });

  it("opens the docs for the stack's edition", () => {
    const documentation_urls = [{ url: CLOUD_DOCS }, { url: OSS_DOCS }];
    expect(parseWhatsNewFeed([rawEntry({ documentation_urls })], 'cloud')[0]?.docsUrl).toBe(CLOUD_DOCS);
    expect(parseWhatsNewFeed([rawEntry({ documentation_urls })], 'oss')[0]?.docsUrl).toBe(OSS_DOCS);
  });

  it('keeps an entry whose docs links include null and malformed elements, dropping only those elements', () => {
    const documentation_urls = [
      { text: 'OSS documentation', url: null },
      { text: null, url: OSS_DOCS },
      { text: 'Cloud documentation', url: null },
      { text: null, url: CLOUD_DOCS },
      null,
      'not a link',
    ];
    expect(parseWhatsNewFeed([rawEntry({ documentation_urls })], 'cloud')[0]?.docsUrl).toBe(CLOUD_DOCS);
    expect(parseWhatsNewFeed([rawEntry({ documentation_urls })], 'oss')[0]?.docsUrl).toBe(OSS_DOCS);
  });

  it('keeps an entry whose optional lists hold bad elements or are not lists', () => {
    const [entry] = parseWhatsNewFeed(
      [rawEntry({ tags: [null, 'Alerting', 7], documentation_urls: [{ url: null }] })],
      'oss'
    );
    expect(entry).toMatchObject({ guid: 'https://grafana.com/whats-new/2026-12-04-example', tags: ['Alerting'] });
    expect(entry?.docsUrl).toBeUndefined();
    expect(parseWhatsNewFeed([rawEntry({ tags: 'Alerting', documentation_urls: {} })], 'oss')).toMatchObject([
      { tags: [] },
    ]);
  });

  it('keeps an entry that has no tags or docs links key at all', () => {
    const { tags: _tags, documentation_urls: _links, ...entry } = rawEntry();
    const [parsed] = parseWhatsNewFeed([entry], 'oss');
    expect(parsed).toMatchObject({ guid: entry.guid, tags: [] });
    expect(parsed?.docsUrl).toBeUndefined();
  });

  it('skips internal, malformed and undated entries and keeps the rest', () => {
    const feed = [
      rawEntry({ internal_only: true }),
      rawEntry({ guid: '' }),
      rawEntry({ release_date: 'not a date' }),
      { title: 'no guid' },
      'not an object',
      rawEntry({ guid: 'kept', tags: null, description: null, documentation_urls: null }),
    ];
    expect(parseWhatsNewFeed(feed, 'oss').map(({ guid, tags, description }) => ({ guid, tags, description }))).toEqual([
      { guid: 'kept', tags: [], description: '' },
    ]);
  });

  it('returns no entries for a payload that is not a list', () => {
    expect(parseWhatsNewFeed({ entries: [rawEntry()] }, 'oss')).toEqual([]);
    expect(parseWhatsNewFeed(null, 'oss')).toEqual([]);
  });
});

describe('pickDocsUrl', () => {
  it.each([
    ['cloud', [OSS_DOCS, CLOUD_DOCS], CLOUD_DOCS],
    ['oss', [CLOUD_DOCS, OSS_DOCS], OSS_DOCS],
    ['cloud', [OSS_DOCS], OSS_DOCS],
    ['oss', [CLOUD_DOCS], CLOUD_DOCS],
    [
      'oss',
      ['https://grafana.com/docs/loki/latest/example/', CLOUD_DOCS],
      'https://grafana.com/docs/loki/latest/example/',
    ],
  ] as const)('on %s picks the matching link from %j, else the first', (platform, urls, expected) => {
    expect(pickDocsUrl(urls, platform)).toBe(expected);
  });

  it('never picks an untrusted link, even one that looks like the matching edition', () => {
    expect(pickDocsUrl([OSS_DOCS, 'https://example.com/docs/grafana-cloud/x/'], 'cloud')).toBe(OSS_DOCS);
  });

  it('falls back to the first link only when it is trusted', () => {
    expect(pickDocsUrl(['https://example.com/docs/x/', CLOUD_DOCS], 'oss')).toBeUndefined();
    expect(pickDocsUrl([], 'cloud')).toBeUndefined();
  });
});

describe('loadWhatsNewEntries', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    resetWhatsNewFeedForTests();
    sessionStorage.clear();
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  function respondWith(body: unknown) {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => body });
  }

  it('fetches the public feed once per page load and keeps only recent entries', async () => {
    respondWith([rawEntry(), rawEntry({ guid: 'old', release_date: '2025-01-01T00:00:00Z' })]);

    const [first, second] = await Promise.all([loadWhatsNewEntries(NOW), loadWhatsNewEntries(NOW)]);
    const third = await loadWhatsNewEntries(NOW);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(WHATS_NEW_FEED_URL, expect.objectContaining({ credentials: 'omit' }));
    expect(first.map(({ guid }) => guid)).toEqual(['https://grafana.com/whats-new/2026-12-04-example']);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('reuses the tab session copy after a reload instead of fetching again', async () => {
    respondWith([rawEntry()]);
    const fetched = await loadWhatsNewEntries(NOW);

    resetWhatsNewFeedForTests();
    const reloaded = await loadWhatsNewEntries(NOW);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reloaded).toEqual(fetched);
  });

  it('ignores a corrupt session copy and fetches', async () => {
    sessionStorage.setItem(StorageKeys.WHATS_NEW_FEED_CACHE, '{"entries":[{"guid":1}]}');
    respondWith([rawEntry()]);

    expect(await loadWhatsNewEntries(NOW)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the network request fails', 'fetch_error', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['the request times out', 'timeout', () => fetchMock.mockRejectedValue(new DOMException('Aborted', 'AbortError'))],
    ['the server answers with an error', 'http_status', () => fetchMock.mockResolvedValue({ ok: false, status: 503 })],
    [
      'the body is not JSON',
      'fetch_error',
      () =>
        fetchMock.mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('Unexpected token');
          },
        }),
    ],
  ])('resolves to no entries when %s, without retrying this page load', async (_label, reason, arrange) => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    arrange();

    await expect(loadWhatsNewEntries(NOW)).resolves.toEqual([]);
    await expect(loadWhatsNewEntries(NOW)).resolves.toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(StorageKeys.WHATS_NEW_FEED_CACHE)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ reason }));
    warn.mockRestore();
  });

  it.each([
    ['every entry is unreadable', [{ unexpected: 'shape' }]],
    ['the payload is not a list', { entries: [] }],
  ])('warns and fetches again after a reload when %s', async (_label, body) => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    respondWith(body);

    await expect(loadWhatsNewEntries(NOW)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.any(String), { reason: 'schema_mismatch' });
    expect(sessionStorage.getItem(StorageKeys.WHATS_NEW_FEED_CACHE)).toBeNull();

    respondWith([rawEntry()]);
    resetWhatsNewFeedForTests();
    expect(await loadWhatsNewEntries(NOW)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('caches a readable feed with no recent entries, so a reload does not fetch again', async () => {
    respondWith([rawEntry({ release_date: '2025-01-01T00:00:00Z' })]);

    await expect(loadWhatsNewEntries(NOW)).resolves.toEqual([]);
    resetWhatsNewFeedForTests();
    await expect(loadWhatsNewEntries(NOW)).resolves.toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
