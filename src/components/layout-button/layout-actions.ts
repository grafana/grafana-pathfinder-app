/**
 * What the layout menu's items do, from whichever surface shows it. Where core can float the sidebar, Floating and
 * Pop out go through core, as the Grafana Assistant's do; the surfaces answer the existing requests
 * (`pathfinder-request-dock`, `pathfinder-request-pop-out`) for the moves between Pathfinder's own surfaces.
 */
import { getAppEvents } from '@grafana/runtime';
import { t } from '@grafana/i18n';
import { panelModeManager } from '../../global-state/panel-mode';
import { getExtensionSidebarAPI } from '../../lib/floating-pathfinder/extensionSidebarApi';
import { keepFloatingAfterPopOut } from '../../lib/floating-pathfinder/floatingPathfinderStore';
import { closePopOut, popOutPathfinder } from '../../lib/floating-pathfinder/popOut/popOutStore';
import { canFloatInCore } from '../../lib/floating-pathfinder/useLayoutMenuAvailable';
import { type DockPlacement, getExtensionSidebarPlacementApi } from '../../lib/extension-sidebar-placement';

/** Brings the sidebar to the tab from another surface: the surface's own dock, or a request to the surface. */
function returnToSidebar(dock?: () => void): void {
  if (panelModeManager.getMode() === 'sidebar') {
    return;
  }
  if (dock) {
    dock();
  } else {
    document.dispatchEvent(new CustomEvent('pathfinder-request-dock'));
  }
}

/**
 * Docks the guide on `placement`, or where core docks it when core cannot place it. Core moves an open sidebar at
 * once and opens a closed one there, so from another surface the layout is set before the guide docks. `dock` is the
 * surface's own dock, when it has one.
 */
export function dockGuide(placement?: DockPlacement, dock?: () => void): void {
  closePopOut();
  const placementApi = getExtensionSidebarPlacementApi();
  if (placement && placementApi) {
    placementApi.setPlacement(placement);
  } else {
    getExtensionSidebarAPI()?.setPresentation('docked');
  }
  returnToSidebar(dock);
}

/**
 * Floats the guide: in core's floating sidebar where core can float it, as the Assistant floats; otherwise in
 * Pathfinder's own floating panel.
 */
export function floatGuide(): void {
  if (!canFloatInCore()) {
    if (panelModeManager.getMode() !== 'floating') {
      document.dispatchEvent(new CustomEvent('pathfinder-request-pop-out'));
    }
    return;
  }
  keepFloatingAfterPopOut();
  closePopOut();
  getExtensionSidebarAPI()?.setPresentation('floating');
  returnToSidebar();
}

/** Opens the sidebar in an always-on-top window of its own. Call it from the click: the browser needs the gesture. */
export async function popOutGuide(): Promise<void> {
  try {
    await popOutPathfinder();
  } catch {
    // The browser refused the window, for example without a user gesture.
    getAppEvents().publish({
      type: 'alert-error',
      payload: [t('docsPanel.popOutFailed', 'Could not open the guide in a new window')],
    });
  }
}
