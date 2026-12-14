/**
 * Tests for the centralized Pathfinder deep-link contract.
 *
 * The module is the single source of truth for what `?doc` / `?type` /
 * `?source` / `?page` / `?kiosk_session` / `?panelMode` mean. Drift between
 * call sites has produced real bugs (e.g. floating "copy link" used to omit
 * `type=learning-journey`). These tests pin the truth table down so future
 * changes can't silently revert that fix.
 */

import { parseBcp47Tag } from '../lib/guide-language';
import {
  PATHFINDER_ACTIVATION_PARAMS,
  PATHFINDER_PARAMS,
  buildControllerPairingHash,
  buildFullScreenRouteUrl,
  buildPathfinderShareUrl,
  parseControllerPairingHash,
  hasAnyPathfinderParam,
  parsePathfinderDeepLink,
  shouldOpenAsLearningJourney,
  stripPathfinderParams,
} from './pathfinder-search-params';

describe('PATHFINDER_PARAMS', () => {
  it('contains the documented params (kept in lock-step with parse + strip)', () => {
    expect([...PATHFINDER_PARAMS].sort()).toEqual(
      [
        'controller',
        'controllerMilestone',
        'controllerTrack',
        'doc',
        'kiosk_session',
        'kiosk_name',
        'page',
        'panelMode',
        'readerLesson',
        'readerTrack',
        'source',
        'type',
        'pathfinderKiosk',
        'kioskRulesUrl',
        'guideLang',
      ].sort()
    );
  });
});

describe('guideLang link hint', () => {
  it('is stripped with the other params but never activates the handler on its own', () => {
    expect(PATHFINDER_ACTIVATION_PARAMS).not.toContain('guideLang');
    expect(hasAnyPathfinderParam('?guideLang=ja')).toBe(false);

    const url = new URL('https://example.com/?doc=bundled%3Afoo&guideLang=ja&keep=1');
    stripPathfinderParams(url);
    expect(url.search).toBe('?keep=1');
  });

  it('returns the canonical tag, never the raw value', () => {
    expect(parsePathfinderDeepLink('?guideLang=ja').guideLang).toBe('ja');
    expect(parsePathfinderDeepLink('?guideLang=ja-jp').guideLang).toBe('ja-JP');
    expect(parsePathfinderDeepLink('?guideLang=ZH-hant-tw').guideLang).toBe('zh-Hant-TW');
    expect(parsePathfinderDeepLink('').guideLang).toBeUndefined();
  });

  it.each(['', ' ', 'japanese', 'ja_JP', 'ja-', 'ja-JP-', '<script>', 'ja JP'])('ignores %p', (value) => {
    expect(parsePathfinderDeepLink(`?guideLang=${encodeURIComponent(value)}`).guideLang).toBeUndefined();
  });

  it('ignores a well-formed tag longer than 35 characters', () => {
    const longest = `ja-${'abcdefgh-'.repeat(3)}abcde`;
    const tooLong = `${longest}f`;
    expect(longest).toHaveLength(35);
    expect(parseBcp47Tag(tooLong)).toBe(tooLong);

    expect(parsePathfinderDeepLink(`?guideLang=${longest}`).guideLang).toBe(longest);
    expect(parsePathfinderDeepLink(`?guideLang=${tooLong}`).guideLang).toBeUndefined();
  });
});

