import { kioskState } from '../global-state/kiosk';
import { isExtensionSidebarInUse } from '../lib/storage/extension-sidebar';
import { isPathfinderOpen } from '../lib/telemetry/surface';
import { parsePathfinderDeepLink } from './pathfinder-search-params';

export function allowsAutoLaunch(): boolean {
  const params = parsePathfinderDeepLink(window.location.search);
  return (
    document.visibilityState === 'visible' &&
    !kioskState.getSnapshot() &&
    !params.doc &&
    !params.controller &&
    !params.pathfinderKiosk
  );
}

export function canPopOutSidebar(): boolean {
  return allowsAutoLaunch() && !isPathfinderOpen() && !isExtensionSidebarInUse();
}
