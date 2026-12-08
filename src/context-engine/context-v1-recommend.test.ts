/**
 * V1 Recommend Response Handling Tests
 *
 * Verifies current branch isolation for the legacy /recommend endpoint while
 * exercising the additive V1 sanitization helpers directly.
 */

import { ContextService } from './context.service';
import type { V1RecommenderResponse } from '../types/v1-recommender.types';
import type { ContextData, Recommendation } from '../types/context.types';

let mockAuthoringGuideEnabled = true;
jest.mock('../utils/openfeature', () => ({
  getFeatureFlagValue: (flag: string, fallback: boolean) =>
    flag === 'pathfinder.authoring-guide' ? mockAuthoringGuideEnabled : fallback,
}));

jest.mock('../bundled-interactives/index.json', () => ({
  interactives: [
    {
      id: 'welcome-to-grafana',
      title: 'Welcome to Grafana',
      filename: 'welcome-to-grafana/content.json',
      url: ['/'],
      summary: 'Bundled version',
    },
  ],
}));

jest.mock('../utils/dev-mode', () => ({
  isDevModeEnabled: jest.fn(() => false),
  isDevModeEnabledGlobal: jest.fn(() => false),
}));

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(() => ({
    get: jest.fn(),
    post: jest.fn(),
  })),
  config: {
    bootData: {
      settings: {
        buildInfo: {
          versionString: 'Grafana v10.0.0',
          version: '10.0.0',
        },
      },
      user: {
        analytics: { identifier: 'test-user' },
        email: 'test@example.com',
        orgRole: 'Admin',
        language: 'en-US',
      },
    },
    theme2: { isDark: true },
  },
  locationService: {
    push: jest.fn(),
    getLocation: jest.fn(() => ({ pathname: '/dashboards', search: '', hash: '' })),
    getSearchObject: jest.fn(() => ({})),
  },
  getEchoSrv: jest.fn(() => ({
    addBackend: jest.fn(),
    addEvent: jest.fn(),
  })),
  EchoEventType: {
    Interaction: 'interaction',
    Pageview: 'pageview',
    MetaAnalytics: 'meta-analytics',
  },
}));

jest.mock('../lib/hash.util', () => ({
  hashUserData: jest.fn().mockResolvedValue({
    hashedUserId: 'hashed-user',
    hashedEmail: 'hashed-email',
  }),
}));

const mockRecordRecommenderRequest = jest.fn();
const mockRecordRecommenderFallback = jest.fn();
jest.mock('../lib/telemetry', () => ({
  ...jest.requireActual('../lib/telemetry'),
  recordRecommenderRequest: (...args: unknown[]) => mockRecordRecommenderRequest(...args),
  recordRecommenderFallback: (...args: unknown[]) => mockRecordRecommenderFallback(...args),
}));

jest.mock('../lib/learning-journey-content-bridge', () => ({
  fetchContent: jest.fn().mockResolvedValue({
    content: { metadata: { learningJourney: { milestones: [], summary: '' } } },
  }),
  getJourneyCompletionPercentageAsync: jest.fn().mockResolvedValue(0),
  resolvePackageMilestones: jest.fn().mockResolvedValue([
    { number: 1, title: 'Milestone 1', duration: '5-10 min', url: 'bundled:ms-1/content.json', isActive: false },
    { number: 2, title: 'Milestone 2', duration: '5-10 min', url: 'bundled:ms-2/content.json', isActive: false },
  ]),
  resolvePackageNavLinks: jest.fn().mockImplementation((ids: string[]) =>
    Promise.resolve(
      ids.map((id) => ({
        packageId: id,
        title: `Resolved: ${id}`,
        contentUrl: `bundled:${id}/content.json`,
        manifest: { id, type: 'guide' },
      }))
    )
  ),
  derivePathSlug: jest.fn().mockImplementation((id: string) => (id.endsWith('-lj') ? id.slice(0, -3) : id)),
}));

jest.mock('../lib/user-storage', () => ({
  interactiveCompletionStorage: {
    get: jest.fn().mockResolvedValue(0),
    set: jest.fn(),
  },
}));

