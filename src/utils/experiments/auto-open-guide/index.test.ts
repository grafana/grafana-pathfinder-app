import { randomUUID } from 'crypto';
import { serialize, deserialize } from 'v8';
import { TypedInMemoryProvider, OpenFeature } from '@openfeature/web-sdk';
import { config, reportExperimentView } from '@grafana/runtime';

import { reportAppInteraction, UserInteraction } from '../../../lib/analytics';
import {
  ONBOARDING_EXPLORING_EXPERIMENT_ID,
  ONBOARDING_EXPLORING_ELIGIBLE_EVENT,
  ONBOARDING_EXPLORING_EXPERIMENT_FLAG,
  ONBOARDING_EXPLORING_EXPERIMENT_GROUP,
} from '../../../constants/auto-open-guide-experiment';
import {
  getOnboardingIntentContextKey,
  setOnboardingExploringIntent,
} from '../../../global-state/onboarding-exploring-intent';
import { autoLaunchChannel } from '../../../global-state/auto-launch';
import { sidebarState } from '../../../global-state/sidebar';
import { logger } from '../../../lib/logging';
import { tryAutoOpenNow } from '../../sidebar-auto-open';
import { installAutoLaunchOnMount } from './auto-launch';
import { getActiveExperiments } from '../active-experiments';
import { startSavedIntentBridge } from './saved-intent-bridge';
import { getAutoOpenGuideEnrollment, setAutoOpenGuideEnrollment } from './state';
import { startAutoOpenGuideExperiment } from './index';
import { EXTENSION_SIDEBAR_DOCKED_KEY } from '../../../lib/storage/extension-sidebar';
import { guideMarker, listAutoOpenGuidesShown } from './markers';
import { getAutoOpenGuideFeatured } from './featured';
import { resolveTenantSettings } from '../../resolve-tenant-settings';

jest.mock('../../resolve-tenant-settings', () => ({ resolveTenantSettings: jest.fn() }));
jest.mock('../../../lib/hash.util', () => ({ hashString: jest.fn(async () => 'a'.repeat(64)) }));
const mockCohortFetch = jest.fn();

const mockPushEvent = jest.fn();
let mockSessionId: string | undefined = 'test-session';
const mockGetFeatureFlagClient = jest.fn();
const mockFaro = {
  api: {
    getSession: () => (mockSessionId ? { id: mockSessionId } : undefined),
    pushEvent: mockPushEvent,
    getActiveUserAction: () => undefined,
  },
  metas: { addListener: jest.fn(), removeListener: jest.fn() },
};
let mockPathfinderOpen = false;
const mockHistoryListeners = new Set<() => void>();

jest.mock('../../../lib/telemetry/faro-adapter', () => ({
  getPathfinderFaro: () => mockFaro,
  getPathfinderSessionId: () => mockSessionId,
}));
jest.mock('../../../lib/telemetry/surface', () => ({
  isPathfinderOpen: () => mockPathfinderOpen,
  onPathfinderSurfaceChange: () => () => {},
}));
jest.mock('../../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: {
    OnboardingExploringEligible: 'onboarding_exploring_auto_open_eligible',
  },
}));
jest.mock('../../../lib/logging', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn(), exception: jest.fn() },
}));
jest.mock('../../openfeature', () => ({
  ...jest.requireActual('../../openfeature'),
  getFeatureFlagClient: () => mockGetFeatureFlagClient(),
}));
jest.mock('../../find-doc-page', () => ({
  findDocPage: (guide: string) =>
    guide.startsWith('bundled:') ||
    guide === 'https://interactive-learning.grafana.net/packages/first-dashboard-infinity/content.json'
      ? { url: guide, title: guide, type: 'docs-page' }
      : null,
}));
jest.mock('../../sidebar-auto-open', () => ({
  tryAutoOpenNow: jest.fn((shouldOpen: () => boolean) => shouldOpen()),
  getCurrentPath: () => window.location.pathname,
}));
jest.mock('./auto-launch', () => ({
  installAutoLaunchOnMount: jest.fn((_page, request) => {
    if (request.requestOpen()) {
      request.delivered();
    }
    return jest.fn();
  }),
}));
const mockStopIntentBridge = jest.fn();
jest.mock('./saved-intent-bridge', () => ({ startSavedIntentBridge: jest.fn(() => mockStopIntentBridge) }));
jest.mock('../../../global-state/sidebar', () => ({
  sidebarState: {
    setPendingOpenSource: jest.fn(),
    clearPendingOpenSource: jest.fn(),
    getIsSidebarMounted: jest.fn(() => false),
  },
}));
jest.mock('@grafana/runtime', () => ({
  config: {
    namespace: 'stacks-123',
    bootData: { settings: { buildInfo: { versionString: 'Grafana Cloud' } }, user: { id: 42, isSignedIn: true } },
    analytics: { enabled: true },
  },
  reportExperimentView: jest.fn(),
  locationService: {
    getHistory: () => ({
      listen: (listener: () => void) => {
        mockHistoryListeners.add(listener);
        return () => mockHistoryListeners.delete(listener);
      },
    }),
  },
}));

const scopedMarker = (guide: string) =>
  guideMarker(
    [window.location.hostname, ONBOARDING_EXPLORING_EXPERIMENT_ID, getOnboardingIntentContextKey()].join(':'),
    guide
  );

const EXPERIENCES = [
  { guide: 'bundled:test-explore', pages: ['/explore*'] },
  { guide: 'bundled:test-dashboards', pages: ['/dashboards'] },
];

let stop: (() => void) | undefined;

async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    jest.advanceTimersByTime(50);
  }
}

async function flag(value: unknown, key: string = ONBOARDING_EXPLORING_EXPERIMENT_FLAG) {
  await OpenFeature.setProviderAndWait(
    'auto-open-guide-test',
    new TypedInMemoryProvider({
      [key]: {
        defaultVariant: 'configured',
        variants: { configured: value as never },
        disabled: false,
      },
    })
  );
}

async function start(path: string, value: unknown) {
  window.history.replaceState(null, '', path);
  await flag(value);
  stop = await startAutoOpenGuideExperiment();
  await settle();
}

async function navigate(path: string) {
  window.history.replaceState(null, '', path);
  mockHistoryListeners.forEach((listener) => listener());
  await settle();
}

