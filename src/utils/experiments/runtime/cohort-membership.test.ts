import { config } from '@grafana/runtime';

import { writeDevModeOptIn } from '../../../lib/dev-mode-opt-in';
import { hashString } from '../../../lib/hash.util';
import { resolveTenantSettings } from '../../resolve-tenant-settings';
import { createCohortMembershipReader } from './cohort-membership';

jest.mock('@grafana/runtime', () => ({
  config: {
    namespace: 'stacks-123',
    analytics: { enabled: true },
    bootData: {
      settings: { buildInfo: { versionString: 'Grafana Cloud' } },
      user: { id: 42, orgId: 1, isSignedIn: true, email: 'Case@Example.com' },
    },
  },
}));
let mockSession = 'first';
const mockListeners = new Set<() => void>();
let mockTelemetryAvailable = true;
jest.mock('../../../lib/telemetry/faro-adapter', () => ({
  getPathfinderSessionId: () => (mockTelemetryAvailable ? mockSession : undefined),
  getPathfinderFaro: () =>
    mockTelemetryAvailable
      ? {
          api: { getSession: () => ({ id: mockSession }) },
          metas: {
            addListener: (fn: () => void) => mockListeners.add(fn),
            removeListener: (fn: () => void) => mockListeners.delete(fn),
          },
        }
      : null,
}));
jest.mock('../../../lib/hash.util', () => ({ hashString: jest.fn() }));
jest.mock('../../resolve-tenant-settings', () => ({ resolveTenantSettings: jest.fn() }));

const mockFetch = jest.fn();
const onChange = jest.fn();
let reader: ReturnType<typeof createCohortMembershipReader>;
const settings = (overrides = {}) => ({
  config: { pathfinderEnabled: true, acceptedTermsAndConditions: true, ...overrides },
});
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockSession = 'first';
  mockTelemetryAvailable = true;
  config.bootData.settings.buildInfo.versionString = 'Grafana Cloud';
  config.namespace = 'stacks-123';
  config.analytics.enabled = true;
  config.bootData.user.id = 42;
  config.bootData.user.orgId = 1;
  config.bootData.user.isSignedIn = true;
  config.bootData.user.email = 'Case@Example.com';
  jest.mocked(hashString).mockResolvedValue('a'.repeat(64));
  jest.mocked(resolveTenantSettings).mockResolvedValue(settings() as never);
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ cohorts: ['billing', 'alerts'] }) });
  reader = createCohortMembershipReader(onChange);
});
afterEach(() => {
  reader.dispose();
  jest.useRealTimers();
});

it('sends only the exact-email hash and matches all returned memberships exactly', async () => {
  expect(reader.isResolved()).toBe(false);
  reader.refresh();
  expect(reader.isResolved()).toBe(false);
  await settle();
  expect(hashString).toHaveBeenCalledWith('Case@Example.com');
  const [url, options] = mockFetch.mock.calls[0];
  expect(url.toString()).toBe('https://recommender.grafana.com/api/v1/cohorts');
  expect(options).toEqual(
    expect.objectContaining({
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email_hash: 'a'.repeat(64) }),
    })
  );
  expect(reader.has('billing')).toBe(true);
  expect(reader.isResolved()).toBe(true);
  expect(reader.has('alerts')).toBe(true);
  expect(reader.has('Billing')).toBe(false);
  expect(reader.has('unknown')).toBe(false);
  expect(onChange).toHaveBeenCalledTimes(1);
});

it('deduplicates pending requests and caches successful results including empty membership', async () => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ cohorts: [] }) });
  reader.refresh();
  reader.refresh();
  await settle();
  jest.advanceTimersByTime(60000);
  reader.refresh();
  await settle();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(reader.has('billing')).toBe(false);
  expect(reader.isResolved()).toBe(true);
});

