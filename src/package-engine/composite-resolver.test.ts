/**
 * Composite Package Resolver Tests (Layer 2)
 *
 * Tests resolution ordering, fallback behavior, and recommender gating.
 */

import type { GuideDiagnostic } from '../types/guide-diagnostics.types';
import type { PackageResolution, PackageResolver, ResolveOptions } from '../types/package.types';

import { CompositePackageResolver, createCompositeResolver, createPublicCatalogResolver } from './composite-resolver';

let mockPublicDemo = false;
jest.mock('../lib/play-public-catalog', () => ({ isPlayPublicCatalogHost: () => mockPublicDemo }));

afterEach(() => {
  mockPublicDemo = false;
});

jest.mock('./resolver', () => ({
  createBundledResolver: jest.fn(() => mockBundledResolver),
}));

jest.mock('./recommender-resolver', () => ({
  RecommenderPackageResolver: jest.fn().mockImplementation(() => mockRecommenderResolver),
}));

jest.mock('./app-platform-resolver', () => ({
  AppPlatformPackageResolver: jest.fn().mockImplementation(() => mockAppPlatformResolver),
}));

const mockBundledResolver: PackageResolver = {
  resolve: jest.fn(),
};

const mockRecommenderResolver: PackageResolver = {
  resolve: jest.fn(),
};

const mockAppPlatformResolver: PackageResolver = {
  resolve: jest.fn(),
};

const SUCCESS_BUNDLED: PackageResolution = {
  ok: true,
  id: 'test-guide',
  contentUrl: 'bundled:test-guide/content.json',
  manifestUrl: 'bundled:test-guide/manifest.json',
  repository: 'bundled',
};

const SUCCESS_RECOMMENDER: PackageResolution = {
  ok: true,
  id: 'remote-guide',
  contentUrl: 'https://cdn.example.com/remote-guide/content.json',
  manifestUrl: 'https://cdn.example.com/remote-guide/manifest.json',
  repository: 'interactive-tutorials',
};

const NOT_FOUND: PackageResolution = {
  ok: false,
  id: 'missing',
  error: { code: 'not-found', message: 'not found' },
};

it('does not use organization storage when public catalog resolution misses', async () => {
  jest.clearAllMocks();
  jest.mocked(mockBundledResolver.resolve).mockResolvedValue(NOT_FOUND);
  jest.mocked(mockRecommenderResolver.resolve).mockResolvedValue(NOT_FOUND);
  const resolver = createPublicCatalogResolver();
  expect((await resolver.resolve('missing', { loadContent: true })).ok).toBe(false);
  expect(mockAppPlatformResolver.resolve).not.toHaveBeenCalled();
  expect(jest.requireMock('./app-platform-resolver').AppPlatformPackageResolver).not.toHaveBeenCalled();
});