function holdNextLaunch() {
  jest.mocked(installAutoLaunchOnMount).mockImplementationOnce((_doc, request) => {
    request.requestOpen();
    return jest.fn(request.cancelled);
  });
}

const exposures = () => mockPushEvent.mock.calls.filter(([name]) => name === 'experiment_viewed');

it.each([ONBOARDING_EXPLORING_EXPERIMENT_FLAG])(
  'replaces a pending launch without letting its callback cancel the next offer for %s',
  async (experimentFlag) => {
    holdNextLaunch();
    holdNextLaunch();
    setOnboardingExploringIntent({ status: 'ready', exploring: true, contextKey: getOnboardingIntentContextKey() });
    window.history.replaceState(null, '', '/explore');
    await flag({ variant: 'treatment', experiences: EXPERIENCES }, experimentFlag);
    stop = await startAutoOpenGuideExperiment();
    await settle();
    const firstShouldOpen = jest.mocked(tryAutoOpenNow).mock.calls[0]![0];
    const firstCancelLaunch = (installAutoLaunchOnMount as jest.Mock).mock.results[0]!.value as jest.Mock;

    await navigate('/dashboards');

    expect(tryAutoOpenNow).toHaveBeenCalledTimes(2);
    expect(firstCancelLaunch).toHaveBeenCalledTimes(1);
    const secondCancelLaunch = (installAutoLaunchOnMount as jest.Mock).mock.results[1]!.value as jest.Mock;
    expect(firstShouldOpen()).toBe(false);
    expect(secondCancelLaunch).not.toHaveBeenCalled();
    const secondShouldOpen = jest.mocked(tryAutoOpenNow).mock.calls[1]![0];
    expect(secondShouldOpen()).toBe(true);
  }
);

beforeEach(() => {
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
  globalThis.structuredClone = (value) => deserialize(serialize(value));
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockGetFeatureFlagClient.mockImplementation(() => OpenFeature.getClient('auto-open-guide-test'));
  mockSessionId = 'test-session';
  sessionStorage.clear();
  localStorage.clear();
  mockPathfinderOpen = false;
  global.fetch = mockCohortFetch;
  mockCohortFetch.mockReset();
  mockCohortFetch.mockResolvedValue({ ok: true, json: async () => ({ cohorts: ['billing'] }) });
  jest
    .mocked(resolveTenantSettings)
    .mockResolvedValue({ config: { pathfinderEnabled: true, acceptedTermsAndConditions: true } } as never);
  config.bootData.user.email = 'test@example.com';
  config.analytics.enabled = true;
  config.bootData.user.isSignedIn = true;
  setAutoOpenGuideEnrollment(null);
  setOnboardingExploringIntent({ status: 'ready', exploring: true, contextKey: getOnboardingIntentContextKey() });
});

afterEach(async () => {
  stop?.();
  stop = undefined;
  mockHistoryListeners.clear();
  window.history.replaceState(null, '', '/');
  await OpenFeature.clearProviders();
  jest.useRealTimers();
});

it('opens the matched guide for treatment with one exposure and an attributed outcome', async () => {
  await start('/explore/metrics', { variant: 'treatment', experiences: EXPERIENCES });

  expect(reportExperimentView).toHaveBeenCalledWith(
    ONBOARDING_EXPLORING_EXPERIMENT_ID,
    ONBOARDING_EXPLORING_EXPERIMENT_GROUP,
    'treatment'
  );
  expect(sidebarState.setPendingOpenSource).toHaveBeenCalledWith('auto_open_guide_experiment', 'auto_open');
  expect(installAutoLaunchOnMount).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'bundled:test-explore' }),
    expect.objectContaining({ requestOpen: expect.any(Function) })
  );
  expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  expect(getAutoOpenGuideEnrollment()?.variant).toBe('treatment');
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.OnboardingExploringEligible,
    expect.objectContaining({
      experiment_onboarding_exploring_auto_open: 'treatment',
      exposure_id: exposures()[0]![1].exposure_id,
      event_id: expect.any(String),
      experience_index: 0,
      opened: true,
    }),
    { mirrorToFaro: false }
  );
  expect(exposures()).toHaveLength(1);
  expect(mockPushEvent.mock.calls.filter(([name]) => name === ONBOARDING_EXPLORING_ELIGIBLE_EVENT)).toHaveLength(1);
});

it('counts control at the same moment without opening anything', async () => {
  await start('/explore', { variant: 'control', experiences: EXPERIENCES });

  expect(reportExperimentView).toHaveBeenCalledWith(
    ONBOARDING_EXPLORING_EXPERIMENT_ID,
    ONBOARDING_EXPLORING_EXPERIMENT_GROUP,
    'control'
  );
  expect(tryAutoOpenNow).not.toHaveBeenCalled();
  expect(installAutoLaunchOnMount).not.toHaveBeenCalled();
  expect(getAutoOpenGuideEnrollment()?.variant).toBe('control');
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.OnboardingExploringEligible,
    expect.objectContaining({
      experiment_onboarding_exploring_auto_open: 'control',
      experience_index: 0,
      opened: false,
    }),
    { mirrorToFaro: false }
  );
});

it.each(['control', 'treatment'])(
  'keeps the legacy suppression key for %s without listing control as shown',
  async (variant) => {
    await start('/explore', { variant, experiences: EXPERIENCES });
    expect(localStorage.getItem(scopedMarker('bundled:test-explore'))).toBe('true');
    expect(listAutoOpenGuidesShown(window.location.hostname, getOnboardingIntentContextKey())).toEqual(
      variant === 'control' ? [] : ['bundled:test-explore']
    );
  }
);

it('waits for its own pending dock and stops retrying when another plugin owns it', async () => {
  holdNextLaunch();
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  const request = jest.mocked(installAutoLaunchOnMount).mock.calls[0]![1];
  localStorage.setItem(
    EXTENSION_SIDEBAR_DOCKED_KEY,
    JSON.stringify({ pluginId: 'grafana-pathfinder-app', componentTitle: 'Interactive learning' })
  );
  expect(request.requestOpen()).toBe(true);
  expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  localStorage.setItem(EXTENSION_SIDEBAR_DOCKED_KEY, 'another-plugin');
  expect(request.requestOpen()).toBe(false);
  expect(request.isEligible()).toBe(false);
});

