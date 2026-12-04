/**
 * jsdom's `window.location` (and its individual accessor properties) are
 * non-configurable, so tests fix the origin here instead of mocking hostname
 * per test. Only the `initFaro` gating tests below depend on this value —
 * `getEnvironment` takes hostname as an explicit argument and is tested
 * independently of the ambient location.
 *
 * @jest-environment-options {"url": "https://foo.grafana.net"}
 */
import type { TransportItem, APIEvent } from '@grafana/faro-web-sdk';
import pluginJson from '../plugin.json';
import { HELP_BUTTON_EXPERIMENT_ID, HELP_BUTTON_CLICK_EVENT } from '../constants/help-button-experiment';
import {
  AUTO_OPEN_GUIDE_ELIGIBLE_EVENT,
  AUTO_OPEN_GUIDE_EXPERIMENT_ID,
  COHORT_AUTO_OPEN_EXPERIMENT_ID,
  COHORT_AUTO_OPEN_ELIGIBLE_EVENT,
  ONBOARDING_EXPLORING_EXPERIMENT_ID,
  ONBOARDING_EXPLORING_ELIGIBLE_EVENT,
} from '../constants/auto-open-guide-experiment';

jest.mock('../../package.json', () => ({ name: 'grafana-pathfinder-app', version: '9.9.9-test' }));

const mockPushError = jest.fn();
const mockPushLog = jest.fn();
const mockPushEvent = jest.fn();
const mockActionEnd = jest.fn();
const mockStartUserAction = jest.fn(() => ({
  name: 'x',
  parentId: 'x',
  attributes: undefined as Record<string, string> | undefined,
  end: mockActionEnd,
}));
const mockGetActiveUserAction = jest.fn((): unknown => undefined);
const mockSetView = jest.fn();
const mockSetUser = jest.fn();
const mockPause = jest.fn();
let mockSessionMeta: { id: string; attributes?: Record<string, string> } | undefined = {
  id: 'session-1',
  attributes: {},
};
const mockGetSession = jest.fn(() => mockSessionMeta);
const mockSetSession = jest.fn((session?: { id?: string; attributes?: Record<string, string> }) => {
  mockSessionMeta = session as typeof mockSessionMeta;
});
const mockPushMeasurement = jest.fn();
const mockInstrumentationsAdd = jest.fn();
const mockReplayPause = jest.fn();
const mockReplayResume = jest.fn();
const mockMetasAdd = jest.fn();
const mockFaroInstance = {
  instrumentations: { add: mockInstrumentationsAdd },
  metas: { add: mockMetasAdd },
  api: {
    pushError: mockPushError,
    pushLog: mockPushLog,
    pushEvent: mockPushEvent,
    startUserAction: mockStartUserAction,
    getActiveUserAction: mockGetActiveUserAction,
    setView: mockSetView,
    setUser: mockSetUser,
    getSession: mockGetSession,
    setSession: mockSetSession,
    pushMeasurement: mockPushMeasurement,
  },
  pause: mockPause,
};
interface CapturedFaroConfig {
  isolate: boolean;
  requestCompression: boolean;
  app: { name: string; version: string; environment: string };
  sessionTracking: { samplingRate?: number; persistent: boolean };
  instrumentations: Array<{ constructor: { name: string } }>;
  beforeSend: (item: TransportItem<APIEvent>) => TransportItem<APIEvent> | null;
  ignoreUrls?: Array<string | RegExp>;
}

const mockInitializeFaro = jest.fn((_cfg: CapturedFaroConfig) => mockFaroInstance);

jest.mock('@grafana/faro-web-sdk', () => ({
  initializeFaro: (cfg: CapturedFaroConfig) => mockInitializeFaro(cfg),
  BaseInstrumentation: jest.requireActual('@grafana/faro-web-sdk').BaseInstrumentation,
  SessionInstrumentation: class SessionInstrumentation {},
  ViewInstrumentation: class ViewInstrumentation {},
  PerformanceInstrumentation: class PerformanceInstrumentation {},
}));

jest.mock('@grafana/faro-instrumentation-replay', () => ({
  ReplayInstrumentation: class ReplayInstrumentation {
    constructor(public readonly options: Record<string, unknown>) {}
    pauseRecording() {
      mockReplayPause();
    }
    resumeRecording() {
      mockReplayResume();
    }
  },
}));

const mockHashUserData = jest.fn(async (userId: string, email: string) => ({
  hashedUserId: `hashed-${userId}`,
  hashedEmail: `hashed-${email}`,
}));

jest.mock('./hash.util', () => ({ hashUserData: (...args: [string, string]) => mockHashUserData(...args) }));

// Dynamically imported by initFaro's cohort stamping; the mock keeps the
// OpenFeature SDK out of these tests.
const mockGetActiveExperiments = jest.fn((): Array<Record<string, unknown>> => []);
jest.mock('./analytics', () => ({
  ...jest.requireActual('./analytics'),
  getBoundActiveExperiments: () => mockGetActiveExperiments(),
}));

// A stable object reference, not a fresh literal per require: `freshFaro()`
// resets the module registry (so the telemetry adapter's init/instance state
// starts clean), and re-requiring this mock must keep resolving to the same
// `config` object so mutations made between tests are still visible.
interface MockedBootDataUser {
  email: string;
  orgRole: string;
  orgName: string;
  analytics: { identifier: string };
  language?: string;
}

const mockedConfig = {
  buildInfo: { env: 'production', version: '13.1.0', edition: undefined as string | undefined },
  bootData: {
    settings: { buildInfo: { versionString: 'Grafana Cloud' } },
    user: {
      email: 'x@y.z',
      orgRole: 'Admin',
      orgName: 'Acme Corp',
      analytics: { identifier: 'abc' },
    } as MockedBootDataUser,
  } as { settings: { buildInfo: { versionString: string } }; user: MockedBootDataUser } | undefined,
  analytics: { enabled: true } as { enabled: boolean } | undefined,
  featureToggles: {} as { faroSessionReplay?: boolean },
};

const mockReportInteraction = jest.fn();
jest.mock('@grafana/runtime', () => ({ config: mockedConfig, reportInteraction: mockReportInteraction }));

// stampFaroUser() is fire-and-forget inside initFaro() — flush the
// microtask queue so its `await hashUserData(...)` resolves before assertions.
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

// Loaded via `require`, not a static ES `import`: ES imports are evaluated
// before any of this file's own top-level statements, which would trigger
// the `@grafana/runtime` mock factory above before `mockedConfig` is
// assigned. Requiring here, after the assignment, avoids that ordering trap.
const {
  getEnvironment,
  isGrafanaCloud,
  filterPathfinderTelemetry,
  stringifyAttributes,
  buildResourceIgnorePattern,
}: typeof import('./faro') = require('./faro');

const { TELEMETRY_EVENTS }: typeof import('./telemetry/types') = require('./telemetry/types');

type FreshFaro = typeof import('./faro') &
  Pick<typeof import('./telemetry/faro-adapter'), 'pushFaroEvent' | 'pushFaroMeasurement'>;

function freshFaro(): FreshFaro {
  jest.resetModules();
  return {
    ...require('./faro'),
    ...require('./telemetry/faro-adapter'),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  mockedConfig.buildInfo = { env: 'production', version: '13.1.0', edition: undefined };
  mockedConfig.bootData = {
    settings: { buildInfo: { versionString: 'Grafana Cloud' } },
    user: { email: 'x@y.z', orgRole: 'Admin', orgName: 'Acme Corp', analytics: { identifier: 'abc' } },
  };
  mockedConfig.analytics = { enabled: true };
  mockedConfig.featureToggles = {};
  mockSessionMeta = { id: 'session-1', attributes: {} };
});

describe('getEnvironment', () => {
  it('returns null for an unrecognized hostname in production', () => {
    expect(getEnvironment('my-oss-instance.example.com')).toBeNull();
  });

  it.each([
    ['foo.grafana-dev.net', 'dev'],
    ['foo.grafana-ops.net', 'ops'],
    ['foo.grafana.net', 'prod'],
    ['foo.grafana.com', 'prod'],
  ])('maps %s to %s', (hostname, expected) => {
    expect(getEnvironment(hostname)).toBe(expected);
  });

  it('returns null in a development build without the local override', () => {
    mockedConfig.buildInfo.env = 'development';
    expect(getEnvironment('foo.grafana.net')).toBeNull();
  });

  it('returns "local" in a development build with the override flag set', () => {
    mockedConfig.buildInfo.env = 'development';
    localStorage.setItem('pathfinder.faro.local', 'true');
    expect(getEnvironment('localhost')).toBe('local');
  });

  it('ignores the override flag outside a development build', () => {
    localStorage.setItem('pathfinder.faro.local', 'true');
    expect(getEnvironment('foo.grafana.net')).toBe('prod');
    expect(getEnvironment('localhost')).toBeNull();
  });
});

describe('isGrafanaCloud', () => {
  it('returns true when versionString starts with "Grafana Cloud"', () => {
    expect(isGrafanaCloud()).toBe(true);
  });

  it('returns false for a non-cloud versionString', () => {
    mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana Enterprise';
    expect(isGrafanaCloud()).toBe(false);
  });

  it('returns false when bootData is missing entirely', () => {
    mockedConfig.bootData = undefined;
    expect(isGrafanaCloud()).toBe(false);
  });
});

function exceptionItem(
  filenames: Array<string | undefined>,
  context?: Record<string, string>,
  value = 'boom'
): TransportItem<APIEvent> {
  return {
    type: 'exception',
    payload: {
      type: 'Error',
      value,
      timestamp: new Date().toISOString(),
      stacktrace: { frames: filenames.map((filename) => ({ filename, function: 'fn' })) },
      ...(context && { context }),
    },
    meta: {},
  } as unknown as TransportItem<APIEvent>;
}