describe('CompositePackageResolver', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('failure diagnostics', () => {
    const publicMiss: GuideDiagnostic = { source: 'cdn', stage: 'resolve', reason: 'not-found' };
    const privateMiss: GuideDiagnostic = {
      source: 'app-platform',
      stage: 'resolve',
      reason: 'http-error',
      statusCode: 404,
    };
    const indexUnavailable: GuideDiagnostic = { source: 'cdn', stage: 'resolve', reason: 'index-unavailable' };
    const privateDenied: GuideDiagnostic = {
      source: 'app-platform',
      stage: 'resolve',
      reason: 'http-error',
      statusCode: 403,
    };

    it.each([
      [publicMiss, privateMiss, publicMiss],
      [indexUnavailable, privateMiss, indexUnavailable],
      [publicMiss, privateDenied, privateDenied],
      [indexUnavailable, privateDenied, indexUnavailable],
      [publicMiss, { source: 'app-platform', stage: 'resolve', reason: 'backend-unavailable' }, publicMiss],
    ] as Array<[GuideDiagnostic, GuideDiagnostic, GuideDiagnostic]>)(
      'selects the diagnostic for %j followed by %j',
      async (publicDiagnostic, privateDiagnostic, expected) => {
        const finalFailure: PackageResolution = {
          ok: false,
          id: 'missing',
          repository: 'app-platform',
          error: { code: 'not-found', message: 'App platform lookup failed', diagnostic: privateDiagnostic },
        };
        const composite = new CompositePackageResolver([
          { resolve: jest.fn().mockResolvedValue(NOT_FOUND) },
          {
            resolve: jest.fn().mockResolvedValue({
              ok: false,
              id: 'missing',
              error: { code: 'not-found', message: 'Public lookup failed', diagnostic: publicDiagnostic },
            }),
          },
          { resolve: jest.fn().mockResolvedValue(finalFailure) },
        ]);

        expect(await composite.resolve('missing')).toEqual({
          ...finalFailure,
          error: { ...finalFailure.error, diagnostic: expected },
        });
      }
    );

    it('returns successful fallback without carrying an earlier failure diagnostic', async () => {
      const composite = new CompositePackageResolver([
        {
          resolve: jest.fn().mockResolvedValue({
            ok: false,
            id: 'remote-guide',
            error: { code: 'network-error', message: 'unavailable', diagnostic: indexUnavailable },
          }),
        },
        { resolve: jest.fn().mockResolvedValue(SUCCESS_RECOMMENDER) },
      ]);
      expect(await composite.resolve('remote-guide')).toEqual(SUCCESS_RECOMMENDER);
    });
  });

  describe('resolution ordering', () => {
    it('should return the first successful result (bundled wins)', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValueOnce(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver, mockRecommenderResolver]);
      const result = await composite.resolve('test-guide');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.repository).toBe('bundled');
      }
      expect(mockRecommenderResolver.resolve).not.toHaveBeenCalled();
    });

    it('should fall through to recommender when bundled misses', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValueOnce(NOT_FOUND);
      (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValueOnce(SUCCESS_RECOMMENDER);

      const composite = new CompositePackageResolver([mockBundledResolver, mockRecommenderResolver]);
      const result = await composite.resolve('remote-guide');

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.repository).toBe('interactive-tutorials');
      }
      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
      expect(mockRecommenderResolver.resolve).toHaveBeenCalledTimes(1);
    });

    it('should return the last failure when all resolvers miss', async () => {
      const recommenderFailure: PackageResolution = {
        ok: false,
        id: 'missing',
        error: { code: 'network-error', message: 'timeout' },
      };
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValueOnce(NOT_FOUND);
      (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValueOnce(recommenderFailure);

      const composite = new CompositePackageResolver([mockBundledResolver, mockRecommenderResolver]);
      const result = await composite.resolve('missing');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('network-error');
      }
    });

    it('should pass resolve options through to all resolvers', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValueOnce(NOT_FOUND);
      (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValueOnce(SUCCESS_RECOMMENDER);

      const options: ResolveOptions = { loadContent: true };
      const composite = new CompositePackageResolver([mockBundledResolver, mockRecommenderResolver]);
      await composite.resolve('remote-guide', options);

      expect(mockBundledResolver.resolve).toHaveBeenCalledWith('remote-guide', options);
      expect(mockRecommenderResolver.resolve).toHaveBeenCalledWith('remote-guide', options);
    });
  });

  describe('empty resolver list', () => {
    it('should return a not-found failure with no resolvers', async () => {
      const composite = new CompositePackageResolver([]);
      const result = await composite.resolve('anything');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('not-found');
        expect(result.error.message).toContain('No resolvers configured');
      }
    });
  });

  describe('single resolver', () => {
    it('should work with only the bundled resolver', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValueOnce(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      const result = await composite.resolve('test-guide');

      expect(result.ok).toBe(true);
    });
  });

  describe('resolution caching', () => {
    it('should return cached result for the same packageId and options', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      const first = await composite.resolve('test-guide');
      const second = await composite.resolve('test-guide');

      expect(first).toBe(second);
      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
    });

    it('should cache separately for loadContent true vs false', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      await composite.resolve('test-guide', { loadContent: false });
      await composite.resolve('test-guide', { loadContent: true });

      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(2);
    });

    it('caches separately per locale, and keeps the no-locale entry apart', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      await composite.resolve('test-guide', { loadContent: true, locale: 'ja' });
      await composite.resolve('test-guide', { loadContent: true, locale: 'es' });
      await composite.resolve('test-guide', { loadContent: true });
      await composite.resolve('test-guide', { loadContent: true, locale: 'ja' });

      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(3);
    });

    it('should cache separately for different package IDs', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      await composite.resolve('guide-a');
      await composite.resolve('guide-b');

      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(2);
    });

    it('should cache failures too (prevents repeated failed lookups)', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(NOT_FOUND);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      const first = await composite.resolve('missing');
      const second = await composite.resolve('missing');

      expect(first).toBe(second);
      expect(first.ok).toBe(false);
      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
    });

    // A caller that already knows the prior call for this exact
    // packageId/loadContent/verifyPublished combination failed needs a way
    // to force a genuinely fresh attempt for a static-tier (bundled/CDN)
    // failure — the kind this suite's own test just above proves is
    // negatively cached and NOT evicted on failure, unlike app-platform's.
    // Without `bypassCache`, that caller would silently get back the
    // identical already-failed cached promise, never retrying anything.
    it('bypassCache forces a fresh attempt past a cached static-tier failure, and refreshes the cache', async () => {
      const resolveMock = mockBundledResolver.resolve as jest.Mock;
      resolveMock.mockResolvedValueOnce(NOT_FOUND).mockResolvedValueOnce(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      const first = await composite.resolve('missing');
      expect(first.ok).toBe(false);

      const retried = await composite.resolve('missing', { bypassCache: true });
      expect(retried.ok).toBe(true);
      expect(resolveMock).toHaveBeenCalledTimes(2);

      // The cache is refreshed with the successful retry, not just bypassed
      // for that one call — a later ordinary call reuses it rather than
      // re-attempting or reverting to the stale failure.
      const third = await composite.resolve('missing');
      expect(third).toBe(retried);
      expect(resolveMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('app-platform cache bypass (§6.8)', () => {
    const SUCCESS_APP_PLATFORM: PackageResolution = {
      ok: true,
      id: 'fe-alerting-01',
      contentUrl: 'backend-guide:fe-alerting-01',
      manifestUrl: 'app-platform:stacks-123/fe-alerting-01',
      repository: 'app-platform',
    };

    it('never caches successful app-platform resolutions — each call re-fetches', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_APP_PLATFORM);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      const first = await composite.resolve('fe-alerting-01');
      const second = await composite.resolve('fe-alerting-01');

      expect(first).toEqual(second);
      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(2);
    });

    it('still caches successful bundled/CDN resolutions (regression guard)', async () => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);

      const composite = new CompositePackageResolver([mockBundledResolver]);
      await composite.resolve('test-guide');
      await composite.resolve('test-guide');

      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
    });

    it('does not cache app-platform failures — a member published later re-resolves (§6.8)', async () => {
      const appPlatformFailure: PackageResolution = {
        ok: false,
        id: 'fe-missing',
        error: { code: 'not-found', message: 'not found' },
        // App-platform failures carry the repository so the composite can skip
        // negative-caching them (static-tier failures don't, so they stay cached).
        repository: 'app-platform',
      };
      (mockBundledResolver.resolve as jest.Mock)
        .mockResolvedValueOnce(appPlatformFailure) // not published yet
        .mockResolvedValueOnce(SUCCESS_APP_PLATFORM); // author publishes it

      const composite = new CompositePackageResolver([mockBundledResolver]);
      const first = await composite.resolve('fe-missing');
      const second = await composite.resolve('fe-missing');

      expect(first.ok).toBe(false);
      expect(second.ok).toBe(true);
      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(2);
    });

    it('does not let a same-tick unverified call satisfy a verified call for the same id (#1561)', async () => {
      const DRAFT_FAILURE: PackageResolution = {
        ok: false,
        id: 'fe-draft',
        error: { code: 'not-found', message: 'draft' },
        repository: 'app-platform',
      };
      (mockBundledResolver.resolve as jest.Mock).mockImplementation(async (id: string, options?: ResolveOptions) =>
        options?.verifyPublished ? DRAFT_FAILURE : SUCCESS_APP_PLATFORM
      );

      const composite = new CompositePackageResolver([mockBundledResolver]);

      // Fire both synchronously in the same tick, unverified first — this is
      // the ordering that used to land in the cache before the verified call's
      // own cache lookup ran, silently reusing the unverified success.
      const unverified = composite.resolve('fe-draft', { loadContent: false });
      const verified = composite.resolve('fe-draft', { loadContent: false, verifyPublished: true });

      const [unverifiedResult, verifiedResult] = await Promise.all([unverified, verified]);

      expect(unverifiedResult.ok).toBe(true);
      expect(verifiedResult.ok).toBe(false);
      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(2);
    });

    it('truly concurrent calls still share one in-flight resolution (dedup preserved)', async () => {
      let resolveFn!: (value: PackageResolution) => void;
      (mockBundledResolver.resolve as jest.Mock).mockReturnValue(
        new Promise<PackageResolution>((resolve) => {
          resolveFn = resolve;
        })
      );

      const composite = new CompositePackageResolver([mockBundledResolver]);
      const first = composite.resolve('fe-alerting-01');
      const second = composite.resolve('fe-alerting-01');

      resolveFn(SUCCESS_APP_PLATFORM);
      await Promise.all([first, second]);

      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
    });
  });
});