it('does not enroll anyone off the configured pages', async () => {
  await start('/alerting', { variant: 'treatment', experiences: EXPERIENCES });

  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(tryAutoOpenNow).not.toHaveBeenCalled();
  expect(getAutoOpenGuideEnrollment()).toBeNull();
});

it('enrolls on a later navigation into a configured page', async () => {
  await start('/alerting', { variant: 'treatment', experiences: EXPERIENCES });
  await navigate('/dashboards');

  expect(reportExperimentView).toHaveBeenCalledTimes(1);
  expect(installAutoLaunchOnMount).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'bundled:test-dashboards' }),
    expect.objectContaining({ requestOpen: expect.any(Function) })
  );
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.OnboardingExploringEligible,
    expect.objectContaining({ experience_index: 1, opened: true }),
    { mirrorToFaro: false }
  );
});

it('offers each guide once per browser, and the next guide on its own page', async () => {
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  await navigate('/alerting');
  await navigate('/explore');
  expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);

  await navigate('/dashboards');
  expect(tryAutoOpenNow).toHaveBeenCalledTimes(2);
  expect(exposures()).toHaveLength(1);

  stop?.();
  jest.clearAllMocks();
  sessionStorage.clear();
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  expect(tryAutoOpenNow).not.toHaveBeenCalled();
});

const offers = () =>
  (reportAppInteraction as jest.Mock).mock.calls.filter(
    ([name]) => name === UserInteraction.OnboardingExploringEligible
  );

it.each(['control', 'treatment'])('retries a declined reservation on the same visit in %s', async (variant) => {
  const marker = scopedMarker('bundled:test-explore');
  localStorage.setItem(marker, `${Date.now() + 60000}:other-tab`);
  await start('/explore', { variant, experiences: EXPERIENCES });
  expect(exposures()).toHaveLength(0);
  expect(offers()).toHaveLength(0);

  localStorage.removeItem(marker);
  await navigate('/explore/metrics');
  expect(exposures()).toHaveLength(1);
  expect(offers()).toHaveLength(1);
  expect(localStorage.getItem(marker)).toBe('true');
});

it('cancels a refused auto-open before the user manually mounts the panel', async () => {
  jest
    .mocked(installAutoLaunchOnMount)
    .mockImplementationOnce(jest.requireActual('./auto-launch').installAutoLaunchOnMount);
  jest.mocked(tryAutoOpenNow).mockImplementationOnce((shouldOpen) => {
    mockPathfinderOpen = true;
    const allowed = shouldOpen();
    mockPathfinderOpen = false;
    return allowed;
  });
  const receive = jest.fn();
  const unsubscribe = autoLaunchChannel.subscribe(receive);
  try {
    await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
    expect(offers()).toHaveLength(1);
    window.dispatchEvent(new Event('pathfinder-sidebar-mounted'));
    expect(receive).not.toHaveBeenCalled();
    expect(localStorage.getItem(scopedMarker('bundled:test-explore'))).toBeNull();
    expect(sidebarState.clearPendingOpenSource).toHaveBeenCalledWith('auto_open_guide_experiment');
  } finally {
    unsubscribe();
  }
});

it('consumes the matching visit at delivery when navigation adds an overlapping guide', async () => {
  const value = {
    variant: 'treatment',
    experiences: [
      { guide: 'bundled:first', pages: ['/explore*'] },
      { guide: 'bundled:second', pages: ['/explore/metrics'] },
    ],
  };
  holdNextLaunch();
  await start('/explore', value);
  const request = jest.mocked(installAutoLaunchOnMount).mock.calls[0]![1];
  mockPathfinderOpen = true;
  await navigate('/explore/metrics');
  expect(request.isEligible()).toBe(true);
  request.delivered();
  stop?.();
  mockPathfinderOpen = false;
  await start('/explore/metrics', value);
  expect(offers()).toHaveLength(1);
  expect(localStorage.getItem(scopedMarker('bundled:second'))).toBeNull();
  await navigate('/alerting');
  await navigate('/explore/metrics');
  expect(offers()).toHaveLength(2);
  expect(localStorage.getItem(scopedMarker('bundled:second'))).toBe('true');
});

it('makes one offer per page visit when several experiences match it', async () => {
  const overlapping = [
    { guide: 'bundled:first', pages: ['/explore*'] },
    { guide: 'bundled:second', pages: ['/explore*'] },
  ];
  await start('/explore', { variant: 'control', experiences: overlapping });
  await navigate('/explore');

  expect(offers()).toHaveLength(1);
  expect(getAutoOpenGuideEnrollment()?.offeredGuide).toBe('bundled:first');

  await navigate('/alerting');
  await navigate('/explore');
  expect(offers()).toHaveLength(2);
  expect(offers()[1]![1]).toEqual(expect.objectContaining({ experience_index: 1 }));
  expect(getAutoOpenGuideEnrollment()?.offeredGuide).toBe('bundled:second');
});

it.each(['control', 'treatment'])(
  'treats sub-paths of one pattern as the same visit in the %s arm',
  async (variant) => {
    const overlapping = [
      { guide: 'bundled:first', pages: ['/explore*'] },
      { guide: 'bundled:second', pages: ['/explore*'] },
    ];
    await start('/explore', { variant, experiences: overlapping });
    await navigate('/explore/metrics');
    await navigate('/explore/logs');

    expect(offers()).toHaveLength(1);
    expect(localStorage.getItem(scopedMarker('bundled:second'))).toBeNull();
  }
);

it('still pops treatment when the path moves within the offered pattern mid-activation', async () => {
  window.history.replaceState(null, '', '/explore');
  await flag({ variant: 'treatment', experiences: EXPERIENCES });
  stop = await startAutoOpenGuideExperiment();
  window.history.replaceState(null, '', '/explore/metrics');
  await settle();

  expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  expect(offers()[0]![1]).toEqual(expect.objectContaining({ opened: true }));
});

it('does not offer an overlapping experience on a reload of the same pages', async () => {
  const overlapping = [
    { guide: 'bundled:first', pages: ['/explore*'] },
    { guide: 'bundled:second', pages: ['/explore*'] },
  ];
  await start('/explore', { variant: 'control', experiences: overlapping });
  stop?.();
  jest.clearAllMocks();

  await start('/explore/metrics', { variant: 'control', experiences: overlapping });
  expect(offers()).toHaveLength(0);

  await navigate('/alerting');
  await navigate('/explore');
  expect(offers()).toHaveLength(1);
  expect(offers()[0]![1]).toEqual(expect.objectContaining({ experience_index: 1 }));
});