function exceptionItemWithoutStacktrace(context?: Record<string, string>, value = 'boom'): TransportItem<APIEvent> {
  return {
    type: 'exception',
    payload: { type: 'Error', value, timestamp: new Date().toISOString(), ...(context && { context }) },
    meta: {},
  } as unknown as TransportItem<APIEvent>;
}

function logItem(message: string, level = 'error'): TransportItem<APIEvent> {
  return {
    type: 'log',
    payload: { message, level, timestamp: new Date().toISOString(), context: undefined },
    meta: {},
  } as unknown as TransportItem<APIEvent>;
}

function eventItem(): TransportItem<APIEvent> {
  return {
    type: 'event',
    payload: { name: 'custom_event', timestamp: new Date().toISOString(), attributes: {} },
    meta: {},
  } as unknown as TransportItem<APIEvent>;
}

function completionWriteDegradedItem(): TransportItem<APIEvent> {
  return {
    type: 'event',
    payload: {
      name: TELEMETRY_EVENTS.completionWriteDegraded,
      timestamp: new Date().toISOString(),
      attributes: { reason: 'route-missing' },
    },
    meta: {},
  } as unknown as TransportItem<APIEvent>;
}

function performanceResourceItem(resourceUrl: string): TransportItem<APIEvent> {
  return {
    type: 'event',
    payload: {
      name: 'faro.performance.resource',
      timestamp: new Date().toISOString(),
      attributes: { name: resourceUrl },
    },
    meta: {},
  } as unknown as TransportItem<APIEvent>;
}

function performanceNavigationItem(): TransportItem<APIEvent> {
  return {
    type: 'event',
    payload: { name: 'faro.performance.navigation', timestamp: new Date().toISOString(), attributes: {} },
    meta: {},
  } as unknown as TransportItem<APIEvent>;
}

