import { act, renderHook } from '@testing-library/react';
import { useDrawerDodge } from './useDrawerDodge';
import { panelModeManager } from '../../../global-state/panel-mode';
import { clearDrawerPopOut, getDrawerPopOutDock } from '../../../global-state/drawer-pop-out';
import { GlobalInteractionBlocker, stopModalWatch } from '../../../interactive-engine';

const VIEWPORT_WIDTH = 1200;
const DOCK = { left: 800, top: 40, width: 400, height: 760 };

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function addOverlay(left: number, width: number): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'dialog');
  el.style.opacity = '1';
  el.getBoundingClientRect = () => rectOf(left, 0, width, 800);
  document.body.appendChild(el);
  return el;
}

function makeModel(activeTab: { id: string; type?: string; baseUrl?: string } | null) {
  const saveTabsToStorage = jest.fn().mockResolvedValue(undefined);
  return {
    model: {
      state: { tabs: activeTab ? [activeTab] : [], activeTabId: activeTab?.id ?? '' },
      saveTabsToStorage,
    } as any,
    saveTabsToStorage,
  };
}

function renderDock(model: any, isSessionActive = false) {
  const root = document.createElement('div');
  root.getBoundingClientRect = () => rectOf(DOCK.left, DOCK.top, DOCK.width, DOCK.height);
  document.body.appendChild(root);
  return renderHook(({ sessionActive }) => useDrawerDodge(model, { current: root }, sessionActive), {
    initialProps: { sessionActive: isSessionActive },
  });
}

async function signalModalChange() {
  await act(async () => {
    document.dispatchEvent(new CustomEvent('pathfinder-modal-state-changed'));
    await Promise.resolve();
    await Promise.resolve();
  });
}

const GUIDE_TAB = { id: 'guide', type: 'docs', baseUrl: '/docs/guide' };

