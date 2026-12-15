/**
 * Integration test for the recommender-disabled branch of ContextService:
 * online package recommendations are merged in alongside bundled interactives.
 */

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(() => ({
    get: jest.fn(),
    post: jest.fn(),
  })),
  config: {
    bootData: {
      settings: { buildInfo: { versionString: 'Grafana v10.0.0' } },
      user: { analytics: { identifier: 'u' }, email: 'e@x', orgRole: 'Admin' },
    },
  },
  locationService: { push: jest.fn() },
  getEchoSrv: jest.fn(() => ({ addEvent: jest.fn() })),
  EchoEventType: { Interaction: 'interaction' },
}));

jest.mock('../utils/dev-mode', () => ({
  isDevModeEnabled: jest.fn(() => false),
  isDevModeEnabledGlobal: jest.fn(() => false),
}));

jest.mock('../lib/hash.util', () => ({
  hashUserData: jest.fn().mockResolvedValue({
    hashedUserId: 'hashed-user',
    hashedEmail: 'hashed-email',
  }),
  hashString: jest.fn(() => Promise.resolve('a'.repeat(64))),
}));

jest.mock('../lib/user-storage', () => ({
  interactiveCompletionStorage: { get: jest.fn().mockResolvedValue(0), set: jest.fn() },
  journeyCompletionStorage: { get: jest.fn().mockResolvedValue(0), set: jest.fn() },
  tabStorage: { get: jest.fn(), set: jest.fn() },
  useUserStorage: jest.fn(),
}));

jest.mock('../lib/learning-journey-content-bridge', () => ({
  fetchContent: jest.fn(),
  getJourneyCompletionPercentageAsync: jest.fn().mockResolvedValue(0),
  resolvePackageMilestones: jest.fn(),
  resolvePackageNavLinks: jest.fn(),
  derivePathSlug: jest.fn(),
}));

jest.mock('../lib/package-recommendations-client', () => {
  const actual = jest.requireActual('../lib/package-recommendations-client');
  return {
    ...actual,
    fetchOnlinePackageRecommendations: jest.fn(),
  };
});

import { ContextService } from './context.service';
import { fetchOnlinePackageRecommendations } from '../lib/package-recommendations-client';
import { ONLINE_PACKAGES_BOOT_BUDGET_MS } from '../constants';

