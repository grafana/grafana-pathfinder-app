const mockSurfaceListeners = new Set<(surface: string) => void>();
jest.mock('../../../lib/telemetry/surface', () => ({
  onPathfinderSurfaceChange: (listener: (surface: string) => void) => {
    mockSurfaceListeners.add(listener);
    return () => mockSurfaceListeners.delete(listener);
  },
}));
const mockGetIsSidebarMounted = jest.fn();
jest.mock('../../../global-state/sidebar', () => ({
  sidebarState: { getIsSidebarMounted: () => mockGetIsSidebarMounted() },
}));

import { autoLaunchChannel, resetAutoLaunchDelivered } from '../../../global-state/auto-launch';
import { installAutoLaunchOnMount } from './auto-launch';

const DOC_PAGE = { url: 'bundled:onboarding', title: 'Onboarding', type: 'docs-page' as const };

describe('installAutoLaunchOnMount', () => {
  const unsubscribers: Array<() => void> = [];

  beforeEach(() => {
    resetAutoLaunchDelivered();
    jest.useFakeTimers();
    // Drain mount listeners and latched values left by earlier tests.
    window.dispatchEvent(new Event('pathfinder-sidebar-mounted'));
    document.dispatchEvent(new Event('pathfinder-panel-mounted'));
    jest.runAllTimers();
    autoLaunchChannel.subscribe(() => {})();
    mockGetIsSidebarMounted.mockReturnValue(false);
  });

  afterEach(() => {
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
    jest.useRealTimers();
  });

  function capture(): jest.Mock {
    const handler = jest.fn();
    unsubscribers.push(autoLaunchChannel.subscribe(handler));
    return handler;
  }

  function mount(event: 'sidebar' | 'panel') {
    mockGetIsSidebarMounted.mockReturnValue(true);
    if (event === 'sidebar') {
      window.dispatchEvent(new Event('pathfinder-sidebar-mounted'));
    } else {
      document.dispatchEvent(new Event('pathfinder-panel-mounted'));
    }
  }

  it.each(['sidebar', 'panel'] as const)('emits the guide once the %s mounts', (surface) => {
    const handler = capture();
    installAutoLaunchOnMount(DOC_PAGE);
    mount(surface);
    jest.advanceTimersByTime(500);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toEqual({ ...DOC_PAGE, source: 'auto_open_guide_experiment' });
  });

  it('dispatches immediately when a surface is already mounted', () => {
    mockGetIsSidebarMounted.mockReturnValue(true);
    const handler = capture();
    installAutoLaunchOnMount(DOC_PAGE);
    jest.advanceTimersByTime(500);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('emits once when both surfaces mount', () => {
    const handler = capture();
    installAutoLaunchOnMount(DOC_PAGE);
    mount('sidebar');
    mount('panel');
    jest.advanceTimersByTime(500);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('skips the emit when the surface unmounts before the delay ends', () => {
    const handler = capture();
    installAutoLaunchOnMount(DOC_PAGE);
    mount('sidebar');
    mockGetIsSidebarMounted.mockReturnValue(false);
    jest.advanceTimersByTime(500);

    expect(handler).not.toHaveBeenCalled();
  });

  it('signals a pending auto-launch synchronously on mount', () => {
    const pending = jest.fn();
    document.addEventListener('pathfinder-auto-launch-pending', pending);
    installAutoLaunchOnMount(DOC_PAGE);
    mount('sidebar');
    document.removeEventListener('pathfinder-auto-launch-pending', pending);

    expect(pending).toHaveBeenCalledTimes(1);
  });
  it('does not replay a canceled launch on a later manual mount', () => {
    const handler = capture();
    const cancel = installAutoLaunchOnMount(DOC_PAGE);
    cancel();
    mount('sidebar');
    jest.runAllTimers();
    expect(handler).not.toHaveBeenCalled();
  });
  it('yields to a guide another producer delivered moments earlier, and not to an older one', () => {
    const first = capture();
    installAutoLaunchOnMount(DOC_PAGE);
    mount('sidebar');
    jest.runAllTimers();
    expect(first).toHaveBeenCalledTimes(1);

    const second = capture();
    installAutoLaunchOnMount({ ...DOC_PAGE, url: 'bundled:second' });
    mount('panel');
    jest.runAllTimers();
    expect(second).not.toHaveBeenCalled();

    // Past the debounce window the channel accepts a later launch again.
    jest.setSystemTime(Date.now() + 5000);
    const third = capture();
    installAutoLaunchOnMount({ ...DOC_PAGE, url: 'bundled:third' });
    mockGetIsSidebarMounted.mockReturnValue(true);
    window.dispatchEvent(new Event('pathfinder-sidebar-mounted'));
    jest.advanceTimersByTime(600);
    expect(third).toHaveBeenCalledTimes(1);
  });
  it('yields to a guide another producer already delivered on this page load', () => {
    const first = capture();
    installAutoLaunchOnMount(DOC_PAGE);
    mount('sidebar');
    jest.runAllTimers();
    expect(first).toHaveBeenCalledTimes(1);

    const second = capture();
    const onLaunch = jest.fn();
    installAutoLaunchOnMount({ ...DOC_PAGE, url: 'bundled:second' }, () => true, { onLaunch });
    mount('panel');
    jest.runAllTimers();
    expect(second).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
  });
  it('reports the launch once, only when the guide is delivered', () => {
    const handler = capture();
    const onLaunch = jest.fn();
    installAutoLaunchOnMount(DOC_PAGE, () => true, { onLaunch });
    mount('sidebar');
    expect(onLaunch).not.toHaveBeenCalled();
    jest.runAllTimers();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(onLaunch).toHaveBeenCalledTimes(1);
  });
  it('rechecks eligibility after the surface mounts, before guide delivery', () => {
    const handler = capture();
    let eligible = true;
    installAutoLaunchOnMount(DOC_PAGE, () => eligible);
    mount('sidebar');
    eligible = false;
    jest.runAllTimers();
    expect(handler).not.toHaveBeenCalled();
  });
  it('does not replay on a manual reopen after dismissal during the delivery delay', () => {
    const handler = capture();
    installAutoLaunchOnMount(DOC_PAGE);
    mount('sidebar');
    jest.advanceTimersByTime(100);
    mockGetIsSidebarMounted.mockReturnValue(false);
    mockSurfaceListeners.forEach((listener) => listener('closed'));
    mount('sidebar');
    jest.runAllTimers();
    expect(handler).not.toHaveBeenCalled();
    expect(mockSurfaceListeners.size).toBe(0);
  });
});