describe('filterPathfinderTelemetry', () => {
  it('drops private CDN resource timings rather than retaining the signed URL or guide identifier', () => {
    const { signedUrl } = require('../test-utils/private-cdn-retention.json');
    expect(filterPathfinderTelemetry(performanceResourceItem(signedUrl))).toBeNull();
    expect(filterPathfinderTelemetry(performanceResourceItem('https://grafana.com/docs/'))).not.toBeNull();
  });

  it('redacts private package lookup resource timings and URL secrets', () => {
    const item = performanceResourceItem('https://recommender.grafana.com/api/v1/packages/private-name?token=secret');
    const result = filterPathfinderTelemetry(item);
    expect(result).not.toBeNull();
    expect(JSON.stringify(result)).not.toContain('private-name');
    expect(JSON.stringify(result)).not.toContain('token=secret');
  });
  it.each([
    'https://ops.grafana-ops.net/d/status?var-plugin_id=grafana-pathfinder-app',
    'https://grafana-pathfinder-app.example.org/foreign.js',
    'webpack://grafana-pathfinder-app/../node_modules/@grafana/faro-web-sdk/dist/esm/instrumentations/errors/registerOnerror.js',
  ])('drops ambient errors attributed only by a misleading filename: %s', (filename) => {
    expect(filterPathfinderTelemetry(exceptionItem([filename]))).toBeNull();
  });

  it.each([
    '/public/plugins/grafana-pathfinder-app/1.js',
    'webpack:///grafana-pathfinder-app/src/lib/faro.ts',
    'webpack-internal://grafana-pathfinder-app/./src/lib/faro.ts',
  ])('drops ambient frames without a supported absolute asset URL or named webpack namespace: %s', (filename) => {
    expect(filterPathfinderTelemetry(exceptionItem([filename]))).toBeNull();
  });

  it('keeps versioned CDN assets and subpath deployments', () => {
    for (const filename of [
      'https://plugins-cdn.grafana.net/grafana-pathfinder-app/2.19.0/public/plugins/grafana-pathfinder-app/6456.js',
      'https://example.org/grafana/public/plugins/grafana-pathfinder-app/module.js',
    ]) {
      const item = exceptionItem([filename]);
      expect(filterPathfinderTelemetry(item)).toBe(item);
    }
  });

  it('preserves attributed and explicitly reported ResizeObserver errors', () => {
    const message = 'ResizeObserver loop completed with undelivered notifications.';
    const attributed = exceptionItem(
      ['webpack://grafana-pathfinder-app/./hooks/useVerticalOverflow.ts'],
      undefined,
      message
    );
    const explicit = exceptionItemWithoutStacktrace({ pathfinder_reported: 'true' }, message);
    expect(filterPathfinderTelemetry(attributed)).toBe(attributed);
    expect(filterPathfinderTelemetry(explicit)).toBe(explicit);
  });

  it('keeps an exception with a pathfinder stack frame', () => {
    const item = exceptionItem(['webpack://grafana-pathfinder-app/./src/lib/faro.ts']);
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('keeps an exception served from the real plugin asset path, derived from plugin.json', () => {
    const item = exceptionItem([`https://foo.grafana.net/public/plugins/${pluginJson.id}/613.js`]);
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('drops an exception with only foreign stack frames', () => {
    const item = exceptionItem(['webpack://grafana-core/./src/app.ts', undefined]);
    expect(filterPathfinderTelemetry(item)).toBeNull();
  });

  it('drops an exception with no stacktrace at all', () => {
    expect(filterPathfinderTelemetry(exceptionItemWithoutStacktrace())).toBeNull();
  });

  it('keeps a stackless exception carrying the explicit-report marker', () => {
    const item = exceptionItemWithoutStacktrace({ pathfinder_reported: 'true' });
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('keeps an explicitly-reported exception even when every frame is foreign (e.g. a shared chunk)', () => {
    const item = exceptionItem(['webpack://grafana-core/./src/app.ts'], { pathfinder_reported: 'true' });
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('keeps a log message prefixed with [pathfinder]', () => {
    const item = logItem('[pathfinder] something happened');
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('drops a log message without the prefix', () => {
    expect(filterPathfinderTelemetry(logItem('something happened'))).toBeNull();
  });

  it('redacts a URL embedded in an attributed exception value', () => {
    const item = exceptionItem(
      ['webpack://grafana-pathfinder-app/./src/lib/faro.ts'],
      undefined,
      'No elements found matching selector: a[href="https://grafana.example/d/abc?token=S:sk-live-9f83b2&user=jdoe@corp.com"]'
    );
    const result = filterPathfinderTelemetry(item);
    expect(result).not.toBeNull();
    expect(result).not.toBe(item);
    expect(result?.payload).toMatchObject({
      value: 'No elements found matching selector: a[href="grafana.example/d/abc"]',
    });
  });

  it('redacts a URL embedded in an explicitly-reported exception value', () => {
    const item = exceptionItemWithoutStacktrace(
      { pathfinder_reported: 'true' },
      'dispatch failed for https://grafana.example/d/abc?token=secret'
    );
    const result = filterPathfinderTelemetry(item);
    expect(result?.payload).toMatchObject({ value: 'dispatch failed for grafana.example/d/abc' });
  });

  it('leaves an attributed exception value untouched (same reference) when it carries no URL', () => {
    const item = exceptionItem(['webpack://grafana-pathfinder-app/./src/lib/faro.ts'], undefined, 'boom');
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('redacts a URL embedded in a kept log message', () => {
    const item = logItem('[pathfinder] fetch failed for https://grafana.example/d/abc?token=secret&user=jdoe@corp.com');
    const result = filterPathfinderTelemetry(item);
    expect(result).not.toBeNull();
    expect(result).not.toBe(item);
    expect(result?.payload).toMatchObject({ message: '[pathfinder] fetch failed for grafana.example/d/abc' });
  });

  it('passes through other item types unfiltered', () => {
    const item = eventItem();
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  // The completion-write path's only observability signal. It is emitted from a
  // best-effort catch block, so a filter that silently dropped it would leave
  // the event defined, the tests green, and the route degradation invisible.
  it('keeps the completion-write degradation event', () => {
    const item = completionWriteDegradedItem();
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('always drops page-wide navigation timing', () => {
    expect(filterPathfinderTelemetry(performanceNavigationItem())).toBeNull();
  });

  it('keeps a resource-timing entry for the docs domain', () => {
    const item = performanceResourceItem('https://grafana.com/docs/some-page/content.json');
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('keeps a resource-timing entry for a tutorials path on the shared hostname', () => {
    const item = performanceResourceItem('https://grafana.com/tutorials/some-tutorial/');
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('drops Grafana core traffic to the shared grafana.com hostname (non-docs paths)', () => {
    expect(filterPathfinderTelemetry(performanceResourceItem('https://grafana.com/api/plugins/foo'))).toBeNull();
    expect(filterPathfinderTelemetry(performanceResourceItem('https://grafana.com/docs-lookalike/x'))).toBeNull();
  });

  it('keeps a resource-timing entry for the recommender domain', () => {
    const item = performanceResourceItem('https://recommender.grafana.com/api/v1/recommend');
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('keeps a resource-timing entry for the interactive-learning domain', () => {
    const item = performanceResourceItem('https://interactive-learning.grafana.net/guide/content.json');
    expect(filterPathfinderTelemetry(item)).toBe(item);
  });

  it('drops a resource-timing entry for an untracked (e.g. Grafana core) domain', () => {
    const item = performanceResourceItem('https://foo.grafana.net/api/dashboards/uid/abc');
    expect(filterPathfinderTelemetry(item)).toBeNull();
  });

  it('drops a resource-timing entry with a malformed URL', () => {
    const item = performanceResourceItem('not-a-valid-url');
    expect(filterPathfinderTelemetry(item)).toBeNull();
  });
});

describe('buildResourceIgnorePattern', () => {
  const pattern = buildResourceIgnorePattern(
    new Set(['grafana.com', 'recommender.grafana.com', 'interactive-learning.grafana.net'])
  );

  it('does not match (allows) tracked hostnames', () => {
    expect(pattern.test('https://grafana.com/docs/x')).toBe(false);
    expect(pattern.test('https://recommender.grafana.com/api/v1/recommend')).toBe(false);
    expect(pattern.test('https://interactive-learning.grafana.net/x')).toBe(false);
  });

  it('matches (ignores) untracked hostnames — Grafana core and third parties', () => {
    expect(pattern.test('https://foo.grafana.net/api/dashboards/uid/abc')).toBe(true);
    expect(pattern.test('https://cdn.jsdelivr.net/x')).toBe(true);
  });
});

describe('initFaro', () => {
  it('allows initialization to recover after a failed attempt', async () => {
    const faro = freshFaro();
    mockInitializeFaro.mockImplementationOnce(() => {
      throw new Error('Initialization failed');
    });
    await expect(faro.initFaro()).rejects.toThrow('Initialization failed');
    await expect(faro.initFaro()).resolves.toBeUndefined();
    expect(mockInitializeFaro).toHaveBeenCalledTimes(2);
  });

  it('shares an in-flight initialization across callers', async () => {
    const faro = freshFaro();
    const first = faro.initFaro();
    expect(faro.initFaro()).toBe(first);
    await first;
    expect(mockInitializeFaro).toHaveBeenCalledTimes(1);
  });

  it('does not initialize when the instance is not Grafana Cloud', async () => {
    mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana Enterprise';
    const faro = freshFaro();
    await faro.initFaro();
    expect(mockInitializeFaro).not.toHaveBeenCalled();
  });

  it('does not initialize when analytics reporting is disabled', async () => {
    mockedConfig.analytics = { enabled: false };
    const faro = freshFaro();
    await faro.initFaro();
    expect(mockInitializeFaro).not.toHaveBeenCalled();
  });

  it('initializes on a recognized Grafana Cloud hostname', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    expect(mockInitializeFaro).toHaveBeenCalledTimes(1);
  });

  it('initializes with isolate: true and the real package version, not the %VERSION% placeholder', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const calledWith = mockInitializeFaro.mock.calls[0]![0];
    expect(calledWith.isolate).toBe(true);
    expect(calledWith.app.name).toBe('grafana-pathfinder-app');
    expect(calledWith.app.version).toBe('9.9.9-test');
    expect(calledWith.app.version).not.toBe('%VERSION%');
  });

  it('sets a non-empty ignoreUrls so core resource noise is dropped before a payload is built', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const calledWith = mockInitializeFaro.mock.calls[0]![0];
    expect(calledWith.ignoreUrls).toBeDefined();
    expect(calledWith.ignoreUrls!.length).toBeGreaterThan(0);
    // The production wiring must carry buildResourceIgnorePattern semantics:
    // ignore (match) core/third-party hosts, allow (not match) tracked ones.
    const pattern = calledWith.ignoreUrls![0] as RegExp;
    expect(pattern).toBeInstanceOf(RegExp);
    expect(pattern.test('https://foo.grafana.net/api/dashboards/uid/abc')).toBe(true);
    expect(pattern.test('https://grafana.com/docs/x')).toBe(false);
  });

  it('includes PerformanceInstrumentation (filtered down in beforeSend, not excluded outright)', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const calledWith = mockInitializeFaro.mock.calls[0]![0];
    const instrumentationNames = calledWith.instrumentations.map((i) => i.constructor.name);
    expect(instrumentationNames).toEqual(
      expect.arrayContaining([
        'PathfinderErrorsInstrumentation',
        'SessionInstrumentation',
        'ViewInstrumentation',
        'PerformanceInstrumentation',
      ])
    );
  });

  it('skips the cloud/analytics checks under the dev-build local override', async () => {
    mockedConfig.buildInfo.env = 'development';
    localStorage.setItem('pathfinder.faro.local', 'true');
    mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana Enterprise';
    mockedConfig.analytics = { enabled: false };
    const faro = freshFaro();
    await faro.initFaro();
    expect(mockInitializeFaro).toHaveBeenCalledTimes(1);
  });

  it('uses volatile (sessionStorage) sessions — persistent sessions would share localStorage with Grafana core', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const calledWith = mockInitializeFaro.mock.calls[0]![0];
    expect(calledWith.sessionTracking.persistent).toBe(false);
  });

  it('enables Faro request compression', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const calledWith = mockInitializeFaro.mock.calls[0]![0];
    expect(calledWith.requestCompression).toBe(true);
  });

  it('sets no samplingRate — every engaged session sends (the SDK default of 1 applies)', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const calledWith = mockInitializeFaro.mock.calls[0]![0];
    expect(calledWith.sessionTracking.samplingRate).toBeUndefined();
  });

  it('does not re-initialize on a second call (idempotent)', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    await faro.initFaro();
    expect(mockInitializeFaro).toHaveBeenCalledTimes(1);
  });

  it('stamps meta.user with the raw analytics id and email — Faro is first-party, unlike the hashed recommender payload', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    await flushMicrotasks();
    expect(mockHashUserData).toHaveBeenCalledWith('abc', 'x@y.z');
    expect(mockSetUser).toHaveBeenCalledWith({
      id: 'abc',
      email: 'x@y.z',
      username: window.location.hostname,
      attributes: { org_role: 'Admin', org_name: 'Acme Corp' },
    });
  });

  it('omits the email field (instead of a placeholder) when the Cloud user has no email', async () => {
    mockedConfig.bootData!.user.email = '';
    const faro = freshFaro();
    await faro.initFaro();
    await flushMicrotasks();
    expect(mockSetUser).toHaveBeenCalledWith({
      id: 'abc',
      email: undefined,
      username: window.location.hostname,
      attributes: { org_role: 'Admin', org_name: 'Acme Corp' },
    });
  });

  it('uses the OSS identity placeholders (not the recommender hash) outside Grafana Cloud', async () => {
    mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana Enterprise';
    localStorage.setItem('pathfinder.faro.local', 'true');
    mockedConfig.buildInfo.env = 'development';
    const faro = freshFaro();
    await faro.initFaro();
    await flushMicrotasks();
    expect(mockHashUserData).toHaveBeenCalledWith('oss-user', 'oss-user@example.com');
  });

  it('does not stamp a user when init is skipped (outside Grafana Cloud)', async () => {
    mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana Enterprise';
    const faro = freshFaro();
    await faro.initFaro();
    await flushMicrotasks();
    expect(mockHashUserData).not.toHaveBeenCalled();
    expect(mockSetUser).not.toHaveBeenCalled();
  });

  it('includes edition, language, and the instance hostname in the initial session attributes', async () => {
    mockedConfig.bootData!.user.language = 'fr-FR';
    mockedConfig.buildInfo.edition = 'Enterprise';
    const faro = freshFaro();
    await faro.initFaro();
    const calledWith = mockInitializeFaro.mock.calls[0]![0] as unknown as {
      sessionTracking: { session: { attributes: Record<string, string> } };
    };
    expect(calledWith.sessionTracking.session.attributes).toEqual(
      expect.objectContaining({
        grafana_version: '13.1.0',
        edition: 'Enterprise',
        language: 'fr-FR',
        instance: window.location.hostname,
      })
    );
  });

  it('stamps active experiment cohorts onto the session as the versioned schema', async () => {
    mockGetActiveExperiments.mockReturnValueOnce([
      { flag: 'pathfinder.example-experiment', variant: 'treatment', pages: [] },
    ]);
    const faro = freshFaro();
    await faro.initFaro();
    await flushMicrotasks();

    expect(mockSetSession).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          experiments: JSON.stringify({
            v: 1,
            cohorts: [{ flag: 'pathfinder.example-experiment', variant: 'treatment' }],
          }),
        }),
      })
    );
  });

  it('does not stamp an experiments attribute when no experiments are active', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    await flushMicrotasks();

    const stamped = mockSetSession.mock.calls.some((call) => call[0]?.attributes?.experiments !== undefined);
    expect(stamped).toBe(false);
  });

  it('stamps the current surface onto the session on init', async () => {
    localStorage.setItem('grafana-pathfinder-app-panel-mode', 'floating');
    const faro = freshFaro();
    await faro.initFaro();
    expect(mockSetSession).toHaveBeenCalledWith(
      expect.objectContaining({ attributes: expect.objectContaining({ surface: 'floating' }) })
    );
  });

  it('re-stamps the surface when the surface owner reports a change', async () => {
    const faro = freshFaro();
    // Same module registry as freshFaro's require — initFaro subscribed to this instance.
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    await faro.initFaro();

    surface.reportPathfinderSurface('fullscreen');

    expect(mockSetSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ attributes: expect.objectContaining({ surface: 'fullscreen' }) })
    );
  });

  it('does not clobber a destination surface when a stale unmount reports closed', async () => {
    const faro = freshFaro();
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    await faro.initFaro();

    surface.reportPathfinderSurface('floating');
    surface.reportPathfinderSurfaceClosed('sidebar');

    expect(mockSetSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ attributes: expect.objectContaining({ surface: 'floating' }) })
    );

    surface.reportPathfinderSurfaceClosed('floating');
    expect(mockSetSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ attributes: expect.objectContaining({ surface: 'closed' }) })
    );
  });

  it('swallows errors from the hashing/setUser pipeline', async () => {
    mockHashUserData.mockRejectedValueOnce(new Error('crypto unavailable'));
    const faro = freshFaro();
    await expect(faro.initFaro()).resolves.not.toThrow();
    await flushMicrotasks();
    expect(mockSetUser).not.toHaveBeenCalled();
  });
});

describe('pushFaroError / pauseFaroBeforeReload', () => {
  it('no-op before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.pushFaroError(new Error('boom'))).not.toThrow();
    expect(() => faro.pauseFaroBeforeReload()).not.toThrow();
    expect(mockPushError).not.toHaveBeenCalled();
    expect(mockPause).not.toHaveBeenCalled();
  });

  it('forwards to the Faro instance once initialized', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    const error = new Error('boom');
    faro.pushFaroError(error, { source: 'test' });
    expect(mockPushError).toHaveBeenCalledWith(error, {
      context: { source: 'test', pathfinder_reported: 'true' },
    });

    faro.pauseFaroBeforeReload();
    expect(mockPause).toHaveBeenCalledTimes(1);
  });

  it('swallows errors thrown by the underlying Faro API', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockPushError.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.pushFaroError(new Error('boom'))).not.toThrow();
  });
});

