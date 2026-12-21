import { createTheme } from '@grafana/data';
import { randomUUID } from 'crypto';
import { serialize, deserialize } from 'v8';
import { TypedInMemoryProvider, OpenFeature } from '@openfeature/web-sdk';
import { config, reportExperimentView } from '@grafana/runtime';
import { reportAppInteraction, UserInteraction } from '../../../lib/analytics';
import {
  HELP_BUTTON_EXPERIMENT_FLAG,
  HELP_BUTTON_EXPERIMENT_ID,
  HELP_BUTTON_CLICK_EVENT,
} from '../../../constants/help-button-experiment';
import { StorageKeys } from '../../../lib/storage-keys';
import { sidebarState } from '../../../global-state/sidebar';
import { isHelpButtonExperimentConfig, startHelpButtonExperiment } from './index';
import { loadTranslatedModule } from '../../../lib/plugin-translations';

jest.mock('../../../lib/plugin-translations', () => ({
  loadTranslatedModule: jest.fn((load: () => Promise<unknown>) => load()),
}));

let mockUseReader = false;
jest.mock('../../../lib/telemetry/filtering', () => ({ isGrafanaCloud: () => true }));
jest.mock('../../../lib/hash.util', () => ({ hashString: async () => 'a'.repeat(64) }));
jest.mock('../../resolve-tenant-settings', () => ({
  resolveTenantSettings: async () => ({ config: { pathfinderEnabled: true, acceptedTermsAndConditions: true } }),
}));
let mockCohorts = new Set<string>();
let mockMembershipResolved = true;
let mockMembershipChanged = () => {};
const mockMembershipDispose = jest.fn();
const mockMembershipRefresh = jest.fn();
jest.mock('../runtime/cohort-membership', () => ({
  createCohortMembershipReader: (onChange: () => void) => {
    if (mockUseReader) {
      return jest.requireActual('../runtime/cohort-membership').createCohortMembershipReader(onChange);
    }
    mockMembershipChanged = onChange;
    return {
      isResolved: () => mockMembershipResolved,
      isExpired: () => false,
      has: (cohort: string) => mockCohorts.has(cohort),
      refresh: mockMembershipRefresh,
      dispose: mockMembershipDispose,
    };
  },
}));

const mockPushEvent = jest.fn();
let mockSessionId = 'test-session';
const mockFaro = {
  api: { getSession: () => ({ id: mockSessionId }), pushEvent: mockPushEvent, getActiveUserAction: () => undefined },
  metas: { addListener: jest.fn(), removeListener: jest.fn() },
};
jest.mock('../../../lib/telemetry/faro-adapter', () => ({
  getPathfinderFaro: () => mockFaro,
  getPathfinderSessionId: () => mockSessionId,
}));
let mockSurfaceOpen = false;
const mockSurfaceListeners = new Set<() => void>();
jest.mock('../../../lib/telemetry/surface', () => ({
  isPathfinderOpen: () => mockSurfaceOpen,
  onPathfinderSurfaceChange: (listener: () => void) => {
    mockSurfaceListeners.add(listener);
    return () => mockSurfaceListeners.delete(listener);
  },
}));
jest.mock('../../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: {
    HelpButtonEnrolled: 'help_button_enrolled',
    HelpButtonClickedToolbar: 'help_button_clicked_toolbar',
    HelpButtonDismissedHint: 'help_button_dismissed_hint',
    HelpButtonSkippedSmallScreen: 'help_button_skipped_small_screen',
  },
}));
jest.mock('../../openfeature', () => ({ getFeatureFlagClient: () => OpenFeature.getClient('help-button-test') }));
let mockCoreHelpLabel = 'Help';
jest.mock('@grafana/i18n', () => ({
  t: (key: string, fallback: string, values?: { ns?: string }) =>
    key === 'navigation.help.aria-label' && values?.ns === 'grafana' ? mockCoreHelpLabel : fallback,
}));
jest.mock('../../../global-state/sidebar', () => ({
  sidebarState: {
    setPendingOpenSource: jest.fn(),
    openSidebar: jest.fn(),
    closeSidebar: jest.fn(),
    requestCloseSidebar: jest.fn(),
    getIsSidebarMounted: jest.fn(() => false),
  },
}));
const mockLocationListeners = new Set<() => void>();
jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'stacks-123', bootData: { user: { id: 42, isSignedIn: true } }, analytics: { enabled: true } },
  locationService: {
    getHistory: () => ({
      listen: (listener: () => void) => {
        mockLocationListeners.add(listener);
        return () => mockLocationListeners.delete(listener);
      },
    }),
  },
  reportExperimentView: jest.fn(),
}));