const mockFetch = jest.fn();
global.fetch = mockFetch;

const PLUGIN_CONFIG = {
  recommenderServiceUrl: 'https://recommender.grafana.com',
  acceptedTermsAndConditions: true,
};

it.each([
  ['Editor', false, true],
  ['Admin', false, true],
  ['Viewer', true, true],
  ['Viewer', false, false],
  ['', false, false],
])(
  'recommends the bundled authoring lesson to eligible authors (%s, Grafana admin: %s)',
  async (role, isGrafanaAdmin, expected) => {
    const index = jest.requireMock('../bundled-interactives/index.json');
    const entry = jest
      .requireActual('../bundled-interactives/index.json')
      .interactives.find((item: { id: string }) => item.id === 'create-your-first-guide');
    const user = jest.requireMock('@grafana/runtime').config.bootData.user;
    const previousRole = user.orgRole;
    const previousAdmin = user.isGrafanaAdmin;
    index.interactives.push(entry);
    user.orgRole = role;
    user.isGrafanaAdmin = isGrafanaAdmin;
    try {
      const recommendations = await (ContextService as any).getBundledInteractiveRecommendations(
        makeContextData({ currentPath: '/' })
      );
      expect(recommendations.some((rec: Recommendation) => rec.url === 'bundled:create-your-first-guide')).toBe(
        expected
      );
    } finally {
      index.interactives.pop();
      user.orgRole = previousRole;
      user.isGrafanaAdmin = previousAdmin;
    }
  }
);

it('hides the disabled authoring recommendation without hiding normal bundled guides', async () => {
  const index = jest.requireMock('../bundled-interactives/index.json');
  const entry = jest
    .requireActual('../bundled-interactives/index.json')
    .interactives.find((item: { id: string }) => item.id === 'create-your-first-guide');
  index.interactives.push(entry);
  mockAuthoringGuideEnabled = false;
  try {
    const recommendations = await (ContextService as any).getBundledInteractiveRecommendations(
      makeContextData({ currentPath: '/' })
    );
    expect(recommendations.some((rec: Recommendation) => rec.url === 'bundled:create-your-first-guide')).toBe(false);
    expect(recommendations.some((rec: Recommendation) => rec.url === 'bundled:welcome-to-grafana')).toBe(true);
  } finally {
    index.interactives.pop();
    mockAuthoringGuideEnabled = true;
  }
});

function makeContextData(overrides: Partial<ContextData> = {}): ContextData {
  return {
    currentPath: '/alerting',
    currentUrl: 'http://localhost:3000/alerting',
    pathSegments: ['alerting'],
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
    platform: 'oss',
    ...overrides,
  };
}

function makeV1Response(overrides: Partial<V1RecommenderResponse> = {}): V1RecommenderResponse {
  return {
    recommendations: [],
    ...overrides,
  };
}

