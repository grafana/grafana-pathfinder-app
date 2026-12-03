/**
 * Recommender Package Resolver Tests (Layer 2)
 *
 * Tests the RecommenderPackageResolver against mocked HTTP responses
 * for the GET /api/v1/packages/{id} endpoint.
 */

import type { ContentJson, ManifestJson } from '../types/package.types';

jest.mock('../lib/package-recommendations-client', () => ({
  fetchOnlinePackageRecommendations: jest.fn(),
}));

import { fetchOnlinePackageRecommendations } from '../lib/package-recommendations-client';
import { RecommenderPackageResolver } from './recommender-resolver';

const fetchOnlinePackageRecommendationsMock = fetchOnlinePackageRecommendations as jest.MockedFunction<
  typeof fetchOnlinePackageRecommendations
>;

const BASE_URL = 'https://recommender.example.com';
let mockPublicDemo = false;
jest.mock('../lib/play-public-catalog', () => ({ isPlayPublicCatalogHost: () => mockPublicDemo }));

const FIXTURE_RESOLUTION = {
  id: 'alerting-101',
  contentUrl: 'https://interactive-learning.grafana.net/packages/alerting-101/content.json',
  manifestUrl: 'https://interactive-learning.grafana.net/packages/alerting-101/manifest.json',
  repository: 'interactive-tutorials',
};

const FIXTURE_CONTENT: ContentJson = {
  id: 'alerting-101',
  title: 'Grafana Alerting 101',
  blocks: [{ type: 'markdown', content: '# Alerting' }],
};

const FIXTURE_MANIFEST: ManifestJson = {
  id: 'alerting-101',
  type: 'guide',
  description: 'Learn alerting',
};

// Mock global fetch
const mockFetch = jest.fn();
global.fetch = mockFetch;