let stop: (() => void) | undefined;
const learn = () => document.querySelector<HTMLButtonElement>('[data-testid="help-button-learn"]');
let button: HTMLButtonElement;
async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    jest.advanceTimersByTime(20);
  }
}
async function flag(value: unknown) {
  if (value && typeof value === 'object' && 'variant' in value && !('cohort' in value) && !('cohorts' in value)) {
    value = { ...value, cohorts: ['learn-test'] };
  }
  await OpenFeature.setProviderAndWait(
    'help-button-test',
    new TypedInMemoryProvider({
      [HELP_BUTTON_EXPERIMENT_FLAG]: {
        defaultVariant: 'configured',
        variants: { configured: value as never },
        disabled: false,
      },
    })
  );
}

beforeEach(() => {
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
  globalThis.structuredClone = (value) => deserialize(serialize(value));
  jest.useFakeTimers();
  jest.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  mockSessionId = 'test-session';
  mockSurfaceOpen = false;
  mockSurfaceListeners.clear();
  mockLocationListeners.clear();
  mockCohorts = new Set();
  mockMembershipResolved = true;
  mockMembershipChanged = () => {};
  config.bootData.user.email = 'member@example.com';
  config.namespace = 'stacks-123';
  config.bootData.user.id = 42;
  mockCoreHelpLabel = 'Help';
  config.theme2 = createTheme();
  config.analytics.enabled = true;
  config.bootData.user.isSignedIn = true;
  button = document.createElement('button');
  button.setAttribute('aria-label', 'Help');
  button.setAttribute('aria-expanded', 'false');
  const icon = document.createElement('span');
  icon.dataset.testid = 'icon-question-circle';
  button.append(icon);
  const toolbar = document.querySelector('[data-testid="data-testid Nav toolbar"]') ?? document.createElement('div');
  toolbar.setAttribute('data-testid', 'data-testid Nav toolbar');
  toolbar.append(button);
  document.body.append(toolbar);
  jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({
    width: 32,
    height: 32,
    top: 10,
    left: 10,
    right: 42,
    bottom: 42,
    x: 10,
    y: 10,
    toJSON: () => ({}),
  });
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
  await OpenFeature.clearProviders();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("matches Grafana's translated Help label in non-English locales", async () => {
  mockCoreHelpLabel = 'Hilfe';
  button.setAttribute('aria-label', 'Hilfe');
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(reportExperimentView).toHaveBeenCalledWith(HELP_BUTTON_EXPERIMENT_ID, 'closed-help-toolbar', 'treatment');
  expect(learn()?.nextElementSibling).toBe(button);
});

it.each(['control', 'treatment'])(
  'uses the real SDK for one %s exposure and attributed Help click',
  async (variant) => {
    await flag({ variant });
    stop = await startHelpButtonExperiment();
    await settle();
    expect(reportExperimentView).toHaveBeenCalledWith(HELP_BUTTON_EXPERIMENT_ID, 'closed-help-toolbar', variant);
    expect(loadTranslatedModule).toHaveBeenCalledTimes(variant === 'control' ? 0 : 1);
    expect(Boolean(learn())).toBe(variant !== 'control');
    button.click();
    expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
    expect(reportAppInteraction).toHaveBeenCalledWith(
      UserInteraction.HelpButtonClickedToolbar,
      expect.objectContaining({
        experiment_help_button_nudge: variant,
        exposure_id: expect.any(String),
        event_id: expect.any(String),
        toolbar_target: 'help',
      }),
      { mirrorToFaro: false }
    );
    const exposures = mockPushEvent.mock.calls.filter(([name]) => name === 'experiment_viewed');
    const outcomes = mockPushEvent.mock.calls.filter(([name]) => name === HELP_BUTTON_CLICK_EVENT);
    expect(exposures).toHaveLength(1);
    expect(outcomes).toHaveLength(1);
    expect(JSON.parse(outcomes[0]![1].experiments)).toEqual([
      expect.objectContaining({ variant, exposure_id: exposures[0]![1].exposure_id }),
    ]);
    stop();
    stop = await startHelpButtonExperiment();
    await settle();
    expect(Boolean(learn())).toBe(variant !== 'control');
    expect(learn()?.dataset.attention ?? 'false').toBe('false');
    expect(reportExperimentView).toHaveBeenCalledTimes(1);
  }
);

it.each([{ variant: 'excluded' }, { variant: 'unknown' }, {}, null, false])(
  'does not expose or change the button for %j',
  async (value) => {
    await flag(value);
    stop = await startHelpButtonExperiment();
    await settle();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(learn()).toBeNull();
    button.click();
    expect(reportAppInteraction).not.toHaveBeenCalled();
  }
);

it.each([
  ['?featureControl=true&pathfinderHelpPreview=treatment', true],
  ['?pathfinderHelpPreview=treatment', false],
])('previews a forced variant without telemetry only under feature control (%s)', async (search, previewed) => {
  window.history.replaceState(null, '', `/${search}`);
  await flag({ variant: 'excluded' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(Boolean(learn())).toBe(previewed);
  expect(Boolean(document.querySelector('[data-testid="help-button-learning-hint"]'))).toBe(previewed);
  expect(Boolean(document.querySelector('[data-testid="help-experiment-preview"]'))).toBe(previewed);
  button.click();
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(reportAppInteraction).not.toHaveBeenCalled();
  expect(mockPushEvent).not.toHaveBeenCalled();
});

it('does not turn a missing flag into control', async () => {
  await OpenFeature.setProviderAndWait('help-button-test', new TypedInMemoryProvider({}));
  stop = await startHelpButtonExperiment();
  await settle();
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(learn()).toBeNull();
});

it('reuses the SDK exposure after remount without another impression', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  stop();
  stop = await startHelpButtonExperiment();
  await settle();
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
  expect(learn()?.dataset.attention).toBe('false');
  const presentations = mockPushEvent.mock.calls.filter(([name]) => name === 'pathfinder_help_button_presented');
  expect(presentations).toHaveLength(1);
  expect(presentations[0]![1].attention).toBe('true');
});

it('opens interactive learning from Learn, attributes it, and keeps the button for the tab', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  learn()!.click();
  expect(sidebarState.setPendingOpenSource).toHaveBeenCalledWith('help_button_learn');
  expect(sidebarState.openSidebar).toHaveBeenCalledWith('Interactive learning');
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.HelpButtonClickedToolbar,
    expect.objectContaining({ experiment_help_button_nudge: 'treatment', toolbar_target: 'learn' }),
    { mirrorToFaro: false }
  );
  expect(learn()?.dataset.attention).toBe('false');
  button.setAttribute('aria-expanded', 'true');
  const closeHelp = jest.fn();
  button.addEventListener('click', closeHelp);
  learn()!.click();
  expect(sidebarState.requestCloseSidebar).toHaveBeenCalledTimes(1);
  expect(closeHelp).not.toHaveBeenCalled();
  button.setAttribute('aria-expanded', 'false');
  expect(sidebarState.openSidebar).toHaveBeenCalledTimes(1);
  expect(learn()?.dataset.attention).toBe('false');
  stop();
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('false');
  learn()!.click();
  expect(sidebarState.openSidebar).toHaveBeenCalledTimes(2);
  expect(reportAppInteraction).toHaveBeenCalledTimes(2);
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
});

it.each(['analytics', 'anonymous'])('does not enroll when disabled by %s', async (reason) => {
  await flag({ variant: 'treatment' });
  if (reason === 'analytics') {
    config.analytics.enabled = false;
  } else {
    config.bootData.user.isSignedIn = false;
  }
  stop = await startHelpButtonExperiment();
  await settle();
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(learn()).toBeNull();
  expect(loadTranslatedModule).not.toHaveBeenCalled();
});

it('keeps tooltip dismissal separate from a click and preserves its assignment', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  const close = document.querySelector<HTMLButtonElement>('[aria-label="Dismiss learning hint"]')!;
  expect(close).not.toBeNull();
  close.click();
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
  expect(reportAppInteraction).toHaveBeenLastCalledWith(
    UserInteraction.HelpButtonDismissedHint,
    expect.objectContaining({ experiment_help_button_nudge: 'treatment' }),
    { mirrorToFaro: false }
  );
  stop();
  stop = await startHelpButtonExperiment();
  await settle();
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
  button.click();
  expect(reportAppInteraction).toHaveBeenLastCalledWith(
    UserInteraction.HelpButtonClickedToolbar,
    expect.objectContaining({ experiment_help_button_nudge: 'treatment' }),
    { mirrorToFaro: false }
  );
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
});

