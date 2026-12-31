/**
 * Full-screen handoff coverage lives here so the hook is exercised with the
 * real panel-mode timing. This suite covers the handoff event payload, the
 * cancellation signal applied to the handler data, and failed outcomes.
 */

import { renderHook, act } from '@testing-library/react';
import { useInteractiveElements } from './interactive.hook';
import { REQUEST_SIDEBAR_HANDOFF_EVENT } from '../lib/event-names';

jest.mock('../lib/faro', () => ({
  withFaroUserAction: jest.fn((_name: string, _attributes: unknown, work: () => unknown) => work()),
  USER_ACTION_TIMEOUT_LONG_MS: 600000,
}));

const publishMock = jest.fn();
jest.mock('@grafana/runtime', () => ({
  getAppEvents: () => ({ publish: publishMock }),
  locationService: { push: jest.fn() },
}));

// global-state/panel-mode is intentionally NOT mocked here — this suite needs
// its real requestSidebarHandoffAndWait timing.

jest.mock('../requirements-manager', () => {
  const checkRequirements = jest.fn();
  const checkPostconditions = jest.fn();
  return {
    checkRequirements,
    checkPostconditions,
    useGuideRequirements: () => ({ checkRequirements, checkPostconditions }),
    RequirementsCheckOptions: jest.fn(),
  };
});

// Records when the (mocked) handler actually runs, so ordering against the
// real handoff timing can be asserted.
const handlerCallOrder: string[] = [];
jest.mock('./action-handlers', () => ({
  FocusHandler: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ outcome: 'ok' }),
  })),
  ButtonHandler: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockImplementation(async () => {
      handlerCallOrder.push('handler-executed');
      return { outcome: 'ok' };
    }),
  })),
  NavigateHandler: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ outcome: 'ok' }),
  })),
  FormFillHandler: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ outcome: 'ok' }),
  })),
  HoverHandler: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ outcome: 'ok' }),
  })),
  GuidedHandler: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ outcome: 'ok' }),
    executeGuidedStep: jest.fn().mockResolvedValue('completed'),
    cancel: jest.fn(),
  })),
  PopoutHandler: jest.requireActual('./action-handlers/popout-handler').PopoutHandler,
}));

jest.mock('./interactive-state-manager', () => ({
  InteractiveStateManager: jest.fn().mockImplementation(() => ({
    setState: jest.fn(),
    handleError: jest.fn(),
  })),
}));

jest.mock('./navigation-manager', () => ({
  dismissReaderHighlight: jest.fn(),
  NavigationManager: jest.fn().mockImplementation(() => ({
    ensureNavigationOpen: jest.fn().mockResolvedValue(undefined),
    ensureElementVisible: jest.fn().mockResolvedValue(undefined),
    highlight: jest.fn().mockResolvedValue(undefined),
    fixNavigationRequirements: jest.fn().mockResolvedValue(undefined),
    openAndDockNavigation: jest.fn().mockResolvedValue(undefined),
    clearOwnedHighlights: jest.fn(),
  })),
}));

jest.mock('../lib/dom', () => ({
  extractInteractiveDataFromElement: jest.fn(),
  findButtonByText: jest.fn().mockReturnValue([]),
  querySelectorAllEnhanced: jest.fn().mockReturnValue({ elements: [], usedFallback: false, originalSelector: '' }),
  resolveSelector: jest.fn((selector: string) => selector),
}));

