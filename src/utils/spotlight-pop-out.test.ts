const mockUser = { isSignedIn: true };
let mockPath = '/alerting/list';
let mockLocationChanged: () => void = () => {};
let mockCanPopOut = true;
let mockDevMode = false;
const mockAttemptAutoOpen = jest.fn();
const mockSetPendingOpenSource = jest.fn();

jest.mock('@grafana/runtime', () => ({
  config: {
    bootData: {
      get user() {
        return mockUser;
      },
      settings: { buildInfo: { versionString: 'Grafana Cloud' } },
    },
  },
  locationService: {
    getHistory: () => ({
      listen: (callback: () => void) => {
        mockLocationChanged = callback;
        return () => {
          mockLocationChanged = () => {};
        };
      },
    }),
  },
}));
jest.mock('./sidebar-auto-open', () => ({
  attemptAutoOpen: (...args: unknown[]) => mockAttemptAutoOpen(...args),
  getCurrentPath: () => mockPath,
}));
jest.mock('./can-pop-out', () => ({ canPopOutSidebar: () => mockCanPopOut }));
jest.mock('./dev-mode', () => ({ isDevModeEnabledGlobal: () => mockDevMode }));
jest.mock('../global-state/sidebar', () => ({
  sidebarState: { setPendingOpenSource: (...args: unknown[]) => mockSetPendingOpenSource(...args) },
}));
const mockWarn = jest.fn();
const mockReportAppInteraction = jest.fn();
jest.mock('../lib/logging', () => ({ logger: { error: jest.fn(), warn: (...args: unknown[]) => mockWarn(...args) } }));
jest.mock('../lib/telemetry/identity', () => ({
  buildTelemetryIdentity: jest.fn(async () => ({ emailHash: 'a'.repeat(64) })),
}));
jest.mock('../lib/analytics', () => ({
  reportAppInteraction: (...args: unknown[]) => mockReportAppInteraction(...args),
  UserInteraction: { SpotlightPopOutOpened: 'spotlight_pop_out_opened' },
}));

import { consumeSpotlightHubFocus } from '../global-state/spotlight-pop-out';
import { StorageKeys } from '../lib/storage-keys';
import { clearSpotlightPopOutMarkers } from '../lib/storage/spotlight-pop-out';
import { findSpotlightPopOut, parseSpotlightPopOuts, startSpotlightPopOut } from './spotlight-pop-out';

const pluginConfig = { acceptedTermsAndConditions: true, recommenderServiceUrl: 'https://recommender.grafana.com' };
const markerKey = `${StorageKeys.SPOTLIGHT_POP_OUT_SEEN_PREFIX}${window.location.hostname}:/alerting/list`;
const index = (version: number) => ({
  popOuts: [{ id: '/alerting/list', paths: ['/alerting/list', '/alerting'], version }],
});

function respondWith(body: unknown, ok = true) {
  global.fetch = jest.fn().mockResolvedValue({ ok, status: ok ? 200 : 503, json: async () => body });
}

const settle = async () => {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
};

// Runs the deferred open the way the real timer would and reports whether it opened.
const runOpen = (call = 0): boolean => mockAttemptAutoOpen.mock.calls[call]![1]();
const mountSidebar = () => window.dispatchEvent(new CustomEvent('pathfinder-sidebar-mounted'));

let stop = () => {};

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  consumeSpotlightHubFocus();
  mockUser.isSignedIn = true;
  mockPath = '/alerting/list';
  mockCanPopOut = true;
  mockDevMode = false;
  mockAttemptAutoOpen.mockReturnValue(jest.fn());
  respondWith(index(1));
});

afterEach(() => {
  stop();
  jest.useRealTimers();
});

describe('parseSpotlightPopOuts', () => {
  it('marks cohort pop-outs as restricted', () => {
    expect(
      parseSpotlightPopOuts({
        popOuts: [{ id: '/open', paths: ['/open'], version: 1 }],
        cohortPopOuts: [{ id: '/a', paths: ['/a'], version: 2 }, { id: 'bad', paths: ['/b'], version: 1 }, null],
      })
    ).toEqual([
      { id: '/open', paths: ['/open'], version: 1 },
      { id: '/a', paths: ['/a'], version: 2, restricted: true },
    ]);
  });

  it('keeps well-formed entries and drops the rest', () => {
    expect(
      parseSpotlightPopOuts({
        popOuts: [
          { id: '/a', paths: ['/a', 'javascript:alert(1)', 7], version: 2 },
          { id: 'a', paths: ['/a'], version: 1 },
          { id: '/b', paths: ['/b'], version: 0 },
          { id: '/c', paths: ['/c'], version: '1' },
          { id: '/d', paths: '/d', version: 1 },
          null,
        ],
      })
    ).toEqual([{ id: '/a', paths: ['/a'], version: 2 }]);
  });

  it.each([null, undefined, [], {}, { popOuts: 'x' }])('returns nothing for %p', (value) => {
    expect(parseSpotlightPopOuts(value)).toEqual([]);
  });
});