it.each([
  ['help', false],
  ['learn', false],
  ['help', true],
  ['learn', true],
] as const)(
  'keeps a closed hint neutral and counts the first %s click once (fresh session: %s)',
  async (target, restart) => {
    await flag({ variant: 'treatment' });
    stop = await startHelpButtonExperiment();
    await settle();
    expect(learn()?.dataset.attention).toBe('true');
    document.querySelector<HTMLButtonElement>('[aria-label="Dismiss learning hint"]')!.click();
    jest.advanceTimersByTime(6_000);
    await settle();
    expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
    expect(learn()?.dataset.attention).toBe('false');
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
    expect(learn()?.dataset.attention).toBe('false');
    expect(localStorage.getItem(`${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}stacks-123:42`)).toBeNull();
    if (restart) {
      stop();
      sessionStorage.clear();
      mockSessionId = 'fresh-session';
      stop = await startHelpButtonExperiment();
      await settle();
      expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
      expect(learn()?.dataset.attention).toBe('false');
    }
    const clicks = () => mockPushEvent.mock.calls.filter(([name]) => name === HELP_BUTTON_CLICK_EVENT);
    expect(clicks()).toHaveLength(0);
    (target === 'help' ? button : learn()!).click();
    button.click();
    learn()!.click();
    expect(clicks()).toHaveLength(1);
    expect(clicks()[0]![1].target).toBe(target);
    expect(
      jest.mocked(reportAppInteraction).mock.calls.filter(([name]) => name === UserInteraction.HelpButtonClickedToolbar)
    ).toEqual([
      [
        UserInteraction.HelpButtonClickedToolbar,
        expect.objectContaining({ toolbar_target: target }),
        { mirrorToFaro: false },
      ],
    ]);
  }
);

