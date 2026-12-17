import { autoLaunchChannel, type AutoLaunchTutorialDetail } from '../../../global-state/auto-launch';
import { installAutoLaunchOnMount } from './auto-launch';

const mockSurfaceListeners = new Set<(surface: string) => void>();
jest.mock('../../../lib/telemetry/surface', () => ({
  onPathfinderSurfaceChange: (listener: (surface: string) => void) => {
    mockSurfaceListeners.add(listener);
    return () => mockSurfaceListeners.delete(listener);
  },
}));

const page = { url: 'bundled:onboarding', title: 'Onboarding', type: 'docs-page' as const };
const mount = () => window.dispatchEvent(new Event('pathfinder-sidebar-mounted'));
const close = () => mockSurfaceListeners.forEach((listener) => listener('closed'));
const request = {
  requestOpen: jest.fn(() => true),
  isEligible: jest.fn(() => true),
  delivered: jest.fn(),
  cancelled: jest.fn(),
};
const opened = jest.fn();
const receive = (item: AutoLaunchTutorialDetail) => {
  if (item.delivery?.claim()) {
    opened(item.url);
    item.delivery.complete(true);
  }
};
const cleanup: Array<() => void> = [];
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  request.isEligible.mockReturnValue(true);
});
afterEach(() => {
  cleanup.splice(0).forEach((fn) => fn());
  autoLaunchChannel.subscribe(() => {})();
  expect(mockSurfaceListeners.size).toBe(0);
  jest.useRealTimers();
});

it.each(['early', 'late'])('retries a lost startup event and delivers once to a %s listener', (timing) => {
  if (timing === 'early') {
    cleanup.push(autoLaunchChannel.subscribe(receive), autoLaunchChannel.subscribe(receive));
  }
  const pending = jest.fn();
  document.addEventListener('pathfinder-auto-launch-pending', pending);
  cleanup.push(installAutoLaunchOnMount(page, request));
  jest.advanceTimersByTime(750);
  expect(request.requestOpen).toHaveBeenCalledTimes(3);
  mount();
  document.dispatchEvent(new Event('pathfinder-panel-mounted'));
  document.removeEventListener('pathfinder-auto-launch-pending', pending);
  expect(pending).toHaveBeenCalledTimes(1);
  if (timing === 'late') {
    expect(request.delivered).not.toHaveBeenCalled();
    cleanup.push(autoLaunchChannel.subscribe(receive));
  }
  jest.advanceTimersByTime(30000);
  expect(opened).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenCalledWith(page.url);
  expect(request.delivered).toHaveBeenCalledTimes(1);
  expect(request.cancelled).not.toHaveBeenCalled();
  expect(request.requestOpen).toHaveBeenCalledTimes(3);
});

it.each(['cancel', 'closed', 'expired', 'ineligible'])('never replays a %s launch on manual open', (reason) => {
  const cancel = installAutoLaunchOnMount(page, request);
  cleanup.push(cancel);
  mount();
  if (reason === 'cancel') {
    cancel();
  }
  if (reason === 'closed') {
    close();
  }
  if (reason === 'expired') {
    jest.advanceTimersByTime(30000);
  }
  if (reason === 'ineligible') {
    request.isEligible.mockReturnValue(false);
  }
  mount();
  cleanup.push(autoLaunchChannel.subscribe(receive));
  expect(opened).not.toHaveBeenCalled();
  expect(request.delivered).not.toHaveBeenCalled();
  jest.runAllTimers();
  expect(request.cancelled).toHaveBeenCalledTimes(1);
});

it('expires an unmounted request and releases its reservation', () => {
  cleanup.push(installAutoLaunchOnMount(page, request));
  jest.advanceTimersByTime(30000);
  expect(request.cancelled).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
  cleanup.push(autoLaunchChannel.subscribe(receive));
  mount();
  expect(opened).not.toHaveBeenCalled();
});

it('cancels on an ineligible mount even if the next surface is eligible again', () => {
  cleanup.push(installAutoLaunchOnMount(page, request));
  request.isEligible.mockReturnValue(false);
  mount();
  expect(request.cancelled).toHaveBeenCalledTimes(1);
  request.isEligible.mockReturnValue(true);
  cleanup.push(autoLaunchChannel.subscribe(receive));
  mount();
  expect(opened).not.toHaveBeenCalled();
});