it('gives a reload its own attempt after an activation that offered nothing', async () => {
  mockSessionId = undefined;
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  expect(tryAutoOpenNow).not.toHaveBeenCalled();
  stop?.();

  mockSessionId = 'test-session';
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
});

it('retries a visit whose activation was cut short by the tab going hidden', async () => {
  const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  window.history.replaceState(null, '', '/explore');
  await flag({ variant: 'treatment', experiences: EXPERIENCES });
  stop = await startAutoOpenGuideExperiment();
  visibility.mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(tryAutoOpenNow).not.toHaveBeenCalled();

  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  visibility.mockRestore();
});

it('restores the arm at boot for an already-offered browser without a new exposure', async () => {
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  stop?.();
  jest.clearAllMocks();
  sessionStorage.clear();
  setAutoOpenGuideEnrollment(null);

  await start('/alerting', { variant: 'treatment', experiences: EXPERIENCES });

  expect(getAutoOpenGuideEnrollment()?.variant).toBe('treatment');
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(mockPushEvent).not.toHaveBeenCalled();
  expect(tryAutoOpenNow).not.toHaveBeenCalled();
});

it('opens the live guide, and stays bounded, when the session cached an older payload', async () => {
  await start('/alerting', { variant: 'treatment', experiences: EXPERIENCES });
  await navigate('/dashboards');
  stop?.();
  jest.clearAllMocks();

  const edited = [{ guide: 'bundled:test-replacement', pages: ['/explore*'] }, ...EXPERIENCES];
  await start('/explore', { variant: 'treatment', experiences: edited });
  await settle();

  expect(installAutoLaunchOnMount).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'bundled:test-replacement' }),
    expect.objectContaining({ requestOpen: expect.any(Function) })
  );
  expect(offers()).toHaveLength(1);
  expect(mockGetFeatureFlagClient.mock.calls.length).toBeLessThan(5);
});

it('makes one bounded attempt per visit and warns once when the SDK is unavailable', async () => {
  mockSessionId = undefined;
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  await navigate('/explore/metrics');
  await settle();

  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(tryAutoOpenNow).not.toHaveBeenCalled();
  expect(localStorage.getItem(scopedMarker('bundled:test-explore'))).toBeNull();
  expect(mockGetFeatureFlagClient.mock.calls.length).toBeLessThan(5);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(logger.warn).toHaveBeenCalledWith('[Pathfinder] Auto-open guide experiment unavailable', {
    reason: 'no-session',
  });
});

it('ignores an activation that resolves after stop()', async () => {
  window.history.replaceState(null, '', '/explore');
  await flag({ variant: 'treatment', experiences: EXPERIENCES });
  const pendingStop = await startAutoOpenGuideExperiment();
  pendingStop();
  await settle();

  expect(tryAutoOpenNow).not.toHaveBeenCalled();
  expect(getAutoOpenGuideEnrollment()).toBeNull();
});

it('warns once per page load for a rejected payload', async () => {
  await start('/explore', { variant: 'treatment', experiences: [] });
  await navigate('/alerting');

  expect(logger.warn).toHaveBeenCalledWith(
    expect.stringContaining("Rejected the remote payload for 'pathfinder.onboarding-exploring-auto-open-experiment'"),
    { reason: 'invalid_shape' }
  );
});

it.each([
  ['excluded', { variant: 'excluded' }],
  ['an unknown variant', { variant: 'holdback', experiences: EXPERIENCES }],
  ['too many experiences', { variant: 'treatment', experiences: [...EXPERIENCES, ...EXPERIENCES] }],
  ['an unresolvable guide', { variant: 'treatment', experiences: [{ guide: 'https://evil.example', pages: ['/'] }] }],
  ['null', null],
])('does nothing for %s', async (_, value) => {
  await start('/explore', value);

  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(tryAutoOpenNow).not.toHaveBeenCalled();
  expect(mockPushEvent).not.toHaveBeenCalled();
});

it('does nothing when the flag is missing', async () => {
  window.history.replaceState(null, '', '/explore');
  await OpenFeature.setProviderAndWait('auto-open-guide-test', new TypedInMemoryProvider({}));
  stop = await startAutoOpenGuideExperiment();
  await settle();

  expect(reportExperimentView).not.toHaveBeenCalled();
});

describe('blocked eligibility', () => {
  it('skips while Pathfinder is already open', async () => {
    mockPathfinderOpen = true;
    await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
    expect(reportExperimentView).not.toHaveBeenCalled();
  });

  it('skips while the extension sidebar is docked by any plugin', async () => {
    localStorage.setItem(
      'grafana.navigation.extensionSidebarDocked',
      JSON.stringify({ pluginId: 'grafana-assistant' })
    );
    await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
    expect(reportExperimentView).not.toHaveBeenCalled();
  });

  it.each(['?doc=bundled:other', '?controller=1', '?pathfinderKiosk=1'])('skips under %s', async (search) => {
    await start(`/explore${search}`, { variant: 'treatment', experiences: EXPERIENCES });
    expect(reportExperimentView).not.toHaveBeenCalled();
  });

  it('waits for a hidden tab to become visible', async () => {
    const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
    expect(reportExperimentView).not.toHaveBeenCalled();

    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(reportExperimentView).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
  });

  it('never starts with analytics disabled', async () => {
    config.analytics.enabled = false;
    await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
    expect(reportExperimentView).not.toHaveBeenCalled();
  });

  it('never starts for an anonymous user', async () => {
    config.bootData.user.isSignedIn = false;
    await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
    expect(reportExperimentView).not.toHaveBeenCalled();
  });
});

