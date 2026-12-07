/**
 * Tracks the panel mode (`sidebar` / `floating` / `fullscreen`) and exposes the
 * two surface-coordination dispatchers used across Pathfinder chrome.
 *
 * This is the plain listener: it mirrors `pathfinder-panel-mode-change` into
 * React state and offers pop-out/dock and full-screen requests. It deliberately
 * carries no fullscreen self-heal — that behavior is sidebar-specific and lives
 * in `docs-panel/hooks/usePanelMode.ts`; the block editor legitimately mounts on
 * the fullscreen surface and must not reset itself off it.
 */
import * as React from 'react';
import { PANEL_MODE_CHANGE_EVENT } from '../lib/event-names';
import { panelModeManager, type PanelMode } from './panel-mode';
import { usePathfinderFloating } from '../lib/floating-pathfinder/floatingPathfinderStore';

export interface PanelModeControls {
  panelMode: PanelMode;
  /** Float the guide (from sidebar) or dock it back (from floating, the pop-out window or full screen). */
  handleTogglePanelMode: () => void;
  /** Request a switch to the full-screen surface. */
  handleGoFullScreen: () => void;
}

export function usePanelModeControls(): PanelModeControls {
  const [panelMode, setPanelMode] = React.useState<PanelMode>(() => panelModeManager.getMode());

  React.useEffect(() => {
    const handleModeChange = (e: CustomEvent<{ mode: PanelMode }>) => {
      setPanelMode(e.detail.mode);
    };
    document.addEventListener(PANEL_MODE_CHANGE_EVENT, handleModeChange as EventListener);
    return () => {
      document.removeEventListener(PANEL_MODE_CHANGE_EVENT, handleModeChange as EventListener);
    };
  }, []);

  // Core floating the sidebar reads as floating, so its controls offer Dock.
  const floatingInCore = usePathfinderFloating();
  const effectiveMode: PanelMode = panelMode === 'sidebar' && floatingInCore ? 'floating' : panelMode;

  // The sidebar's docs-panel handler picks up pop-out for the editor tab and
  // docks core's floating sidebar; the FloatingPanelManager and full screen
  // handle dock requests from their own surfaces.
  const handleTogglePanelMode = React.useCallback(() => {
    if (effectiveMode === 'sidebar') {
      document.dispatchEvent(new CustomEvent('pathfinder-request-pop-out'));
    } else {
      document.dispatchEvent(new CustomEvent('pathfinder-request-dock'));
    }
  }, [effectiveMode]);

  const handleGoFullScreen = React.useCallback(() => {
    document.dispatchEvent(new CustomEvent('pathfinder-request-full-screen'));
  }, []);

  return { panelMode: effectiveMode, handleTogglePanelMode, handleGoFullScreen };
}
