import { panelModeManager } from '../../global-state/panel-mode';
import { sidebarState } from '../../global-state/sidebar';

export interface DockFloatingPanelOptions {
  saveTabs: () => Promise<void>;
  /** The dock pill adopts the sidebar; programmatic docks leave the stored mode alone. */
  persist: boolean;
  /**
   * Checked again after the tab save. Only the drawer return passes one, so a
   * surface the learner picks during the save wins over the automatic return.
   */
  stillWanted?: () => boolean;
}

/** Moves the floating panel back into the sidebar. Resolves to whether it docked. */
export async function dockFloatingPanel({
  saveTabs,
  persist,
  stillWanted,
}: DockFloatingPanelOptions): Promise<boolean> {
  // Flush before the mode flip: the sidebar force-restores from tabStorage
  // when it takes the workspace back.
  await saveTabs();
  if (stillWanted && !stillWanted()) {
    return false;
  }
  if (persist) {
    panelModeManager.setModePersisted('sidebar');
  } else {
    panelModeManager.setMode('sidebar');
  }
  sidebarState.setPendingOpenSource('floating_panel_dock', 'open');
  sidebarState.openSidebar('Interactive learning');
  return true;
}