describe('findSpotlightPopOut', () => {
  const popOuts = [
    { id: '/', paths: ['/'], version: 1 },
    { id: '/a', paths: ['/a', '/b'], version: 1 },
  ];

  it.each([
    ['/a', '/a'],
    ['/a/', '/a'],
    ['/b', '/a'],
    ['/', '/'],
    ['', '/'],
  ])('matches %p exactly', (path, id) => {
    expect(findSpotlightPopOut(popOuts, path)?.id).toBe(id);
  });

  it('does not match child pages', () => {
    expect(findSpotlightPopOut(popOuts, '/a/child')).toBeUndefined();
  });
});

describe('startSpotlightPopOut', () => {
  it('opens the sidebar on a pop-out page and remembers the version', async () => {
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(global.fetch).toHaveBeenCalledWith(
      'https://recommender.grafana.com/api/v1/spotlights/pop-outs',
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(markerKey)).toBeNull();

    expect(runOpen()).toBe(true);
    expect(localStorage.getItem(markerKey)).toBeNull();
    expect(mockSetPendingOpenSource).toHaveBeenCalledWith('spotlight_pop_out', 'auto_open', '/alerting/list');
    expect(consumeSpotlightHubFocus()).toBe(true);

    expect(mockReportAppInteraction).not.toHaveBeenCalled();
    mountSidebar();
    expect(localStorage.getItem(markerKey)).toBe('1');
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
    expect(mockReportAppInteraction).toHaveBeenCalledWith('spotlight_pop_out_opened', {
      spotlight_path: '/alerting/list',
      pop_out_version: 1,
      cohort_restricted: false,
    });

    mountSidebar();
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
  });

  it('stays eligible when the sidebar never mounts', async () => {
    jest.useFakeTimers();
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(runOpen()).toBe(true);
    jest.advanceTimersByTime(10_001);
    mountSidebar();
    expect(localStorage.getItem(markerKey)).toBeNull();
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledWith('[Pathfinder] Spotlight pop-out did not open the sidebar', {
      spotlight_path: '/alerting/list',
    });

    mockLocationChanged();
    expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(2);
    expect(runOpen(1)).toBe(true);
    mountSidebar();
    expect(localStorage.getItem(markerKey)).toBe('1');
  });

  it('does not record a mount that happens on another page', async () => {
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(runOpen()).toBe(true);
    mockPath = '/explore';
    mountSidebar();

    expect(localStorage.getItem(markerKey)).toBeNull();
  });

  it('ignores a mount after it is stopped', async () => {
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(runOpen()).toBe(true);
    stop();
    mountSidebar();

    expect(localStorage.getItem(markerKey)).toBeNull();
  });

  it('pops out on an additional path under the same marker', async () => {
    mockPath = '/alerting/';
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(runOpen()).toBe(true);
    mountSidebar();
    expect(localStorage.getItem(markerKey)).toBe('1');
  });

  it('does not pop out again for a version already seen', async () => {
    localStorage.setItem(markerKey, '1');
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
  });

  it('pops out again when the published version is higher', async () => {
    localStorage.setItem(markerKey, '1');
    respondWith(index(2));
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(runOpen()).toBe(true);
    mountSidebar();
    expect(localStorage.getItem(markerKey)).toBe('2');
  });

  it('ignores a lower published version', async () => {
    localStorage.setItem(markerKey, '3');
    respondWith(index(2));
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
  });

  it('pops out again after the markers are cleared', async () => {
    localStorage.setItem(markerKey, '1');
    localStorage.setItem('unrelated', 'kept');
    expect(clearSpotlightPopOutMarkers(window.location.hostname)).toBe(1);
    expect(localStorage.getItem('unrelated')).toBe('kept');

    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);
  });

  it('stays closed away from pop-out pages, then pops out on navigation', async () => {
    mockPath = '/explore';
    stop = startSpotlightPopOut(pluginConfig);
    await settle();
    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();

    mockPath = '/alerting/list';
    mockLocationChanged();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);
  });

  it('leaves the marker unset when the sidebar cannot pop out', async () => {
    mockCanPopOut = false;
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
    expect(localStorage.getItem(markerKey)).toBeNull();
  });

  it('abandons the open when the user leaves before it fires', async () => {
    stop = startSpotlightPopOut(pluginConfig);
    await settle();
    mockPath = '/explore';

    expect(runOpen()).toBe(false);
    expect(localStorage.getItem(markerKey)).toBeNull();
    expect(mockSetPendingOpenSource).not.toHaveBeenCalled();
    expect(consumeSpotlightHubFocus()).toBe(false);
  });

  it('does nothing when the index has no pop-outs or cannot be read', async () => {
    respondWith({ popOuts: [] });
    stop = startSpotlightPopOut(pluginConfig);
    await settle();
    stop();

    respondWith({}, false);
    stop = startSpotlightPopOut(pluginConfig);
    await settle();
    stop();

    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledWith('[Pathfinder] Could not load spotlight pop-outs', { error: 'HTTP 503' });
    expect(mockWarn).toHaveBeenCalledWith('[Pathfinder] Could not load spotlight pop-outs', { error: 'offline' });
  });

  it('refreshes a stale index on navigation', async () => {
    jest.useFakeTimers();
    respondWith({ popOuts: [] });
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    respondWith(index(1));
    mockLocationChanged();
    expect(global.fetch).not.toHaveBeenCalled();

    jest.advanceTimersByTime(15 * 60 * 1000 + 1);
    mockLocationChanged();
    await settle();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['signed out', () => (mockUser.isSignedIn = false), pluginConfig],
    ['recommender disabled', () => {}, { ...pluginConfig, acceptedTermsAndConditions: false }],
    ['recommender URL not allowed', () => {}, { ...pluginConfig, recommenderServiceUrl: 'https://evil.example' }],
  ])('never fetches when %s', async (_name, arrange, startConfig) => {
    arrange();
    stop = startSpotlightPopOut(startConfig);
    await settle();

    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
  });

  it('stops listening once stopped', async () => {
    mockPath = '/explore';
    stop = startSpotlightPopOut(pluginConfig);
    await settle();
    stop();

    mockPath = '/alerting/list';
    mockLocationChanged();

    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
  });
});