describe('RecommenderPackageResolver', () => {
  let resolver: RecommenderPackageResolver;

  beforeEach(() => {
    mockPublicDemo = false;
    resolver = new RecommenderPackageResolver(BASE_URL);
    jest.clearAllMocks();
    fetchOnlinePackageRecommendationsMock.mockResolvedValue({ baseUrl: '', packages: [] });
  });

  it('loads Play guide content and manifests without the backend package index', async () => {
    mockPublicDemo = true;
    fetchOnlinePackageRecommendationsMock.mockImplementation(() => new Promise(() => {}));
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => FIXTURE_RESOLUTION })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => FIXTURE_CONTENT })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => FIXTURE_MANIFEST });
    const result = await resolver.resolve('alerting-101', { loadContent: true });
    expect(result).toMatchObject({ ok: true, content: FIXTURE_CONTENT, manifest: FIXTURE_MANIFEST });
    expect(fetchOnlinePackageRecommendationsMock).not.toHaveBeenCalled();
  });

  it('loads Play learning path metadata and its member without the backend package index', async () => {
    mockPublicDemo = true;
    fetchOnlinePackageRecommendationsMock.mockImplementation(() => new Promise(() => {}));
    const pathManifest = { id: 'alerting-path', type: 'path', milestones: ['alerting-101'] };
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ...FIXTURE_RESOLUTION, id: 'alerting-path' }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => pathManifest })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => FIXTURE_RESOLUTION })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => FIXTURE_CONTENT })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => FIXTURE_MANIFEST });

    const path = await resolver.resolve('alerting-path', { loadContent: 'metadata-only' });
    expect(path).toMatchObject({ ok: true, manifest: pathManifest });
    const member = await resolver.resolve(pathManifest.milestones[0]!, { loadContent: true });
    expect(member).toMatchObject({ ok: true, content: FIXTURE_CONTENT, manifest: FIXTURE_MANIFEST });
    expect(fetchOnlinePackageRecommendationsMock).not.toHaveBeenCalled();
  });

  describe('resolve (metadata only)', () => {
    it('should resolve a package successfully on 200', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });

      const result = await resolver.resolve('alerting-101');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.id).toBe('alerting-101');
        expect(result.contentUrl).toBe(FIXTURE_RESOLUTION.contentUrl);
        expect(result.manifestUrl).toBe(FIXTURE_RESOLUTION.manifestUrl);
        expect(result.repository).toBe('interactive-tutorials');
        expect(result.content).toBeUndefined();
        expect(result.manifest).toBeUndefined();
      }
    });

    it('should construct the URL using the URL API with encoded package ID', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ...FIXTURE_RESOLUTION, id: 'my package/with special' }),
      });

      await resolver.resolve('my package/with special');

      const calledUrl = mockFetch.mock.calls[0]![0] as string;
      expect(calledUrl).toContain('/api/v1/packages/my%20package%2Fwith%20special');
      expect(calledUrl).toStartWith(BASE_URL);
    });

    it('should return not-found on 404', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: () => Promise.resolve({ error: 'package not found', code: 'not-found' }),
      });

      const result = await resolver.resolve('nonexistent');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('not-found');
        expect(result.error.message).toBe('package not found');
        expect(result.error.diagnostic).toEqual({
          source: 'cdn',
          stage: 'resolve',
          reason: 'not-found',
          statusCode: 404,
        });
      }
    });

    it('should return not-found on 400 (invalid package id)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: 'invalid package id', code: 'bad-request' }),
      });

      const result = await resolver.resolve('!!!invalid!!!');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('not-found');
        expect(result.error.diagnostic).toEqual({
          source: 'cdn',
          stage: 'resolve',
          reason: 'not-found',
          statusCode: 400,
        });
      }
    });

    it('should return network-error on other HTTP errors', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
      });

      const result = await resolver.resolve('alerting-101');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('network-error');
        expect(result.error.message).toContain('500');
        expect(result.error.diagnostic).toEqual({
          source: 'cdn',
          stage: 'resolve',
          reason: 'http-error',
          statusCode: 500,
        });
      }
    });

    it('should return network-error on fetch rejection', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Failed to fetch'));

      const result = await resolver.resolve('alerting-101');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('network-error');
        expect(result.error.message).toBe('Failed to fetch');
      }
    });

    it('should return network-error on non-Error rejection', async () => {
      mockFetch.mockRejectedValueOnce('something went wrong');

      const result = await resolver.resolve('alerting-101');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('network-error');
        expect(result.error.message).toBe('Unknown network error');
      }
    });
  });

  describe('entryTitle cross-reference (recommender endpoint carries no title field)', () => {
    // manifestUrl omitted so loadFromCdn's optional manifest fetch is skipped —
    // these tests are scoped to entryTitle, not manifest loading.
    const RESOLUTION_NO_MANIFEST = { ...FIXTURE_RESOLUTION, manifestUrl: '' };

    it('sets entryTitle from the CDN index when loadContent is requested and the id has a matching entry', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(RESOLUTION_NO_MANIFEST),
      });
      fetchOnlinePackageRecommendationsMock.mockResolvedValue({
        baseUrl: 'https://interactive-learning.grafana.net/packages/',
        packages: [{ id: 'alerting-101', path: 'alerting-101/', title: 'Grafana Alerting 101' }],
      });

      const result = await resolver.resolve('alerting-101', { loadContent: 'metadata-only' });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.entryTitle).toBe('Grafana Alerting 101');
      }
    });

    it('leaves entryTitle unset when the index has no matching entry', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(RESOLUTION_NO_MANIFEST),
      });
      fetchOnlinePackageRecommendationsMock.mockResolvedValue({ baseUrl: '', packages: [] });

      const result = await resolver.resolve('alerting-101', { loadContent: 'metadata-only' });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.entryTitle).toBeUndefined();
      }
    });

    // Regression guard for a real latency issue: this fetch used to run
    // unconditionally, blocking fast/no-content callers (e.g. fetchPackageById's
    // verifyPublished probe) on a CDN index fetch they had no use for.
    it('does not fetch the CDN index — or set entryTitle — when loadContent is not requested', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(RESOLUTION_NO_MANIFEST),
      });

      const result = await resolver.resolve('alerting-101');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.entryTitle).toBeUndefined();
      }
      expect(fetchOnlinePackageRecommendationsMock).not.toHaveBeenCalled();
    });
  });

  describe('resolve with loadContent', () => {
    it.each(['metadata-only', true] as const)(
      'preserves path metadata with unsupported prerequisite formats and loadContent=%s',
      async (loadContent) => {
        const manifest = {
          ...FIXTURE_MANIFEST,
          type: 'path',
          milestones: ['first', 'second'],
          tracks: [{ trackId: 'extra', label: 'Extra', guides: ['track-guide'] }],
          prerequisites: [
            { id: ' first ', label: ' <b>Literal</b> ', format: 'html' },
            { id: 'numeric', label: '**Still literal**', format: 42 },
            { id: 'object', label: '[Literal](https://example.com)', format: { type: 'markdown' } },
            { id: 'markdown', label: '**Markdown**', format: 'markdown' },
            { id: 'plain', label: 'Plain' },
          ],
        };
        mockFetch.mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () => Promise.resolve(FIXTURE_RESOLUTION),
        });
        if (loadContent === true) {
          mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(FIXTURE_CONTENT) });
        }
        mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(manifest) });

        const result = await resolver.resolve('alerting-101', { loadContent });

        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.manifest).toMatchObject({
            ...manifest,
            prerequisites: [
              { id: ' first ', label: ' <b>Literal</b> ' },
              { id: 'numeric', label: '**Still literal**' },
              { id: 'object', label: '[Literal](https://example.com)' },
              { id: 'markdown', label: '**Markdown**', format: 'markdown' },
              { id: 'plain', label: 'Plain' },
            ],
          });
          expect(result.content).toEqual(loadContent === true ? FIXTURE_CONTENT : undefined);
        }
        expect(mockFetch).toHaveBeenCalledTimes(loadContent === true ? 3 : 2);
        expect(fetchOnlinePackageRecommendationsMock).toHaveBeenCalledTimes(1);
        expect(mockFetch).toHaveBeenLastCalledWith(FIXTURE_RESOLUTION.manifestUrl, { signal: expect.any(AbortSignal) });
      }
    );

    it('should load content and manifest from CDN on success', async () => {
      // First call: resolution endpoint
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });
      // Second call: content.json from CDN
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_CONTENT),
      });
      // Third call: manifest.json from CDN
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_MANIFEST),
      });

      const result = await resolver.resolve('alerting-101', { loadContent: true });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.content).toEqual(FIXTURE_CONTENT);
        expect(result.manifest).toMatchObject(FIXTURE_MANIFEST);
      }
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should succeed with content only if manifest fetch fails', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_CONTENT),
      });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
      });

      const result = await resolver.resolve('alerting-101', { loadContent: true });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.content).toEqual(FIXTURE_CONTENT);
        expect(result.manifest).toBeUndefined();
      }
    });

    it('should fail if content fetch returns non-200', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
      });

      const result = await resolver.resolve('alerting-101', { loadContent: true });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('network-error');
      }
    });

    it('should fail if content JSON is invalid', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ invalid: 'missing required fields' }),
      });

      const result = await resolver.resolve('alerting-101', { loadContent: true });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('validation-error');
      }
    });

    it('should not fetch CDN content when loadContent is not set', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });

      await resolver.resolve('alerting-101');

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('resolve with metadata-only', () => {
    it('should skip content.json fetch and only load manifest', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_MANIFEST),
      });

      const result = await resolver.resolve('alerting-101', { loadContent: 'metadata-only' });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.content).toBeUndefined();
        expect(result.manifest).toMatchObject(FIXTURE_MANIFEST);
      }
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[1]![0]).toBe(FIXTURE_RESOLUTION.manifestUrl);
    });

    it('should succeed with no manifest when manifest fetch fails', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(FIXTURE_RESOLUTION),
      });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
      });

      const result = await resolver.resolve('alerting-101', { loadContent: 'metadata-only' });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.content).toBeUndefined();
        expect(result.manifest).toBeUndefined();
      }
    });
  });
});