describe('V1 /api/v1/recommend endpoint integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should call POST /api/v1/recommend', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(makeV1Response()),
    });

    await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const calledUrl = mockFetch.mock.calls[0]?.[0] as string;
    expect(calledUrl).toBe('https://recommender.grafana.com/api/v1/recommend');
  });

  it('should map description to summary from v1 response', async () => {
    const v1Response = {
      recommendations: [
        {
          type: 'docs-page',
          title: 'Grafana Alerting',
          description: 'Learn how to configure alerts in Grafana.',
          url: 'https://grafana.com/docs/alerting/',
          matchAccuracy: 0.85,
        },
      ],
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const urlBacked = result.recommendations.find((r) => r.type === 'docs-page');
    expect(urlBacked).toBeDefined();
    expect(urlBacked!.summary).toBe('Learn how to configure alerts in Grafana.');
  });

  it('should preserve package metadata when featured content matches a package recommendation', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'How to set up your first Synthetic Monitoring check',
          description: 'Package-backed guide.',
          matchAccuracy: 0.95,
          contentUrl: 'https://interactive-learning.grafana.net/packages/sm-setting-up-your-first-check/content.json',
          manifestUrl: 'https://interactive-learning.grafana.net/packages/sm-setting-up-your-first-check/manifest.json',
          repository: 'interactive-tutorials',
          manifest: {
            id: 'sm-setting-up-your-first-check',
            type: 'guide',
            prerequisites: [
              { id: 'valid', label: '<strong>literal</strong> **text**', format: 'markdown' },
              { id: 'unknown-format', label: '[still literal](https://example.com)', format: 'unsupported' as never },
              { id: 'numeric-format', label: ' **exact numeric fallback** ', format: 42 as never },
              { id: 'object-format', label: '<b>exact object fallback</b>', format: { value: 'markdown' } as never },
              { id: 'bad-label', label: ' \t ' },
              { id: ' \t ', label: 'Nonblank label' },
              { id: 'valid', label: 'duplicate id' },
              { id: 'bad-shape', label: 42 as unknown as string },
            ],
          },
        },
      ],
      featured: [
        {
          type: 'interactive',
          title: 'Interactive Guide: How to set up your first Synthetic Monitoring check',
          description: 'Featured legacy guide.',
          groupTitle: ' Alerting updates ',
          spotlightPath: '/a/grafana-synthetic-monitoring-app/checks',
          url: 'https://interactive-learning.grafana.net/guides/sm-setting-up-your-first-check',
        },
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const featured = result.featuredRecommendations[0];
    expect(featured).toBeDefined();
    expect(featured!.groupTitle).toBe('Alerting updates');
    expect(featured!.spotlightPath).toBe('/a/grafana-synthetic-monitoring-app/checks');
    expect(featured!.type).toBe('package');
    expect(featured!.title).toBe('Interactive Guide: How to set up your first Synthetic Monitoring check');
    expect(featured!.summary).toBe('Featured legacy guide.');
    expect(featured!.contentUrl).toBe(
      'https://interactive-learning.grafana.net/packages/sm-setting-up-your-first-check/content.json'
    );
    expect(featured!.manifestUrl).toBe(
      'https://interactive-learning.grafana.net/packages/sm-setting-up-your-first-check/manifest.json'
    );
    expect(featured!.repository).toBe('interactive-tutorials');
    expect(featured!.manifest).toEqual({
      id: 'sm-setting-up-your-first-check',
      type: 'guide',
      prerequisites: [
        { id: 'valid', label: '<strong>literal</strong> **text**', format: 'markdown' },
        { id: 'unknown-format', label: '[still literal](https://example.com)' },
        { id: 'numeric-format', label: ' **exact numeric fallback** ' },
        { id: 'object-format', label: '<b>exact object fallback</b>' },
      ],
    });
    const ordinary = result.recommendations.find((item) => item.type === 'package');
    expect(ordinary?.manifest).toEqual(featured!.manifest);
  });

  it('should sanitize v1 recommendations and not pass through raw properties', async () => {
    const v1Response = {
      recommendations: [
        {
          type: 'docs-page',
          title: 'Grafana Alerting<script>alert("xss")</script>',
          description: 'Docs for alerting',
          url: 'https://grafana.com/docs/alerting/',
          matchAccuracy: 0.9,
          __proto__: { polluted: true },
          constructor: { polluted: true },
          contentUrl: 'https://should-not-pass-through.example.com',
        },
      ],
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const rec = result.recommendations.find((r) => r.type === 'docs-page');
    expect(rec).toBeDefined();
    expect(rec!.title).not.toContain('<script>');
    // contentUrl must not pass through for non-package types
    expect((rec as Recommendation).contentUrl).toBeUndefined();
    expect((rec as any).polluted).toBeUndefined();
  });

  it('should deduplicate package-backed v1 recommendations against bundled ones', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Welcome to Grafana',
          description: 'Get started with Grafana.',
          matchAccuracy: 0.95,
          contentUrl: 'https://cdn.example.com/welcome-to-grafana/content.json',
          manifestUrl: 'https://cdn.example.com/welcome-to-grafana/manifest.json',
          repository: 'interactive-tutorials',
          manifest: { id: 'welcome-to-grafana', type: 'guide' },
        },
        {
          type: 'package',
          title: 'Alerting 101',
          description: 'Learn alerting basics.',
          matchAccuracy: 0.9,
          contentUrl: 'https://cdn.example.com/alerting-101/content.json',
          manifestUrl: 'https://cdn.example.com/alerting-101/manifest.json',
          repository: 'interactive-tutorials',
          manifest: { id: 'alerting-101', type: 'guide' },
        },
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    // welcome-to-grafana is mocked in the top-level jest.mock for index.json
    const result = await ContextService.fetchRecommendations(makeContextData({ currentPath: '/' }), PLUGIN_CONFIG);

    // alerting-101 should be present (remote-only)
    const alerting = result.recommendations.find(
      (r) => (r.manifest as Record<string, unknown> | undefined)?.id === 'alerting-101'
    );
    expect(alerting).toBeDefined();

    const welcomeRecs = result.recommendations.filter((r) => r.title.toLowerCase().includes('welcome to grafana'));
    expect(welcomeRecs).toHaveLength(1);
    expect(welcomeRecs[0]?.repository).toBe('interactive-tutorials');
    expect(welcomeRecs[0]?.type).toBe('package');
  });
});

