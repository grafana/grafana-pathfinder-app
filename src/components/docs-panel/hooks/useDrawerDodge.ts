import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { isCoveredByDrawer, startModalWatch, stopModalWatch } from '../../../interactive-engine';
import { panelModeManager } from '../../../global-state/panel-mode';
import { recordDrawerPopOut } from '../../../global-state/drawer-pop-out';
import type { CombinedPanelState } from '../../../types/content-panel.types';
import { getPopOutTab } from './usePopOutHandoff';

interface DrawerDodgeModel {
  state: CombinedPanelState;
  saveTabsToStorage(): Promise<void>;
}

/** Only a drawer that newly covers the dock pops it out; a dock reopened under one stays put. */
export function useDrawerDodge(
  model: DrawerDodgeModel,
  rootRef: RefObject<HTMLElement | null>,
  isSessionActive: boolean
): void {
  // The live session's SessionProvider wraps the sidebar only, so leaving the dock would drop it.
  const sessionActiveRef = useRef(isSessionActive);
  useLayoutEffect(() => {
    sessionActiveRef.current = isSessionActive;
  });

  useEffect(() => {
    let cancelled = false;
    const coveredDock = (): DOMRect | null => {
      const root = rootRef.current;
      if (!root || panelModeManager.getMode() !== 'sidebar') {
        return null;
      }
      const rect = root.getBoundingClientRect();
      return isCoveredByDrawer(rect) ? rect : null;
    };

    const popOut = async (dock: DOMRect) => {
      await model.saveTabsToStorage();
      if (
        cancelled ||
        sessionActiveRef.current ||
        panelModeManager.getMode() !== 'sidebar' ||
        !isCoveredByDrawer(dock)
      ) {
        return;
      }
      recordDrawerPopOut({ left: dock.left, top: dock.top, right: dock.right, bottom: dock.bottom });
      panelModeManager.setModeTransient('floating');
    };

    let wasCovered = coveredDock() !== null;
    const handleModalStateChange = () => {
      const dock = coveredDock();
      const newlyCovered = dock !== null && !wasCovered;
      wasCovered = dock !== null;
      if (newlyCovered && !sessionActiveRef.current && getPopOutTab(model.state)) {
        void popOut(dock);
      }
    };

    startModalWatch();
    document.addEventListener('pathfinder-modal-state-changed', handleModalStateChange);
    return () => {
      cancelled = true;
      document.removeEventListener('pathfinder-modal-state-changed', handleModalStateChange);
      stopModalWatch();
    };
  }, [model, rootRef]);
}