describe('CompositePackageResolver degradation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should propagate thrown errors from resolvers (not silently swallowed)', async () => {
    (mockBundledResolver.resolve as jest.Mock).mockRejectedValueOnce(new Error('Unexpected resolver crash'));

    const composite = new CompositePackageResolver([mockBundledResolver, mockRecommenderResolver]);

    await expect(composite.resolve('test-guide')).rejects.toThrow('Unexpected resolver crash');
  });

  // Eviction has to land on the first-hop reaction, not on a derived promise:
  // a caller retrying inside its own rejection handler would otherwise be
  // handed the still-cached rejected promise and never reach the resolver.
  it('evicts a rejected resolution before the caller can retry synchronously', async () => {
    (mockBundledResolver.resolve as jest.Mock)
      .mockRejectedValueOnce(new Error('Unexpected resolver crash'))
      .mockResolvedValueOnce(SUCCESS_BUNDLED);

    const composite = new CompositePackageResolver([mockBundledResolver]);

    const retried = await composite.resolve('test-guide').catch(() => composite.resolve('test-guide'));

    expect(retried).toEqual(SUCCESS_BUNDLED);
    expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(2);
  });

  it('should return network-error code when both resolvers fail with network-error', async () => {
    const bundledNetworkError: PackageResolution = {
      ok: false,
      id: 'some-guide',
      error: { code: 'network-error', message: 'bundled resolver unreachable' },
    };
    const recommenderNetworkError: PackageResolution = {
      ok: false,
      id: 'some-guide',
      error: { code: 'network-error', message: 'recommender unreachable' },
    };
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValueOnce(bundledNetworkError);
    (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValueOnce(recommenderNetworkError);

    const composite = new CompositePackageResolver([mockBundledResolver, mockRecommenderResolver]);
    const result = await composite.resolve('some-guide');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('network-error');
    }
  });

  it('should return bundled success even when recommender would fail', async () => {
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValueOnce(SUCCESS_BUNDLED);
    (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValueOnce({
      ok: false,
      id: 'test-guide',
      error: { code: 'network-error', message: 'recommender down' },
    });

    const composite = new CompositePackageResolver([mockBundledResolver, mockRecommenderResolver]);
    const result = await composite.resolve('test-guide');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.repository).toBe('bundled');
    }
    expect(mockRecommenderResolver.resolve).not.toHaveBeenCalled();
  });
});

