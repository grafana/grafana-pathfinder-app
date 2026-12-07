import { getExtensionSidebarHandle } from '../extension-sidebar-placement';
import type { SidebarPresentation } from './floatingPathfinderStore';

/**
 * Core's restricted `extensionSidebar` API: how Pathfinder's open extension sidebar is laid out. The same shape the
 * Grafana Assistant reads (`features/floating-assistant/extensionSidebarApi.ts` there), kept parallel so both can move
 * to shared code.
 */
export interface ExtensionSidebarAPI {
  /** Whether the sidebar may float on this Grafana; core's `grafana.extensionSidebarFloating` flag. */
  canFloat(): boolean;
  /** Asks core to lay the sidebar out docked or floating. Core ignores `floating` while it cannot float. */
  setPresentation(presentation: SidebarPresentation): void;
  /**
   * Calls `listener` when the user drags the floating sidebar to the bottom edge of the page to collapse it.
   * Returns the unsubscribe. A core without this never calls it.
   */
  subscribeToCollapse(listener: () => void): () => void;
  /** Whether dragging the drag handle out of the docked sidebar floats it. False on a core without it. */
  canDragToFloat(): boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The `extensionSidebar` restricted API, or `null` when this core does not expose it (or exposes a shape Pathfinder
 * does not know). Core and the plugin ship separately, so the handle is checked here before use.
 */
export function getExtensionSidebarAPI(): ExtensionSidebarAPI | null {
  const api = getExtensionSidebarHandle();
  if (!isRecord(api) || typeof api.canFloat !== 'function' || typeof api.setPresentation !== 'function') {
    return null;
  }
  const { canFloat, setPresentation, subscribeToCollapse, canDragToFloat } = api;
  return {
    canFloat: () => {
      try {
        return canFloat.call(api) === true;
      } catch {
        return false;
      }
    },
    setPresentation: (presentation) => {
      setPresentation.call(api, presentation);
    },
    subscribeToCollapse: (listener) => {
      if (typeof subscribeToCollapse !== 'function') {
        return () => {};
      }
      const unsubscribe: unknown = subscribeToCollapse.call(api, listener);
      return typeof unsubscribe === 'function' ? () => unsubscribe() : () => {};
    },
    canDragToFloat: () => {
      if (typeof canDragToFloat !== 'function') {
        return false;
      }
      try {
        return canDragToFloat.call(api) === true;
      } catch {
        return false;
      }
    },
  };
}
