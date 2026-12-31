import { opaqueGuideReference } from '../guide-diagnostics';
import { privateGuideIdFromReference } from '../private-guide-reference';
import { isBackendGuideUrl } from '../../constants/backend-guide';
const MAX_TELEMETRY_URL_LENGTH = 200;

// Internal content identifiers, not fetchable URLs — safe and useful as-is.
const INTERNAL_CONTENT_SCHEMES = ['bundled:'];

// Bounded `hostname/path` only — userinfo, query, and fragment can carry
// credentials or high-cardinality state that Faro's truncation won't remove.
export function normalizeTelemetryUrl(url: string): string {
  if (!url) {
    return '';
  }
  if (
    isBackendGuideUrl(url) ||
    url.startsWith('app-platform:') ||
    url.includes('/interactiveguides/') ||
    url.includes('/api/v1/packages/')
  ) {
    return `private-guide:${opaqueGuideReference(url)}`;
  }
  if (privateGuideIdFromReference(url) !== undefined) {
    return `private-guide:${opaqueGuideReference(url)}`;
  }
  if (INTERNAL_CONTENT_SCHEMES.some((scheme) => url.startsWith(scheme))) {
    return url.slice(0, MAX_TELEMETRY_URL_LENGTH);
  }
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol === 'private-cdn:') {
      return 'invalid-url';
    }
    if (parsed.pathname.startsWith('/internal/packages/')) {
      return `private-guide:${opaqueGuideReference(parsed.origin + parsed.pathname)}`;
    }
    return `${parsed.hostname}${parsed.pathname}`.slice(0, MAX_TELEMETRY_URL_LENGTH);
  } catch {
    return 'invalid-url';
  }
}

// The path is kept because a dashboard title is not a secret. These two are:
// the segment after them is the whole credential — anyone holding a
// public-dashboard access token or a snapshot key can open it unauthenticated.
const CAPABILITY_PATH = /^(\/(?:public-dashboards|dashboard\/snapshot)\/)[^/]+/;

function redactCapabilityToken(pathname: string): string {
  return pathname.replace(CAPABILITY_PATH, '$1redacted');
}

export function stripUrlSecrets(url: string): string {
  if (!url) {
    return '';
  }
  // Every Grafana icon is a `<use href="#icon-x">` — here the fragment is the
  // whole reference, not a discardable tail.
  if (url.startsWith('#')) {
    return url;
  }
  if (url.startsWith('data:')) {
    return 'data:';
  }
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    parsed.search = '';
    parsed.hash = '';
    parsed.username = '';
    parsed.password = '';
    parsed.pathname = redactCapabilityToken(parsed.pathname);
    const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//');
    return (isAbsolute ? parsed.href : `${parsed.pathname}`).slice(0, MAX_TELEMETRY_URL_LENGTH);
  } catch {
    return '';
  }
}
