import { act, renderHook } from '@testing-library/react';
import { useDrawerDodgeReturn } from './useDrawerDodgeReturn';
import { panelModeManager } from '../../global-state/panel-mode';
import { clearDrawerPopOut, getDrawerPopOutDock, recordDrawerPopOut } from '../../global-state/drawer-pop-out';

const VIEWPORT_WIDTH = 1200;
const DOCK = { left: 800, top: 40, right: 1200, bottom: 800 };

function addDrawer(left = 400, right = 1200): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'dialog');
  el.style.opacity = '1';
  el.getBoundingClientRect = () =>
    ({ left, top: 0, right, bottom: 800, width: right - left, height: 800, x: left, y: 0 }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

function signalModalChange() {
  act(() => {
    document.dispatchEvent(new CustomEvent('pathfinder-modal-state-changed'));
  });
}

describe('useDrawerDodgeReturn', () => {
  let transient: boolean;
  let mode: 'sidebar' | 'floating';
  const innerWidth = window.innerWidth;

  beforeEach(() => {
    transient = true;
    mode = 'floating';
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: VIEWPORT_WIDTH });
    jest.spyOn(panelModeManager, 'isTransient').mockImplementation(() => transient);
    jest.spyOn(panelModeManager, 'getMode').mockImplementation(() => mode);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: innerWidth });
    clearDrawerPopOut();
    document.body.innerHTML = '';
  });

  it('docks again, without persisting, once the drawer closes', () => {
    const drawer = addDrawer();
    recordDrawerPopOut(DOCK);
    const dock = jest.fn().mockResolvedValue(undefined);
    renderHook(() => useDrawerDodgeReturn(dock));

    signalModalChange();
    expect(dock).not.toHaveBeenCalled();

    drawer.remove();
    signalModalChange();
    expect(dock).toHaveBeenCalledWith(false, expect.any(Function));
    expect(getDrawerPopOutDock()).toBeNull();
  });

  it('gives the dock a recheck that fails once the learner picks a surface', () => {
    const drawer = addDrawer();
    recordDrawerPopOut(DOCK);
    const dock = jest.fn().mockResolvedValue(undefined);
    renderHook(() => useDrawerDodgeReturn(dock));

    drawer.remove();
    signalModalChange();
    const stillWanted = dock.mock.calls[0][1] as () => boolean;
    expect(stillWanted()).toBe(true);

    transient = false;
    expect(stillWanted()).toBe(false);
  });

  it('keeps waiting while a drawer widened to the left edge still covers the dock', () => {
    const drawer = addDrawer(0, 1200);
    recordDrawerPopOut(DOCK);
    const dock = jest.fn().mockResolvedValue(undefined);
    renderHook(() => useDrawerDodgeReturn(dock));

    signalModalChange();
    expect(dock).not.toHaveBeenCalled();
    expect(getDrawerPopOutDock()).toEqual(DOCK);

    drawer.remove();
    signalModalChange();
    expect(dock).toHaveBeenCalledTimes(1);
  });

  it('stays floating when the learner made a deliberate surface choice', () => {
    const drawer = addDrawer();
    recordDrawerPopOut(DOCK);
    const dock = jest.fn().mockResolvedValue(undefined);
    renderHook(() => useDrawerDodgeReturn(dock));

    transient = false;
    drawer.remove();
    signalModalChange();

    expect(dock).not.toHaveBeenCalled();
    expect(getDrawerPopOutDock()).toBeNull();
  });

  it('ignores floating sessions that a drawer did not start', () => {
    const dock = jest.fn().mockResolvedValue(undefined);
    renderHook(() => useDrawerDodgeReturn(dock));

    signalModalChange();

    expect(dock).not.toHaveBeenCalled();
  });

  it('keeps waiting when the viewport shrinks and the drawer still covers the dock', () => {
    recordDrawerPopOut(DOCK);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 });
    addDrawer(300, 700);
    const dock = jest.fn().mockResolvedValue(undefined);
    renderHook(() => useDrawerDodgeReturn(dock));

    signalModalChange();

    expect(dock).not.toHaveBeenCalled();
    expect(getDrawerPopOutDock()).toEqual({ left: 300, top: 40, right: 700, bottom: 800 });
  });

  it('keeps the pop-out record while the panel re-renders and drops it on unmount', () => {
    addDrawer();
    recordDrawerPopOut(DOCK);
    const { rerender, unmount } = renderHook(({ dock }) => useDrawerDodgeReturn(dock), {
      initialProps: { dock: jest.fn().mockResolvedValue(undefined) },
    });

    rerender({ dock: jest.fn().mockResolvedValue(undefined) });
    expect(getDrawerPopOutDock()).toEqual(DOCK);

    unmount();
    expect(getDrawerPopOutDock()).toBeNull();
  });
  it('docks on mount when the drawer closed before the floating panel started watching', () => {
    recordDrawerPopOut(DOCK);
    const dock = jest.fn().mockResolvedValue(undefined);
    renderHook(() => useDrawerDodgeReturn(dock));

    expect(dock).toHaveBeenCalledWith(false, expect.any(Function));
    expect(getDrawerPopOutDock()).toBeNull();
  });
});
