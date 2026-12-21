import { useEffect, useLayoutEffect, useRef } from 'react';
import { isCoveredByDrawer } from '../../interactive-engine';
import { panelModeManager } from '../../global-state/panel-mode';
import { clearDrawerPopOut, getDrawerPopOutDock } from '../../global-state/drawer-pop-out';

export type DrawerReturnDock = (persist: false, stillWanted: () => boolean) => Promise<void>;

const isDrawerSession = () => panelModeManager.isTransient() && panelModeManager.getMode() === 'floating';

/**
 * Returns a guide that a Grafana drawer pushed out of the dock once that drawer
 * closes. A deliberate surface choice in the meantime ends the transient
 * session, and then the panel stays where the learner put it.
 */
export function useDrawerDodgeReturn(dockToSidebar: DrawerReturnDock): void {
  const dockRef = useRef(dockToSidebar);
  useLayoutEffect(() => {
    dockRef.current = dockToSidebar;
  });

  useEffect(() => {
    const handleModalStateChange = () => {
      const dock = getDrawerPopOutDock();
      if (!dock || isCoveredByDrawer(dock, { includeFullWidth: true })) {
        return;
      }
      clearDrawerPopOut();
      if (isDrawerSession()) {
        void dockRef.current(false, isDrawerSession);
      }
    };

    document.addEventListener('pathfinder-modal-state-changed', handleModalStateChange);
    // The watcher resets its signature on start, so a drawer that closed before mount sends no event.
    handleModalStateChange();
    return () => {
      document.removeEventListener('pathfinder-modal-state-changed', handleModalStateChange);
      clearDrawerPopOut();
    };
  }, []);
}
