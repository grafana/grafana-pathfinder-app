import { dockFloatingPanel } from './dock-floating-panel';
import { panelModeManager } from '../../global-state/panel-mode';
import { sidebarState } from '../../global-state/sidebar';
import { StorageKeys } from '../../lib/storage-keys';

jest.mock('@grafana/runtime', () => ({
  getAppEvents: () => ({ publish: jest.fn() }),
}));
jest.mock('../../lib/telemetry/bridge', () => ({ pushFaroUserAction: jest.fn() }));

describe('dockFloatingPanel', () => {
  let saveTabs: jest.Mock;

  beforeEach(() => {
    localStorage.clear();
    saveTabs = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(sidebarState, 'openSidebar').mockImplementation(() => {});
    jest.spyOn(sidebarState, 'setPendingOpenSource').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    panelModeManager.setModePersisted('sidebar');
    localStorage.clear();
  });

  it('docks a panel the learner popped out by hand, for every programmatic dock request', async () => {
    panelModeManager.setModePersisted('floating');
    expect(panelModeManager.isTransient()).toBe(false);

    await expect(dockFloatingPanel({ saveTabs, persist: false })).resolves.toBe(true);

    expect(saveTabs).toHaveBeenCalledTimes(1);
    expect(panelModeManager.getMode()).toBe('sidebar');
    expect(sidebarState.openSidebar).toHaveBeenCalledWith('Interactive learning');
  });

  it('persists the sidebar for the dock pill', async () => {
    panelModeManager.setModeTransient('floating');

    await dockFloatingPanel({ saveTabs, persist: true });

    expect(panelModeManager.isTransient()).toBe(false);
    expect(localStorage.getItem(StorageKeys.PANEL_MODE)).toBe('sidebar');
  });

  it('skips the dock when the recheck fails after the save', async () => {
    panelModeManager.setModeTransient('floating');
    saveTabs.mockImplementation(async () => {
      panelModeManager.setModePersisted('floating');
    });
    const stillWanted = () => panelModeManager.isTransient() && panelModeManager.getMode() === 'floating';

    await expect(dockFloatingPanel({ saveTabs, persist: false, stillWanted })).resolves.toBe(false);

    expect(panelModeManager.getMode()).toBe('floating');
    expect(sidebarState.openSidebar).not.toHaveBeenCalled();
  });

  it('docks the drawer return while the transient session holds', async () => {
    panelModeManager.setModeTransient('floating');
    const stillWanted = () => panelModeManager.isTransient() && panelModeManager.getMode() === 'floating';

    await expect(dockFloatingPanel({ saveTabs, persist: false, stillWanted })).resolves.toBe(true);

    expect(panelModeManager.getMode()).toBe('sidebar');
    expect(localStorage.getItem(StorageKeys.PANEL_MODE)).toBeNull();
  });
});