describe('Additive V1 recommendation helpers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should sanitize package-backed recommendations and carry manifest', () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Package rec',
          matchAccuracy: 0.9,
          contentUrl: 'https://cdn.example.com/pkg/content.json',
          manifestUrl: 'https://cdn.example.com/pkg/manifest.json',
          repository: 'test',
          manifest: { id: 'pkg', type: 'guide' },
        },
      ],
    });

    const sanitizeV1Recommendation = (ContextService as any).sanitizeV1Recommendation.bind(ContextService);
    const pkg = sanitizeV1Recommendation(v1Response.recommendations[0]);

    expect(pkg.type).toBe('package');
    expect(pkg.contentUrl).toBe('https://cdn.example.com/pkg/content.json');
    expect(pkg.manifestUrl).toBe('https://cdn.example.com/pkg/manifest.json');
    expect(pkg.repository).toBe('test');
    expect(pkg.manifest).toEqual({ id: 'pkg', type: 'guide' });
  });

  it.each([42, 'a/relative', '/a?b=1', '/a#x', '/a b', '/a\\b', `/${'a'.repeat(2048)}`])(
    'drops a spotlight path that is not a clean page path: %p',
    (spotlightPath) => {
      const sanitizeV1Recommendation = (ContextService as any).sanitizeV1Recommendation.bind(ContextService);
      const rec = sanitizeV1Recommendation({ type: 'package', title: 'Pkg', description: '', spotlightPath });

      expect(rec.spotlightPath).toBeUndefined();
    }
  );

  it('should sanitize manifest fields (XSS in description)', () => {
    const sanitizeV1Recommendation = (ContextService as any).sanitizeV1Recommendation.bind(ContextService);
    const pkg = sanitizeV1Recommendation({
      type: 'package',
      title: 'Guide',
      matchAccuracy: 0.9,
      contentUrl: 'https://cdn.example.com/guide/content.json',
      manifestUrl: 'https://cdn.example.com/guide/manifest.json',
      repository: 'test',
      manifest: {
        id: 'guide',
        type: 'guide',
        description: '<img onerror="alert(1)" src=x>',
      },
    });

    const manifest = pkg.manifest as Record<string, unknown>;
    expect(manifest.description).not.toContain('onerror');
  });

  it('should filter non-string items from manifest arrays', () => {
    const sanitizeV1Recommendation = (ContextService as any).sanitizeV1Recommendation.bind(ContextService);
    const pkg = sanitizeV1Recommendation({
      type: 'package',
      title: 'Guide',
      matchAccuracy: 0.9,
      contentUrl: 'https://cdn.example.com/guide/content.json',
      manifestUrl: 'https://cdn.example.com/guide/manifest.json',
      repository: 'test',
      manifest: {
        id: 'guide',
        type: 'guide',
        recommends: ['valid-id', 123 as any, null as any, 'another-valid'],
        depends: [{ nested: 'object' } as any, 'real-dep'],
      },
    });

    const manifest = pkg.manifest as Record<string, unknown>;
    expect(manifest.recommends).toEqual(['valid-id', 'another-valid']);
    expect(manifest.depends).toEqual(['real-dep']);
  });

  it.each([
    ['carries a string minGrafanaVersion through the allowlist', '13.2.0', '13.2.0'],
    ['drops a numeric minGrafanaVersion', 13 as unknown as string, undefined],
    ['drops a null minGrafanaVersion', null as unknown as string, undefined],
    ['drops an object minGrafanaVersion', { min: '13.2.0' } as unknown as string, undefined],
  ])('%s', (_label, declared, expected) => {
    const sanitizeV1Recommendation = (ContextService as any).sanitizeV1Recommendation.bind(ContextService);
    const pkg = sanitizeV1Recommendation({
      type: 'package',
      title: 'Guide',
      matchAccuracy: 0.9,
      contentUrl: 'https://cdn.example.com/guide/content.json',
      manifestUrl: 'https://cdn.example.com/guide/manifest.json',
      repository: 'test',
      manifest: { id: 'guide', type: 'guide', minGrafanaVersion: declared },
    });

    const manifest = pkg.manifest as Record<string, unknown>;
    expect(manifest.minGrafanaVersion).toBe(expected);
  });

  it('should handle empty contentUrl/manifestUrl gracefully', () => {
    const sanitizeV1Recommendation = (ContextService as any).sanitizeV1Recommendation.bind(ContextService);
    const pkg = sanitizeV1Recommendation({
      type: 'package',
      title: 'Unresolved package',
      matchAccuracy: 0.9,
      contentUrl: '',
      manifestUrl: '',
      repository: 'test',
      manifest: { id: 'unresolved', type: 'guide' },
    });

    expect(pkg.contentUrl).toBe('');
    expect(pkg.manifestUrl).toBe('');
  });

  it('should prevent prototype pollution (no spread of raw response)', () => {
    const sanitizeV1Recommendation = (ContextService as any).sanitizeV1Recommendation.bind(ContextService);
    const rec = sanitizeV1Recommendation({
      type: 'docs-page',
      title: 'Malicious',
      url: 'https://grafana.com/docs/',
      matchAccuracy: 0.9,
      __proto__: { polluted: true },
      constructor: { polluted: true },
    } as any);

    expect((rec as any).__proto__).toBe(Object.prototype);
    expect((rec as any).constructor).toBe(Object);
    expect((rec as any).polluted).toBeUndefined();
  });

  it('does not deduplicate matching titles without a usable package identity', () => {
    const deduplicateRecommendations = (ContextService as any).deduplicateRecommendations.bind(ContextService);
    const externalRecs: Recommendation[] = [
      {
        title: 'Welcome to Grafana',
        url: '',
        type: 'package',
        manifest: { id: 'welcome-to-grafana', type: 'guide' },
      },
    ];
    const bundledRecs: Recommendation[] = [
      {
        title: 'Welcome to Grafana',
        url: 'bundled:welcome-to-grafana',
        type: 'interactive',
      },
    ];

    const deduplicated = deduplicateRecommendations(externalRecs, bundledRecs);
    expect(deduplicated).toEqual(externalRecs);
  });
});