describe('saved exploring cohort', () => {
  beforeEach(() => setOnboardingExploringIntent(null));
  const saved = (exploring = true, status: 'ready' | 'loading' | 'unavailable' = 'ready') =>
    setOnboardingExploringIntent({ status, exploring, contextKey: getOnboardingIntentContextKey() });
  async function startExploring(variant = 'treatment', experiences = EXPERIENCES) {
    window.history.replaceState(null, '', '/dashboards');
    await flag({ variant, experiences }, ONBOARDING_EXPLORING_EXPERIMENT_FLAG);
    stop = await startAutoOpenGuideExperiment();
    await settle();
  }

  it('keeps treatment telemetry active when the open handler synchronously opens the panel', async () => {
    (tryAutoOpenNow as jest.Mock).mockImplementationOnce((shouldOpen: () => boolean) => {
      mockPathfinderOpen = shouldOpen();
      return mockPathfinderOpen;
    });
    saved();
    await startExploring();
    expect(mockPathfinderOpen).toBe(true);
    expect(exposures()).toHaveLength(1);
    expect(reportAppInteraction).toHaveBeenCalledWith(
      UserInteraction.OnboardingExploringEligible,
      expect.objectContaining({ experiment_onboarding_exploring_auto_open: 'treatment', opened: true }),
      { mirrorToFaro: false }
    );
    expect(getAutoOpenGuideEnrollment()?.variant).toBe('treatment');
  });

  it.each(['control', 'treatment'])('does not activate %s before the auto-open trigger delay', async (variant) => {
    await startExploring(variant);
    saved();
    await Promise.resolve();
    jest.advanceTimersByTime(199);
    await Promise.resolve();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(exposures()).toHaveLength(0);
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    await settle();
    expect(exposures()).toHaveLength(1);
    expect(reportExperimentView).toHaveBeenCalledWith(
      ONBOARDING_EXPLORING_EXPERIMENT_ID,
      ONBOARDING_EXPLORING_EXPERIMENT_GROUP,
      variant
    );
    if (variant === 'treatment') {
      expect(tryAutoOpenNow).toHaveBeenCalledWith(expect.any(Function));
    } else {
      expect(tryAutoOpenNow).not.toHaveBeenCalled();
    }
  });

  it.each(['control', 'treatment'])(
    'does not expose %s when eligibility is lost during the trigger delay',
    async (variant) => {
      await startExploring(variant);
      saved();
      jest.advanceTimersByTime(199);
      saved(false);
      await settle();
      expect(reportExperimentView).not.toHaveBeenCalled();
      expect(exposures()).toHaveLength(0);
      expect(tryAutoOpenNow).not.toHaveBeenCalled();
    }
  );

  it.each(['control', 'treatment'])('waits for saved exploring intent before enrolling %s', async (variant) => {
    await startExploring(variant);
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
    saved();
    await settle();
    expect(reportExperimentView).toHaveBeenCalledWith(
      ONBOARDING_EXPLORING_EXPERIMENT_ID,
      ONBOARDING_EXPLORING_EXPERIMENT_GROUP,
      variant
    );
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(variant === 'treatment' ? 1 : 0);
    expect(getAutoOpenGuideEnrollment()?.flag).toBe(ONBOARDING_EXPLORING_EXPERIMENT_FLAG);
    expect(reportAppInteraction).toHaveBeenCalledWith(
      UserInteraction.OnboardingExploringEligible,
      expect.objectContaining({ experiment_onboarding_exploring_auto_open: variant, opened: variant === 'treatment' }),
      { mirrorToFaro: false }
    );
  });

  it.each(['/dashboards', '/dashboards?starred', '/profile', '/playlists'])(
    'offers on the requested landing page %s when configured and eligible',
    async (path) => {
      window.history.replaceState(null, '', path);
      await flag(
        {
          variant: 'treatment',
          experiences: [{ guide: 'bundled:test-landing', pages: ['/dashboards', '/profile', '/playlists'] }],
        },
        ONBOARDING_EXPLORING_EXPERIMENT_FLAG
      );
      stop = await startAutoOpenGuideExperiment();
      await settle();
      expect(reportExperimentView).not.toHaveBeenCalled();
      saved();
      await settle();
      expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
      expect(installAutoLaunchOnMount).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'bundled:test-landing' }),
        expect.anything()
      );
    }
  );

  it.each(['loading', 'unavailable'] as const)('fails closed for %s even when exploring is true', async (status) => {
    saved(true, status);
    await startExploring();
    await navigate('/explore');
    expect(reportExperimentView).not.toHaveBeenCalled();
  });

  it.each(['control', 'treatment'])('preserves %s attribution after unavailable revalidation', async (variant) => {
    saved();
    await startExploring(variant);
    expect(exposures()).toHaveLength(1);
    saved(false, 'unavailable');
    await settle();
    expect(getAutoOpenGuideEnrollment()?.variant).toBe(variant);
    expect(getActiveExperiments()).toContainEqual({ flag: ONBOARDING_EXPLORING_EXPERIMENT_FLAG, variant });
    await navigate('/explore');
    expect(exposures()).toHaveLength(1);
    saved(false);
    await settle();
    expect(getAutoOpenGuideEnrollment()).toBeNull();
    expect(getActiveExperiments()).not.toContainEqual({ flag: ONBOARDING_EXPLORING_EXPERIMENT_FLAG, variant });
  });

  it('still clears attribution when the identity changes after an unavailable read', async () => {
    saved();
    await startExploring();
    saved(false, 'unavailable');
    const originalId = config.bootData.user.id;
    config.bootData.user.id = 999;
    try {
      await navigate('/explore');
      expect(getAutoOpenGuideEnrollment()).toBeNull();
    } finally {
      config.bootData.user.id = originalId;
    }
  });

  it('cancels an uncommitted launch on unavailable revalidation', async () => {
    await startExploring();
    saved();
    saved(false, 'unavailable');
    await settle();
    expect(exposures()).toHaveLength(0);
    expect(getAutoOpenGuideEnrollment()).toBeNull();
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
  });

  it('does not enroll other answers or a snapshot from another context', async () => {
    saved(false);
    await startExploring();
    setOnboardingExploringIntent({ status: 'ready', exploring: true, contextKey: 'other-user' });
    await settle();
    expect(reportExperimentView).not.toHaveBeenCalled();
  });

  it('does not replay a saved answer on an unrelated page', async () => {
    await startExploring();
    await navigate('/alerting');
    saved();
    await settle();
    expect(reportExperimentView).not.toHaveBeenCalled();
    await navigate('/dashboards');
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  });

  it('ignores a late saved answer after stop', async () => {
    await startExploring();
    stop?.();
    saved();
    await settle();
    expect(reportExperimentView).not.toHaveBeenCalled();
  });

  it('cancels activation if saved eligibility disappears', async () => {
    await startExploring();
    saved();
    saved(false);
    await settle();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
    saved();
    await settle();
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  });

  it('cancels activation on navigation away from the eligible page', async () => {
    await startExploring();
    saved();
    await navigate('/alerting');
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
    await navigate('/dashboards');
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  });

  it('does not enroll or reopen a legacy offered guide', async () => {
    localStorage.setItem('grafana-pathfinder-auto-open-guide-shown-localhost:bundled:test-dashboards', 'true');
    saved();
    await startExploring();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(getAutoOpenGuideEnrollment()).toBeNull();
  });

  it('does not reopen after reload or a bridge remount, but restores its own cohort', async () => {
    saved();
    await startExploring();
    saved(false, 'loading');
    saved();
    await settle();
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
    stop?.();
    jest.clearAllMocks();
    setAutoOpenGuideEnrollment(null);
    await startExploring();
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(getAutoOpenGuideEnrollment()?.flag).toBe(ONBOARDING_EXPLORING_EXPERIMENT_FLAG);
  });

  it('runs the saved-intent reader only for this experiment, and stops it on teardown', async () => {
    await startExploring();
    expect(startSavedIntentBridge).toHaveBeenCalledTimes(1);
    const shouldRead = jest.mocked(startSavedIntentBridge).mock.calls[0]![0];
    expect(shouldRead('/dashboards')).toBe(true);
    expect(shouldRead('/profile')).toBe(false);
    stop?.();
    stop = undefined;
    expect(mockStopIntentBridge).toHaveBeenCalledTimes(1);
  });
  it('preserves the consumed visit while a reloaded bridge is loading', async () => {
    const overlapping = [
      { guide: 'bundled:first', pages: ['/dashboards'] },
      { guide: 'bundled:second', pages: ['/dashboards'] },
    ];
    saved();
    await startExploring('treatment', overlapping);
    stop?.();
    setOnboardingExploringIntent(null);
    jest.clearAllMocks();
    setAutoOpenGuideEnrollment(null);
    await startExploring('treatment', overlapping);
    expect(reportExperimentView).not.toHaveBeenCalled();
    saved();
    await settle();
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(getAutoOpenGuideEnrollment()?.flag).toBe(ONBOARDING_EXPLORING_EXPERIMENT_FLAG);
  });

  it('keeps a committed launch through same-page navigation but cancels it when intent is lost', async () => {
    holdNextLaunch();
    saved();
    await startExploring();
    const cancelLaunch = (installAutoLaunchOnMount as jest.Mock).mock.results[0]!.value as jest.Mock;
    await navigate('/dashboards?starred');
    saved();
    await settle();
    expect(cancelLaunch).not.toHaveBeenCalled();
    expect(getAutoOpenGuideEnrollment()?.variant).toBe('treatment');
    saved(false);
    await settle();
    expect(cancelLaunch).toHaveBeenCalled();
    expect(getAutoOpenGuideEnrollment()).toBeNull();
  });

  it('rechecks navigation, ownership and identity before the delayed panel open', async () => {
    holdNextLaunch();
    saved();
    await startExploring();
    const shouldOpen = jest.mocked(tryAutoOpenNow).mock.calls[0]![0];
    expect(shouldOpen()).toBe(true);
    mockPathfinderOpen = true;
    expect(shouldOpen()).toBe(false);
    mockPathfinderOpen = false;
    await navigate('/alerting');
    expect(shouldOpen()).toBe(false);
    await navigate('/dashboards');
    config.bootData.user.id = 43;
    expect(shouldOpen()).toBe(false);
    config.bootData.user.id = 42;
    stop?.();
    expect(shouldOpen()).toBe(false);
  });
});