it.each([404, 429, 503])('fails closed on HTTP %s and retries only after cooldown on demand', async (status) => {
  mockFetch.mockResolvedValueOnce({ ok: false, status });
  reader.refresh();
  await settle();
  expect(reader.has('billing')).toBe(false);
  expect(reader.isResolved()).toBe(false);
  reader.refresh();
  await settle();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(30000);
  await settle();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  reader.refresh();
  await settle();
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(reader.has('billing')).toBe(true);
  expect(reader.isResolved()).toBe(true);
});

it.each([null, [], {}, { cohorts: 'billing' }, { cohorts: ['billing', 1] }])(
  'rejects malformed response %p',
  async (payload) => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => payload });
    reader.refresh();
    await settle();
    expect(reader.has('billing')).toBe(false);
    expect(reader.isResolved()).toBe(false);
  }
);

it.each(['settings', 'hash', 'fetch', 'json'])('contains %s failures', async (stage) => {
  const error = new Error('private data must not be logged');
  if (stage === 'settings') {
    jest.mocked(resolveTenantSettings).mockRejectedValueOnce(error);
  }
  if (stage === 'hash') {
    jest.mocked(hashString).mockRejectedValueOnce(error);
  }
  if (stage === 'fetch') {
    mockFetch.mockRejectedValueOnce(error);
  }
  if (stage === 'json') {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw error;
      },
    });
  }
  reader.refresh();
  await settle();
  expect(reader.has('billing')).toBe(false);
  expect(reader.isResolved()).toBe(false);
});

it.each([
  { acceptedTermsAndConditions: false },
  { pathfinderEnabled: false },
  { recommenderServiceUrl: 'http://recommender.grafana.com' },
  { recommenderServiceUrl: 'https://recommender.grafana.com.attacker.example' },
  { recommenderServiceUrl: 'https://user:secret@recommender.grafana.com' },
  { recommenderServiceUrl: 'javascript:alert(1)' },
])('does not send identity when settings reject the lookup: %p', async (overrides) => {
  jest.mocked(resolveTenantSettings).mockResolvedValue(settings(overrides) as never);
  reader.refresh();
  await settle();
  expect(mockFetch).not.toHaveBeenCalled();
  expect(hashString).not.toHaveBeenCalled();
});

it.each(['email', 'signed-out', 'analytics', 'namespace', 'cloud', 'telemetry'])(
  'skips lookup without %s eligibility',
  async (condition) => {
    if (condition === 'cloud') {
      config.bootData.settings.buildInfo.versionString = 'Grafana';
    }
    if (condition === 'telemetry') {
      mockTelemetryAvailable = false;
    }
    if (condition === 'email') {
      config.bootData.user.email = '';
    }
    if (condition === 'signed-out') {
      config.bootData.user.isSignedIn = false;
    }
    if (condition === 'analytics') {
      config.analytics.enabled = false;
    }
    if (condition === 'namespace') {
      config.namespace = '';
    }
    reader.dispose();
    reader = createCohortMembershipReader(onChange);
    reader.refresh();
    await settle();
    expect(resolveTenantSettings).not.toHaveBeenCalled();
    expect(hashString).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  }
);

it('drops the pending lookup if telemetry becomes unavailable while hashing', async () => {
  let finishHash!: (hash: string) => void;
  jest.mocked(hashString).mockReturnValueOnce(new Promise((resolve) => (finishHash = resolve)));
  reader.refresh();
  await settle();
  expect(hashString).toHaveBeenCalledTimes(1);
  mockTelemetryAvailable = false;
  finishHash('a'.repeat(64));
  await settle();
  expect(mockFetch).not.toHaveBeenCalled();
  expect(reader.has('billing')).toBe(false);
  expect(reader.isResolved()).toBe(false);
});