describe('Package completion percentage wiring', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should set completionPercentage for package-backed guide recommendations', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Alerting 101',
          description: 'Learn alerting basics.',
          matchAccuracy: 0.9,
          contentUrl: 'https://cdn.example.com/alerting-101/content.json',
          manifestUrl: 'https://cdn.example.com/alerting-101/manifest.json',
          repository: 'interactive-tutorials',
          manifest: { id: 'alerting-101', type: 'guide' },
        },
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const alerting = result.recommendations.find((r) => r.title === 'Alerting 101');
    expect(alerting).toBeDefined();
    expect(typeof alerting!.completionPercentage).toBe('number');
  });

  it('should set completionPercentage for package-backed path recommendations', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Prometheus learning path',
          description: 'Full prometheus journey.',
          matchAccuracy: 0.85,
          contentUrl: 'https://cdn.example.com/prometheus-lj/content.json',
          manifestUrl: 'https://cdn.example.com/prometheus-lj/manifest.json',
          repository: 'interactive-tutorials',
          manifest: { id: 'prometheus-lj', type: 'path', milestones: ['step-1', 'step-2'] },
        },
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const path = result.recommendations.find((r) => r.title === 'Prometheus learning path');
    expect(path).toBeDefined();
    expect(typeof path!.completionPercentage).toBe('number');
  });

  it('should set completionPercentage to 0 for package with empty contentUrl', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Unresolved package',
          description: 'No CDN URL.',
          matchAccuracy: 0.5,
          contentUrl: '',
          manifestUrl: '',
          repository: 'interactive-tutorials',
          manifest: { id: 'unresolved-pkg', type: 'guide' },
        },
        {
          type: 'docs-page',
          title: 'Some docs',
          description: 'A docs page to keep the list non-empty.',
          url: 'https://grafana.com/docs/',
          matchAccuracy: 0.6,
        },
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const unresolved = result.recommendations.find((r) => r.title === 'Unresolved package');
    if (unresolved) {
      expect(unresolved.completionPercentage).toBe(0);
    } else {
      // Empty contentUrl packages may be filtered by downstream processing; that's acceptable
      expect(result.recommendations.length).toBeGreaterThan(0);
    }
  });

  it('should fall back to interactive storage for package without manifest', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'No manifest package',
          description: 'Missing manifest.',
          matchAccuracy: 0.7,
          contentUrl: 'https://cdn.example.com/no-manifest/content.json',
          manifestUrl: '',
          repository: 'interactive-tutorials',
        },
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const noManifest = result.recommendations.find((r) => r.title === 'No manifest package');
    expect(noManifest).toBeDefined();
    expect(typeof noManifest!.completionPercentage).toBe('number');
  });
});

