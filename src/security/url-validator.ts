/**
 * Secure URL Validation Utilities
 *
 * Provides proper URL parsing and domain validation to prevent:
 * - Domain hijacking (a-grafana.com matching grafana.com)
 * - Path injection (evil.com/grafana.com/docs/)
 * - Subdomain hijacking (grafana.com.evil.com)
 * - Protocol bypasses (file://, data:, javascript:)
 *
 * In dev mode, localhost URLs are permitted for local testing.
 */

import { isDevModeEnabledGlobal } from '../utils/dev-mode';
import { parseContentFileUrl } from '../lib/guide-content-file';
import { privateGuideIdFromReference } from '../lib/private-guide-reference';
import { ALLOWED_GRAFANA_DOCS_HOSTNAMES, ALLOWED_INTERACTIVE_LEARNING_HOSTNAMES } from '../constants';

/**
 * Check if URL uses HTTPS protocol
 *
 * @param url - Parsed URL object
 * @returns true if protocol is https:
 */
function requiresHttps(url: URL): boolean {
  return url.protocol === 'https:';
}

/**
 * Check if URL uses HTTP or HTTPS protocol
 *
 * @param url - Parsed URL object
 * @returns true if protocol is http: or https:
 */
function allowsHttpOrHttps(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

/**
 * Safely parse a URL string, returning null on failure
 *
 * @param urlString - The URL string to parse
 * @returns Parsed URL object or null if invalid
 */
export function parseUrlSafely(urlString: string): URL | null {
  try {
    return new URL(urlString);
  } catch {
    return null;
  }
}

/**
 * Check if URL is a localhost URL (for dev mode)
 *
 * @param urlString - The URL to validate
 * @returns true if localhost URL, false otherwise
 */
export function isLocalhostUrl(urlString: string): boolean {
  const url = parseUrlSafely(urlString);
  if (!url) {
    return false;
  }

  // Only allow http and https protocols for localhost
  if (!allowsHttpOrHttps(url)) {
    return false;
  }

  // Check for localhost, 127.0.0.1, or ::1 (IPv6 localhost)
  return (
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]' ||
    url.hostname.startsWith('127.') // Allow 127.x.x.x range
  );
}

export function isPrivateGuideContentUrl(urlString: string): boolean {
  const url = parseUrlSafely(urlString);
  const file = url && parseContentFileUrl(url.pathname);
  if (!file || file.locale || !/^\/internal\/packages\/[a-z0-9][a-z0-9-]{0,127}$/.test(file.base)) {
    return false;
  }
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.size !== 3 ||
    url.searchParams.getAll('e').length !== 1 ||
    url.searchParams.getAll('k').length !== 1 ||
    url.searchParams.getAll('s').length !== 1 ||
    !/^\d+$/.test(url.searchParams.get('e') ?? '') ||
    !/^[a-zA-Z0-9_-]+$/.test(url.searchParams.get('k') ?? '') ||
    !/^[0-9a-f]{64}$/.test(url.searchParams.get('s') ?? '')
  ) {
    return false;
  }
  return (
    (url.protocol === 'https:' && url.hostname === 'interactive-learning-private.grafana-dev.net' && !url.port) ||
    (isDevModeEnabledGlobal() && isLocalhostUrl(urlString))
  );
}

/**
 * Check if URL is allowed based on security rules and dev mode
 *
 * In production: Only Grafana docs, interactive learning domains, and bundled content
 * In dev mode: Also allows localhost URLs for testing, BUT ONLY if they have valid docs paths
 *
 * @param urlString - The URL to validate
 * @returns true if URL is allowed, false otherwise
 */