it('shows a neutral button for a dismissed, unenrolled eligible treatment user', async () => {
  localStorage.setItem(`${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}stacks-123:42`, 'true');
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(loadTranslatedModule).toHaveBeenCalledTimes(1);
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
  expect(learn()?.dataset.attention).toBe('false');
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
});

it('does not render delayed translated UI after stopping', async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(loadTranslatedModule).mockImplementationOnce(async (load) => {
    await ready;
    return load();
  });
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(loadTranslatedModule).toHaveBeenCalledTimes(1);
  expect(learn()).toBeNull();
  stop();
  release();
  await settle();
  expect(learn()).toBeNull();
});

it('keeps native Help usable when translation loading fails', async () => {
  jest.mocked(loadTranslatedModule).mockRejectedValueOnce(new Error('chunk unavailable'));
  await flag({ variant: 'treatment' });
  const nativeClick = jest.fn();
  button.addEventListener('click', nativeClick);
  stop = await startHelpButtonExperiment();
  await settle();
  button.click();
  expect(nativeClick).toHaveBeenCalledTimes(1);
  expect(learn()).toBeNull();
});

it.each([
  ['treatment', 1],
  ['excluded', 0],
])(
  'reports a %s user and stack skipped for its small screen once across browser sessions, without an exposure',
  async (variant, calls) => {
    const width = window.innerWidth;
    try {
      window.innerWidth = 375;
      await flag({ variant });
      stop = await startHelpButtonExperiment();
      await settle();
      stop();
      sessionStorage.clear();
      stop = await startHelpButtonExperiment();
      await settle();
      expect(learn()).toBeNull();
      expect(reportExperimentView).not.toHaveBeenCalled();
      expect(mockPushEvent).not.toHaveBeenCalled();
      expect(reportAppInteraction).toHaveBeenCalledTimes(calls);
      if (calls) {
        expect(reportAppInteraction).toHaveBeenCalledWith(
          UserInteraction.HelpButtonSkippedSmallScreen,
          { experiment_help_button_nudge: variant },
          { mirrorToFaro: false }
        );
      }
      button.click();
      expect(reportAppInteraction).toHaveBeenCalledTimes(calls);
    } finally {
      window.innerWidth = width;
    }
  }
);

it('keeps Learn visible without attention after a fresh browser session', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('true');
  learn()!.click();
  stop();
  sessionStorage.clear();
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('false');
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
});

it.each(['user', 'stack'])('does not share dismissal with another %s', async (context) => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  learn()!.click();
  stop();
  if (context === 'user') {
    config.bootData.user.id = 43;
  } else {
    config.namespace = 'stacks-456';
  }
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('true');
});

it('waits for a resolved nonmember lookup before showing the button or recording exposure', async () => {
  mockMembershipResolved = false;
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()).toBeNull();
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(mockMembershipRefresh).toHaveBeenCalled();
  mockMembershipResolved = true;
  mockMembershipChanged();
  await settle();
  expect(learn()).not.toBeNull();
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
});

