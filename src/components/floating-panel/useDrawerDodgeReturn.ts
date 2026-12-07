import { useEffect, useLayoutEffect, useRef } from 'react';
import { isCoveredByDrawer } from '../../interactive-engine';
import { panelModeManager } from '../../global-state/panel-mode';
import { clearDrawerPopOut, getDrawerPopOutDock } from '../../global-state/drawer-pop-out';

/**
 * Returns a guide that a Grafana drawer pushed out of the dock once that drawer
 * closes. A deliberate surface choice in the meantime ends the transient
 * session, and then the panel stays where the learner put it.
 */
export function useDrawerDodgeReturn(dockToSidebar: (persist: boolean) => Promise<void>): void {
  const dockRef = useRef(dockToSidebar);
  useLayoutEffect(() => {
    dockRef.current = dockToSidebar;
  });

  useEffect(() => {
    const handleModalStateChange = () => {
      const dock = getDrawerPopOutDock();
      if (!dock || isCoveredByDrawer(dock)) {
        return;
      }
      clearDrawerPopOut();
      if (panelModeManager.isTransient() && panelModeManager.getMode() === 'floating') {
        void dockRef.current(false);
      }
    };

    document.addEventListener('pathfinder-modal-state-changed', handleModalStateChange);
    return () => {
      document.removeEventListener('pathfinder-modal-state-changed', handleModalStateChange);
      clearDrawerPopOut();
    };
  }, []);
}