describe('createCompositeResolver', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('keeps Play public guides working after settings resolve with consent unset', async () => {
    mockPublicDemo = true;
    jest.mocked(mockBundledResolver.resolve).mockReset().mockResolvedValue(NOT_FOUND);
    jest.mocked(mockRecommenderResolver.resolve).mockReset().mockResolvedValue(SUCCESS_RECOMMENDER);
    const config = { acceptedTermsAndConditions: false, recommenderServiceUrl: 'https://custom.example.com' };
    const resolver = createCompositeResolver(config);

    expect(await resolver.resolve('remote-guide', { loadContent: true })).toEqual(SUCCESS_RECOMMENDER);
    expect(jest.requireMock('./recommender-resolver').RecommenderPackageResolver).toHaveBeenCalledWith(
      'https://recommender.grafana.com'
    );
    expect(mockAppPlatformResolver.resolve).not.toHaveBeenCalled();
  });

  it('should create a resolver with only bundled when recommender is disabled', () => {
    const resolver = createCompositeResolver({ acceptedTermsAndConditions: false });
    expect(resolver).toBeInstanceOf(CompositePackageResolver);

    const { RecommenderPackageResolver } = require('./recommender-resolver');
    expect(RecommenderPackageResolver).not.toHaveBeenCalled();
  });

  it('should create a resolver with bundled + recommender when enabled', () => {
    const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
    expect(resolver).toBeInstanceOf(CompositePackageResolver);

    const { RecommenderPackageResolver } = require('./recommender-resolver');
    expect(RecommenderPackageResolver).toHaveBeenCalledWith('https://recommender.grafana.com');
  });

  it('always creates an AppPlatformPackageResolver, appended last (bundled-first precedence, §6.6)', async () => {
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(NOT_FOUND);
    (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValue(NOT_FOUND);
    const SUCCESS_APP_PLATFORM: PackageResolution = {
      ok: true,
      id: 'fe-alerting-01',
      contentUrl: 'backend-guide:fe-alerting-01',
      manifestUrl: 'app-platform:stacks-123/fe-alerting-01',
      repository: 'app-platform',
    };
    (mockAppPlatformResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_APP_PLATFORM);

    const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
    const result = await resolver.resolve('fe-alerting-01');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.repository).toBe('app-platform');
    }
    // Bundled and recommender were tried first and missed before app-platform answered.
    expect(mockBundledResolver.resolve).toHaveBeenCalled();
    expect(mockRecommenderResolver.resolve).toHaveBeenCalled();
  });

  it('bundled still wins over app-platform on an ID collision (§6.6)', async () => {
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);

    const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
    const result = await resolver.resolve('test-guide');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.repository).toBe('bundled');
    }
    expect(mockAppPlatformResolver.resolve).not.toHaveBeenCalled();
  });

  it('should use custom recommender URL from config', () => {
    const resolver = createCompositeResolver({
      acceptedTermsAndConditions: true,
      recommenderServiceUrl: 'https://custom-recommender.example.com',
    });
    expect(resolver).toBeInstanceOf(CompositePackageResolver);

    const { RecommenderPackageResolver } = require('./recommender-resolver');
    expect(RecommenderPackageResolver).toHaveBeenCalledWith('https://custom-recommender.example.com');
  });

  // Finding #4: app-platform is the composite's last resolver, so its failure is
  // the `lastFailure` returned on every all-miss. Only failures from an actual
  // upstream attempt carry `repository` (and should evict); the cheap declines
  // (GAP off / no namespace) must NOT, or negative caching is repealed for every
  // tier. These run against the real createCompositeResolver, not a 1-resolver
  // composite, which is why the existing single-resolver tests missed it.
  it('caches a non-tutorial all-miss when app-platform merely declines (untagged failure)', async () => {
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(NOT_FOUND);
    (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValue(NOT_FOUND);
    // A cheap decline (e.g. GAP toggle off) — no request issued, no repository tag.
    (mockAppPlatformResolver.resolve as jest.Mock).mockResolvedValue({
      ok: false,
      id: 'missing',
      error: { code: 'not-found', message: 'App Platform backend is not available on this instance' },
    });

    const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
    await resolver.resolve('missing');
    await resolver.resolve('missing');

    expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
    expect(mockRecommenderResolver.resolve).toHaveBeenCalledTimes(1);
    expect(mockAppPlatformResolver.resolve).toHaveBeenCalledTimes(1);
  });

  it('re-resolves an all-miss when app-platform made a real attempt (tagged failure)', async () => {
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(NOT_FOUND);
    (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValue(NOT_FOUND);
    // A real upstream not-found (member not yet published) — tagged so a later
    // publish is picked up.
    (mockAppPlatformResolver.resolve as jest.Mock).mockResolvedValue({
      ok: false,
      id: 'fe-x',
      error: { code: 'not-found', message: 'not published yet' },
      repository: 'app-platform',
    });

    const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
    await resolver.resolve('fe-x');
    await resolver.resolve('fe-x');

    expect(mockAppPlatformResolver.resolve).toHaveBeenCalledTimes(2);
  });
});

