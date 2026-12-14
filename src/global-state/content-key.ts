import { bundledTutorialContentKey } from '../lib/bundled-tutorial-identity';
import { canonicalContentFileUrl } from '../lib/guide-content-file';
/**
 * Content key — the identifier used to scope persisted progress to the
 * current guide / milestone.
 *
 * This module owns the canonical storage as typed module-scope state.
 * The legacy `window.__DocsPluginActiveTabUrl` and
 * `window.__DocsPluginContentKey` globals are still set and/or read by
 * their existing owners (`useGlobalActiveTabExposure`,
 * `usePublishSurfaceContentKey`, `content-renderer.tsx`, and `analytics.ts`); the typed readers
 * transparently fall back to them so callers can migrate to the typed
 * API piecemeal. The fallback is therefore load-bearing — do not
 * remove it until those remaining consumers also use the typed API.
 *
 * Resolution order:
 *   1. Ambient active tab URL: the sidebar publishes via
 *      `useGlobalActiveTabExposure`; ordinary reader surfaces use
 *      `usePublishSurfaceContentKey`. The companion does not publish here.
 *      Inside a renderer, GuideContentKeyContext and the scoped completion
 *      hooks own progress; this module is the fallback outside that context.
 *   2. Content-key override (set when the active tab URL is not yet
 *      available — e.g. during preview mode)
 *   3. `window.location.pathname` (last-resort fallback)
 */

import { getPrTestFetchId, stripPrTestMarker, withPrTestMarker } from '../lib/pr-test-marker';

const MAX_KEY_LENGTH = 200;

let activeTabUrl: string | undefined;
let contentKeyOverride: string | undefined;

function fnv1a(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h = Math.imul(h ^ value.charCodeAt(i), 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function sanitize(value: string): string {
  const stripped = value.replace(/\.\./g, '');
  const fetchId = getPrTestFetchId(stripped);
  if (fetchId === undefined) {
    return stripped.slice(0, MAX_KEY_LENGTH);
  }
  const bare = stripPrTestMarker(stripped);
  const markerLength = stripped.length - bare.length;
  if (stripped.length <= MAX_KEY_LENGTH) {
    return stripped;
  }
  // Truncating the URL's tail would drop the marker, and a bare prefix would merge distinct
  // long URLs, so the key keeps a digest of the full URL between the prefix and the marker.
  const digest = `~${fnv1a(bare)}`;
  const room = MAX_KEY_LENGTH - markerLength - digest.length;
  return room > 0 ? withPrTestMarker(`${bare.slice(0, room)}${digest}`, fetchId) : stripped.slice(0, MAX_KEY_LENGTH);
}

/**
 * Apply the content-key sanitizer to a value that is not the active tab — e.g.
 * a path member's launch URL, which the path-member join has to reduce to the
 * same key the member persisted under. Lossy by design: callers that build a
 * key for a destructive operation must check the value survives unchanged.
 */
export function sanitizeContentKey(value: string): string {
  return sanitize(value);
}

type ContentGlobalKey = '__DocsPluginActiveTabUrl' | '__DocsPluginContentKey';

function readGlobal(name: ContentGlobalKey): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  const value = window[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Update the active tab URL. Producers that own the window global may
 * call this in addition to setting the global; the read path tolerates
 * either being the source.
 */
export function setActiveTabUrl(value: string | undefined): void {
  activeTabUrl = value && value.length > 0 ? value : undefined;
}

export function setContentKeyOverride(value: string | undefined): void {
  contentKeyOverride = value && value.length > 0 ? value : undefined;
}

/**
 * Read the active tab URL as it was last written, falling back to the
 * legacy `window.__DocsPluginActiveTabUrl` global. Returns the raw value
 * without sanitization — callers that need a storage-safe identifier
 * should use {@link getContentKey} instead.
 */
export function getActiveTabUrl(): string | undefined {
  return activeTabUrl ?? readGlobal('__DocsPluginActiveTabUrl');
}

/**
 * Read the content-key override, falling back to the legacy
 * `window.__DocsPluginContentKey` global. Returns the raw value
 * without sanitization — callers that need a storage-safe identifier
 * should use {@link getContentKey} instead.
 */
export function getContentKeyOverride(): string | undefined {
  return contentKeyOverride ?? readGlobal('__DocsPluginContentKey');
}

export function contentKeyForUrl(url: string): string {
  return sanitize(bundledTutorialContentKey(canonicalContentFileUrl(url).url));
}

export function getContentKey(): string {
  const tabUrl = activeTabUrl ?? readGlobal('__DocsPluginActiveTabUrl');
  if (tabUrl) {
    return contentKeyForUrl(tabUrl);
  }
  const override = contentKeyOverride ?? readGlobal('__DocsPluginContentKey');
  if (override) {
    return contentKeyForUrl(override);
  }
  return typeof window !== 'undefined' ? sanitize(window.location.pathname) : 'unknown';
}

/**
 * Test-only reset. Clears the typed module state so each test starts
 * from the same baseline; window globals are not touched (callers
 * manage those in their own setup).
 */
export function resetContentKeyForTests(): void {
  activeTabUrl = undefined;
  contentKeyOverride = undefined;
}