it.each(['control', 'treatment'])(
  'does not enroll historical cohort members in %s even with persisted enrollment',
  async (variant) => {
    localStorage.setItem(`${StorageKeys.HELP_BUTTON_COHORT_STATE_PREFIX}stacks-123:42:enrolled`, 'true');
    mockCohorts = new Set(['learn-test']);
    await flag({ variant });
    stop = await startHelpButtonExperiment();
    await settle();
    expect(learn()).toBeNull();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(reportAppInteraction).not.toHaveBeenCalled();
  }
);

it('retries an unresolved membership lookup on navigation and stops listening afterwards', async () => {
  mockMembershipResolved = false;
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(mockMembershipRefresh).toHaveBeenCalledTimes(1);
  expect(learn()).toBeNull();
  [...mockLocationListeners].forEach((listener) => listener());
  expect(mockMembershipRefresh).toHaveBeenCalledTimes(2);
  mockMembershipResolved = true;
  mockMembershipChanged();
  await settle();
  expect(learn()).not.toBeNull();
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
  stop();
  stop = undefined;
  expect(mockLocationListeners.size).toBe(0);
});

it('shows a neutral button to an eligible treatment user while learning is already open', async () => {
  localStorage.setItem(`${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}stacks-123:42:enrolled`, 'true');
  mockSurfaceOpen = true;
  button.setAttribute('aria-expanded', 'true');
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('false');
  expect(learn()?.getAttribute('aria-expanded')).toBe('true');
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
});

it('preserves legacy attention dismissal while enrolling a confirmed eligible treatment user', async () => {
  const legacy = `${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}stacks-123:42`;
  localStorage.setItem(legacy, 'true');
  localStorage.setItem(`${legacy}:enrolled`, 'true');
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('false');
  expect(reportExperimentView).toHaveBeenCalledTimes(1);
  expect(mockMembershipRefresh).toHaveBeenCalled();
});

it('shows the hint to an eligible user whose legacy hint was dismissed or expired', async () => {
  localStorage.setItem(`${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}stacks-123:42:tooltip`, 'true');
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).not.toBeNull();
});

it('removes the button when membership becomes invalid', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()).not.toBeNull();
  mockMembershipResolved = false;
  mockMembershipChanged();
  await settle();
  expect(learn()).toBeNull();
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
});

it('ignores a late membership response after the signed-in identity changes', async () => {
  mockMembershipResolved = false;
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  config.bootData.user.email = 'other@example.com';
  mockMembershipResolved = true;
  mockMembershipChanged();
  await settle();
  expect(learn()).toBeNull();
  expect(reportExperimentView).not.toHaveBeenCalled();
});

it('disposes membership and ignores a response after stopping', async () => {
  mockMembershipResolved = false;
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  stop();
  expect(mockMembershipDispose).toHaveBeenCalled();
  mockMembershipResolved = true;
  mockMembershipChanged();
  await settle();
  expect(learn()).toBeNull();
  expect(reportExperimentView).not.toHaveBeenCalled();
});

it.each([undefined, null, '', ' ', 42, [], {}])('rejects an enrolled config with invalid cohort %j', (cohort) => {
  expect(isHelpButtonExperimentConfig({ variant: 'treatment', cohort })).toBe(false);
  expect(isHelpButtonExperimentConfig({ variant: 'control', cohort })).toBe(false);
});

it('rejects legacy enrolled payloads and allows an excluded payload without a cohort', () => {
  expect(isHelpButtonExperimentConfig({ variant: 'treatment' })).toBe(false);
  expect(isHelpButtonExperimentConfig({ variant: 'excluded' })).toBe(true);
});

it('preserves preview enrollment across reload with the sidebar restored without enrolling the real experiment', async () => {
  window.history.replaceState(null, '', '/?featureControl=true&pathfinderHelpPreview=treatment');
  await flag({ variant: 'excluded' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()).not.toBeNull();
  learn()!.click();
  stop();
  mockSurfaceOpen = true;
  button.setAttribute('aria-expanded', 'true');
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()).not.toBeNull();
  expect(learn()?.dataset.attention).toBe('false');
  expect(localStorage.getItem(`${StorageKeys.HELP_BUTTON_COHORT_STATE_PREFIX}stacks-123:42:enrolled`)).toBeNull();
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(mockPushEvent).not.toHaveBeenCalled();
});