describe('pushFaroLog', () => {
  it('no-ops before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.pushFaroLog('info', 'hello')).not.toThrow();
    expect(mockPushLog).not.toHaveBeenCalled();
  });

  it('prefixes the message with [pathfinder] and forwards level/context once initialized', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroLog('warn', 'something happened', { step: 'one' });
    expect(mockPushLog).toHaveBeenCalledWith(['[pathfinder] something happened'], {
      level: 'warn',
      context: { step: 'one' },
    });
  });

  it('swallows errors thrown by the underlying Faro API', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockPushLog.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.pushFaroLog('error', 'boom')).not.toThrow();
  });
});

describe('private diagnostic boundary', () => {
  it('suppresses direct logs and exceptions until private work settles after a tab change', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const { setActiveTabUrl } = require('../global-state/content-key');
    faro.pushFaroLog('warn', 'safe control');
    faro.pushFaroError(new Error('safe control'));
    expect(mockPushLog).toHaveBeenCalledTimes(1);
    expect(mockPushError).toHaveBeenCalledTimes(1);
    setActiveTabUrl('private-cdn:builders-observability-foundations');
    await faro.withFaroUserAction('private action', {}, async () => {
      setActiveTabUrl('bundled:public-guide');
      await Promise.resolve();
      const privateFields = require('../test-utils/private-cdn-retention.json') as Record<string, string>;
      for (const marker of Object.values(privateFields)) {
        faro.pushFaroLog('error', marker, privateFields);
        faro.pushFaroError(new Error(marker, { cause: new Error(marker) }), privateFields);
      }
    });
    expect(mockPushLog).toHaveBeenCalledTimes(1);
    expect(mockPushError).toHaveBeenCalledTimes(1);
    faro.pushFaroLog('info', 'safe after settlement');
    faro.pushFaroError(new Error('safe after settlement'));
    expect(mockPushLog).toHaveBeenCalledTimes(2);
    expect(mockPushError).toHaveBeenCalledTimes(2);
  });
});

describe('pushFaroEvent', () => {
  it('no-ops before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.pushFaroEvent('recommender_fallback', { error_type: 'timeout' })).not.toThrow();
    expect(mockPushEvent).not.toHaveBeenCalled();
  });

  it('forwards name and stringified attributes with skipDedupe once initialized', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroEvent('requirements_exhausted', { requirement: 'has-role:admin', retry_count: 3 });
    expect(mockPushEvent).toHaveBeenCalledWith(
      'requirements_exhausted',
      { requirement: 'has-role:admin', retry_count: '3' },
      undefined,
      { skipDedupe: true }
    );
  });

  it('swallows errors thrown by the underlying Faro API', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockPushEvent.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.pushFaroEvent('recommender_fallback')).not.toThrow();
  });
});

describe('pushFaroMeasurement', () => {
  it('no-ops before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.pushFaroMeasurement('pathfinder_panel', { panel_lcp_ms: 120 })).not.toThrow();
    expect(mockPushMeasurement).not.toHaveBeenCalled();
  });

  it('forwards type/values/context once initialized', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroMeasurement('pathfinder_recommender', { recommender_ms: 250 }, { outcome: 'ok' });
    expect(mockPushMeasurement).toHaveBeenCalledWith(
      { type: 'pathfinder_recommender', values: { recommender_ms: 250 } },
      { context: { outcome: 'ok' } }
    );
  });

  it('omits the options object entirely when no context is passed', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroMeasurement('pathfinder_panel', { panel_lcp_ms: 120 });
    expect(mockPushMeasurement).toHaveBeenCalledWith(
      { type: 'pathfinder_panel', values: { panel_lcp_ms: 120 } },
      undefined
    );
  });

  it('swallows errors thrown by the underlying Faro API', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockPushMeasurement.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.pushFaroMeasurement('pathfinder_panel', { panel_lcp_ms: 120 })).not.toThrow();
  });
});

describe('stringifyAttributes', () => {
  it('passes strings through, truncated to 500 characters', () => {
    expect(stringifyAttributes({ foo: 'bar' })).toEqual({ foo: 'bar' });
    expect(stringifyAttributes({ long: 'a'.repeat(600) }).long).toHaveLength(500);
  });

  it('coerces numbers and booleans with String()', () => {
    expect(stringifyAttributes({ count: 3, ok: false })).toEqual({ count: '3', ok: 'false' });
  });

  it('JSON.stringifies objects and arrays', () => {
    expect(stringifyAttributes({ experiments: [{ flag: 'x', variant: 'treatment' }] })).toEqual({
      experiments: '[{"flag":"x","variant":"treatment"}]',
    });
  });

  it('drops null and undefined attributes entirely', () => {
    expect(stringifyAttributes({ a: null, b: undefined, c: 'kept' })).toEqual({ c: 'kept' });
  });
});

describe('pushFaroUserAction', () => {
  it('no-ops before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.pushFaroUserAction('pathfinder_docs_panel_interaction', { action: 'open' })).not.toThrow();
    expect(mockStartUserAction).not.toHaveBeenCalled();
  });

  it('starts a user action with the same name and stringified attributes, and ends it immediately', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroUserAction('pathfinder_docs_panel_interaction', { action: 'open', step: 2 });
    expect(mockStartUserAction).toHaveBeenCalledWith('pathfinder_docs_panel_interaction', {
      action: 'open',
      step: '2',
      seq: '0',
    });
    expect(mockActionEnd).toHaveBeenCalledTimes(1);
  });

  it('adds an incrementing seq attribute so identical rapid-fire mirrors survive Faro dedupe', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroUserAction('pathfinder_docs_panel_interaction', { action: 'open' });
    faro.pushFaroUserAction('pathfinder_docs_panel_interaction', { action: 'open' });
    expect(mockStartUserAction).toHaveBeenNthCalledWith(1, 'pathfinder_docs_panel_interaction', {
      action: 'open',
      seq: '0',
    });
    expect(mockStartUserAction).toHaveBeenNthCalledWith(2, 'pathfinder_docs_panel_interaction', {
      action: 'open',
      seq: '1',
    });
  });

  it('sends only the seq attribute when no attributes are passed', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroUserAction('pathfinder_docs_panel_interaction');
    expect(mockStartUserAction).toHaveBeenCalledWith('pathfinder_docs_panel_interaction', { seq: '0' });
  });

  it('does not throw if startUserAction returns undefined (e.g. Faro declines to start one)', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockStartUserAction.mockReturnValueOnce(undefined as unknown as ReturnType<typeof mockStartUserAction>);
    expect(() => faro.pushFaroUserAction('pathfinder_docs_panel_interaction', {})).not.toThrow();
    expect(mockActionEnd).not.toHaveBeenCalled();
  });

  it('swallows errors thrown by startUserAction', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockStartUserAction.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.pushFaroUserAction('pathfinder_docs_panel_interaction', {})).not.toThrow();
  });

  it('swallows errors thrown by the action’s end()', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockActionEnd.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.pushFaroUserAction('pathfinder_docs_panel_interaction', {})).not.toThrow();
  });
});

describe('pushFaroUserAction fallback while a real action is active', () => {
  it('pushes a plain skip-dedupe event instead of starting a second action', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockGetActiveUserAction.mockReturnValueOnce({ name: 'outer' });
    faro.pushFaroUserAction('pathfinder_docs_panel_interaction', { action: 'open' });
    expect(mockPushEvent).toHaveBeenCalledWith(
      'pathfinder_docs_panel_interaction',
      { action: 'open', seq: '0' },
      undefined,
      { skipDedupe: true }
    );
    expect(mockStartUserAction).not.toHaveBeenCalled();
  });

  it('keeps one monotonic seq counter across both mirror shapes', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.pushFaroUserAction('pathfinder_a');
    mockGetActiveUserAction.mockReturnValueOnce({ name: 'outer' });
    faro.pushFaroUserAction('pathfinder_b');
    expect(mockStartUserAction).toHaveBeenCalledWith('pathfinder_a', { seq: '0' });
    expect(mockPushEvent).toHaveBeenCalledWith('pathfinder_b', { seq: '1' }, undefined, { skipDedupe: true });
  });
});

