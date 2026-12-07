import { getExtensionSidebarAPI } from './extensionSidebarApi';

/**
 * Minimizes the floating guide to its pill when core asks to, after the user drags it to the bottom edge of the
 * page. Subscribe only while it is not minimized: core offers the drag only while someone listens. Returns the
 * cleanup.
 */
export function listenForCoreCollapse(onCollapse: () => void): () => void {
  return getExtensionSidebarAPI()?.subscribeToCollapse(onCollapse) ?? (() => {});
}