export function isAllowedContentUrl(urlString: string): boolean {
  if (isPrivateGuideContentUrl(urlString)) {
    return true;
  }

  if (privateGuideIdFromReference(urlString) !== undefined) {
    return true;
  }

  // Bundled content is always allowed
  if (urlString.startsWith('bundled:')) {
    return true;
  }

  // Custom guides authored in the block editor and persisted to the
  // Pathfinder backend (App Platform CRD). The `backend-guide:` scheme
  // is internal — it resolves to a GET against our own backend keyed by
  // resource name, never against an arbitrary URL — and `api:` is the
  // public-shareable alias for the same lookup. Both are trusted-by-
  // construction (no opaque host, no XSS surface) and must be allow-
  // listed here so they survive `restoreTabsFromStorage`'s validator
  // when /fullscreen mounts mid-handoff.
  if (urlString.startsWith('backend-guide:') || urlString.startsWith('api:')) {
    return true;
  }

  // Grafana docs are always allowed
  if (isGrafanaDocsUrl(urlString)) {
    return true;
  }

  // Interactive learning domains are always allowed
  if (isInteractiveLearningUrl(urlString)) {
    return true;
  }

  // In dev mode, allow localhost URLs for local testing
  // IMPORTANT: Must check that localhost URLs have valid docs paths to avoid
  // intercepting menu items and other UI links that also resolve to localhost
  const url = parseUrlSafely(urlString);
  if (isDevModeEnabledGlobal() && isLocalhostUrl(urlString)) {
    if (!url) {
      return false;
    }

    // Only allow localhost URLs with documentation paths
    // Note: Check both /docs and /docs/ to handle URLs with and without trailing slashes
    return (
      url.pathname === '/docs' ||
      url.pathname.startsWith('/docs/') ||
      url.pathname === '/tutorials' ||
      url.pathname.startsWith('/tutorials/') ||
      url.pathname.startsWith('/docs/learning-journeys/') ||
      url.pathname.startsWith('/docs/learning-paths/')
    );
  }

  return false;
}

/**
 * Check if URL is a Grafana documentation URL
 *
 * Security: Validates hostname is exactly grafana.com or a proper subdomain
 *
 * @param urlString - The URL to validate
 * @returns true if valid Grafana docs URL, false otherwise
 *
 * @example
 * isGrafanaDocsUrl('https://grafana.com/docs/grafana/') // true
 * isGrafanaDocsUrl('https://a-grafana.com/docs/') // false (domain hijacking)
 * isGrafanaDocsUrl('https://grafana.com.evil.com/docs/') // false (subdomain hijacking)
 */
export function isGrafanaDocsUrl(urlString: string): boolean {
  // Use centralized domain validator to avoid duplication
  if (!isGrafanaDomain(urlString)) {
    return false;
  }

  // Parse URL to check pathname (already validated by isGrafanaDomain)
  const url = parseUrlSafely(urlString);
  if (!url) {
    return false;
  }

  // Check pathname contains allowed documentation paths
  // Learning journeys/paths live under /docs/ so startsWith('/docs/') already covers them,
  // but explicit checks are kept for documentation of intent
  return (
    url.pathname.startsWith('/docs/') ||
    url.pathname.startsWith('/tutorials/') ||
    url.pathname.startsWith('/docs/learning-journeys/') ||
    url.pathname.startsWith('/docs/learning-paths/')
  );
}

/**
 * Check if URL is a valid YouTube domain
 *
 * Security: Validates hostname is an exact match to known YouTube domains
 *
 * @param urlString - The URL to validate
 * @returns true if valid YouTube URL, false otherwise
 *
 * @example
 * isYouTubeDomain('https://www.youtube.com/embed/abc') // true
 * isYouTubeDomain('https://youtube.com.evil.com/embed/') // false
 */
export function isYouTubeDomain(urlString: string): boolean {
  const url = parseUrlSafely(urlString);
  if (!url) {
    return false;
  }

  // Only allow https protocol
  if (!requiresHttps(url)) {
    return false;
  }

  // Exact hostname matching (no subdomain wildcards)
  const allowedHosts = [
    'youtube.com',
    'www.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com',
    'youtu.be',
  ];

  return allowedHosts.includes(url.hostname);
}

/**
 * Check if URL is a valid Vimeo domain
 *
 * Security: Validates hostname is an exact match to known Vimeo domains
 *
 * @param urlString - The URL to validate
 * @returns true if valid Vimeo URL, false otherwise
 *
 * @example
 * isVimeoDomain('https://player.vimeo.com/video/123456') // true
 * isVimeoDomain('https://vimeo.com.evil.com/video/') // false
 */