describe('optional per-guide audiences', () => {
  const experiences = [
    { audience: { mode: 'include-any', cohorts: ['alerts'] }, guide: 'bundled:alerts', pages: ['/explore*'] },
    {
      audience: { mode: 'include-any', cohorts: ['billing'] },
      guide: 'bundled:billing',
      pages: ['/explore*', '/dashboards'],
    },
    { audience: { mode: 'include-any', cohorts: ['billing'] }, guide: 'bundled:billing-second', pages: ['/explore*'] },
  ];
  const flush = async () => {
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
    }
  };
  async function startCohort(variant = 'treatment', path = '/explore') {
    window.history.replaceState(null, '', path);
    await flag({ variant, experiences }, ONBOARDING_EXPLORING_EXPERIMENT_FLAG);
    stop = await startAutoOpenGuideExperiment();
    await flush();
  }
  const cohortOffers = () =>
    (reportAppInteraction as jest.Mock).mock.calls.filter(
      ([name]) => name === UserInteraction.OnboardingExploringEligible
    );

  it.each(['control', 'treatment'])('enrolls %s only after membership and the trigger delay', async (variant) => {
    await startCohort(variant);
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(getActiveExperiments()).toEqual([]);
    jest.advanceTimersByTime(199);
    await flush();
    expect(reportExperimentView).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    await settle();
    expect(reportExperimentView).toHaveBeenCalledTimes(1);
    expect(reportExperimentView).toHaveBeenCalledWith(
      ONBOARDING_EXPLORING_EXPERIMENT_ID,
      ONBOARDING_EXPLORING_EXPERIMENT_GROUP,
      variant
    );
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(variant === 'treatment' ? 1 : 0);
    expect(cohortOffers()).toHaveLength(1);
    expect(cohortOffers()[0][1]).toEqual(
      expect.objectContaining({
        experiment_onboarding_exploring_auto_open: variant,
        experience_index: 1,
        opened: variant === 'treatment',
      })
    );
    expect(getActiveExperiments()).toEqual([{ flag: ONBOARDING_EXPLORING_EXPERIMENT_FLAG, variant }]);
    expect(startSavedIntentBridge).toHaveBeenCalled();
    expect(getAutoOpenGuideFeatured('/explore')?.url).toBe(variant === 'treatment' ? 'bundled:billing' : undefined);
    expect(getAutoOpenGuideEnrollment()?.experiences.map((experience) => experience.guide)).toEqual([
      'bundled:billing',
      'bundled:billing-second',
    ]);
  });

  it('supports membership in multiple cohorts and preserves configuration priority', async () => {
    mockCohortFetch.mockResolvedValue({ ok: true, json: async () => ({ cohorts: ['billing', 'alerts'] }) });
    await startCohort();
    await settle();
    expect(cohortOffers()[0][1]).toEqual(expect.objectContaining({ experience_index: 0 }));
    expect(installAutoLaunchOnMount).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'bundled:alerts' }),
      expect.objectContaining({ requestOpen: expect.any(Function) })
    );
  });

  it('does not request memberships on unrelated pages or for excluded users', async () => {
    await startCohort('excluded');
    await settle();
    expect(mockCohortFetch).not.toHaveBeenCalled();
    stop?.();
    await startCohort('treatment', '/alerting');
    await settle();
    expect(mockCohortFetch).not.toHaveBeenCalled();
    await navigate('/explore');
    await flush();
    await settle();
    expect(mockCohortFetch).toHaveBeenCalledTimes(1);
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(1);
  });

  it.each([{ cohorts: [] }, { cohorts: ['Billing'] }, { cohorts: ['other'] }])(
    'does not enroll memberships %p',
    async ({ cohorts }) => {
      mockCohortFetch.mockResolvedValue({ ok: true, json: async () => ({ cohorts }) });
      await startCohort();
      await settle();
      expect(reportExperimentView).not.toHaveBeenCalled();
      expect(tryAutoOpenNow).not.toHaveBeenCalled();
      expect(getAutoOpenGuideEnrollment()).toBeNull();
      expect(localStorage.length).toBe(0);
    }
  );

  it.each(['navigation', 'hidden', 'open', 'identity', 'stop'])(
    'discards a delayed lookup after %s',
    async (change) => {
      let resolve!: (value: unknown) => void;
      mockCohortFetch.mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        })
      );
      const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const previousId = config.bootData.user.id;
      await startCohort();
      expect(reportExperimentView).not.toHaveBeenCalled();
      if (change === 'navigation') {
        await navigate('/alerting');
      }
      if (change === 'hidden') {
        visibility.mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      }
      if (change === 'open') {
        mockPathfinderOpen = true;
      }
      if (change === 'identity') {
        config.bootData.user.id = previousId + 1;
      }
      if (change === 'stop') {
        stop?.();
      }
      resolve({ ok: true, json: async () => ({ cohorts: ['billing'] }) });
      await flush();
      await settle();
      expect(reportExperimentView).not.toHaveBeenCalled();
      expect(tryAutoOpenNow).not.toHaveBeenCalled();
      config.bootData.user.id = previousId;
      visibility.mockRestore();
    }
  );

  it.each(['navigation', 'hidden', 'open', 'identity', 'stop'])(
    'rechecks %s during activation delay',
    async (change) => {
      const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const previousId = config.bootData.user.id;
      await startCohort();
      if (change === 'navigation') {
        window.history.replaceState(null, '', '/alerting');
      }
      if (change === 'hidden') {
        visibility.mockReturnValue('hidden');
      }
      if (change === 'open') {
        mockPathfinderOpen = true;
      }
      if (change === 'identity') {
        config.bootData.user.id = previousId + 1;
      }
      if (change === 'stop') {
        stop?.();
      }
      await settle();
      expect(reportExperimentView).not.toHaveBeenCalled();
      expect(tryAutoOpenNow).not.toHaveBeenCalled();
      config.bootData.user.id = previousId;
      visibility.mockRestore();
    }
  );

  it.each(['/explore?doc=bundled:foo', '/explore?controller=1', '/explore?pathfinderKiosk=1'])(
    'respects explicit surface navigation at %s',
    async (path) => {
      await startCohort('treatment', path);
      await settle();
      expect(mockCohortFetch).not.toHaveBeenCalled();
      expect(reportExperimentView).not.toHaveBeenCalled();
      expect(tryAutoOpenNow).not.toHaveBeenCalled();
    }
  );

  it('keeps a consumed visit when only another cohort’s page match changes', async () => {
    window.history.replaceState(null, '', '/explore');
    await flag(
      {
        variant: 'treatment',
        experiences: [{ ...experiences[0], pages: ['/explore/metrics'] }, experiences[1], experiences[2]],
      },
      ONBOARDING_EXPLORING_EXPERIMENT_FLAG
    );
    stop = await startAutoOpenGuideExperiment();
    await flush();
    await settle();
    await navigate('/explore/metrics');
    expect(cohortOffers()).toHaveLength(1);
    expect(cohortOffers()[0][1].experience_index).toBe(1);
  });

  it('skips lookup when the panel is occupied', async () => {
    mockPathfinderOpen = true;
    await startCohort();
    expect(mockCohortFetch).not.toHaveBeenCalled();
  });

  it('retries a failed lookup on a later navigation after cooldown without consuming the offer', async () => {
    mockCohortFetch.mockResolvedValueOnce({ ok: false, status: 503 });
    await startCohort();
    await settle();
    expect(reportExperimentView).not.toHaveBeenCalled();
    jest.advanceTimersByTime(30000);
    expect(mockCohortFetch).toHaveBeenCalledTimes(1);
    await navigate('/explore/metrics');
    await flush();
    await settle();
    expect(mockCohortFetch).toHaveBeenCalledTimes(2);
    expect(cohortOffers()).toHaveLength(1);
  });

  it('restores only its own attribution after rechecking membership without reoffering on reload', async () => {
    await startCohort();
    await settle();
    expect(cohortOffers()).toHaveLength(1);
    stop?.();
    jest.clearAllMocks();
    let resolve!: (value: unknown) => void;
    mockCohortFetch.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    );
    await startCohort();
    expect(getAutoOpenGuideEnrollment()).toBeNull();
    resolve({ ok: true, json: async () => ({ cohorts: ['billing'] }) });
    await flush();
    await settle();
    expect(getAutoOpenGuideEnrollment()?.flag).toBe(ONBOARDING_EXPLORING_EXPERIMENT_FLAG);
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
    expect(reportExperimentView).not.toHaveBeenCalled();
    await navigate('/explore/metrics');
    expect(cohortOffers()).toHaveLength(0);
    await navigate('/alerting');
    await navigate('/explore');
    expect(cohortOffers()).toHaveLength(1);
    expect(cohortOffers()[0][1]).toEqual(expect.objectContaining({ experience_index: 2 }));
  });

  it('respects earlier experiment suppression without restoring earlier attribution', async () => {
    localStorage.setItem('grafana-pathfinder-auto-open-guide-shown-localhost:bundled:alerts', 'true');
    localStorage.setItem('grafana-pathfinder-auto-open-guide-shown-localhost:bundled:billing', 'true');
    localStorage.setItem('grafana-pathfinder-auto-open-guide-shown-localhost:bundled:billing-second', 'true');
    await startCohort();
    await settle();
    expect(mockCohortFetch).not.toHaveBeenCalled();
    expect(getAutoOpenGuideEnrollment()).toBeNull();
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
  });

  it('hides cached enrichment and featured content immediately after an account change', async () => {
    await startCohort();
    await settle();
    const previousId = config.bootData.user.id;
    config.bootData.user.id = previousId + 1;
    expect(getActiveExperiments()).toEqual([]);
    expect(getAutoOpenGuideFeatured('/explore')).toBeNull();
    await navigate('/dashboards');
    expect(getAutoOpenGuideEnrollment()).toBeNull();
    config.bootData.user.id = previousId;
  });

  it('does not expose membership or the hash in eligibility analytics', async () => {
    await startCohort();
    await settle();
    expect(Object.keys(cohortOffers()[0][1]).sort()).toEqual([
      'event_id',
      'experience_index',
      'experiment_onboarding_exploring_auto_open',
      'exposure_id',
      'opened',
    ]);
    expect(JSON.stringify(mockPushEvent.mock.calls)).not.toContain('billing');
    expect(JSON.stringify(mockPushEvent.mock.calls)).not.toContain('a'.repeat(64));
  });
});