describe('online-first bundled fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mockBundledResolver.resolve as jest.Mock).mockReset();
    (mockRecommenderResolver.resolve as jest.Mock).mockReset();
    (mockAppPlatformResolver.resolve as jest.Mock).mockReset();
  });

  it('prefers the recommender for a colliding bundled ID', async () => {
    (mockRecommenderResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_RECOMMENDER);
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);
    const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
    expect(await resolver.resolve('first-dashboard')).toEqual(SUCCESS_RECOMMENDER);
    expect(mockBundledResolver.resolve).not.toHaveBeenCalled();
  });

  it('falls back on failure and retries online after recovery', async () => {
    (mockRecommenderResolver.resolve as jest.Mock)
      .mockResolvedValueOnce(NOT_FOUND)
      .mockResolvedValueOnce(SUCCESS_RECOMMENDER);
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);
    const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
    expect(await resolver.resolve('first-dashboard', { loadContent: true })).toEqual(SUCCESS_BUNDLED);
    expect(await resolver.resolve('first-dashboard', { loadContent: true })).toEqual(SUCCESS_RECOMMENDER);
  });
});

describe('bundled-only resolution stays local and cached', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mockBundledResolver.resolve as jest.Mock).mockReset();
    (mockRecommenderResolver.resolve as jest.Mock).mockReset();
    (mockAppPlatformResolver.resolve as jest.Mock).mockReset();
  });

  it.each(['block-editor-tutorial', 'json-guide-demo', 'e2e-framework-test'])(
    '%s never contacts the enabled recommender',
    async (id) => {
      (mockBundledResolver.resolve as jest.Mock).mockResolvedValue({ ...SUCCESS_BUNDLED, id });
      (mockRecommenderResolver.resolve as jest.Mock).mockImplementation(() => new Promise(() => {}));
      const resolver = createCompositeResolver({ acceptedTermsAndConditions: true });
      await expect(resolver.resolve(id, { loadContent: 'metadata-only' })).resolves.toMatchObject({
        repository: 'bundled',
      });
      await resolver.resolve(id, { loadContent: 'metadata-only' });
      expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
      expect(mockRecommenderResolver.resolve).not.toHaveBeenCalled();
    }
  );

  it('keeps migrated tutorials local when consent is absent', async () => {
    (mockBundledResolver.resolve as jest.Mock).mockResolvedValue(SUCCESS_BUNDLED);
    const resolver = createCompositeResolver({ acceptedTermsAndConditions: false });
    await resolver.resolve('first-dashboard');
    await resolver.resolve('first-dashboard');
    expect(mockBundledResolver.resolve).toHaveBeenCalledTimes(1);
    expect(mockRecommenderResolver.resolve).not.toHaveBeenCalled();
  });
});