export function isVimeoDomain(urlString: string): boolean {
  const url = parseUrlSafely(urlString);
  if (!url) {
    return false;
  }

  // Only allow https protocol
  if (!requiresHttps(url)) {
    return false;
  }

  // Exact hostname matching (no subdomain wildcards)
  const allowedHosts = [
    'player.vimeo.com',
    'vimeo.com',
    'www.vimeo.com',
    'vimeocdn.com', // CDN domain for Vimeo scripts
    'f.vimeocdn.com', // Froogaloop API domain
  ];

  return allowedHosts.includes(url.hostname);
}

/**
 * Check if URL is a valid Grafana domain (for general use, not just docs)
 *
 * Security: Uses exact hostname matching from ALLOWED_GRAFANA_DOCS_HOSTNAMES
 * NO wildcard subdomains to prevent subdomain takeover attacks
 *
 * @param urlString - The URL to validate
 * @returns true if hostname is in the allowlist
 */
export function isGrafanaDomain(urlString: string): boolean {
  const url = parseUrlSafely(urlString);
  if (!url) {
    return false;
  }

  // Only allow https protocol (prevents MITM downgrade attacks)
  if (!requiresHttps(url)) {
    return false;
  }

  // Check hostname is in allowlist (exact match only, no subdomains)
  return ALLOWED_GRAFANA_DOCS_HOSTNAMES.includes(url.hostname);
}

/**
 * Check if URL is from the interactive learning domains
 *
 * Security: Validates hostname is exactly one of the allowed interactive learning domains
 * NO wildcard subdomains to prevent subdomain takeover attacks
 *
 * @param urlString - The URL to validate
 * @returns true if valid interactive learning URL, false otherwise
 *
 * @example
 * isInteractiveLearningUrl('https://interactive-learning.grafana.net/guide/') // true
 * isInteractiveLearningUrl('https://interactive-learning.grafana-dev.net/guide/') // true
 * isInteractiveLearningUrl('https://interactive-learning.grafana.net.evil.com/') // false
 */
export function isInteractiveLearningUrl(urlString: string): boolean {
  const url = parseUrlSafely(urlString);
  if (!url) {
    return false;
  }

  // Only allow https protocol
  if (url.protocol !== 'https:') {
    return false;
  }

  // Check hostname is in allowlist (exact match only, no subdomains)
  return ALLOWED_INTERACTIVE_LEARNING_HOSTNAMES.includes(url.hostname);
}

/**
 * Allowed GitHub content delivery hostnames (DEV MODE ONLY)
 *
 * GitHub may redirect raw content requests to different CDN endpoints.
 * All of these are legitimate GitHub infrastructure domains.
 */
const ALLOWED_GITHUB_CONTENT_HOSTNAMES = [
  'raw.githubusercontent.com', // Primary raw file content endpoint
  'objects.githubusercontent.com', // Git LFS and blob storage (redirect target)
];

/**
 * Check if URL is a GitHub raw content URL (DEV MODE ONLY)
 *
 * Security: This function is ONLY used in dev mode to allow testing with GitHub content.
 * In production, GitHub URLs are not allowed.
 *
 * Note: GitHub may redirect raw.githubusercontent.com requests to other CDN domains
 * like objects.githubusercontent.com for blob storage. All legitimate GitHub content
 * delivery domains are included in the allowlist.
 *
 * @param urlString - The URL to validate
 * @returns true if valid GitHub content URL, false otherwise
 */
export function isGitHubRawUrl(urlString: string): boolean {
  const url = parseUrlSafely(urlString);
  if (!url) {
    return false;
  }

  // Only allow https protocol
  if (url.protocol !== 'https:') {
    return false;
  }

  // Check hostname is in allowlist (exact match only)
  return ALLOWED_GITHUB_CONTENT_HOSTNAMES.includes(url.hostname);
}

