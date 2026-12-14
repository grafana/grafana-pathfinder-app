import { kioskState } from '../global-state/kiosk';
import { isExtensionSidebarInUse } from '../lib/storage/extension-sidebar';
import { isPathfinderOpen } from '../lib/telemetry/surface';
import { parsePathfinderDeepLink } from './pathfinder-search-params';

export function canPopOutSidebar(): boolean {
  const params = parsePathfinderDeepLink(window.location.search);
  return (
    document.visibilityState === 'visible' &&
    !isPathfinderOpen() &&
    !isExtensionSidebarInUse() &&
    !kioskState.getSnapshot() &&
    !params.doc &&
    !params.controller &&
    !params.pathfinderKiosk
  );
}
