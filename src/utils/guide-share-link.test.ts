import { buildSidebarGuideLink } from './guide-share-link';
import { findDocPage } from './find-doc-page';
import { buildFullScreenRouteUrl, buildPathfinderShareUrl, parsePathfinderDeepLink } from './pathfinder-search-params';
import { getFeatureFlagValue } from './openfeature';
import { createBundledResolver } from '../package-engine/resolver';
import bundledIndex from '../bundled-interactives/index.json';
import { learningLink } from '../pages/LearningInsights/insights.helpers';

jest.mock('@grafana/runtime', () => ({ config: { appSubUrl: '' } }));
jest.mock('./openfeature', () => ({ getFeatureFlagValue: jest.fn(() => true) }));

const BUNDLED_ID = 'welcome-to-grafana';

function tab(type: string, baseUrl: string, currentUrl = baseUrl): any {
  return { type, baseUrl, currentUrl };
}

function parse(link: string | null) {
  expect(link).not.toBeNull();
  const url = new URL(link!);
  return { url, params: parsePathfinderDeepLink(url.search) };
}

describe('buildSidebarGuideLink', () => {
  it.each(['recommendations', 'devtools', 'editor'])('returns null for the %s tab', (type) => {
    expect(buildSidebarGuideLink(tab(type, 'bundled:anything'))).toBeNull();
  });

  it('links a bundled guide to the plugin page in sidebar mode with shared_link source', () => {
    const { url, params } = parse(buildSidebarGuideLink(tab('interactive', `bundled:${BUNDLED_ID}`)));
    expect(url.origin).toBe(window.location.origin);
    expect(url.pathname).toBe('/a/grafana-pathfinder-app');
    expect(params).toMatchObject({ doc: `bundled:${BUNDLED_ID}`, panelMode: 'sidebar', source: 'shared_link' });
    expect(findDocPage(params.doc!)).not.toBeNull();
  });

  it('links a bundled guide opened through the package resolver in the canonical bundled:<id> form', () => {
    const { params } = parse(buildSidebarGuideLink(tab('interactive', `bundled:${BUNDLED_ID}/content.json`)));
    expect(params.doc).toBe(`bundled:${BUNDLED_ID}`);
    expect(findDocPage(params.doc!)).not.toBeNull();
  });

  it('does not carry the current page query into the link', () => {
    window.history.replaceState({}, '', '/d/abc?from=now-6h&var-x=1');
    const { url } = parse(buildSidebarGuideLink(tab('interactive', `bundled:${BUNDLED_ID}`)));
    expect(url.pathname).toBe('/a/grafana-pathfinder-app');
    expect(url.searchParams.has('from')).toBe(false);
    expect(url.searchParams.has('var-x')).toBe(false);
  });

  it('emits the canonical api: form for private App Platform guides', () => {
    const { params } = parse(buildSidebarGuideLink(tab('docs', 'backend-guide:my-guide-x7q2k1')));
    expect(params.doc).toBe('api:my-guide-x7q2k1');
    expect(findDocPage(params.doc!)?.url).toBe('backend-guide:my-guide-x7q2k1');
  });

  it('links the canonical guide, with no locale, from a localized content file', () => {
    const localized = 'https://interactive-learning.grafana.net/packages/foo/content.ja.json';
    const { params } = parse(buildSidebarGuideLink(tab('interactive', localized)));
    expect(params.doc).toBe('https://interactive-learning.grafana.net/packages/foo/content.json');

    const bundled = parse(buildSidebarGuideLink(tab('interactive', `bundled:${BUNDLED_ID}/content.ja.json`)));
    expect(bundled.params.doc).toBe(`bundled:${BUNDLED_ID}`);
  });

  it('links a CDN-hosted guide unchanged', () => {
    const cdn = 'https://interactive-learning.grafana.net/guides/foo/content.json';
    const { params } = parse(buildSidebarGuideLink(tab('interactive', cdn)));
    expect(params.doc).toBe(cdn);
    expect(findDocPage(params.doc!)?.url).toBe(cdn);
  });

  it('marks learning journeys and keeps the current milestone', () => {
    const base = 'https://grafana.com/docs/learning-journeys/foo/';
    const milestone = 'https://grafana.com/docs/learning-journeys/foo/step-2/';
    const { params } = parse(buildSidebarGuideLink(tab('learning-journey', base, milestone)));
    expect(params.doc).toBe(milestone);
    expect(params.type).toBe('learning-journey');
  });

  it('returns null when the receiving side would reject the URL', () => {
    expect(buildSidebarGuideLink(tab('interactive', 'http://localhost:8080/guide/content.json'))).toBeNull();
    expect(buildSidebarGuideLink(tab('interactive', 'bundled:no-such-guide'))).toBeNull();
  });
});

describe('links to a bundled guide opened through the package resolver', () => {
  const resolver = createBundledResolver();
  const guides = bundledIndex.interactives.map(({ id, title }) => ({ id, title }));

  async function resolvedUrl(id: string): Promise<string> {
    const resolution = await resolver.resolve(id);
    if (!resolution.ok) {
      throw new Error(resolution.error.message);
    }
    return resolution.contentUrl;
  }

  const builders: Array<[string, (doc: string, id: string) => string | null]> = [
    [
      'full screen address',
      (doc) =>
        buildFullScreenRouteUrl({
          pluginBaseUrl: '/a/grafana-pathfinder-app',
          fullScreenRoute: 'fullscreen',
          doc,
          guideType: 'docs',
        }),
    ],
    ['full screen copy link', (doc) => buildPathfinderShareUrl({ doc, panelMode: 'fullscreen', guideType: 'docs' })],
    ['floating copy link', (doc) => buildPathfinderShareUrl({ doc, panelMode: 'floating', guideType: 'docs' })],
    ['sidebar share link', (doc) => buildSidebarGuideLink(tab('interactive', doc))],
    ['Learning Insights link', (_doc, id) => learningLink('bundled', id, 'guide')],
  ];

  describe.each(builders)('%s', (_name, build) => {
    it.each(guides)('opens $id without saved tabs', async ({ id, title }) => {
      const link = build(await resolvedUrl(id), id);
      const { doc } = parsePathfinderDeepLink(new URL(link!, window.location.origin).search);
      const page = findDocPage(doc!);
      expect(page).toMatchObject({ type: 'docs-page', title });
      expect(page!.url.split(/[:/]/)[1]).toBe(id);
    });

    it('stays closed for the authoring guide when its flag is off', async () => {
      const link = build(await resolvedUrl('create-your-first-guide'), 'create-your-first-guide');
      jest.mocked(getFeatureFlagValue).mockReturnValueOnce(false);
      const { doc } = parsePathfinderDeepLink(new URL(link!, window.location.origin).search);
      expect(findDocPage(doc!)).toBeNull();
    });
  });
});