describe('parsePathfinderDeepLink', () => {
  it('returns an empty shape for an empty search string', () => {
    expect(parsePathfinderDeepLink('')).toEqual({
      doc: undefined,
      type: undefined,
      readerLesson: undefined,
      readerTrack: undefined,
      source: undefined,
      page: undefined,
      kioskSession: undefined,
      kioskName: undefined,
      panelMode: undefined,
      controller: false,
      controllerMilestone: undefined,
      controllerTrack: undefined,
      pathfinderKiosk: false,
      kioskRulesUrl: undefined,
    });
  });

  it('parses every supported param, including the renamed kiosk_session → kioskSession', () => {
    const search =
      '?doc=https%3A%2F%2Fgrafana.com%2Fdocs%2Ffoo&type=learning-journey&source=learning-hub&page=%2Fexplore&kiosk_session=abc123&panelMode=fullscreen&controller=1';
    expect(parsePathfinderDeepLink(search)).toEqual({
      doc: 'https://grafana.com/docs/foo',
      type: 'learning-journey',
      readerLesson: undefined,
      readerTrack: undefined,
      source: 'learning-hub',
      page: '/explore',
      kioskSession: 'abc123',
      kioskName: undefined,
      panelMode: 'fullscreen',
      controller: true,
      controllerMilestone: undefined,
      controllerTrack: undefined,
      pathfinderKiosk: false,
      kioskRulesUrl: undefined,
    });
  });

  it('includes the course and its selected lesson and track in reader links', () => {
    const base = new URL('https://example.com/a/grafana-pathfinder-app/fullscreen?orgId=2');
    const doc = 'backend-guide:path';
    const lessonUrl = 'backend-guide:step-3';
    const lesson = new URL(
      buildPathfinderShareUrl({ base, doc, guideType: 'learning-journey', lessonUrl, trackId: 'builder' })
    );
    expect(parsePathfinderDeepLink(lesson.search)).toMatchObject({
      doc,
      readerLesson: lessonUrl,
      readerTrack: 'builder',
    });

    const outline = new URL(buildPathfinderShareUrl({ base: lesson, doc, guideType: 'learning-journey' }));
    expect(outline.searchParams.get('doc')).toBe(doc);
    expect(outline.searchParams.has('readerLesson')).toBe(false);
    expect(outline.searchParams.has('readerTrack')).toBe(false);
    expect(outline.searchParams.get('orgId')).toBe('2');
  });

  it('parses and strips the controller milestone and track handoff', () => {
    const url = new URL(
      'https://example.com/?doc=backend-guide:path&controllerMilestone=backend-guide:step-3&controllerTrack=advanced'
    );
    expect(parsePathfinderDeepLink(url.search)).toMatchObject({
      controllerMilestone: 'backend-guide:step-3',
      controllerTrack: 'advanced',
    });
    stripPathfinderParams(url);
    expect(url.search).toBe('');
  });

  it('parses controller=1 as true and anything else as false', () => {
    expect(parsePathfinderDeepLink('?controller=1').controller).toBe(true);
    expect(parsePathfinderDeepLink('?controller=0').controller).toBe(false);
    expect(parsePathfinderDeepLink('').controller).toBe(false);
  });

  it('validates and strips the kiosk name alongside its session', () => {
    expect(parsePathfinderDeepLink('?kiosk_session=abc&kiosk_name=Customer-Onboarding').kioskName).toBe(
      'customer-onboarding'
    );
    expect(parsePathfinderDeepLink('?kiosk_name=private%20title').kioskName).toBeUndefined();
    const url = new URL('https://example.com/?kiosk_session=abc&kiosk_name=dem&keep=1');
    stripPathfinderParams(url);
    expect(url.search).toBe('?keep=1');
  });

  it('rejects unknown `type` values (typos drop to undefined rather than poisoning consumers)', () => {
    const parsed = parsePathfinderDeepLink('?doc=foo&type=workshop');
    expect(parsed.doc).toBe('foo');
    expect(parsed.type).toBeUndefined();
  });

  it('rejects unknown `panelMode` values (defends against URL tampering)', () => {
    const parsed = parsePathfinderDeepLink('?panelMode=picture-in-picture');
    expect(parsed.panelMode).toBeUndefined();
  });

  it('accepts each whitelisted type', () => {
    expect(parsePathfinderDeepLink('?type=docs').type).toBe('docs');
    expect(parsePathfinderDeepLink('?type=interactive').type).toBe('interactive');
    expect(parsePathfinderDeepLink('?type=learning-journey').type).toBe('learning-journey');
  });

  it('accepts each whitelisted panelMode', () => {
    expect(parsePathfinderDeepLink('?panelMode=sidebar').panelMode).toBe('sidebar');
    expect(parsePathfinderDeepLink('?panelMode=floating').panelMode).toBe('floating');
    expect(parsePathfinderDeepLink('?panelMode=fullscreen').panelMode).toBe('fullscreen');
  });
});

