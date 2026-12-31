/**
 * The `backend-guide:` scheme: how a tab, a launch and a stored progress key name
 * a guide that lives in this Grafana's own Pathfinder backend (`backend-guide:<id>`).
 * `src/validation/backend-guide-literal.test.ts` fails on a new literal elsewhere.
 *
 * These helpers never encode, decode or trim, and an empty ID is the caller's to
 * reject. Stored keys carry this exact text, so changing it orphans saved progress.
 */
export const BACKEND_GUIDE_SCHEME = 'backend-guide:';

export function isBackendGuideUrl(url: string): boolean {
  return url.startsWith(BACKEND_GUIDE_SCHEME);
}

export function toBackendGuideUrl(id: string): string {
  return `${BACKEND_GUIDE_SCHEME}${id}`;
}

/** The ID exactly as written, `''` when nothing follows the scheme, or undefined for any other URL. */
export function backendGuideId(url: string): string | undefined {
  return isBackendGuideUrl(url) ? url.slice(BACKEND_GUIDE_SCHEME.length) : undefined;
}