const baseContext = {
  currentPath: '/connections',
  currentUrl: 'http://localhost:3000/connections',
  pathSegments: ['connections'],
  dataSources: [],
  dashboardInfo: null,
  recommendations: [],
  featuredRecommendations: [],
  tags: [],
  isLoading: false,
  recommendationsError: null,
  recommendationsErrorType: null,
  usingFallbackRecommendations: false,
  visualizationType: null,
  grafanaVersion: '10.0.0',
  theme: 'dark',
  timestamp: new Date().toISOString(),
  searchParams: {},
  platform: 'oss' as const,
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ContextService: online package recommendations (recommender-disabled branch)', () => {
  it('merges online package matches into the recommendations list when T&C unaccepted', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'prom-101',
          path: 'prom-101/v1.0.0',
          title: 'Prometheus 101',
          description: 'Intro to Prometheus',
          targeting: { match: { urlPrefix: '/connections' } },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    expect(fetchOnlinePackageRecommendations).toHaveBeenCalledTimes(1);
    const titles = result.recommendations.map((r) => r.title);
    expect(titles).toContain('Prometheus 101');

    const promPackage = result.recommendations.find((r) => r.title === 'Prometheus 101');
    expect(promPackage).toBeDefined();
    expect(promPackage!.url).toBe('package:prom-101');
    expect(promPackage!.type).toBe('package');
    expect(promPackage!.contentUrl).toBe(
      'https://interactive-learning.grafana.net/packages/prom-101/v1.0.0/content.json'
    );
    expect(promPackage!.manifestUrl).toBe(
      'https://interactive-learning.grafana.net/packages/prom-101/v1.0.0/manifest.json'
    );
    // Manifest is the routing hint for processLearningJourneys to render this
    // as guide-style (interactive) rather than learning-journey style.
    expect(promPackage!.manifest).toMatchObject({ id: 'prom-101', type: 'guide' });
  });

  it('normalizes the inlined manifest from the backend into the recommendation', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'prom-lj',
          path: 'prom-lj/v1',
          title: 'Prometheus learning path',
          type: 'path',
          targeting: { match: { urlPrefix: '/connections' } },
          manifest: {
            id: 'prom-lj',
            type: 'path',
            description: 'Connect Prometheus end-to-end.',
            startingLocation: '/connections/datasources',
            minGrafanaVersion: '13.2.0',
            milestones: ['intro', 'install', 'verify'],
            recommends: ['related-1'],
            suggests: ['related-2'],
            // Untrusted field that should be stripped by the allowlist.
            __proto__: { polluted: true },
          },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const rec = result.recommendations.find((r) => r.title === 'Prometheus learning path');
    expect(rec).toBeDefined();
    expect(rec!.manifest).toEqual({
      id: 'prom-lj',
      type: 'path',
      description: 'Connect Prometheus end-to-end.',
      startingLocation: '/connections/datasources',
      minGrafanaVersion: '13.2.0',
      milestones: ['intro', 'install', 'verify'],
      recommends: ['related-1'],
      suggests: ['related-2'],
    });
    // processLearningJourneys uses manifest.milestones to populate totalSteps
    // and pendingMilestoneIds, which gates the rich learning-journey rendering.
    expect(rec!.totalSteps).toBe(3);
    expect(rec!.pendingMilestoneIds).toEqual(['intro', 'install', 'verify']);
    expect(rec!.pendingRecommendIds).toEqual(['related-1']);
    expect(rec!.pendingSuggestIds).toEqual(['related-2']);
  });

  it('drops a non-string minGrafanaVersion rather than carrying it', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'bad-floor',
          path: 'bad-floor/v1',
          title: 'Guide with a bad floor',
          type: 'guide',
          targeting: { match: { urlPrefix: '/connections' } },
          manifest: { id: 'bad-floor', type: 'guide', minGrafanaVersion: 13 },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const rec = result.recommendations.find((r) => r.title === 'Guide with a bad floor');
    expect(rec!.manifest).not.toHaveProperty('minGrafanaVersion');
  });

  it('normalizes prerequisite declarations from the online package manifest', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'no-prerequisites',
          path: 'no-prerequisites/v1',
          title: 'No prerequisites field',
          targeting: { match: { urlPrefix: '/connections' } },
          manifest: { id: 'no-prerequisites', type: 'guide' },
        },
        {
          id: 'empty-prerequisites',
          path: 'empty-prerequisites/v1',
          title: 'Empty prerequisites',
          targeting: { match: { urlPrefix: '/connections' } },
          manifest: { id: 'empty-prerequisites', type: 'guide', prerequisites: [] },
        },
        {
          id: 'valid-prerequisites',
          path: 'valid-prerequisites/v1',
          title: 'Valid prerequisites',
          targeting: { match: { urlPrefix: '/connections' } },
          manifest: {
            id: 'valid-prerequisites',
            type: 'guide',
            prerequisites: [
              { id: 'first', label: '<strong>literal</strong> **text**' },
              { id: 'bad-label', label: ' \t ' },
              { id: ' \t ', label: 'Nonblank label' },
              { id: 'first', label: 'Duplicate ID' },
              { id: 'bad-shape', label: 42 },
              { id: 'second', label: '[literal](url)', format: 'markdown' },
              { id: 'unknown-format', label: '<em>literal</em>', format: 'html' },
              { id: 'numeric-format', label: ' **exact numeric fallback** ', format: 42 },
              { id: 'object-format', label: '<b>exact object fallback</b>', format: { value: 'markdown' } },
            ],
          },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const recommendationsById = new Map(
      result.recommendations.map((recommendation) => [
        (recommendation.manifest as Record<string, unknown> | undefined)?.id,
        recommendation,
      ])
    );
    expect(recommendationsById.get('no-prerequisites')?.manifest).toEqual({
      id: 'no-prerequisites',
      type: 'guide',
    });
    expect(recommendationsById.get('empty-prerequisites')?.manifest).toEqual({
      id: 'empty-prerequisites',
      type: 'guide',
      prerequisites: [],
    });
    expect(recommendationsById.get('valid-prerequisites')?.manifest).toEqual({
      id: 'valid-prerequisites',
      type: 'guide',
      prerequisites: [
        { id: 'first', label: '<strong>literal</strong> **text**' },
        { id: 'second', label: '[literal](url)', format: 'markdown' },
        { id: 'unknown-format', label: '<em>literal</em>' },
        { id: 'numeric-format', label: ' **exact numeric fallback** ' },
        { id: 'object-format', label: '<b>exact object fallback</b>' },
      ],
    });
  });

  it('builds clean content/manifest URLs even when entry.path already has a trailing slash', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'assistant-self-hosted',
          path: 'assistant-self-hosted/',
          title: 'Assistant self-hosted',
          targeting: { match: { urlPrefix: '/connections' } },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const rec = result.recommendations.find((r) => r.title === 'Assistant self-hosted');
    expect(rec).toBeDefined();
    expect(rec!.contentUrl).toBe(
      'https://interactive-learning.grafana.net/packages/assistant-self-hosted/content.json'
    );
    expect(rec!.manifestUrl).toBe(
      'https://interactive-learning.grafana.net/packages/assistant-self-hosted/manifest.json'
    );
    expect(rec!.contentUrl).not.toContain('//content.json');
  });

  it('preserves entry.type=path so the recommendation routes through learning-journey rendering', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'prom-lj',
          path: 'prom-lj/v1',
          title: 'Connect Prometheus (journey)',
          type: 'path',
          targeting: { match: { urlPrefix: '/connections' } },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const journeyPackage = result.recommendations.find((r) => r.title === 'Connect Prometheus (journey)');
    expect(journeyPackage).toBeDefined();
    expect(journeyPackage!.type).toBe('package');
    expect(journeyPackage!.manifest).toMatchObject({ id: 'prom-lj', type: 'path' });
  });

  it('drops online entries whose targeting does not match the current path', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'explore-only',
          path: 'explore/v1',
          title: 'Explore guide',
          targeting: { match: { urlPrefix: '/explore' } },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const titles = result.recommendations.map((r) => r.title);
    expect(titles).not.toContain('Explore guide');
  });

  it('drops entries whose match expression carries no URL constraint at all', async () => {
    // Defense in depth for Bug 1: even after the Go backend was fixed to
    // preserve unknown predicates, an upstream entry that legitimately
    // ships `match: {}` (or only `targetPlatform`) would still vacuously
    // pass the supported-predicate check and then fall through
    // `matchesUrlPrefix`'s "no URL constraint → match" branch.
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'empty-match',
          path: 'empty-match/v1',
          title: 'Empty match',
          // Simulates the post-Go shape Bug 1 produced (`{}`), and also any
          // future upstream entry authored without a URL predicate.
          targeting: { match: {} },
        },
        {
          id: 'platform-only',
          path: 'platform-only/v1',
          title: 'Platform only',
          targeting: { match: { targetPlatform: 'oss' } },
        },
        {
          id: 'or-with-unconstrained-child',
          path: 'or-with-unconstrained-child/v1',
          title: 'OR with empty child',
          // The empty-object child is the easy-out that makes the OR match
          // every URL. Must be rejected even though the supported-predicate
          // check passes.
          targeting: {
            match: { or: [{}, { urlPrefix: '/connections' }] },
          },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const titles = result.recommendations.map((r) => r.title);
    expect(titles).not.toContain('Empty match');
    expect(titles).not.toContain('Platform only');
    expect(titles).not.toContain('OR with empty child');
  });

  it('drops entries whose targeting uses unsupported predicates (e.g. urlRegex)', async () => {
    // Real-world case: `assistant-self-hosted` uses `urlRegex: "^/?$"` inside
    // an OR. The base matchers don't understand urlRegex and fall through to
    // "no URL constraint", so without fail-closed handling the entry would
    // appear on every page on OSS.
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'assistant-self-hosted',
          path: 'assistant-self-hosted/',
          title: 'Grafana Assistant',
          targeting: {
            match: {
              and: [
                {
                  or: [
                    { urlRegex: '^/?$' },
                    { urlPrefix: '/connections' },
                    { urlPrefix: '/plugins/grafana-assistant-app' },
                  ],
                },
                { targetPlatform: 'oss' },
              ],
            },
          },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const titles = result.recommendations.map((r) => r.title);
    expect(titles).not.toContain('Grafana Assistant');
  });

  it('drops online entries whose targetPlatform does not match', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'cloud-only',
          path: 'cloud-only/v1',
          title: 'Cloud-only guide',
          targeting: {
            match: { and: [{ urlPrefix: '/connections' }, { targetPlatform: 'cloud' }] },
          },
        },
      ],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    const titles = result.recommendations.map((r) => r.title);
    expect(titles).not.toContain('Cloud-only guide');
  });

  it('does not call the online package client when the recommender is enabled', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: '',
      packages: [],
    });

    // Shape the V1 response so getExternalRecommendations resolves cleanly.
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ recommendations: [] }),
    }) as any;

    await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: true,
      recommenderServiceUrl: 'https://recommender.grafana.com',
    });

    expect(fetchOnlinePackageRecommendations).not.toHaveBeenCalled();
  });

  it('retains CDN prefix matching for other bundled tutorials and unrelated packages', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        { id: 'loki-grafana-101', path: 'loki-grafana-101', targeting: { match: { urlPrefix: '/connections' } } },
        { id: 'all-pages', path: 'all-pages', targeting: { match: { urlPrefix: '/' } } },
      ],
    });

    const { recommendations } = await ContextService.fetchRecommendations(
      { ...baseContext, currentPath: '/connections/datasources' },
      { acceptedTermsAndConditions: false }
    );

    expect(recommendations.map((r) => r.url)).toEqual(
      expect.arrayContaining(['package:loki-grafana-101', 'package:all-pages'])
    );
  });

  describe.each(['oss', 'cloud'] as const)('Home tutorials on %s', (platform) => {
    const home = [
      { id: 'welcome-to-grafana', targetPlatform: 'oss' },
      { id: 'first-dashboard', targetPlatform: 'oss' },
      { id: 'welcome-to-grafana-cloud', targetPlatform: 'cloud' },
      { id: 'first-dashboard-cloud', targetPlatform: 'cloud' },
    ];

    it.each(['offline', 'exact', 'legacy'])('keeps %s recommendations on Home only', async (mode) => {
      const packages = home.map(({ id, targetPlatform }) => ({
        id,
        path: id,
        targeting: {
          match:
            mode === 'legacy'
              ? { and: [{ urlPrefix: '/' }, { targetPlatform }] }
              : { or: [{ and: [{ urlRegex: '^/$' }, { targetPlatform }] }] },
        },
      }));
      (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
        baseUrl: 'https://interactive-learning.grafana.net/packages/',
        packages: mode === 'offline' ? [] : packages,
      });

      for (const currentPath of ['/', '/alerting', '/dashboards']) {
        const { recommendations } = await ContextService.fetchRecommendations(
          { ...baseContext, currentPath, platform },
          { acceptedTermsAndConditions: false }
        );
        const urls = recommendations
          .map((r) => r.url)
          .filter((url) => home.some(({ id }) => url === `bundled:${id}` || url === `package:${id}`));
        const expected = home.filter((entry) => entry.targetPlatform === platform).map(({ id }) => `bundled:${id}`);
        expect(urls.sort()).toEqual(currentPath === '/' ? expected.sort() : []);
      }
    });
  });

  it('returns bundled recommendations only when the online client returns none', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockResolvedValue({
      baseUrl: '',
      packages: [],
    });

    const result = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });

    expect(fetchOnlinePackageRecommendations).toHaveBeenCalledTimes(1);
    expect(Array.isArray(result.recommendations)).toBe(true);
  });
});