// Custom matcher for URL prefix checking
expect.extend({
  toStartWith(received: string, prefix: string) {
    const pass = received.startsWith(prefix);
    return {
      pass,
      message: () => `expected "${received}" to start with "${prefix}"`,
    };
  },
});

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace jest {
    interface Matchers<R> {
      toStartWith(prefix: string): R;
    }
  }
}

describe('bounded recommender requests', () => {
  it('aborts a hung request and returns a fallback-compatible failure', async () => {
    jest.useFakeTimers();
    mockFetch.mockReset().mockImplementation(() => new Promise(() => {}));
    try {
      const pending = new RecommenderPackageResolver(BASE_URL).resolve('first-dashboard', { loadContent: true });
      await jest.advanceTimersByTimeAsync(1_500);
      expect(await pending).toMatchObject({ ok: false, error: { diagnostic: { reason: 'timeout' } } });
      expect(mockFetch.mock.calls[0]![1].signal.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a response for a different package', async () => {
    mockFetch.mockReset().mockResolvedValue({ ok: true, json: async () => FIXTURE_RESOLUTION });
    expect(await new RecommenderPackageResolver(BASE_URL).resolve('first-dashboard')).toMatchObject({
      ok: false,
      error: { code: 'validation-error' },
    });
  });
});

describe('recommender response validation', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    fetchOnlinePackageRecommendationsMock.mockResolvedValue({ baseUrl: '', packages: [] });
  });

  it.each(['contentUrl', 'manifestUrl'])('rejects an untrusted %s before fetching it', async (field) => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...FIXTURE_RESOLUTION, [field]: 'https://evil.example/content.json' }),
    });
    expect(await new RecommenderPackageResolver(BASE_URL).resolve('alerting-101', { loadContent: true })).toMatchObject(
      { ok: false, error: { code: 'validation-error' } }
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects content belonging to another guide', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => FIXTURE_RESOLUTION })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...FIXTURE_CONTENT, id: 'different' }) });
    expect(await new RecommenderPackageResolver(BASE_URL).resolve('alerting-101', { loadContent: true })).toMatchObject(
      { ok: false, error: { code: 'validation-error' } }
    );
  });

  it.each([undefined, 'different'])('rejects a tutorial manifest with id %s', async (id) => {
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...FIXTURE_RESOLUTION, id: 'first-dashboard' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...FIXTURE_CONTENT, id: 'first-dashboard' }) })
      .mockResolvedValueOnce({
        ok: Boolean(id),
        status: id ? 200 : 404,
        json: async () => ({ ...FIXTURE_MANIFEST, id }),
      });
    expect(
      await new RecommenderPackageResolver(BASE_URL).resolve('first-dashboard', { loadContent: true })
    ).toMatchObject({ ok: false, error: { code: 'validation-error' } });
  });
});