/**
 * Single source of truth for the content-fetch trust gate: a URL is trusted if
 * it is an allowed content URL, or — in dev mode only — a localhost or GitHub
 * raw URL. Used by the fetcher before fetching and after every redirect.
 */
export function isTrustedFinalUrl(urlString: string): boolean {
  if (isAllowedContentUrl(urlString)) {
    return true;
  }
  if (isDevModeEnabledGlobal()) {
    return isLocalhostUrl(urlString) || isGitHubRawUrl(urlString);
  }
  return false;
}

/**
 * Default redirect path used when validation fails or input is missing.
 * Always redirects to Grafana home page as a safe fallback.
 */
const DEFAULT_REDIRECT = '/';

/**
 * Route prefixes that are ALWAYS denied regardless of user role.
 * These are destructive or sensitive actions that no guide should automate.
 */
const ALWAYS_DENIED_PATHS = ['/logout', '/profile/password'];

/**
 * Route prefixes that are denied for non-admin users but permitted for admins.
 * Grafana RBAC enforces server-side access control on these routes, so allowing
 * admin navigation is safe — guides legitimately need to steer admins here.
 *
 * Matching: a path is denied if it equals the entry exactly OR starts with
 * the entry followed by `/`. This avoids false positives on unrelated routes
 * (e.g., `/admin` blocks `/admin/users` but NOT `/administration`).
 */
const ADMIN_ONLY_PATHS = ['/admin', '/api'];

/**
 * Validates and normalizes a redirect path from the `page` query parameter.
 *
 * SECURITY: This function prevents open redirect attacks by:
 * - Requiring paths start with exactly one `/` (rejects protocol-relative `//evil.com`)
 * - Using the URL API to normalize encoded characters (F4)
 * - Rejecting cross-origin redirects
 * - Stripping query strings and fragments (only pathname is trusted)
 * - Rejecting path traversal (`../`) even after normalization (defense-in-depth)
 * - Denying sensitive route prefixes (e.g., /logout, /admin) to block social-engineering redirects
 *   Admin-only paths (/admin, /api) are permitted when isAdmin is true.
 *
 * Fail-safe: any suspicious input returns `/`, never throws.
 *
 * @param input - Raw string from the `page` query parameter
 * @param isAdmin - Whether the current user has admin privileges
 *                  (orgRole === 'Admin' OR isGrafanaAdmin === true). Defaults to false.
 * @returns A safe, normalized pathname (or `/` as default)
 */
export function validateRedirectPath(input: string, isAdmin?: boolean): string {
  if (!input || typeof input !== 'string') {
    return DEFAULT_REDIRECT;
  }

  // Must start with exactly one forward slash (reject protocol-relative URLs)
  if (!input.startsWith('/') || input.startsWith('//')) {
    return DEFAULT_REDIRECT;
  }

  // SECURITY: Parse with URL API to normalize encoded characters (F4)
  try {
    const parsed = new URL(input, window.location.origin);

    // Reject if resolved to different origin
    if (parsed.origin !== window.location.origin) {
      return DEFAULT_REDIRECT;
    }

    // Use ONLY pathname -- strips query and fragment automatically
    const normalized = parsed.pathname;

    // Defense-in-depth: reject path traversal after normalization
    if (normalized.includes('..')) {
      return DEFAULT_REDIRECT;
    }

    // SECURITY: Always reject universally dangerous paths (e.g., /logout)
    if (ALWAYS_DENIED_PATHS.some((denied) => normalized === denied || normalized.startsWith(denied + '/'))) {
      return DEFAULT_REDIRECT;
    }

    // SECURITY: Reject admin-only paths unless the caller asserts admin privileges
    if (!isAdmin) {
      if (ADMIN_ONLY_PATHS.some((denied) => normalized === denied || normalized.startsWith(denied + '/'))) {
        return DEFAULT_REDIRECT;
      }
    }

    return normalized;
  } catch {
    return DEFAULT_REDIRECT;
  }
}