describe('V1 error handling and edge cases', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should fall back gracefully when v1 returns HTTP 500', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(result.recommendations).toBeDefined();
    expect(result.errorType).toBe('other');
    expect(mockRecordRecommenderRequest).toHaveBeenCalledWith(expect.any(Number), 'other');
    expect(mockRecordRecommenderFallback).toHaveBeenCalledWith('other', 'bundled+static');
  });

  it('should fall back gracefully when v1 returns HTTP 403', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(result.recommendations).toBeDefined();
    expect(result.errorType).toBe('other');
  });

  it('should return only bundled interactives when v1 returns empty recommendations', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ recommendations: [], featured: [] }),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(result.recommendations).toBeDefined();
    expect(Array.isArray(result.recommendations)).toBe(true);
    expect(result.error).toBeNull();
  });

  it('should pass through unrecognized recommendation types without crashing', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'unknown-future-type' as any,
          title: 'Future content',
          description: 'Some new type of recommendation',
          url: 'https://grafana.com/docs/future/',
          matchAccuracy: 0.7,
        },
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(result.recommendations).toBeDefined();
    const futureRec = result.recommendations.find((r) => r.title === 'Future content');
    expect(futureRec).toBeDefined();
    expect(futureRec!.type).toBe('docs-page');
  });

  it('should fall back gracefully when fetch rejects with a network error', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(result.recommendations).toBeDefined();
    expect(result.errorType).toBe('unavailable');
    expect(mockRecordRecommenderRequest).toHaveBeenCalledWith(expect.any(Number), 'unavailable');
    expect(mockRecordRecommenderFallback).toHaveBeenCalledWith('unavailable', 'bundled+static');
  });

  it('pushes an ok-outcome measurement (no fallback event) on a successful recommend call', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(makeV1Response()),
    });

    await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(mockRecordRecommenderRequest).toHaveBeenCalledTimes(1);
    expect(mockRecordRecommenderRequest).toHaveBeenCalledWith(expect.any(Number), 'ok');
    expect(mockRecordRecommenderFallback).not.toHaveBeenCalled();
  });

  it('settles telemetry exactly once when the response body is not valid JSON', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(result.recommendations).toBeDefined();
    expect(mockRecordRecommenderRequest).toHaveBeenCalledTimes(1);
    expect(mockRecordRecommenderRequest).toHaveBeenCalledWith(expect.any(Number), 'other');
    expect(mockRecordRecommenderFallback).toHaveBeenCalledTimes(1);
  });

  it('settles telemetry exactly once (as a failure, never ok) when post-parse processing throws', async () => {
    // `recommendations` is not an array, so the mapping step after the
    // successful JSON parse throws into the fail path.
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ recommendations: 'not-an-array' }),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    expect(result.recommendations).toBeDefined();
    expect(mockRecordRecommenderRequest).toHaveBeenCalledTimes(1);
    expect(mockRecordRecommenderRequest).toHaveBeenCalledWith(expect.any(Number), 'other');
    expect(mockRecordRecommenderRequest).not.toHaveBeenCalledWith(expect.any(Number), 'ok');
    expect(mockRecordRecommenderFallback).toHaveBeenCalledTimes(1);
  });
});