it('aborts a hung request after five seconds and ignores its late response', async () => {
  let resolve!: (value: unknown) => void;
  mockFetch.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  reader.refresh();
  await settle();
  const signal = mockFetch.mock.calls[0][1].signal as AbortSignal;
  jest.advanceTimersByTime(5000);
  await settle();
  expect(signal.aborted).toBe(true);
  resolve({ ok: true, json: async () => ({ cohorts: ['billing'] }) });
  await settle();
  expect(reader.has('billing')).toBe(false);
  expect(reader.isResolved()).toBe(false);
  jest.advanceTimersByTime(30000);
  reader.refresh();
  await settle();
  expect(reader.has('billing')).toBe(true);
  expect(reader.isResolved()).toBe(true);
});

it('times out settings resolution without allowing a late identity request', async () => {
  let resolve!: (value: never) => void;
  jest.mocked(resolveTenantSettings).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  reader.refresh();
  jest.advanceTimersByTime(5000);
  await settle();
  resolve(settings() as never);
  await settle();
  expect(mockFetch).not.toHaveBeenCalled();
});

it.each(['user', 'organization', 'email', 'dispose'])('ignores a response after %s changes', async (change) => {
  let resolve!: (value: unknown) => void;
  mockFetch.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  reader.refresh();
  await settle();
  if (change === 'user') {
    config.bootData.user.id = 43;
  }
  if (change === 'organization') {
    config.bootData.user.orgId = 2;
  }
  if (change === 'email') {
    config.bootData.user.email = 'next@example.com';
  }
  if (change === 'dispose') {
    reader.dispose();
  }
  resolve({ ok: true, json: async () => ({ cohorts: ['billing'] }) });
  await settle();
  expect(reader.has('billing')).toBe(false);
  expect(reader.isResolved()).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
});

it('invalidates cached membership immediately when identity changes', async () => {
  reader.refresh();
  await settle();
  expect(reader.has('billing')).toBe(true);
  expect(reader.isResolved()).toBe(true);
  config.bootData.user.orgId = 2;
  expect(reader.has('billing')).toBe(false);
  expect(reader.isResolved()).toBe(false);
});

it.each([false, true])('requires a browser opt-in for custom endpoints (opt-in: %s)', async (optedIn) => {
  localStorage.clear();
  if (optedIn) {
    await writeDevModeOptIn(true);
  }
  jest.mocked(resolveTenantSettings).mockResolvedValue(
    settings({
      recommenderServiceUrl: 'http://localhost:8080',
      devMode: true,
      devModeOptIn: true,
    }) as never
  );
  reader.refresh();
  await settle();
  expect(mockFetch).toHaveBeenCalledTimes(optedIn ? 1 : 0);
  localStorage.clear();
});

it('shares one lookup and expires both readers after fifteen minutes', async () => {
  const other = createCohortMembershipReader(jest.fn());
  try {
    reader.refresh();
    other.refresh();
    await settle();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(other.has('billing')).toBe(true);
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ cohorts: [] }) });
    jest.advanceTimersByTime(900000);
    expect(reader.isResolved()).toBe(false);
    expect(other.isResolved()).toBe(false);
    await settle();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(other.isResolved()).toBe(true);
    expect(reader.has('billing')).toBe(false);
  } finally {
    other.dispose();
  }
});

it('discards a late nonmember result from the previous Faro session', async () => {
  let resolve!: (value: unknown) => void;
  mockFetch.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  reader.refresh();
  await settle();
  mockSession = 'second';
  mockListeners.forEach((fn) => fn());
  expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  await settle();
  expect(reader.has('billing')).toBe(true);
  resolve({ ok: true, json: async () => ({ cohorts: [] }) });
  await settle();
  expect(reader.has('billing')).toBe(true);
});

it('keeps exact memberships alongside mixed-case publisher names', async () => {
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      cohorts: ['pathfinder-learn-button-treatment', 'OSS-Community', 'OSS-Interest'],
    }),
  });
  reader.refresh();
  await settle();
  expect(reader.isResolved()).toBe(true);
  expect(reader.has('pathfinder-learn-button-treatment')).toBe(true);
  expect(reader.has('OSS-Community')).toBe(true);
  expect(reader.has('oss-community')).toBe(false);
});