it('waits for the open sidebar to close before resetting the preview', async () => {
  window.history.replaceState(null, '', '/?featureControl=true&pathfinderHelpPreview=treatment');
  await flag({ variant: 'excluded' });
  stop = await startHelpButtonExperiment();
  await settle();
  mockSurfaceOpen = true;
  button.setAttribute('aria-expanded', 'true');
  document.querySelector<HTMLButtonElement>('[data-testid="help-experiment-preview"] button')!.click();
  expect(sidebarState.requestCloseSidebar).toHaveBeenCalledTimes(1);
  await settle();
  mockSurfaceOpen = false;
  button.setAttribute('aria-expanded', 'false');
  [...mockSurfaceListeners].forEach((listener) => listener());
  await settle();
  expect(learn()).not.toBeNull();
  expect(learn()?.dataset.attention).toBe('true');
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).not.toBeNull();
});

it('keeps reset controls available for a dismissed unenrolled preview', async () => {
  window.history.replaceState(null, '', '/?featureControl=true&pathfinderHelpPreview=treatment');
  localStorage.setItem(`${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}preview:stacks-123:42`, 'true');
  await flag({ variant: 'excluded' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(document.querySelector('[data-testid="help-experiment-preview"]')).not.toBeNull();
});

it.each(['already open', 'opened while membership pending'])(
  'shows neutral treatment after learning was %s before enrollment',
  async (scenario) => {
    mockMembershipResolved = false;
    mockSurfaceOpen = scenario === 'already open';
    button.setAttribute('aria-expanded', mockSurfaceOpen ? 'true' : 'false');
    await flag({ variant: 'treatment' });
    stop = await startHelpButtonExperiment();
    await settle();
    expect(learn()).toBeNull();
    expect(reportExperimentView).not.toHaveBeenCalled();
    if (scenario === 'opened while membership pending') {
      mockSurfaceOpen = true;
      mockSurfaceListeners.forEach((listener) => listener());
      mockSurfaceOpen = false;
      mockSurfaceListeners.forEach((listener) => listener());
    }
    mockMembershipResolved = true;
    mockMembershipChanged();
    await settle();
    expect(learn()).not.toBeNull();
    expect(learn()?.dataset.attention).toBe('false');
    expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
    expect(reportExperimentView).toHaveBeenCalledTimes(1);
    learn()!.click();
    expect(
      jest.mocked(reportAppInteraction).mock.calls.filter(([name]) => name === UserInteraction.HelpButtonClickedToolbar)
    ).toHaveLength(0);
    stop();
    sessionStorage.clear();
    stop = await startHelpButtonExperiment();
    await settle();
    expect(learn()?.dataset.attention).toBe('false');
    expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
  }
);

it.each(['control', 'excluded'])(
  'does not show a button for %s after learning opened before enrollment',
  async (variant) => {
    mockSurfaceOpen = true;
    button.setAttribute('aria-expanded', 'true');
    await flag({ variant });
    stop = await startHelpButtonExperiment();
    await settle();
    expect(learn()).toBeNull();
    expect(reportExperimentView).toHaveBeenCalledTimes(variant === 'control' ? 1 : 0);
    expect(
      jest.mocked(reportAppInteraction).mock.calls.filter(([name]) => name === UserInteraction.HelpButtonClickedToolbar)
    ).toHaveLength(0);
  }
);

it.each(['help', 'learn'])(
  'attributes the first %s click after hint expiry, including after reload',
  async (target) => {
    await flag({ variant: 'treatment' });
    stop = await startHelpButtonExperiment();
    await settle();
    expect(document.querySelector('[data-testid="help-button-learning-hint"]')).not.toBeNull();
    jest.advanceTimersByTime(6_000);
    await settle();
    expect(learn()?.dataset.attention).toBe('false');
    expect(localStorage.getItem(`${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}stacks-123:42`)).toBeNull();
    stop();
    stop = await startHelpButtonExperiment();
    await settle();
    expect(learn()?.dataset.attention).toBe('false');
    expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
    (target === 'help' ? button : learn()!).click();
    expect(reportAppInteraction).toHaveBeenCalledWith(
      UserInteraction.HelpButtonClickedToolbar,
      expect.objectContaining({ toolbar_target: target }),
      { mirrorToFaro: false }
    );
    button.click();
    expect(
      jest.mocked(reportAppInteraction).mock.calls.filter(([name]) => name === UserInteraction.HelpButtonClickedToolbar)
    ).toHaveLength(1);
  }
);

it('attributes Help when its pointerdown expires the visible hint before the click', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).not.toBeNull();
  button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  button.click();
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.HelpButtonClickedToolbar,
    expect.objectContaining({ toolbar_target: 'help' }),
    { mirrorToFaro: false }
  );
});

