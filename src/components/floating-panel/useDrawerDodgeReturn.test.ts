import { act, renderHook } from '@testing-library/react';
import { useDrawerDodgeReturn } from './useDrawerDodgeReturn';
import { panelModeManager } from '../../global-state/panel-mode';
import { clearDrawerPopOut, getDrawerPopOutDock, recordDrawerPopOut } from '../../global-state/drawer-pop-out';

const VIEWPORT_WIDTH = 1200;
const DOCK = { left: 800, top: 40, right: 1200, bottom: 800 };

function addDrawer(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'dialog');
  el.style.opacity = '1';
  el.getBoundingClientRect = () =>
    ({ left: 400, top: 0, right: 1200, bottom: 800, width: 800, height: 800, x: 400, y: 0 }) as DOMRect;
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
    expect(dock).toHaveBeenCalledWith(false);
    expect(getDrawerPopOutDock()).toBeNull();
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
});