describe('useDrawerDodge', () => {
  let mode: 'sidebar' | 'floating';
  let setModeTransient: jest.SpyInstance;
  const innerWidth = window.innerWidth;

  beforeEach(() => {
    mode = 'sidebar';
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: VIEWPORT_WIDTH });
    jest.spyOn(panelModeManager, 'getMode').mockImplementation(() => mode);
    setModeTransient = jest.spyOn(panelModeManager, 'setModeTransient').mockImplementation(() => {
      mode = 'floating';
    });
    jest.spyOn(panelModeManager, 'setModePersisted').mockImplementation(() => {});
    jest.spyOn(panelModeManager, 'setPanelGeometry').mockImplementation(() => {});
  });

  afterEach(() => {
    GlobalInteractionBlocker.getInstance().forceUnblock();
    jest.restoreAllMocks();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: innerWidth });
    for (let i = 0; i < 5; i++) {
      stopModalWatch();
    }
    clearDrawerPopOut();
    document.body.innerHTML = '';
  });

  it('pops a docked guide out, without persisting, when a drawer opens over it', async () => {
    const { model, saveTabsToStorage } = makeModel(GUIDE_TAB);
    renderDock(model);

    addOverlay(400, 800);
    await signalModalChange();

    expect(saveTabsToStorage).toHaveBeenCalledTimes(1);
    expect(setModeTransient).toHaveBeenCalledWith('floating');
    expect(panelModeManager.setModePersisted).not.toHaveBeenCalled();
    expect(panelModeManager.setPanelGeometry).not.toHaveBeenCalled();
    expect(getDrawerPopOutDock()).toEqual({ left: 800, top: 40, right: 1200, bottom: 800 });
  });

  describe('while a step runs by itself', () => {
    const blocker = GlobalInteractionBlocker.getInstance();
    const startRun = () => blocker.startSectionBlocking('save', { targetAction: 'multistep' } as never);
    const endRun = () =>
      act(async () => {
        blocker.stopSectionBlocking('save');
        await Promise.resolve();
        await Promise.resolve();
      });

    it('leaves the guide in place, so the step can finish in the drawer it opened', async () => {
      const { model } = makeModel(GUIDE_TAB);
      renderDock(model);
      startRun();

      const drawer = addOverlay(400, 800);
      await signalModalChange();
      drawer.remove();
      await endRun();

      expect(setModeTransient).not.toHaveBeenCalled();
    });

    it('pops the guide out when the run ends with the drawer still open', async () => {
      const { model } = makeModel(GUIDE_TAB);
      renderDock(model);
      startRun();
      addOverlay(400, 800);
      await signalModalChange();
      expect(setModeTransient).not.toHaveBeenCalled();

      await endRun();

      expect(setModeTransient).toHaveBeenCalledWith('floating');
    });

    it('stays put while the section waits for the reader, and pops out once it ends', async () => {
      const { model } = makeModel(GUIDE_TAB);
      renderDock(model);
      startRun();
      addOverlay(400, 800);
      await signalModalChange();

      await act(async () => blocker.stopSectionBlocking('save', { runContinues: true }));
      await signalModalChange();
      expect(blocker.isSectionBlocking()).toBe(false);
      expect(setModeTransient).not.toHaveBeenCalled();

      // The step the reader finishes can be a multistep with a run of its own.
      blocker.startSectionBlocking('step', { targetAction: 'multistep' } as never);
      await act(async () => blocker.stopSectionBlocking('step'));
      expect(setModeTransient).not.toHaveBeenCalled();

      await endRun();
      expect(setModeTransient).toHaveBeenCalledTimes(1);
    });

    it('pops out after a run that started while the tabs were saving', async () => {
      let finishSave = () => {};
      const { model } = makeModel(GUIDE_TAB);
      model.saveTabsToStorage.mockReturnValueOnce(new Promise<void>((resolve) => (finishSave = resolve)));
      renderDock(model);
      addOverlay(400, 800);
      await signalModalChange();

      startRun();
      await act(async () => finishSave());
      expect(setModeTransient).not.toHaveBeenCalled();

      await endRun();
      expect(setModeTransient).toHaveBeenCalledTimes(1);
    });
  });

  it('ignores a centered dialog that overlaps the dock', async () => {
    const { model } = makeModel(GUIDE_TAB);
    renderDock(model);

    addOverlay(300, 600);
    await signalModalChange();

    expect(setModeTransient).not.toHaveBeenCalled();
  });

  it('ignores a full-width overlay', async () => {
    const { model } = makeModel(GUIDE_TAB);
    renderDock(model);

    addOverlay(0, VIEWPORT_WIDTH);
    await signalModalChange();

    expect(setModeTransient).not.toHaveBeenCalled();
  });

  it('ignores a drawer that does not reach the dock', async () => {
    const { model } = makeModel(GUIDE_TAB);
    const root = document.createElement('div');
    root.getBoundingClientRect = () => rectOf(0, 0, 300, 800);
    renderHook(() => useDrawerDodge(model, { current: root }, false));

    addOverlay(800, 400);
    await signalModalChange();

    expect(setModeTransient).not.toHaveBeenCalled();
  });

  it('stays docked when the dock opens under a drawer that is already open, as after a manual re-dock', async () => {
    addOverlay(400, 800);
    const { model } = makeModel(GUIDE_TAB);
    renderDock(model);

    await signalModalChange();

    expect(setModeTransient).not.toHaveBeenCalled();
  });

  it('pops out again for the next drawer after the first one closes', async () => {
    addOverlay(400, 800);
    const { model } = makeModel(GUIDE_TAB);
    renderDock(model);

    document.body.querySelector('[role="dialog"]')?.remove();
    await signalModalChange();
    addOverlay(400, 800);
    await signalModalChange();

    expect(setModeTransient).toHaveBeenCalledTimes(1);
  });

  it('does not pop out when the sidebar unmounts while the tabs are saving', async () => {
    let finishSave = () => {};
    const { model } = makeModel(GUIDE_TAB);
    model.saveTabsToStorage.mockReturnValue(new Promise<void>((resolve) => (finishSave = resolve)));
    const { unmount } = renderDock(model);

    addOverlay(400, 800);
    await signalModalChange();
    unmount();
    await act(async () => finishSave());

    expect(setModeTransient).not.toHaveBeenCalled();
    expect(getDrawerPopOutDock()).toBeNull();
  });

  it('does nothing when no guide is open', async () => {
    const { model, saveTabsToStorage } = makeModel({ id: 'recommendations', type: 'recommendations' });
    renderDock(model);

    addOverlay(400, 800);
    await signalModalChange();

    expect(saveTabsToStorage).not.toHaveBeenCalled();
    expect(setModeTransient).not.toHaveBeenCalled();
  });

  it('does nothing outside the docked sidebar', async () => {
    mode = 'floating';
    const { model } = makeModel(GUIDE_TAB);
    renderDock(model);

    addOverlay(400, 800);
    await signalModalChange();

    expect(setModeTransient).not.toHaveBeenCalled();
  });
  it('stays docked during a live session, whose provider lives only in the sidebar', async () => {
    const { model, saveTabsToStorage } = makeModel(GUIDE_TAB);
    renderDock(model, true);

    addOverlay(400, 800);
    await signalModalChange();

    expect(saveTabsToStorage).not.toHaveBeenCalled();
    expect(setModeTransient).not.toHaveBeenCalled();
    expect(getDrawerPopOutDock()).toBeNull();
  });

  it('does not pop out when a live session starts while the tabs are saving', async () => {
    let finishSave = () => {};
    const { model } = makeModel(GUIDE_TAB);
    model.saveTabsToStorage.mockReturnValue(new Promise<void>((resolve) => (finishSave = resolve)));
    const { rerender } = renderDock(model);

    addOverlay(400, 800);
    await signalModalChange();
    rerender({ sessionActive: true });
    await act(async () => finishSave());

    expect(setModeTransient).not.toHaveBeenCalled();
    expect(getDrawerPopOutDock()).toBeNull();
  });

  it('pops out for the next drawer once the live session ends', async () => {
    const { model } = makeModel(GUIDE_TAB);
    const { rerender } = renderDock(model, true);

    addOverlay(400, 800);
    await signalModalChange();
    rerender({ sessionActive: false });
    await signalModalChange();
    expect(setModeTransient).not.toHaveBeenCalled();

    document.body.querySelector('[role="dialog"]')?.remove();
    await signalModalChange();
    addOverlay(400, 800);
    await signalModalChange();

    expect(setModeTransient).toHaveBeenCalledTimes(1);
  });
});