it.each(['already open', 'opened later'])(
  'does not persist experiment state for an excluded cohort member with learning %s',
  async (scenario) => {
    mockCohorts.add('learn-test');
    mockSurfaceOpen = scenario === 'already open';
    await flag({ variant: 'treatment' });
    stop = await startHelpButtonExperiment();
    await settle();
    mockSurfaceOpen = true;
    mockSurfaceListeners.forEach((listener) => listener());
    await settle();
    expect(localStorage.length).toBe(0);
    expect(learn()).toBeNull();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(reportAppInteraction).not.toHaveBeenCalled();
  }
);

it.each(['control', 'treatment'])('accepts the exact production %s payload', async (variant) => {
  mockCohorts = new Set(['unrelated-cohort']);
  const value = { variant, cohorts: ['pathfinder-learn-button-treatment'] };
  expect(isHelpButtonExperimentConfig(value)).toBe(true);
  await flag(value);
  stop = await startHelpButtonExperiment();
  await settle();
  expect(reportExperimentView).toHaveBeenCalledWith(HELP_BUTTON_EXPERIMENT_ID, 'closed-help-toolbar', variant);
  expect(Boolean(learn())).toBe(variant === 'treatment');
});

it.each(['control', 'treatment'])('excludes membership in any configured cohort for %s', async (variant) => {
  mockCohorts.add('learn-test');
  await flag({ variant, cohorts: ['another-cohort', 'learn-test'] });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(reportAppInteraction).not.toHaveBeenCalled();
  expect(learn()).toBeNull();
  expect(localStorage.length).toBe(0);
});

it.each([undefined, null, '', 'learn-test', [], [''], [' '], [42], ['learn-test', null]])(
  'rejects malformed cohort lists %j',
  (cohorts) => {
    expect(isHelpButtonExperimentConfig({ variant: 'treatment', cohorts })).toBe(false);
    expect(isHelpButtonExperimentConfig({ variant: 'control', cohorts })).toBe(false);
  }
);

it('rejects singular and ambiguous targeting payloads', () => {
  expect(isHelpButtonExperimentConfig({ variant: 'treatment', cohort: 'learn-test' })).toBe(false);
  expect(isHelpButtonExperimentConfig({ variant: 'treatment', cohort: 'other', cohorts: ['learn-test'] })).toBe(false);
});

it.each(['control', 'treatment'])('records prior dismissal on %s enrollment even without a click', async (variant) => {
  localStorage.setItem(`${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}stacks-123:42`, 'true');
  await flag({ variant });
  stop = await startHelpButtonExperiment();
  await settle();
  const exposures = mockPushEvent.mock.calls.filter(([name]) => name === 'experiment_viewed');
  expect(exposures).toHaveLength(1);
  expect(exposures[0]![1].attention_dismissed_at_enrollment).toBe('true');
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.HelpButtonEnrolled,
    expect.objectContaining({
      experiment_id: HELP_BUTTON_EXPERIMENT_ID,
      exposure_id: exposures[0]![1].exposure_id,
      attention_dismissed_at_enrollment: true,
      experiment_help_button_nudge: variant,
    }),
    { mirrorToFaro: false }
  );
  button.click();
  expect(
    jest.mocked(reportAppInteraction).mock.calls.filter(([name]) => name === UserInteraction.HelpButtonClickedToolbar)
  ).toHaveLength(0);
  stop();
  stop = await startHelpButtonExperiment();
  await settle();
  expect(
    jest.mocked(reportAppInteraction).mock.calls.filter(([name]) => name === UserInteraction.HelpButtonEnrolled)
  ).toHaveLength(1);
});

it('records fresh enrollment separately from a subsequent click', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(reportAppInteraction).toHaveBeenCalledWith(
    UserInteraction.HelpButtonEnrolled,
    expect.objectContaining({ attention_dismissed_at_enrollment: false }),
    { mirrorToFaro: false }
  );
  button.click();
  const exposures = mockPushEvent.mock.calls.filter(([name]) => name === 'experiment_viewed');
  expect(exposures[0]![1].attention_dismissed_at_enrollment).toBe('false');
});

it.each(['control', 'treatment'])('blocks unresolved lookup in %s even with saved enrollment', async (variant) => {
  mockMembershipResolved = false;
  localStorage.setItem(`${StorageKeys.HELP_BUTTON_COHORT_STATE_PREFIX}stacks-123:42:enrolled`, 'true');
  await flag({ variant });
  stop = await startHelpButtonExperiment();
  await settle();
  mockMembershipChanged();
  await settle();
  expect(learn()).toBeNull();
  expect(reportExperimentView).not.toHaveBeenCalled();
  expect(reportAppInteraction).not.toHaveBeenCalled();
});

