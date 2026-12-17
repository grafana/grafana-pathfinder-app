/**
 * Tests for sidebar-auto-open — the config-driven auto-open extracted from the
 * retired experiment orchestrator. Covers setupConfigAutoOpen: opt-in gating,
 * sidebar-in-use guard, and the onboarding-flow deferral.
 */

jest.mock('../plugin.json', () => ({
  id: 'grafana-pathfinder-app',
}));

const mockPublish = jest.fn();
const mockGetLocation = jest.fn().mockReturnValue({ pathname: '/dashboards' });
const mockUnlisten = jest.fn();
const mockHistoryListen = jest.fn((_handler: () => void) => mockUnlisten);

jest.mock('@grafana/runtime', () => ({
  getAppEvents: () => ({ publish: mockPublish }),
  locationService: {
    getLocation: () => mockGetLocation(),
    getHistory: () => ({ listen: mockHistoryListen }),
  },
}));

const mockSetPendingOpenSource = jest.fn();
jest.mock('../global-state/sidebar', () => ({
  sidebarState: {
    setPendingOpenSource: (source: string, action: string) => mockSetPendingOpenSource(source, action),
  },
}));

const mockIsExtensionSidebarInUse = jest.fn().mockReturnValue(false);
jest.mock('../lib/storage/extension-sidebar', () => ({
  isExtensionSidebarInUse: () => mockIsExtensionSidebarInUse(),
}));

jest.mock('./openfeature', () => ({
  getFeatureFlagValue: jest.fn().mockReturnValue(false),
}));

import { kioskState } from '../global-state/kiosk';
import { setupConfigAutoOpen, attemptAutoOpen, tryAutoOpenNow } from './sidebar-auto-open';

const ONBOARDING_PATH = '/a/grafana-setupguide-app/onboarding-flow';

describe('setupConfigAutoOpen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    kioskState.set(null);
    window.history.replaceState({}, '', '/');
    jest.useFakeTimers();
    mockIsExtensionSidebarInUse.mockReturnValue(false);
    mockGetLocation.mockReturnValue({ pathname: '/dashboards' });
    mockHistoryListen.mockReturnValue(mockUnlisten);
    delete (window as any).__pathfinderAutoOpenUnlisten;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('publishes a zero-delay auto-open synchronously at the checked trigger', () => {
    const shouldOpen = jest.fn(() => true);
    attemptAutoOpen(0, shouldOpen);
    expect(shouldOpen).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    jest.runAllTimers();
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it('does not publish a zero-delay auto-open when final eligibility fails', () => {
    attemptAutoOpen(0, () => false);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('only confirms an immediate open when publication succeeds', () => {
    expect(tryAutoOpenNow(() => false)).toBe(false);
    window.history.replaceState({}, '', '/?pathfinderKiosk=1');
    expect(tryAutoOpenNow(() => true)).toBe(false);
    expect(mockPublish).not.toHaveBeenCalled();
    window.history.replaceState({}, '', '/');
    mockPublish.mockImplementationOnce(() => {
      throw new Error('sidebar unavailable');
    });
    expect(tryAutoOpenNow(() => true)).toBe(false);
    expect(tryAutoOpenNow(() => true)).toBe(true);
    expect(mockPublish).toHaveBeenCalledTimes(2);
  });

  it('opens the sidebar when openPanelOnLaunch is set', () => {
    setupConfigAutoOpen({
      currentPath: '/dashboards',
      featureFlagEnabled: false,
      pluginConfig: { openPanelOnLaunch: true },
    });

    expect(mockSetPendingOpenSource).toHaveBeenCalledWith('auto_open', 'auto_open');
    jest.runAllTimers();
    expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-extension-sidebar' }));
  });

  it('opens the sidebar when the auto-open feature flag is enabled', () => {
    setupConfigAutoOpen({ currentPath: '/dashboards', featureFlagEnabled: true, pluginConfig: {} });

    expect(mockSetPendingOpenSource).toHaveBeenCalledWith('auto_open', 'auto_open');
    jest.runAllTimers();
    expect(mockPublish).toHaveBeenCalled();
  });

  it('is a no-op when neither the flag nor the config opt in', () => {
    setupConfigAutoOpen({
      currentPath: '/dashboards',
      featureFlagEnabled: false,
      pluginConfig: { openPanelOnLaunch: false },
    });

    jest.runAllTimers();
    expect(mockSetPendingOpenSource).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('does not steal the sidebar when another plugin owns it', () => {
    mockIsExtensionSidebarInUse.mockReturnValue(true);

    setupConfigAutoOpen({ currentPath: '/dashboards', featureFlagEnabled: true, pluginConfig: {} });

    jest.runAllTimers();
    expect(mockSetPendingOpenSource).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('defers on the onboarding flow and opens after navigating away', () => {
    setupConfigAutoOpen({ currentPath: ONBOARDING_PATH, featureFlagEnabled: true, pluginConfig: {} });

    // No immediate open; a nav listener is armed instead.
    expect(mockSetPendingOpenSource).not.toHaveBeenCalled();
    expect(mockHistoryListen).toHaveBeenCalledTimes(1);

    // Simulate SPA navigation away from the onboarding flow.
    const handler = mockHistoryListen.mock.calls[0]![0];
    mockGetLocation.mockReturnValue({ pathname: '/dashboards' });
    handler();

    expect(mockSetPendingOpenSource).toHaveBeenCalledWith('auto_open', 'auto_open');
    jest.runAllTimers();
    expect(mockPublish).toHaveBeenCalled();
  });
  it('suppresses a pending auto-open when a kiosk URL arrives before the timer', () => {
    attemptAutoOpen();
    window.history.replaceState({}, '', '/?pathfinderKiosk=1');
    jest.runAllTimers();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('suppresses auto-open for an already-open kiosk', () => {
    kioskState.set({ source: 'sidebar' });
    attemptAutoOpen();
    jest.runAllTimers();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('lets a document link take precedence over a kiosk URL', () => {
    window.history.replaceState({}, '', '/?pathfinderKiosk=1&doc=bundled:welcome');
    attemptAutoOpen();
    jest.runAllTimers();
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });
});

describe('scheduled auto-open cancellation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    kioskState.set(null);
    window.history.replaceState({}, '', '/');
  });
  afterEach(() => jest.useRealTimers());
  it('rechecks eligibility before a scheduled auto-open', () => {
    let eligible = true;
    attemptAutoOpen(200, () => eligible);
    eligible = false;
    jest.advanceTimersByTime(200);
    expect(mockPublish).not.toHaveBeenCalled();
  });
  it('cancels the scheduled open during teardown', () => {
    const cancel = attemptAutoOpen();
    cancel();
    jest.runAllTimers();
    expect(mockPublish).not.toHaveBeenCalled();
  });
});