describe('ContextService: online package boot budget', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns bundled/static recommendations without error when the online fetch exceeds the boot budget', async () => {
    (fetchOnlinePackageRecommendations as jest.Mock).mockReturnValue(new Promise(() => {}));

    const pending = ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });
    await jest.advanceTimersByTimeAsync(ONLINE_PACKAGES_BOOT_BUDGET_MS + 1);
    const result = await pending;

    expect(result.error).toBeNull();
    expect(result.errorType).toBeNull();
    expect(Array.isArray(result.recommendations)).toBe(true);
    // The race abandons the await; it must not retry or cancel the request.
    expect(fetchOnlinePackageRecommendations).toHaveBeenCalledTimes(1);
  });

  it('picks up late-arriving online packages on the next fetchRecommendations cycle', async () => {
    const online = {
      baseUrl: 'https://interactive-learning.grafana.net/packages/',
      packages: [
        {
          id: 'prom-101',
          path: 'prom-101/v1.0.0',
          title: 'Prometheus 101',
          targeting: { match: { urlPrefix: '/connections' } },
        },
      ],
    };
    (fetchOnlinePackageRecommendations as jest.Mock)
      .mockReturnValueOnce(new Promise(() => {}))
      // Second cycle: the client serves its now-populated module cache.
      .mockResolvedValueOnce(online);

    const first = ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });
    await jest.advanceTimersByTimeAsync(ONLINE_PACKAGES_BOOT_BUDGET_MS + 1);
    const firstResult = await first;
    expect(firstResult.recommendations.map((r) => r.title)).not.toContain('Prometheus 101');

    const second = await ContextService.fetchRecommendations(baseContext, {
      acceptedTermsAndConditions: false,
    });
    expect(second.recommendations.map((r) => r.title)).toContain('Prometheus 101');
  });
});
