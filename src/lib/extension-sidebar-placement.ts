/**
 * Pathfinder's view of Grafana core's `extensionSidebar` restricted API.
 *
 * Newer cores (with `grafana.extensionSidebarPlacements`) let Pathfinder dock its sidebar on the left, right or
 * bottom edge of the page, beside another plugin's sidebar (one per edge). Those members are optional: an older core,
 * or one with the flag off, leaves them out, and Pathfinder keeps docking on the right as the only sidebar.
 *
 * Kept free of React and of the panel-mode singleton so `panel-mode.ts`, which loads with the entry chunk, can use it.
 */
import { getAppEvents } from '@grafana/runtime';
import pluginJson from '../plugin.json';
import { isExtensionSidebarOwnedByOther } from './storage/extension-sidebar';

/** An edge of the page the docked sidebar shows on. */
export type DockPlacement = 'left' | 'right' | 'bottom';

/** Where core shows the sidebar: docked on an edge, or floating over the page. */
export type CorePlacement = DockPlacement | 'floating';

/** The placement members of core's API, which @grafana/data's type does not have yet. */
interface PlacementMembers {
  getPlacement?: unknown;
  setPlacement?: unknown;
  subscribeToPlacement?: unknown;
}

/** The placement members, once each is known to be a function. */
export interface ExtensionSidebarPlacementApi {
  getPlacement(): CorePlacement;
  setPlacement(placement: CorePlacement): void;
  subscribeToPlacement(listener: () => void): () => void;
}

let extensionSidebarApi: PlacementMembers | undefined;
const apiListeners = new Set<() => void>();

/**
 * Records core's `extensionSidebar` API, as `AppPlugin.onRestrictedApis` or `useRestrictedGrafanaApis` hands it over.
 * Anything that is not an object clears it.
 */
export function setExtensionSidebarApi(api: unknown): void {
  const next = typeof api === 'object' && api !== null ? (api as PlacementMembers) : undefined;
  if (next === extensionSidebarApi) {
    return;
  }
  extensionSidebarApi = next;
  apiListeners.forEach((listener) => listener());
}

/** Core's `extensionSidebar` API as core handed it over, unchecked; `undefined` until then or on an older core. */
export function getExtensionSidebarHandle(): unknown {
  return extensionSidebarApi;
}

/** Calls `listener` when core hands over another API. Returns the unsubscribe. */
export function subscribeToExtensionSidebarApi(listener: () => void): () => void {
  apiListeners.add(listener);
  return () => {
    apiListeners.delete(listener);
  };
}

/**
 * Core's placement API, or `undefined` while core has none. Core exposes the members as getters that read its flags,
 * so they are read again on every call rather than cached.
 */
export function getExtensionSidebarPlacementApi(): ExtensionSidebarPlacementApi | undefined {
  const api = extensionSidebarApi;
  if (!api) {
    return undefined;
  }
  const { getPlacement, setPlacement, subscribeToPlacement } = api;
  if (
    typeof getPlacement !== 'function' ||
    typeof setPlacement !== 'function' ||
    typeof subscribeToPlacement !== 'function'
  ) {
    return undefined;
  }
  return {
    getPlacement: () => getPlacement.call(api),
    setPlacement: (placement) => setPlacement.call(api, placement),
    subscribeToPlacement: (listener) => subscribeToPlacement.call(api, listener),
  };
}

/**
 * Whether another plugin's sidebar keeps Pathfinder from docking. Only an older core shows one sidebar at a time;
 * one with the placement API docks a second plugin on another edge.
 */
export function isExtensionSidebarBlockedByOther(pluginId: string = pluginJson.id): boolean {
  return getExtensionSidebarPlacementApi() === undefined && isExtensionSidebarOwnedByOther(pluginId);
}

/**
 * Closes Pathfinder's docked sidebar. Names Pathfinder, so a core that docks two plugins closes only this one; older
 * cores ignore the payload and close the sidebar they show.
 */
export function closePathfinderExtensionSidebar(): void {
  getAppEvents().publish({ type: 'close-extension-sidebar', payload: { pluginId: pluginJson.id } });
}

/** Where core shows Pathfinder's sidebar, or opens it while closed; `undefined` while core has no placement API. */
export function getDockPlacement(): CorePlacement | undefined {
  return getExtensionSidebarPlacementApi()?.getPlacement();
}

/**
 * Calls `listener` when the placement may have changed, or core handed over another API. Returns the unsubscribe.
 */
export function subscribeToDockPlacement(listener: () => void): () => void {
  let stopPlacement = getExtensionSidebarPlacementApi()?.subscribeToPlacement(listener);
  const stopApi = subscribeToExtensionSidebarApi(() => {
    stopPlacement?.();
    stopPlacement = getExtensionSidebarPlacementApi()?.subscribeToPlacement(listener);
    listener();
  });
  return () => {
    stopApi();
    stopPlacement?.();
  };
}