describe('executeInteractiveAction composed with the real requestSidebarHandoffAndWait timing', () => {
  let containerRef: React.RefObject<HTMLDivElement>;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    handlerCallOrder.length = 0;
    publishMock.mockClear();
    // panelModeManager reads/writes localStorage directly (StorageKeys.PANEL_MODE).
    localStorage.clear();
    localStorage.setItem('grafana-pathfinder-app-panel-mode', 'fullscreen');
    containerRef = { current: document.createElement('div') };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not run the handler until pathfinder-sidebar-mounted fires and the settle delay elapses', async () => {
    const { result } = renderHook(() => useInteractiveElements({ containerRef }));
    const handoffListener = jest.fn();
    document.addEventListener(REQUEST_SIDEBAR_HANDOFF_EVENT, handoffListener as EventListener);

    let executePromise!: Promise<unknown>;
    act(() => {
      executePromise = result.current.executeInteractiveAction({
        targetAction: 'button',
        refTarget: 'test-target',
        buttonType: 'do',
        fullScreenFallbackLocation: '/connections',
      });
    });

    // Flush the microtask that registers the pathfinder-sidebar-mounted listener.
    await Promise.resolve();
    expect(handlerCallOrder).toEqual([]);

    window.dispatchEvent(new CustomEvent('pathfinder-sidebar-mounted'));
    // Settle delay (300ms) hasn't elapsed yet — handler still must not run.
    await act(async () => {
      jest.advanceTimersByTime(200);
    });
    expect(handlerCallOrder).toEqual([]);

    await act(async () => {
      jest.advanceTimersByTime(200);
    });
    await executePromise;
    document.removeEventListener(REQUEST_SIDEBAR_HANDOFF_EVENT, handoffListener as EventListener);

    expect(handlerCallOrder).toEqual(['handler-executed']);
    expect(handoffListener).toHaveBeenCalledTimes(1);
    expect((handoffListener.mock.calls[0]![0] as CustomEvent).detail).toEqual({ targetPath: '/connections' });

    const { ButtonHandler } = require('./action-handlers');
    const buttonHandlerInstance = ButtonHandler.mock.results.at(-1)!.value;
    expect(buttonHandlerInstance.execute.mock.calls[0]![0].signal.aborted).toBe(false);
  });

  it('falls through to the handler via the safety timeout when the mount event never fires', async () => {
    const { result } = renderHook(() => useInteractiveElements({ containerRef }));

    let executePromise!: Promise<unknown>;
    act(() => {
      executePromise = result.current.executeInteractiveAction({
        targetAction: 'button',
        refTarget: 'test-target',
        buttonType: 'do',
      });
    });

    await Promise.resolve();
    expect(handlerCallOrder).toEqual([]);

    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    await executePromise;

    expect(handlerCallOrder).toEqual(['handler-executed']);
  });

  it.each([
    ['floating', 'pathfinder-request-pop-out'],
    ['sidebar', 'pathfinder-request-dock'],
  ])('completes a real popout to %s when its mode event unmounts the host', async (targetValue, event) => {
    localStorage.setItem('grafana-pathfinder-app-panel-mode', 'sidebar');
    const { result, unmount } = renderHook(() => useInteractiveElements({ containerRef }));
    document.addEventListener(event, unmount, { once: true });
    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.executeInteractiveAction({ targetAction: 'popout', refTarget: '', targetValue });
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(await pending).toBe('ok');
    const { InteractiveStateManager } = require('./interactive-state-manager');
    expect(InteractiveStateManager.mock.results.at(-1)!.value.setState).toHaveBeenCalledWith(
      expect.objectContaining({ targetAction: 'popout', targetValue }),
      'completed'
    );
  });

  it('returns error when a handler reports a missing target', async () => {
    localStorage.setItem('grafana-pathfinder-app-panel-mode', 'sidebar');
    const { ButtonHandler } = require('./action-handlers');
    ButtonHandler.mockImplementationOnce(() => ({
      execute: jest.fn().mockResolvedValue({ outcome: 'error', reason: 'target_missing' }),
    }));
    const { result } = renderHook(() => useInteractiveElements({ containerRef }));

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.executeInteractiveAction({
        targetAction: 'button',
        refTarget: 'test-target',
        buttonType: 'do',
      });
    });

    expect(outcome).toBe('error');
  });

  it('keeps a sidebar handoff alive when docking unmounts its original host', async () => {
    const { result, unmount } = renderHook(() => useInteractiveElements({ containerRef }));
    const pending = result.current.executeInteractiveAction({ targetAction: 'button', refTarget: 'test-target' });
    await Promise.resolve();
    unmount();
    window.dispatchEvent(new CustomEvent('pathfinder-sidebar-mounted'));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(400);
    });
    expect(await pending).toBe('ok');
    const { ButtonHandler } = require('./action-handlers');
    expect(ButtonHandler.mock.results.at(-1)!.value.execute.mock.calls[0]![0].signal.aborted).toBe(false);
  });

  it('forwards openGuide to the navigate handler through executeInteractiveAction', async () => {
    localStorage.setItem('grafana-pathfinder-app-panel-mode', 'sidebar');
    const { result } = renderHook(() => useInteractiveElements({ containerRef }));

    await act(async () => {
      await result.current.executeInteractiveAction({
        targetAction: 'navigate',
        refTarget: '/dashboards',
        openGuide: 'bundled:destination-guide',
      });
    });

    const { NavigateHandler } = require('./action-handlers');
    const navigateHandlerInstance = NavigateHandler.mock.results.at(-1)!.value;
    expect(navigateHandlerInstance.execute).toHaveBeenCalledWith(
      expect.objectContaining({ openGuide: 'bundled:destination-guide' }),
      true
    );
  });
});