it.each(['control', 'treatment'])(
  'excludes the historical treatment user with the exact production %s payload',
  async (variant) => {
    mockCohorts.add('pathfinder-learn-button-treatment');
    await flag({ variant, cohorts: ['pathfinder-learn-button-treatment'] });
    stop = await startHelpButtonExperiment();
    await settle();
    expect(learn()).toBeNull();
    expect(reportExperimentView).not.toHaveBeenCalled();
    expect(reportAppInteraction).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  }
);

it('shows attention only on the first treatment render even after leaving before timeout', async () => {
  await flag({ variant: 'treatment' });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('true');
  stop();
  mockSessionId = 'second';
  sessionStorage.clear();
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('false');
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
  expect(reportExperimentView).toHaveBeenCalledTimes(2);
  expect(
    mockPushEvent.mock.calls
      .filter(([name]) => name === 'pathfinder_help_button_presented')
      .map(([, properties]) => properties.attention)
  ).toEqual(['true', 'false']);
});

it('keeps a neutral treatment when local storage cannot be written', async () => {
  await flag({ variant: 'treatment' });
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  stop = await startHelpButtonExperiment();
  await settle();
  expect(learn()?.dataset.attention).toBe('false');
});

it.each(['control', 'treatment'])(
  'revalidates the real reader before SDK activation in a long-lived %s tab',
  async (variant) => {
    const originalFetch = global.fetch;
    const listeners = new Set<() => void>();
    mockFaro.metas.addListener.mockImplementation((fn) => listeners.add(fn));
    mockFaro.metas.removeListener.mockImplementation((fn) => listeners.delete(fn));
    mockUseReader = true;
    const lookup = jest
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ cohorts: [] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ cohorts: ['pathfinder-learn-button-treatment'] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ cohorts: [] }) });
    global.fetch = lookup;
    try {
      await flag({ variant, cohorts: ['pathfinder-learn-button-treatment'] });
      stop = await startHelpButtonExperiment();
      await settle();
      await settle();
      await settle();
      expect(reportExperimentView).toHaveBeenCalledTimes(1);
      expect(!!learn()).toBe(variant === 'treatment');
      jest.setSystemTime(Date.now() + 12 * 60 * 60 * 1000);
      mockSessionId = 'next-morning';
      listeners.forEach((fn) => fn());
      await settle();
      await settle();
      await settle();
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(learn()).toBeNull();
      expect(reportExperimentView).toHaveBeenCalledTimes(1);
      mockSessionId = 'later';
      listeners.forEach((fn) => fn());
      await settle();
      await settle();
      await settle();
      expect(reportExperimentView).toHaveBeenCalledTimes(2);
      expect(!!learn()).toBe(variant === 'treatment');
      if (variant === 'treatment') {
        expect(learn()?.dataset.attention).toBe('false');
        expect(
          mockPushEvent.mock.calls
            .filter(([name]) => name === 'pathfinder_help_button_presented')
            .map(([, properties]) => properties.attention)
        ).toEqual(['true', 'false']);
      }
      stop();
      stop = undefined;
      expect(listeners.size).toBe(0);
    } finally {
      global.fetch = originalFetch;
      mockUseReader = false;
      mockFaro.metas.addListener.mockReset();
      mockFaro.metas.removeListener.mockReset();
    }
  }
);

it('retains a settled button without attribution until a failed refresh recovers with an exclusion', async () => {
  const originalFetch = global.fetch;
  mockUseReader = true;
  const lookup = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ cohorts: [] }) })
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ cohorts: ['learn-test'] }) });
  global.fetch = lookup;
  try {
    await flag({ variant: 'treatment' });
    stop = await startHelpButtonExperiment();
    await jest.advanceTimersByTimeAsync(10000);
    const settled = learn();
    expect(settled?.dataset.attention).toBe('false');
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(learn()).toBe(settled);
    settled!.click();
    expect(sidebarState.openSidebar).toHaveBeenCalled();
    expect(mockPushEvent.mock.calls.map(([name]) => name)).not.toContain('pathfinder_help_button_clicked_toolbar');
    await jest.advanceTimersByTimeAsync(30000);
    document.dispatchEvent(new Event('visibilitychange'));
    await jest.advanceTimersByTimeAsync(500);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(learn()).toBeNull();
    expect(reportExperimentView).toHaveBeenCalledTimes(1);
  } finally {
    global.fetch = originalFetch;
    mockUseReader = false;
  }
});