/**
 * Validates an internal Grafana path on its way to `locationService.push`.
 *
 * `validateRedirectPath` answers "which pathname is safe", and every navigating
 * caller then has to repeat the same three steps around it: reject
 * protocol-relative input BEFORE parsing, parse against the current origin, and
 * confirm the validated pathname is the one the input actually named. Doing
 * that in each caller is how a subtly different check — and the gap behind it —
 * gets reintroduced, so it lives here once.
 *
 * Cross-origin input is rejected on `parsed.origin`, never on the comparison
 * alone: `//evil.com` — and `/\evil.com`, which the URL spec folds to the same
 * thing for http(s) without ever matching a `//` prefix test — parses as
 * cross-origin with pathname `/`, which is exactly `validateRedirectPath`'s
 * rejection sentinel. The two would agree and a hostile value would come back as
 * a silent "go home" rather than a refusal.
 *
 * Path traversal is normalised rather than refused, matching
 * `validateRedirectPath`: `/../../etc/passwd` resolves to the same-origin
 * `/etc/passwd`, which is a 404 inside Grafana's router and nothing more. An
 * encoded traversal that SURVIVES normalisation (`/foo/..%2Fbar`) is refused,
 * because a `..` still in the pathname means the URL API and the server may not
 * agree on what the path is.
 *
 * @param input - A candidate internal path, e.g. `/explore?left=…#panel`
 * @param isAdmin - Whether the current user holds admin privileges; admin-only
 *                  route prefixes are denied when false. Defaults to false so a
 *                  caller that omits it gets the stricter answer.
 * @returns The validated pathname plus the input's original query and fragment,
 *          or `null` when the input is not a safe same-origin internal path.
 */
export function validateInternalNavigationPath(input: string, isAdmin?: boolean): string | null {
  if (!input || typeof input !== 'string') {
    return null;
  }

  if (!input.startsWith('/') || input.startsWith('//')) {
    return null;
  }

  const safePath = validateRedirectPath(input, isAdmin);

  let parsed: URL;
  try {
    parsed = new URL(input, window.location.origin);
  } catch {
    return null;
  }

  if (parsed.origin !== window.location.origin) {
    return null;
  }

  if (safePath !== parsed.pathname) {
    return null;
  }

  return safePath + parsed.search + parsed.hash;
}

export interface UrlValidation {
  isValid: boolean;
  errorMessage?: string;
}

/**
 * Validates tutorial URLs for the URL tester component
 * In dev mode, allows localhost URLs for local testing
 * Always allows Grafana docs URLs and interactive learning URLs
 *
 * @param url - The URL to validate
 * @returns Validation result with error message if invalid
 */
export function validateTutorialUrl(url: string): UrlValidation {
  if (!url) {
    return {
      isValid: false,
      errorMessage: 'Please provide a URL',
    };
  }

  // A guide reference, not a fetchable URL: `bundled:` names a guide shipped in
  // this plugin and `api:` names one stored in the Pathfinder backend. Both are
  // resolved by `findDocPage`, never fetched by URL.
  if (/^(?:bundled|api):\S+$/.test(url)) {
    return {
      isValid: true,
    };
  }

  // Check for valid URL format early
  const parsedUrl = parseUrlSafely(url);
  if (!parsedUrl) {
    return {
      isValid: false,
      errorMessage: 'Invalid URL format',
    };
  }

  // In dev mode, allow localhost URLs for testing
  // Note: The content fetcher automatically appends /unstyled.html suffix when needed
  if (isDevModeEnabledGlobal() && isLocalhostUrl(url)) {
    return {
      isValid: true,
    };
  }

  // In dev mode, allow GitHub raw URLs for testing
  if (isDevModeEnabledGlobal() && isGitHubRawUrl(url)) {
    return {
      isValid: true,
    };
  }

  // Allow Grafana docs URLs
  if (isGrafanaDocsUrl(url)) {
    return {
      isValid: true,
    };
  }

  // Allow interactive learning URLs
  if (isInteractiveLearningUrl(url)) {
    return {
      isValid: true,
    };
  }

  return {
    isValid: false,
    errorMessage:
      'URL must be a Grafana docs URL, an interactive learning URL, or a bundled: or api: guide reference. In dev mode, localhost and GitHub raw URLs are also allowed.',
  };
}
