import { getExtensionSidebarAPI } from './extensionSidebarApi';

/**
 * Whether core can float Pathfinder's sidebar (`grafana.extensionSidebarFloating`). Then Floating and Pop out go
 * through core, as the Assistant's do; otherwise Pathfinder keeps its own floating panel. False on a core without
 * the `extensionSidebar` API.
 */
export function canFloatInCore(): boolean {
  return getExtensionSidebarAPI()?.canFloat() === true;
}

export function useLayoutMenuAvailable(): boolean {
  return canFloatInCore();
}