it.each(['control', 'treatment'])(
  'combines the experiment and guide audience before activating %s',
  async (variant) => {
    const experiences = [{ ...EXPERIENCES[0], audience: { mode: 'include-any', cohorts: ['billing'] } }];
    await start('/explore', { variant, experiences, audience: { mode: 'exclude-any', cohorts: ['billing'] } });
    await settle();
    expect(mockCohortFetch).toHaveBeenCalledTimes(1);
    expect(exposures()).toHaveLength(0);
    expect(getActiveExperiments()).toEqual([]);
    expect(tryAutoOpenNow).not.toHaveBeenCalled();
  }
);

it('does not treat activation as a delivery when startup is cancelled', async () => {
  holdNextLaunch();
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  expect(mockCohortFetch).not.toHaveBeenCalled();
  expect(exposures()).toHaveLength(1);
  await navigate('/alerting');
  expect(mockPushEvent.mock.calls.map(([name]) => name)).not.toContain(
    'pathfinder_onboarding_exploring_auto_open_delivered'
  );
  expect(Object.keys(localStorage).filter((key) => key.includes('guide-shown'))).toEqual([]);
  await navigate('/explore');
  expect(
    mockPushEvent.mock.calls.filter(([name]) => name === 'pathfinder_onboarding_exploring_auto_open_delivered')
  ).toHaveLength(1);
});

