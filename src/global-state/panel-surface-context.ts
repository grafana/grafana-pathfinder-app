import { createContext, useContext } from 'react';
import type { PanelMode } from './panel-mode';

/**
 * The panel that a component is rendered in. The floating panel and the full-screen page set it at their root.
 * `panelModeManager.getMode()` cannot tell: other tabs write it too, and two panels can be open at the same time.
 */
export const PanelSurfaceContext = createContext<PanelMode>('sidebar');

export function usePanelSurface(): PanelMode {
  return useContext(PanelSurfaceContext);
}