describe('controller pairing hash', () => {
  it('round-trips launch material through the URL fragment', () => {
    const launch = { pairingId: 'pairing-1', pairingSecret: 'secret-1', pairingCode: '123456' };
    const hash = buildControllerPairingHash(launch);

    expect(parseControllerPairingHash(`#${hash}`)).toEqual(launch);
  });

  it('rejects incomplete launch material', () => {
    expect(parseControllerPairingHash('#pairing_id=pairing-1&pairing_code=123456')).toBeNull();
  });
});

describe('stripPathfinderParams', () => {
  it('removes every Pathfinder-controlled param while preserving foreign params', () => {
    const url = new URL(
      'https://example.com/foo?doc=bar&type=learning-journey&source=hub&page=/explore&kiosk_session=xyz&panelMode=floating&controller=1&pathfinderKiosk=1&kioskRulesUrl=https%3A%2F%2Fexample.com%2Fkiosk.json&kiosk=tv&keep=this'
    );

    stripPathfinderParams(url);

    expect(url.searchParams.get('doc')).toBeNull();
    expect(url.searchParams.get('type')).toBeNull();
    expect(url.searchParams.get('source')).toBeNull();
    expect(url.searchParams.get('page')).toBeNull();
    expect(url.searchParams.get('kiosk_session')).toBeNull();
    expect(url.searchParams.get('panelMode')).toBeNull();
    expect(url.searchParams.get('controller')).toBeNull();
    expect(url.searchParams.get('pathfinderKiosk')).toBeNull();
    expect(url.searchParams.get('kioskRulesUrl')).toBeNull();
    expect(url.searchParams.get('kiosk')).toBe('tv');
    expect(url.searchParams.get('keep')).toBe('this');
  });

  it('is safe on a URL with no Pathfinder params', () => {
    const url = new URL('https://example.com/foo?keep=this');
    expect(() => stripPathfinderParams(url)).not.toThrow();
    expect(url.toString()).toBe('https://example.com/foo?keep=this');
  });
});

describe('buildPathfinderShareUrl', () => {
  it('sets `doc` and `panelMode` on the supplied base URL', () => {
    const base = new URL('https://grafana.example.com/dashboards/edit');
    const out = buildPathfinderShareUrl({ base, doc: 'bundled:foo', panelMode: 'fullscreen' });

    const parsed = new URL(out);
    expect(parsed.searchParams.get('doc')).toBe('bundled:foo');
    expect(parsed.searchParams.get('panelMode')).toBe('fullscreen');
    expect(parsed.searchParams.get('type')).toBeNull();
  });

  it('appends `type=learning-journey` only when the guide is a journey', () => {
    const base = new URL('https://grafana.example.com/dashboards/edit');

    const journey = new URL(
      buildPathfinderShareUrl({ base, doc: 'pkg:foo', panelMode: 'floating', guideType: 'learning-journey' })
    );
    expect(journey.searchParams.get('type')).toBe('learning-journey');

    const docs = new URL(
      buildPathfinderShareUrl({ base, doc: 'bundled:foo', panelMode: 'floating', guideType: 'docs' })
    );
    expect(docs.searchParams.get('type')).toBeNull();

    const noType = new URL(buildPathfinderShareUrl({ base, doc: 'bundled:foo', panelMode: 'floating' }));
    expect(noType.searchParams.get('type')).toBeNull();
  });

  it('omits `panelMode` when not provided (e.g. share URL that should inherit the recipient default)', () => {
    const base = new URL('https://grafana.example.com/foo');
    const out = new URL(buildPathfinderShareUrl({ base, doc: 'bundled:foo' }));
    expect(out.searchParams.get('panelMode')).toBeNull();
  });

  it('preserves unrelated existing query params on the base URL', () => {
    const base = new URL('https://grafana.example.com/foo?keep=this');
    const out = new URL(buildPathfinderShareUrl({ base, doc: 'bundled:foo', panelMode: 'floating' }));
    expect(out.searchParams.get('keep')).toBe('this');
  });

  it('URI-encodes special characters in `doc` (security: F4)', () => {
    const base = new URL('https://grafana.example.com/');
    const out = new URL(buildPathfinderShareUrl({ base, doc: 'https://grafana.com/docs/foo bar?x=1' }));
    expect(out.searchParams.get('doc')).toBe('https://grafana.com/docs/foo bar?x=1');
    // Round-trip through the URL serializer escapes the embedded `?` and space.
    expect(out.toString()).toContain('doc=https%3A%2F%2Fgrafana.com%2Fdocs%2Ffoo+bar%3Fx%3D1');
  });
});