describe('cohort pop-outs', () => {
  const cohortIndex = {
    popOuts: [],
    cohortPopOuts: [{ id: '/alerting/list', paths: ['/alerting/list'], version: 1 }],
  };
  const isCheck = (url: unknown) => String(url).endsWith('/api/v1/spotlights/pop-outs/check');

  // Answers the index GET and the check POST from one fetch mock.
  function respond(decision: unknown, ok = true) {
    global.fetch = jest
      .fn()
      .mockImplementation(async (url: unknown) =>
        isCheck(url)
          ? { ok, status: ok ? 200 : 503, json: async () => decision }
          : { ok: true, status: 200, json: async () => cohortIndex }
      );
  }
  const checkCalls = () => jest.mocked(global.fetch).mock.calls.filter(([url]) => isCheck(url));

  it('opens when the recommender says yes', async () => {
    respond({ open: true });
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(checkCalls()).toHaveLength(1);
    expect(checkCalls()[0]![0]).toBe('https://recommender.grafana.com/api/v1/spotlights/pop-outs/check');
    expect(checkCalls()[0]![1]).toEqual(
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email_hash: 'a'.repeat(64), id: '/alerting/list' }),
      })
    );
    expect(runOpen()).toBe(true);
    mountSidebar();
    expect(localStorage.getItem(markerKey)).toBe('1');
    expect(mockReportAppInteraction).toHaveBeenCalledWith('spotlight_pop_out_opened', {
      spotlight_path: '/alerting/list',
      pop_out_version: 1,
      cohort_restricted: true,
    });
  });

  it('stays closed when the recommender says no, without asking again', async () => {
    respond({ open: false });
    stop = startSpotlightPopOut(pluginConfig);
    await settle();
    mockLocationChanged();
    await settle();

    expect(checkCalls()).toHaveLength(1);
    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
    expect(localStorage.getItem(markerKey)).toBeNull();
  });

  it.each([
    ['the check fails', {}, false],
    ['the check is switched off', { error: 'Not Found' }, false],
    ['the answer is malformed', { open: 'yes' }, true],
  ])('stays closed when %s, then retries after a delay', async (_name, body, ok) => {
    jest.useFakeTimers();
    respond(body, ok);
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledWith('[Pathfinder] Could not check the audience of a spotlight pop-out');

    respond({ open: true });
    mockLocationChanged();
    await settle();
    expect(checkCalls()).toHaveLength(0);

    jest.advanceTimersByTime(30_001);
    mockLocationChanged();
    await settle();
    expect(checkCalls()).toHaveLength(1);
    expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);
  });

  describe('with two cohort spotlights', () => {
    const twoSpotlights = {
      popOuts: [],
      cohortPopOuts: [
        { id: '/alerting/list', paths: ['/alerting/list'], version: 1 },
        { id: '/dashboards', paths: ['/dashboards'], version: 1 },
      ],
    };
    const checkedIds = () => checkCalls().map(([, init]) => JSON.parse(String((init as RequestInit).body)).id);

    // Answers each spotlight's check from `answers`; a missing entry fails with a 503.
    function respondPerSpotlight(answers: Record<string, boolean>) {
      global.fetch = jest.fn().mockImplementation(async (url: unknown, init?: RequestInit) => {
        if (!isCheck(url)) {
          return { ok: true, status: 200, json: async () => twoSpotlights };
        }
        const { id } = JSON.parse(String(init?.body));
        return id in answers
          ? { ok: true, status: 200, json: async () => ({ open: answers[id] }) }
          : { ok: false, status: 503, json: async () => ({}) };
      });
    }

    it('checks the next spotlight straight after a no on the first', async () => {
      respondPerSpotlight({ '/alerting/list': false, '/dashboards': true });
      stop = startSpotlightPopOut(pluginConfig);
      await settle();
      expect(mockAttemptAutoOpen).not.toHaveBeenCalled();

      mockPath = '/dashboards';
      mockLocationChanged();
      await settle();

      expect(checkedIds()).toEqual(['/alerting/list', '/dashboards']);
      expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);
    });

    it('checks the next spotlight straight after a failure on the first, which keeps its own backoff', async () => {
      jest.useFakeTimers();
      respondPerSpotlight({ '/dashboards': true });
      stop = startSpotlightPopOut(pluginConfig);
      await settle();

      mockPath = '/dashboards';
      mockLocationChanged();
      await settle();
      expect(checkedIds()).toEqual(['/alerting/list', '/dashboards']);
      expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);

      mockPath = '/alerting/list';
      mockLocationChanged();
      await settle();
      expect(checkedIds()).toEqual(['/alerting/list', '/dashboards']);

      jest.advanceTimersByTime(30_001);
      mockLocationChanged();
      await settle();
      expect(checkedIds()).toEqual(['/alerting/list', '/dashboards', '/alerting/list']);
    });

    it('checks the spotlight the user moved to while the first check was in flight', async () => {
      let answerFirst: (value: unknown) => void = () => {};
      global.fetch = jest.fn().mockImplementation(async (url: unknown, init?: RequestInit) => {
        if (!isCheck(url)) {
          return { ok: true, status: 200, json: async () => twoSpotlights };
        }
        if (JSON.parse(String(init?.body)).id === '/alerting/list') {
          return new Promise((resolve) => (answerFirst = resolve));
        }
        return { ok: true, status: 200, json: async () => ({ open: true }) };
      });
      stop = startSpotlightPopOut(pluginConfig);
      await settle();

      mockPath = '/dashboards';
      mockLocationChanged();
      await settle();
      expect(checkedIds()).toEqual(['/alerting/list']);

      answerFirst({ ok: false, status: 503, json: async () => ({}) });
      await settle();

      expect(checkedIds()).toEqual(['/alerting/list', '/dashboards']);
      expect(mockAttemptAutoOpen).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ['away from the page', () => (mockPath = '/explore')],
    ['the version was already seen', () => localStorage.setItem(markerKey, '1')],
    ['the sidebar cannot pop out', () => (mockCanPopOut = false)],
  ])('does not ask the recommender when %s', async (_name, arrange) => {
    arrange();
    respond({ open: true });
    stop = startSpotlightPopOut(pluginConfig);
    await settle();

    expect(checkCalls()).toHaveLength(0);
    expect(mockAttemptAutoOpen).not.toHaveBeenCalled();
  });
});