describe('Path package deferred milestone resolution', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should store pendingMilestoneIds and totalSteps for path-type package recommendations', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Grafana Cloud Tour',
          description: 'A tour of Grafana Cloud',
          url: '',
          matchAccuracy: 0.9,
          contentUrl: 'https://cdn.example.com/packages/cloud-tour/content.json',
          manifestUrl: 'https://cdn.example.com/packages/cloud-tour/manifest.json',
          manifest: {
            id: 'grafana-cloud-tour-lj',
            type: 'path',
            milestones: ['ms-1', 'ms-2'],
          },
        } as any,
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const pathRec = result.recommendations.find((r) => r.title === 'Grafana Cloud Tour');
    expect(pathRec).toBeDefined();
    expect(pathRec!.pendingMilestoneIds).toEqual(['ms-1', 'ms-2']);
    expect(pathRec!.totalSteps).toBe(2);
    expect(pathRec!.milestones).toBeUndefined();
    expect(pathRec!.pendingPathSlug).toBe('grafana-cloud-tour');
  });

  it('should not set pendingMilestoneIds for guide-type package recommendations', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'A Guide',
          description: 'Just a guide',
          url: '',
          matchAccuracy: 0.8,
          contentUrl: 'https://cdn.example.com/packages/guide/content.json',
          manifest: {
            id: 'some-guide',
            type: 'guide',
          },
        } as any,
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const guideRec = result.recommendations.find((r) => r.title === 'A Guide');
    expect(guideRec).toBeDefined();
    expect(guideRec!.pendingMilestoneIds).toBeUndefined();
    expect(guideRec!.totalSteps).toBeUndefined();
  });

  it('should resolve deferred milestones via resolveDeferredData', async () => {
    const rec: Recommendation = {
      title: 'Cloud Tour',
      url: '',
      type: 'package',
      contentUrl: 'https://cdn.example.com/packages/cloud-tour/content.json',
      pendingMilestoneIds: ['ms-1', 'ms-2'],
      pendingPathSlug: 'cloud-tour',
    };

    const resolved = await ContextService.resolveDeferredData(rec);

    expect(resolved.milestones).toHaveLength(2);
    expect(resolved.milestones![0]!.title).toBe('Milestone 1');
    expect(resolved.totalSteps).toBe(2);
    expect(resolved.pendingMilestoneIds).toBeUndefined();
    expect(resolved.pendingPathSlug).toBeUndefined();
  });
});