describe('buildPathfinderShareUrl sidebar and source', () => {
  const base = new URL('https://example.grafana.net/a/grafana-pathfinder-app');

  it('sets panelMode=sidebar and source when requested', () => {
    const out = new URL(
      buildPathfinderShareUrl({ base, doc: 'bundled:foo', panelMode: 'sidebar', source: 'shared_link' })
    );
    expect(out.searchParams.get('panelMode')).toBe('sidebar');
    expect(out.searchParams.get('source')).toBe('shared_link');
  });

  it('leaves source off by default', () => {
    expect(new URL(buildPathfinderShareUrl({ base, doc: 'bundled:foo' })).searchParams.has('source')).toBe(false);
  });
});

describe('buildFullScreenRouteUrl', () => {
  it('builds the in-app fullscreen route with both doc and type encoded', () => {
    const out = buildFullScreenRouteUrl({
      pluginBaseUrl: '/a/grafana-pathfinder-app',
      fullScreenRoute: 'fullscreen',
      doc: 'https://raw.githubusercontent.com/x/y/z/m1/content.json',
      guideType: 'learning-journey',
    });

    const url = new URL(out, 'http://localhost');
    expect(url.pathname).toBe('/a/grafana-pathfinder-app/fullscreen');
    expect(url.searchParams.get('doc')).toBe('https://raw.githubusercontent.com/x/y/z/m1/content.json');
    expect(url.searchParams.get('type')).toBe('learning-journey');
  });

  it('always sets `type` even for plain docs (so the receiving panel does not have to second-guess)', () => {
    const out = buildFullScreenRouteUrl({
      pluginBaseUrl: '/a/grafana-pathfinder-app',
      fullScreenRoute: 'fullscreen',
      doc: 'bundled:foo',
      guideType: 'docs',
    });

    const url = new URL(out, 'http://localhost');
    expect(url.searchParams.get('type')).toBe('docs');
  });
});

describe('shouldOpenAsLearningJourney', () => {
  it('returns true when type is learning-journey', () => {
    expect(shouldOpenAsLearningJourney('learning-journey', undefined)).toBe(true);
    expect(shouldOpenAsLearningJourney('learning-journey', 'recommender')).toBe(true);
  });

  it('returns true when source is learning-hub (regardless of type)', () => {
    expect(shouldOpenAsLearningJourney(undefined, 'learning-hub')).toBe(true);
    expect(shouldOpenAsLearningJourney('docs', 'learning-hub')).toBe(true);
  });

  it('returns false for plain docs / interactive opens', () => {
    expect(shouldOpenAsLearningJourney('docs', 'recommender')).toBe(false);
    expect(shouldOpenAsLearningJourney('interactive', 'url_param')).toBe(false);
    expect(shouldOpenAsLearningJourney(undefined, undefined)).toBe(false);
  });
});

describe('kiosk query parameters', () => {
  it.each([
    '',
    '?kiosk=1',
    '?pathfinderKiosk',
    '?pathfinderKiosk=0',
    '?pathfinderKiosk=true',
    '?kioskRulesUrl=https://example.com',
  ])('does not launch for %s', (search) => {
    expect(parsePathfinderDeepLink(search).pathfinderKiosk).toBe(false);
  });
  it('decodes the kiosk selection', () => {
    expect(
      parsePathfinderDeepLink('?pathfinderKiosk=1&kioskRulesUrl=https%3A%2F%2Fexample.com%2Fkiosk.json%3Fv%3D2')
    ).toMatchObject({ pathfinderKiosk: true, kioskRulesUrl: 'https://example.com/kiosk.json?v=2' });
    expect(parsePathfinderDeepLink('?pathfinderKiosk=1&kioskRulesUrl=')).toMatchObject({
      pathfinderKiosk: true,
      kioskRulesUrl: undefined,
    });
  });
});
