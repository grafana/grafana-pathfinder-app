import { validateInternalNavigationPath } from '../../security/url-validator';
import { currentUserIsAdmin } from '../../utils/current-user-role';
import { PLUGIN_BASE_URL, ROUTES } from '../../constants';

/**
 * `targetPath` (see `FullScreenPanel.tsx`'s `handleExitToSidebar`) is
 * author-controlled manifest or requirement data, reaching
 * `locationService.push` with no user confirmation — validate it the same way
 * every other internal navigation target is validated before pushing it.
 */
export function resolveSafeTargetPath(candidate: string): string | undefined {
  const safePath = validateInternalNavigationPath(candidate, currentUserIsAdmin());
  if (!safePath) {
    return undefined;
  }

  // This feature treats root as no real signal (see
  // full-screen-fallback-location.ts), including root with search or hash.
  return new URL(safePath, window.location.origin).pathname !== '/' ? safePath : undefined;
}

export function resolveCourseReturnPath(candidate: string | null, hasReaderOrigin = false): string {
  const safePath = candidate ? validateInternalNavigationPath(candidate, currentUserIsAdmin()) : null;
  if (!safePath) {
    return PLUGIN_BASE_URL;
  }
  const pathname = new URL(safePath, window.location.origin).pathname.replace(/\/+$/, '');
  const fullScreenPath = `${PLUGIN_BASE_URL}/${ROUTES.FullScreen}`;
  if (pathname === fullScreenPath || pathname.startsWith(`${fullScreenPath}/`)) {
    return PLUGIN_BASE_URL;
  }
  return hasReaderOrigin || pathname === PLUGIN_BASE_URL || pathname === `${PLUGIN_BASE_URL}/${ROUTES.Browse}`
    ? safePath
    : PLUGIN_BASE_URL;
}

/**
 * `REQUEST_SIDEBAR_HANDOFF_EVENT`'s `detail` is whatever a dispatcher put
 * there — a TypeScript cast at the listener doesn't guarantee it's actually
 * shaped right at runtime. Any script sharing the page can dispatch this
 * custom event, so a malformed `targetPath` (e.g. a number) must be treated
 * as "no path provided" rather than reaching `resolveSafeTargetPath`, which
 * assumes a string and would throw on `.startsWith`.
 */
export function extractTargetPathFromEventDetail(detail: unknown): string | undefined {
  if (!detail || typeof detail !== 'object') {
    return undefined;
  }
  const targetPath = (detail as Record<string, unknown>).targetPath;
  return typeof targetPath === 'string' ? targetPath : undefined;
}