describe('withFaroUserAction', () => {
  it.each([false, true])(
    'keeps private attributes out of both pipelines after a tab change, nested=%s',
    async (nested) => {
      const faro = freshFaro();
      await faro.initFaro();
      const { setActiveTabUrl } = require('../global-state/content-key');
      const { reportAppInteraction, UserInteraction } = require('./analytics');
      const privateFields = require('../test-utils/private-cdn-retention.json') as Record<string, string>;
      const secret = { section_title: 'Confidential section', ref_target: 'Confidential choice', ...privateFields };
      const parent = { name: 'parent', attributes: { public: 'true' } };
      if (nested) {
        mockGetActiveUserAction.mockReturnValueOnce(parent);
      }
      setActiveTabUrl('private-cdn:builders-observability-foundations');
      await faro.withFaroUserAction('pathfinder_section_run', secret, async () => {
        setActiveTabUrl('bundled:public-guide');
        await Promise.resolve();
        const active = nested ? parent : mockStartUserAction.mock.results[0]!.value;
        mockGetActiveUserAction.mockReturnValueOnce(active);
        faro.setFaroUserActionAttributes(secret);
        reportAppInteraction(UserInteraction.DoItButtonClick, secret);
        await faro.withFaroUserAction('pathfinder_step_do', secret, () => 'done');
        for (const marker of Object.values(secret)) {
          expect(JSON.stringify(active.attributes ?? {})).not.toContain(marker);
        }
      });
      expect(mockReportInteraction).toHaveBeenCalled();
      for (const mock of [mockStartUserAction, mockPushEvent, mockReportInteraction]) {
        for (const marker of Object.values(secret)) {
          expect(JSON.stringify(mock.mock.calls)).not.toContain(marker);
        }
      }
      await faro.withFaroUserAction('pathfinder_step_do', { ref_target: 'Public target' }, () => 'done');
      expect(mockStartUserAction).toHaveBeenLastCalledWith(
        'pathfinder_step_do',
        { ref_target: 'Public target' },
        undefined
      );
    }
  );

  it('keeps explicit private origins private and releases the scope after rejection', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const { isPrivateCDNTelemetry } = require('./telemetry/private-source');
    const boom = new Error('failure');
    await expect(
      faro.withFaroUserAction(
        'pathfinder_step_do',
        { ref_target: 'Confidential choice' },
        () => {
          expect(isPrivateCDNTelemetry()).toBe(true);
          throw boom;
        },
        undefined,
        { privateSource: true }
      )
    ).rejects.toBe(boom);
    expect(isPrivateCDNTelemetry()).toBe(false);
    expect(mockStartUserAction).toHaveBeenCalledWith('pathfinder_step_do', {}, undefined);
    expect(mockStartUserAction.mock.results[0]!.value.attributes).toEqual({ outcome: 'error' });
  });

  it('keeps reports private after the action timeout until work settles', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const { isPrivateCDNTelemetry } = require('./telemetry/private-source');
    let settle!: () => void;
    jest.useFakeTimers();
    try {
      const work = faro.withFaroUserAction(
        'pathfinder_step_do',
        {},
        () =>
          new Promise<void>((resolve) => {
            settle = resolve;
          }),
        10,
        { privateSource: true }
      );
      jest.advanceTimersByTime(10);
      expect(mockStartUserAction.mock.results[0]!.value.attributes).toEqual({ outcome: 'timeout' });
      expect(isPrivateCDNTelemetry()).toBe(true);
      settle();
      await work;
      expect(isPrivateCDNTelemetry()).toBe(false);
      expect(mockActionEnd).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('protects private interaction reports before Faro initializes', async () => {
    const faro = freshFaro();
    const { reportAppInteraction, UserInteraction } = require('./analytics');
    const { isPrivateCDNTelemetry } = require('./telemetry/private-source');
    await faro.withFaroUserAction(
      'pathfinder_step_do',
      {},
      async () => {
        await Promise.resolve();
        reportAppInteraction(UserInteraction.DoItButtonClick, { ref_target: 'Confidential choice' });
      },
      undefined,
      { privateSource: true }
    );
    expect(mockReportInteraction).toHaveBeenCalled();
    expect(JSON.stringify(mockReportInteraction.mock.calls)).not.toContain('Confidential');
    expect(isPrivateCDNTelemetry()).toBe(false);
    expect(mockStartUserAction).not.toHaveBeenCalled();
  });

  it('runs the work directly before initialization and never starts an action', async () => {
    const faro = freshFaro();
    await expect(faro.withFaroUserAction('pathfinder_step_do', {}, () => 42)).resolves.toBe(42);
    expect(mockStartUserAction).not.toHaveBeenCalled();
  });

  it('propagates a rejection with the same error instance when uninitialized', async () => {
    const faro = freshFaro();
    const boom = new Error('boom');
    await expect(
      faro.withFaroUserAction('pathfinder_step_do', {}, () => {
        throw boom;
      })
    ).rejects.toBe(boom);
  });

  it('starts an action with stringified attributes, stamps outcome ok, and ends it once', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    const result = await faro.withFaroUserAction('pathfinder_step_do', { step: 2 }, async () => 'done');
    expect(result).toBe('done');
    expect(mockStartUserAction).toHaveBeenCalledWith('pathfinder_step_do', { step: '2' }, undefined);
    const action = mockStartUserAction.mock.results[0]!.value;
    expect(action.attributes).toEqual({ outcome: 'ok' });
    expect(mockActionEnd).toHaveBeenCalledTimes(1);
  });

  it('passes importance: critical when options.critical is set', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    await faro.withFaroUserAction('pathfinder_guide_open', {}, async () => 'done', undefined, { critical: true });
    expect(mockStartUserAction).toHaveBeenCalledWith('pathfinder_guide_open', {}, { importance: 'critical' });
  });

  it('omits the options object entirely when not marked critical', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    await faro.withFaroUserAction('pathfinder_step_do', {}, async () => 'done', undefined, { critical: false });
    expect(mockStartUserAction).toHaveBeenCalledWith('pathfinder_step_do', {}, undefined);
  });

  it('stamps the outcome produced by options.outcomeFrom instead of ok when work resolves-but-failed', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    await faro.withFaroUserAction('pathfinder_guided_step', {}, async () => 'cancelled' as const, undefined, {
      outcomeFrom: (result) => (result === 'cancelled' ? 'cancelled' : 'ok'),
    });

    const action = mockStartUserAction.mock.results[0]!.value;
    expect(action.attributes).toEqual({ outcome: 'cancelled' });
    expect(mockActionEnd).toHaveBeenCalledTimes(1);
  });

  it('falls back to ok when outcomeFrom itself throws (telemetry must never break the app)', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    const result = await faro.withFaroUserAction('pathfinder_guided_step', {}, async () => 'done', undefined, {
      outcomeFrom: () => {
        throw new Error('mapper bug');
      },
    });

    expect(result).toBe('done');
    const action = mockStartUserAction.mock.results[0]!.value;
    expect(action.attributes).toEqual({ outcome: 'ok' });
  });

  it('stamps outcome error and rethrows the same error instance on rejection', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    const boom = new Error('boom');
    await expect(
      faro.withFaroUserAction('pathfinder_step_do', {}, async () => {
        throw boom;
      })
    ).rejects.toBe(boom);
    const action = mockStartUserAction.mock.results[0]!.value;
    expect(action.attributes).toEqual({ outcome: 'error' });
    expect(mockActionEnd).toHaveBeenCalledTimes(1);
  });

  it('treats a synchronous throw from work like a rejection', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    const boom = new Error('sync boom');
    await expect(
      faro.withFaroUserAction('pathfinder_step_do', {}, () => {
        throw boom;
      })
    ).rejects.toBe(boom);
    expect(mockActionEnd).toHaveBeenCalledTimes(1);
  });

  it('is a passthrough while another action is active — no start, no end', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockGetActiveUserAction.mockReturnValueOnce({ name: 'outer' });
    await expect(faro.withFaroUserAction('pathfinder_step_do', {}, () => 'inner')).resolves.toBe('inner');
    expect(mockStartUserAction).not.toHaveBeenCalled();
    expect(mockActionEnd).not.toHaveBeenCalled();
  });

  it('stays a passthrough when init was skipped (outside Grafana Cloud)', async () => {
    mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana Enterprise';
    const faro = freshFaro();
    await faro.initFaro();

    await expect(faro.withFaroUserAction('pathfinder_section_run', {}, () => 'ok')).resolves.toBe('ok');
    expect(mockInitializeFaro).not.toHaveBeenCalled();
    expect(mockStartUserAction).not.toHaveBeenCalled();
  });

  it('force-ends a hung action after the safety timeout with outcome timeout', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    jest.useFakeTimers();
    try {
      void faro.withFaroUserAction('pathfinder_step_do', {}, () => new Promise<never>(() => {}));
      jest.advanceTimersByTime(30_000);
      const action = mockStartUserAction.mock.results[0]!.value;
      expect(action.attributes).toEqual({ outcome: 'timeout' });
      expect(mockActionEnd).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('never double-ends: work settles first, then the timer fires', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    jest.useFakeTimers();
    try {
      await faro.withFaroUserAction('pathfinder_step_do', {}, async () => 'v');
      jest.advanceTimersByTime(60_000);
      const action = mockStartUserAction.mock.results[0]!.value;
      expect(action.attributes).toEqual({ outcome: 'ok' });
      expect(mockActionEnd).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('honors a custom timeout', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    jest.useFakeTimers();
    try {
      void faro.withFaroUserAction('pathfinder_step_do', {}, () => new Promise<never>(() => {}), 5_000);
      jest.advanceTimersByTime(5_000);
      expect(mockActionEnd).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('still runs the work when startUserAction throws', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockStartUserAction.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    await expect(faro.withFaroUserAction('pathfinder_step_do', {}, () => 'ok')).resolves.toBe('ok');
  });

  it('swallows errors thrown by end() and still returns the value', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockActionEnd.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    await expect(faro.withFaroUserAction('pathfinder_step_do', {}, () => 'ok')).resolves.toBe('ok');
  });
});

describe('setFaroUserActionAttributes', () => {
  it('merges stringified attributes onto the active action', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    const active = { name: 'outer', attributes: { a: '1' } };
    mockGetActiveUserAction.mockReturnValueOnce(active);
    faro.setFaroUserActionAttributes({ b: 2 });
    expect(active.attributes).toEqual({ a: '1', b: '2' });
  });

  it('no-ops without an active action or before initialization', () => {
    const faro = freshFaro();
    expect(() => faro.setFaroUserActionAttributes({ a: 1 })).not.toThrow();
  });
});

describe('setFaroSessionAttributes', () => {
  it('merges onto existing session attributes and preserves the session id', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    mockSetSession.mockClear();
    mockSessionMeta = { id: 'session-1', attributes: { grafana_version: '13.1.0' } };

    faro.setFaroSessionAttributes({ experiments: '[{"flag":"x"}]' });

    expect(mockSetSession).toHaveBeenCalledWith({
      id: 'session-1',
      attributes: { grafana_version: '13.1.0', experiments: '[{"flag":"x"}]' },
    });
  });

  it('no-ops before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.setFaroSessionAttributes({ surface: 'floating' })).not.toThrow();
    expect(mockSetSession).not.toHaveBeenCalled();
  });

  it('swallows errors thrown by the underlying Faro API', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    mockGetSession.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.setFaroSessionAttributes({ surface: 'floating' })).not.toThrow();
  });
});