it.each(['control', 'treatment'])(
  'accepts the current production %s payload without a cohort request',
  async (variant) => {
    await start('/dashboards', {
      variant,
      experiences: [
        {
          guide: 'https://interactive-learning.grafana.net/packages/first-dashboard-infinity/content.json',
          pages: ['/dashboards', '/dashboard/new*', '/profile', '/playlists'],
        },
      ],
    });
    expect(mockCohortFetch).not.toHaveBeenCalled();
    expect(exposures()).toHaveLength(1);
    expect(tryAutoOpenNow).toHaveBeenCalledTimes(variant === 'treatment' ? 1 : 0);
  }
);

it('cancels an undelivered request when a deep link takes over the same path', async () => {
  const cancelled = jest.fn();
  jest.mocked(installAutoLaunchOnMount).mockImplementationOnce((_page, request) => {
    request.requestOpen();
    return () => {
      cancelled();
      request.cancelled();
    };
  });
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  await navigate('/explore?doc=bundled:other');
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(Object.keys(localStorage).filter((key) => key.includes('guide-shown'))).toEqual([]);
});

it('rechecks saved intent on a new Faro session and clears stale attribution', async () => {
  const listeners = new Set<() => void>();
  mockFaro.metas.addListener.mockImplementation((fn) => listeners.add(fn));
  mockFaro.metas.removeListener.mockImplementation((fn) => listeners.delete(fn));
  mockStopIntentBridge.mockImplementationOnce(() => setOnboardingExploringIntent(null));
  try {
    await start('/explore', { variant: 'control', experiences: EXPERIENCES });
    expect(getActiveExperiments()).toHaveLength(1);
    mockSessionId = 'second';
    listeners.forEach((fn) => fn());
    await settle();
    expect(startSavedIntentBridge).toHaveBeenCalledTimes(2);
    expect(getActiveExperiments()).toEqual([]);
    await navigate('/dashboards');
    expect(exposures()).toHaveLength(1);
  } finally {
    stop?.();
    stop = undefined;
    mockFaro.metas.addListener.mockReset();
    mockFaro.metas.removeListener.mockReset();
    mockStopIntentBridge.mockReset();
  }
});

it('declines a delayed launch after another tab has consumed the reservation', async () => {
  jest.mocked(installAutoLaunchOnMount).mockImplementationOnce((_page, request) => request.cancelled);
  await start('/explore', { variant: 'treatment', experiences: EXPERIENCES });
  const request = jest.mocked(installAutoLaunchOnMount).mock.calls[0]![1];
  expect(request.isEligible()).toBe(true);
  localStorage.setItem(scopedMarker('bundled:test-explore'), 'true');
  expect(request.isEligible()).toBe(false);
  request.cancelled();
  expect(localStorage.getItem(scopedMarker('bundled:test-explore'))).toBe('true');
});

it('retries cancelled delivery after reload without reporting the same opportunity twice', async () => {
  holdNextLaunch();
  const value = { variant: 'treatment', experiences: EXPERIENCES };
  await start('/explore', value);
  stop?.();
  await start('/explore', value);
  expect(exposures()).toHaveLength(1);
  expect(mockPushEvent.mock.calls.filter(([name]) => name === ONBOARDING_EXPLORING_ELIGIBLE_EVENT)).toHaveLength(1);
  expect(
    mockPushEvent.mock.calls.filter(([name]) => name === 'pathfinder_onboarding_exploring_auto_open_delivered')
  ).toHaveLength(1);
});