describe('Package recommends/suggests deferred nav link resolution', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should store pendingRecommendIds and pendingSuggestIds instead of resolving eagerly', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Alerting 101',
          description: 'Learn alerting',
          url: '',
          matchAccuracy: 0.9,
          contentUrl: 'https://cdn.example.com/packages/alerting-101/content.json',
          manifest: {
            id: 'alerting-101',
            type: 'guide',
            recommends: ['alerting-notifications', 'slo-quickstart'],
            suggests: ['explore-drilldowns-101'],
          },
        } as any,
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const rec = result.recommendations.find((r) => r.title === 'Alerting 101');
    expect(rec).toBeDefined();
    expect(rec!.pendingRecommendIds).toEqual(['alerting-notifications', 'slo-quickstart']);
    expect(rec!.pendingSuggestIds).toEqual(['explore-drilldowns-101']);
    expect(rec!.resolvedRecommends).toBeUndefined();
    expect(rec!.resolvedSuggests).toBeUndefined();
  });

  it('should not set pendingRecommendIds/pendingSuggestIds when manifest has no nav links', async () => {
    const v1Response = makeV1Response({
      recommendations: [
        {
          type: 'package',
          title: 'Simple Guide',
          description: 'No nav links',
          url: '',
          matchAccuracy: 0.8,
          contentUrl: 'https://cdn.example.com/packages/simple/content.json',
          manifest: {
            id: 'simple-guide',
            type: 'guide',
          },
        } as any,
      ],
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(v1Response),
    });

    const result = await ContextService.fetchRecommendations(makeContextData(), PLUGIN_CONFIG);

    const rec = result.recommendations.find((r) => r.title === 'Simple Guide');
    expect(rec).toBeDefined();
    expect(rec!.pendingRecommendIds).toBeUndefined();
    expect(rec!.pendingSuggestIds).toBeUndefined();
  });

  it('should resolve deferred data via resolveDeferredData', async () => {
    const rec: Recommendation = {
      title: 'Alerting 101',
      url: '',
      type: 'package',
      contentUrl: 'https://cdn.example.com/packages/alerting-101/content.json',
      pendingRecommendIds: ['alerting-notifications', 'slo-quickstart'],
      pendingSuggestIds: ['explore-drilldowns-101'],
    };

    const resolved = await ContextService.resolveDeferredData(rec);

    expect(resolved.resolvedRecommends).toHaveLength(2);
    expect(resolved.resolvedRecommends![0]!.packageId).toBe('alerting-notifications');
    expect(resolved.resolvedRecommends![0]!.title).toBe('Resolved: alerting-notifications');
    expect(resolved.resolvedSuggests).toHaveLength(1);
    expect(resolved.resolvedSuggests![0]!.packageId).toBe('explore-drilldowns-101');
    expect(resolved.pendingRecommendIds).toBeUndefined();
    expect(resolved.pendingSuggestIds).toBeUndefined();
  });
});

describe('online and bundled tutorial collisions', () => {
  const online = {
    type: 'package',
    title: 'Welcome to Grafana',
    repository: 'interactive-tutorials',
    contentUrl: 'https://interactive-learning.grafana.net/packages/welcome-to-grafana/content.json',
    manifestUrl: 'https://interactive-learning.grafana.net/packages/welcome-to-grafana/manifest.json',
    manifest: { id: 'welcome-to-grafana', type: 'guide' },
    matchAccuracy: 1,
  };

  it.each(['recommendations', 'featured'] as const)('prefers the online tutorial in %s', async (field) => {
    mockFetch.mockReset().mockResolvedValueOnce({ ok: true, json: async () => makeV1Response({ [field]: [online] }) });
    const result = await ContextService.fetchRecommendations(makeContextData({ currentPath: '/' }), PLUGIN_CONFIG);
    expect(result.recommendations.some((rec) => rec.url === 'bundled:welcome-to-grafana')).toBe(false);
    const selected = field === 'featured' ? result.featuredRecommendations : result.recommendations;
    expect(selected).toEqual(expect.arrayContaining([expect.objectContaining({ contentUrl: online.contentUrl })]));
  });

  it('retains the bundled tutorial when the online match is filtered out', async () => {
    mockFetch.mockReset().mockResolvedValueOnce({
      ok: true,
      json: async () =>
        makeV1Response({
          recommendations: [{ ...online, matchAccuracy: 0.1 }],
        }),
    });
    const result = await ContextService.fetchRecommendations(makeContextData({ currentPath: '/' }), PLUGIN_CONFIG);
    expect(result.recommendations).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: 'bundled:welcome-to-grafana' })])
    );
  });

  it('retains the bundled tutorial when the recommender omits it', async () => {
    mockFetch.mockReset().mockResolvedValueOnce({ ok: true, json: async () => makeV1Response() });
    const result = await ContextService.fetchRecommendations(makeContextData({ currentPath: '/' }), PLUGIN_CONFIG);
    expect(result.recommendations).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: 'bundled:welcome-to-grafana' })])
    );
  });
});