describe('passesActivityGate', () => {
  it('keeps help-button exposure and click events without admitting other closed-surface telemetry', () => {
    const faro = freshFaro();
    const exposure = eventItem();
    (exposure.payload as any).name = 'experiment_viewed';
    (exposure.payload as any).attributes = { experiment_id: HELP_BUTTON_EXPERIMENT_ID };
    expect(faro.passesActivityGate(exposure)).toBe(true);
    (exposure.payload as any).attributes = { experiment_id: 'another-experiment' };
    expect(faro.passesActivityGate(exposure)).toBe(false);
    (exposure.payload as any).name = HELP_BUTTON_CLICK_EVENT;
    expect(faro.passesActivityGate(exposure)).toBe(true);
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });
  it('keeps auto-open guide exposure and eligibility events so control arms are measured', () => {
    const faro = freshFaro();
    const exposure = eventItem();
    (exposure.payload as any).name = 'experiment_viewed';
    (exposure.payload as any).attributes = { experiment_id: AUTO_OPEN_GUIDE_EXPERIMENT_ID };
    expect(faro.passesActivityGate(exposure)).toBe(true);
    (exposure.payload as any).name = AUTO_OPEN_GUIDE_ELIGIBLE_EVENT;
    expect(faro.passesActivityGate(exposure)).toBe(true);
  });
  it('keeps saved-exploring exposure and eligibility events without opening the activity gate', () => {
    const faro = freshFaro();
    const exposure = eventItem();
    (exposure.payload as any).name = 'experiment_viewed';
    (exposure.payload as any).attributes = { experiment_id: ONBOARDING_EXPLORING_EXPERIMENT_ID };
    expect(faro.passesActivityGate(exposure)).toBe(true);
    (exposure.payload as any).name = ONBOARDING_EXPLORING_ELIGIBLE_EVENT;
    expect(faro.passesActivityGate(exposure)).toBe(true);
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });
  it('keeps cohort child exposure and eligibility events without opening the activity gate', () => {
    const faro = freshFaro();
    const exposure = eventItem();
    (exposure.payload as any).name = 'experiment_viewed';
    (exposure.payload as any).attributes = { experiment_id: COHORT_AUTO_OPEN_EXPERIMENT_ID };
    expect(faro.passesActivityGate(exposure)).toBe(true);
    (exposure.payload as any).name = COHORT_AUTO_OPEN_ELIGIBLE_EVENT;
    expect(faro.passesActivityGate(exposure)).toBe(true);
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });
  it('keeps explicit launch failures before a destination mounts without opening the activity gate', () => {
    const faro = freshFaro();
    const failure = eventItem();
    (failure.payload as any).name = TELEMETRY_EVENTS.guideRender;
    (failure.payload as any).attributes = { outcome: 'error', reason: 'http-error', http_status: '404' };
    expect(faro.passesActivityGate(failure)).toBe(true);
    expect(faro.filterPathfinderTelemetry(failure)).toBe(failure);
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });
  const DOCKED_KEY = 'grafana.navigation.extensionSidebarDocked';
  const PANEL_MODE_KEY = 'grafana-pathfinder-app-panel-mode';

  it('drops events while no Pathfinder surface is open', () => {
    const faro = freshFaro();
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });

  it('passes events when the panel mode is floating', () => {
    localStorage.setItem(PANEL_MODE_KEY, 'floating');
    const faro = freshFaro();
    require('./telemetry/surface').reportPathfinderSurface('floating');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  // A guide can only be completed from an open surface, so the degradation
  // event must clear the gate as well as the attribution filter above.
  it('passes the completion-write degradation event from an open surface', () => {
    localStorage.setItem(PANEL_MODE_KEY, 'floating');
    const faro = freshFaro();
    require('./telemetry/surface').reportPathfinderSurface('floating');
    const item = completionWriteDegradedItem();
    expect(faro.filterPathfinderTelemetry(item)).toBe(item);
    expect(faro.passesActivityGate(item)).toBe(true);
  });

  it('passes events when the panel mode is fullscreen', () => {
    localStorage.setItem(PANEL_MODE_KEY, 'fullscreen');
    const faro = freshFaro();
    require('./telemetry/surface').reportPathfinderSurface('fullscreen');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  it('stays closed for the default sidebar mode with nothing docked', () => {
    localStorage.setItem(PANEL_MODE_KEY, 'sidebar');
    const faro = freshFaro();
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });

  it('passes events when the extension sidebar is docked by Pathfinder', () => {
    localStorage.setItem(DOCKED_KEY, JSON.stringify({ pluginId: pluginJson.id }));
    const faro = freshFaro();
    require('./telemetry/surface').reportPathfinderSurface('sidebar');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  it('recognizes the legacy plain-string docked format', () => {
    localStorage.setItem(DOCKED_KEY, pluginJson.id);
    const faro = freshFaro();
    require('./telemetry/surface').reportPathfinderSurface('sidebar');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  it('recognizes a componentTitle match from older Grafana versions', () => {
    localStorage.setItem(DOCKED_KEY, JSON.stringify({ componentTitle: 'Interactive learning' }));
    const faro = freshFaro();
    require('./telemetry/surface').reportPathfinderSurface('sidebar');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  it('stays closed when another plugin owns the docked sidebar', () => {
    localStorage.setItem(DOCKED_KEY, JSON.stringify({ pluginId: 'some-other-app' }));
    const faro = freshFaro();
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });

  it('passes events when the pathfinder-controller-root overlay is mounted in this tab', () => {
    const el = document.createElement('div');
    el.id = 'pathfinder-controller-root';
    document.body.appendChild(el);
    try {
      const faro = freshFaro();
      require('./telemetry/surface').reportPathfinderSurface('controller');
      expect(faro.passesActivityGate(eventItem())).toBe(true);
    } finally {
      el.remove();
    }
  });

  it('does not pass events merely because the kiosk manager root is mounted — the overlay may not be open', () => {
    const el = document.createElement('div');
    el.id = 'pathfinder-kiosk-root';
    document.body.appendChild(el);
    try {
      const faro = freshFaro();
      expect(faro.passesActivityGate(eventItem())).toBe(false);
    } finally {
      el.remove();
    }
  });

  it('passes events when the kiosk overlay is actually mounted, not just its persistent root', () => {
    const root = document.createElement('div');
    root.id = 'pathfinder-kiosk-root';
    document.body.appendChild(root);
    const overlay = document.createElement('div');
    overlay.setAttribute('data-testid', 'kiosk-mode-overlay');
    root.appendChild(overlay);
    try {
      const faro = freshFaro();
      require('./telemetry/surface').reportPathfinderSurface('kiosk');
      expect(faro.passesActivityGate(eventItem())).toBe(true);
    } finally {
      root.remove();
    }
  });

  it('latches open for the rest of the page load once Pathfinder was open', () => {
    const faro = freshFaro();
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    surface.reportPathfinderSurface('floating');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
    surface.reportPathfinderSurfaceClosed('floating');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  // The gate is sampled at item time, so a surface that opened and closed
  // with nothing pushed in between would leave it shut — and replay is the
  // payload most likely to arrive late, since its chunk is fetched on that
  // same open. initFaro's surface listener latches it at the transition.
  it('stays open when a surface opened and closed before anything was pushed', async () => {
    const faro = freshFaro();
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    await faro.initFaro();

    surface.reportPathfinderSurface('floating');
    surface.reportPathfinderSurface('closed');

    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  it('opens on a later check after starting closed — closed does not latch', () => {
    const faro = freshFaro();
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    expect(faro.passesActivityGate(eventItem())).toBe(false);
    surface.reportPathfinderSurface('floating');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  it('an out-of-band localStorage write after a closed check does not open the gate — only a surface report does', () => {
    const faro = freshFaro();
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    expect(faro.passesActivityGate(eventItem())).toBe(false);
    localStorage.setItem(PANEL_MODE_KEY, 'floating');
    expect(faro.passesActivityGate(eventItem())).toBe(false);
    surface.reportPathfinderSurface('floating');
    expect(faro.passesActivityGate(eventItem())).toBe(true);
  });

  it('lets exceptions through while closed', () => {
    const faro = freshFaro();
    expect(faro.passesActivityGate(exceptionItem(['webpack://grafana-core/x.ts']))).toBe(true);
  });

  it('lets error-level logs through while closed, but not warn-level ones', () => {
    const faro = freshFaro();
    expect(faro.passesActivityGate(logItem('[pathfinder] broke'))).toBe(true);
    expect(faro.passesActivityGate(logItem('[pathfinder] hmm', 'warn'))).toBe(false);
  });

  it('an exception while closed does not latch the gate open', () => {
    const faro = freshFaro();
    faro.passesActivityGate(exceptionItem(['webpack://grafana-core/x.ts']));
    expect(faro.passesActivityGate(eventItem())).toBe(false);
  });
});

describe('beforeSend wiring', () => {
  it('keeps a fresh-home launch request correlated before any guide surface mounts', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const { beginGuideLoad, observeGuideRequest, finishGuideLoad } = require('./telemetry/guide-load');
    const { beforeSend } = mockInitializeFaro.mock.calls[0]![0];
    const context = beginGuideLoad('backend-guide:private-home-launch');
    await observeGuideRequest('backend-guide:private-home-launch', 'content-json', context, async () => ({
      status: 503,
    }));
    finishGuideLoad(context, 'error', {
      source: 'app-platform',
      stage: 'fetch',
      reason: 'http-error',
      statusCode: 503,
    });
    const correlated = mockPushEvent.mock.calls.filter(
      ([name]) => name === TELEMETRY_EVENTS.guideRequest || name === TELEMETRY_EVENTS.guideRender
    );
    expect(correlated).toHaveLength(2);
    for (const [name, attributes] of correlated) {
      expect(attributes.load_id).toBe(context.loadId);
      const item = eventItem();
      Object.assign(item.payload, { name, attributes });
      expect(beforeSend(item)).not.toBeNull();
    }
    const uncorrelated = eventItem();
    Object.assign(uncorrelated.payload, { name: TELEMETRY_EVENTS.guideRequest, attributes: {} });
    expect(beforeSend(uncorrelated)).toBeNull();
    expect(beforeSend(eventItem())).toBeNull();
  });

  it('keeps the activity gate closed for a persisted mode until the surface mounts', async () => {
    localStorage.setItem('grafana-pathfinder-app-panel-mode', 'floating');
    const faro = freshFaro();
    await faro.initFaro();
    const { beforeSend } = mockInitializeFaro.mock.calls[0]![0];

    expect(beforeSend(eventItem())).toBeNull();
  });

  it('composes the activity gate with attribution filtering', async () => {
    const faro = freshFaro();
    await faro.initFaro();
    const { beforeSend } = mockInitializeFaro.mock.calls[0]![0];

    expect(beforeSend(eventItem())).toBeNull();
    expect(beforeSend(exceptionItem(['webpack://grafana-pathfinder-app/./src/lib/faro.ts']))).not.toBeNull();
    expect(beforeSend(exceptionItem(['webpack://grafana-core/./src/app.ts']))).toBeNull();

    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    surface.reportPathfinderSurface('floating');
    expect(beforeSend(eventItem())).not.toBeNull();
  });
});

describe('setFaroView', () => {
  it('no-ops before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.setFaroView('https://grafana.com/docs/grafana/latest/')).not.toThrow();
    expect(mockSetView).not.toHaveBeenCalled();
  });

  it('sets the view to hostname + pathname, dropping query and fragment', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.setFaroView('https://grafana.com/docs/grafana/latest/alerting/?pg=docs#section-2');
    expect(mockSetView).toHaveBeenCalledWith({ name: 'grafana.com/docs/grafana/latest/alerting/' });
  });

  it('no-ops on an empty URL, keeping the previous view', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.setFaroView('');
    expect(mockSetView).not.toHaveBeenCalled();
  });

  it('swallows errors thrown by the underlying Faro API', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockSetView.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.setFaroView('https://grafana.com/docs/')).not.toThrow();
  });

  it('keeps the internal scheme prefix in the view name (previously the bare slug)', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.setFaroView('bundled:welcome-to-pathfinder');
    expect(mockSetView).toHaveBeenCalledWith({ name: 'bundled:welcome-to-pathfinder' });

    faro.setFaroView('backend-guide:my-guide');
    expect(mockSetView).toHaveBeenCalledWith({ name: expect.stringMatching(/^private-guide:[a-f0-9]{32}$/) });
  });

  it('bounds the view name length', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.setFaroView(`https://grafana.com/docs/${'a'.repeat(500)}`);

    const { name } = mockSetView.mock.calls[0]![0] as { name: string };
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.startsWith('grafana.com/docs/')).toBe(true);
  });

  it('sets the invalid-url sentinel for unparsable URLs instead of keeping the previous view', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.setFaroView('http://');
    expect(mockSetView).toHaveBeenCalledWith({ name: 'invalid-url' });
  });
});

describe('setFaroViewName', () => {
  it('no-ops before initialization without throwing', () => {
    const faro = freshFaro();
    expect(() => faro.setFaroViewName('recommendations')).not.toThrow();
    expect(mockSetView).not.toHaveBeenCalled();
  });

  it('sets the view to the literal name once initialized', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.setFaroViewName('recommendations');
    expect(mockSetView).toHaveBeenCalledWith({ name: 'recommendations' });
  });

  it('ignores an empty name, keeping the previous view', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    faro.setFaroViewName('');
    expect(mockSetView).not.toHaveBeenCalled();
  });

  it('swallows errors thrown by the underlying Faro API', async () => {
    const faro = freshFaro();
    await faro.initFaro();

    mockSetView.mockImplementationOnce(() => {
      throw new Error('transport down');
    });
    expect(() => faro.setFaroViewName('recommendations')).not.toThrow();
  });
});

describe('redactPageUrl', () => {
  const itemWithPageUrl = (url: string) =>
    ({
      type: 'event',
      payload: { name: 'x' },
      meta: { page: { url, id: '/d/*' } },
    }) as unknown as TransportItem<APIEvent>;

  const urlOf = (item: TransportItem<APIEvent> | null) => item?.meta.page?.url;

  it('drops the query, where var-* filter values live', () => {
    const faro = freshFaro();
    const url = 'https://acme.grafana.net/d/abc/acme-revenue?var-customer=AcmeCorp&var-email=alice@acme.com&orgId=1';

    expect(urlOf(faro.redactPageUrl(itemWithPageUrl(url)))).toBe('https://acme.grafana.net/d/abc/acme-revenue');
  });

  it('keeps the board path, so a session is still attributable to a page', () => {
    const faro = freshFaro();
    const kept = faro.redactPageUrl(itemWithPageUrl('https://acme.grafana.net/d/abc/acme-revenue'));

    expect(urlOf(kept)).toBe('https://acme.grafana.net/d/abc/acme-revenue');
  });

  it('leaves the rest of the meta alone', () => {
    const faro = freshFaro();
    const redacted = faro.redactPageUrl(
      itemWithPageUrl('https://acme.grafana.net/explore?left=%7B%22expr%22%3A%22x%22%7D')
    );

    expect(redacted.meta.page?.id).toBe('/d/*');
    expect(urlOf(redacted)).toBe('https://acme.grafana.net/explore');
  });

  it('tolerates an item with no page meta', () => {
    const faro = freshFaro();
    const bare = { type: 'event', payload: {}, meta: {} } as unknown as TransportItem<APIEvent>;

    expect(() => faro.redactPageUrl(bare)).not.toThrow();
  });
});

describe('session replay activation', () => {
  const PANEL_MODE_KEY = 'grafana-pathfinder-app-panel-mode';

  // The `./replay` chunk and the instrumentation package behind it are both
  // dynamically imported, so the recorder lands one macrotask after the
  // surface reports itself.
  const settleReplayImport = () => new Promise((resolve) => setTimeout(resolve, 0));

  function freshFaroWithSurface() {
    const faro = freshFaro();
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    return { faro, surface };
  }

  const addedOptions = () => (mockInstrumentationsAdd.mock.calls[0][0] as { options: Record<string, unknown> }).options;

  it('adds no recorder when the flag is off, even with Pathfinder open', async () => {
    localStorage.setItem(PANEL_MODE_KEY, 'floating');
    const faro = freshFaro();

    await faro.initFaro();
    await settleReplayImport();

    expect(mockInstrumentationsAdd).not.toHaveBeenCalled();
  });

  it.each([
    ['self-hosted or OSS Grafana', () => (mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana OSS')],
    ['Grafana Enterprise', () => (mockedConfig.bootData!.settings.buildInfo.versionString = 'Grafana Enterprise')],
    ['a Cloud stack with analytics opted out', () => (mockedConfig.analytics = { enabled: false })],
  ])('never records on %s', async (_label, applyConfig) => {
    applyConfig();
    localStorage.setItem(PANEL_MODE_KEY, 'floating');
    const faro = freshFaro();

    await faro.initFaro({ sessionReplay: true });
    await settleReplayImport();

    expect(mockInitializeFaro).not.toHaveBeenCalled();
    expect(mockInstrumentationsAdd).not.toHaveBeenCalled();
  });

  it('waits for the first open before recording', async () => {
    const { faro, surface } = freshFaroWithSurface();

    await faro.initFaro({ sessionReplay: true });
    await settleReplayImport();
    expect(mockInstrumentationsAdd).not.toHaveBeenCalled();

    surface.reportPathfinderSurface('sidebar');
    await settleReplayImport();
    expect(mockInstrumentationsAdd).toHaveBeenCalledTimes(1);
  });

  it('does not record from a persisted surface mode before it opens', async () => {
    localStorage.setItem(PANEL_MODE_KEY, 'floating');
    const faro = freshFaro();

    await faro.initFaro({ sessionReplay: true });
    await settleReplayImport();

    expect(mockInstrumentationsAdd).not.toHaveBeenCalled();
  });

  it('registers the recorder once, however often the surface changes', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });

    surface.reportPathfinderSurface('sidebar');
    await settleReplayImport();
    surface.reportPathfinderSurface('closed');
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    expect(mockInstrumentationsAdd).toHaveBeenCalledTimes(1);
  });

  it('does not re-register the recorder when Pathfinder closes', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });

    surface.reportPathfinderSurface('sidebar');
    await settleReplayImport();
    jest.useFakeTimers();
    surface.reportPathfinderSurface('closed');
    jest.advanceTimersByTime(5_000);
    jest.useRealTimers();

    expect(mockInstrumentationsAdd).toHaveBeenCalledTimes(1);
  });

  it('pauses five seconds after closing and resumes immediately when reopened', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });
    surface.reportPathfinderSurface('sidebar');
    await settleReplayImport();

    mockReplayPause.mockClear();
    mockReplayResume.mockClear();
    jest.useFakeTimers();
    surface.reportPathfinderSurface('closed');
    jest.advanceTimersByTime(2_000);
    surface.reportPathfinderSurface('sidebar');
    expect(mockReplayPause).not.toHaveBeenCalled();
    expect(mockReplayResume).toHaveBeenCalledTimes(1);

    mockReplayResume.mockClear();
    surface.reportPathfinderSurface('closed');
    jest.advanceTimersByTime(4_999);
    expect(mockReplayPause).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(mockReplayPause).toHaveBeenCalledTimes(1);

    surface.reportPathfinderSurface('sidebar');
    expect(mockReplayResume).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('swallows replay controller failures', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });
    surface.reportPathfinderSurface('sidebar');
    await settleReplayImport();

    mockReplayPause.mockImplementationOnce(() => {
      throw new Error('replay controller unavailable');
    });
    jest.useFakeTimers();
    surface.reportPathfinderSurface('closed');
    expect(() => jest.advanceTimersByTime(5_000)).not.toThrow();
    jest.useRealTimers();
  });

  it('masks all text and every input type', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    const options = addedOptions();
    expect(options.maskAllInputs).toBe(true);
    expect(options.maskTextSelector).toBe('*');
    expect(Object.values(options.maskInputOptions as Record<string, boolean>).every(Boolean)).toBe(true);
  });

  it('captures no canvas, fonts, images, stylesheets or cross-origin iframes', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    expect(addedOptions()).toMatchObject({
      recordCanvas: false,
      collectFonts: false,
      inlineImages: false,
      inlineStylesheet: false,
      recordCrossOriginIframes: false,
    });
  });

  it('blocks the Coda terminal, which renders credentials verbatim', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    expect(addedOptions().blockSelector).toBe('[data-testid="coda-terminal-panel"], .xterm');
  });

  it('disables SDK inactivity resumption', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    expect(addedOptions().inactivityThresholdMs).toBe(0);
  });

  it('scrubs events before they leave the recorder', async () => {
    const { faro, surface } = freshFaroWithSurface();
    await faro.initFaro({ sessionReplay: true });
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    const beforeSend = addedOptions().beforeSend as (event: unknown) => { data: { href: string } };
    expect(beforeSend({ type: 4, timestamp: 0, data: { href: 'https://foo.grafana.net/d/a?token=x' } })).toMatchObject({
      data: { href: 'https://foo.grafana.net/d/a' },
    });
  });

  it('reports a remote sampling rate that had to fall back', async () => {
    const { faro, surface } = freshFaroWithSurface();

    await faro.initFaro({ sessionReplay: true, sessionReplaySamplingRate: 100 });
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    expect(addedOptions().samplingRate).toBe(1);
    expect(mockPushEvent).toHaveBeenCalledWith(
      'pathfinder_session_replay_sampling_fallback',
      { reason: 'out_of_range' },
      undefined,
      { skipDedupe: true }
    );
  });

  it('stays quiet when the remote sampling rate is honored', async () => {
    const { faro, surface } = freshFaroWithSurface();

    await faro.initFaro({ sessionReplay: true, sessionReplaySamplingRate: 0.25 });
    surface.reportPathfinderSurface('floating');
    await settleReplayImport();

    expect(addedOptions().samplingRate).toBe(0.25);
    expect(mockPushEvent).not.toHaveBeenCalledWith(
      'pathfinder_session_replay_sampling_fallback',
      expect.anything(),
      undefined,
      expect.anything()
    );
  });
});

// Core ships its own rrweb recorder behind a private-preview toggle. Two on one
// page compound rrweb's global insertRule proxy on Emotion's hot path, so the
// decision to yield is made here rather than left to whoever sets the flags.
describe('resolveSessionReplayOptions', () => {
  const resolve = (enabled: boolean, rate = 1) => freshFaro().resolveSessionReplayOptions(enabled, rate);

  it('records when the flag is on and core is not recording', () => {
    expect(resolve(true)).toEqual({ sessionReplay: true, sessionReplaySamplingRate: 1 });
  });

  it('yields to core rather than running a second recorder', () => {
    mockedConfig.featureToggles = { faroSessionReplay: true };
    expect(resolve(true).sessionReplay).toBe(false);
  });

  it('leaves the flag in charge when the toggle is not surfaced to the frontend', () => {
    mockedConfig.featureToggles = {};
    expect(resolve(true).sessionReplay).toBe(true);
    expect(resolve(false).sessionReplay).toBe(false);
  });

  it('passes the rate through for range-checking at the point of use', () => {
    expect(resolve(true, 100).sessionReplaySamplingRate).toBe(100);
  });
});

// A chunk fetch can fail transiently. Latching on the attempt rather than on
// the activation would disable replay for the rest of the tab.
describe('session replay activation failures', () => {
  const activateSessionReplay = jest.fn<
    Promise<{ samplingRate: number; controller: { pause: jest.Mock; resume: jest.Mock } }>,
    [unknown, number | undefined]
  >();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  function freshFaroWithFailingReplay() {
    jest.resetModules();
    jest.doMock('./telemetry/replay', () => ({ activateSessionReplay }));
    const faro: typeof import('./faro') = require('./faro');
    const surface: typeof import('./telemetry/surface') = require('./telemetry/surface');
    return { faro, surface };
  }

  beforeEach(() => {
    activateSessionReplay.mockReset();
    activateSessionReplay.mockRejectedValue(new Error('chunk load failed'));
  });

  afterEach(() => {
    jest.unmock('./telemetry/replay');
  });

  it('retries on the next open instead of spending the one trigger', async () => {
    const { faro, surface } = freshFaroWithFailingReplay();
    await faro.initFaro({ sessionReplay: true });

    surface.reportPathfinderSurface('sidebar');
    await settle();
    expect(activateSessionReplay).toHaveBeenCalledTimes(1);

    surface.reportPathfinderSurface('closed');
    surface.reportPathfinderSurface('sidebar');
    await settle();
    expect(activateSessionReplay).toHaveBeenCalledTimes(2);
  });

  it('gives up after three attempts rather than re-importing on every toggle', async () => {
    const { faro, surface } = freshFaroWithFailingReplay();
    await faro.initFaro({ sessionReplay: true });

    for (let attempt = 0; attempt < 5; attempt++) {
      surface.reportPathfinderSurface('sidebar');
      await settle();
      surface.reportPathfinderSurface('closed');
    }

    expect(activateSessionReplay).toHaveBeenCalledTimes(3);
    expect(mockPushEvent).toHaveBeenCalledWith(
      'pathfinder_session_replay_activation_failed',
      { exhausted: 'true' },
      undefined,
      { skipDedupe: true }
    );
  });

  it('latches once activation resolves, so a later open does not re-register', async () => {
    const { faro, surface } = freshFaroWithFailingReplay();
    activateSessionReplay.mockReset();
    activateSessionReplay.mockResolvedValue({ samplingRate: 1, controller: { pause: jest.fn(), resume: jest.fn() } });
    await faro.initFaro({ sessionReplay: true });

    surface.reportPathfinderSurface('sidebar');
    await settle();
    surface.reportPathfinderSurface('closed');
    surface.reportPathfinderSurface('sidebar');
    await settle();

    expect(activateSessionReplay).toHaveBeenCalledTimes(1);
  });

  it('pauses immediately when activation resolves after the close deadline', async () => {
    let resolveActivation!: (value: {
      samplingRate: number;
      controller: { pause: jest.Mock; resume: jest.Mock };
    }) => void;
    const controller = { pause: jest.fn(), resume: jest.fn() };
    activateSessionReplay.mockReset();
    activateSessionReplay.mockReturnValue(
      new Promise((resolve) => {
        resolveActivation = resolve;
      })
    );
    const { faro, surface } = freshFaroWithFailingReplay();
    await faro.initFaro({ sessionReplay: true });

    jest.useFakeTimers();
    surface.reportPathfinderSurface('sidebar');
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
    expect(activateSessionReplay).toHaveBeenCalledTimes(1);
    surface.reportPathfinderSurface('closed');
    jest.advanceTimersByTime(5_000);
    resolveActivation({ samplingRate: 1, controller });
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.pause).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('pauses after the remaining delay when activation resolves inside the close window', async () => {
    let resolveActivation!: (value: {
      samplingRate: number;
      controller: { pause: jest.Mock; resume: jest.Mock };
    }) => void;
    const controller = { pause: jest.fn(), resume: jest.fn() };
    activateSessionReplay.mockReset();
    activateSessionReplay.mockReturnValue(
      new Promise((resolve) => {
        resolveActivation = resolve;
      })
    );
    const { faro, surface } = freshFaroWithFailingReplay();
    await faro.initFaro({ sessionReplay: true });

    jest.useFakeTimers();
    surface.reportPathfinderSurface('sidebar');
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
    surface.reportPathfinderSurface('closed');
    jest.advanceTimersByTime(2_000);
    resolveActivation({ samplingRate: 1, controller });
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.pause).not.toHaveBeenCalled();
    jest.advanceTimersByTime(2_999);
    expect(controller.pause).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(controller.pause).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });
});
