import { isGrafanaDocsUrl } from '../security';
import { backendGuideId, toBackendGuideUrl } from '../constants/backend-guide';
import { logger } from '../lib/logging';
import { formatSlug, getInteractiveLearningUrlTitle, getLearnUrlPlaceholderTitle } from './doc-page-title';
import { canonicalContentFileUrl, CANONICAL_CONTENT_FILE, stripContentFile } from '../lib/guide-content-file';
import { loadBundledContent } from '../lib/bundled-package-files';
import { isAuthoringGuideAvailable } from './authoring-guide-enablement';
import { classifyDocsUrl, isLegacyJourneyFamily } from '../lib/docs-url-family';

export interface DocPage {
  type: 'docs-page' | 'learning-journey' | 'interactive';
  url: string;
  title: string;
  /** Optional target page path for deep link redirect (e.g., /explore) */
  targetPage?: string;
  /** The locale a localized content-file link asked for; `url` is always the canonical one. */
  locale?: string;
}

/**
 * Finds a docs page or learning-journey rule matching the param (url).
 *
 * Extracted from module.tsx so that the require() / require.context() calls
 * for bundled JSON data land in a lazy chunk instead of the entry point.
 */
export function findDocPage(rawParam: string): DocPage | null {
  if (!rawParam || rawParam.trim() === '') {
    return null;
  }
  const { url: param, locale } = canonicalContentFileUrl(rawParam);
  if (!isAuthoringGuideAvailable(param)) {
    return null;
  }
  const page = findCanonicalDocPage(param);
  return page && locale ? { ...page, locale } : page;
}

function findCanonicalDocPage(param: string): DocPage | null {
  // Case: Custom guide stored in the Pathfinder backend (App Platform CRD).
  // The `api:` prefix is the canonical short form used in shareable URLs;
  // `backend-guide:` is the internal URL scheme stored on tabs and used by
  // `fetchContent`. Both flow into the same backend lookup, but they appear
  // in `?doc=` from different sources: `api:` from the share-link builder,
  // and raw `backend-guide:` from the auto-dock + return-to-fullscreen path
  // and `FullScreenLayout`'s "Copy workshop link" (which copies the tab's
  // `baseUrl` verbatim).
  const backendId = param.startsWith('api:') ? param.slice('api:'.length) : backendGuideId(param);
  if (backendId !== undefined) {
    const resourceName = backendId.trim();
    if (!resourceName) {
      return null;
    }
    return {
      type: 'docs-page',
      url: toBackendGuideUrl(resourceName),
      title: resourceName,
    };
  }

  // Case 1: Bundled interactive
  if (param.startsWith('bundled:')) {
    if (param === `bundled:create-your-first-guide/${CANONICAL_CONTENT_FILE}`) {
      const content = loadBundledContent('create-your-first-guide');
      return content.ok ? { type: 'docs-page', url: param, title: content.data.title } : null;
    }
    try {
      const indexData = require('../bundled-interactives/index.json');
      // The package resolver names a guide `bundled:<id>/content.json`, and full
      // screen and copied links carry that form. The index lists bare IDs. `url`
      // keeps the form it came in, so the link still matches an open tab.
      const interactiveId = stripContentFile(param.slice('bundled:'.length));
      const interactive = indexData?.interactives?.find((item: any) => item.id === interactiveId);

      if (interactive) {
        return {
          type: 'docs-page',
          url: param,
          title: interactive.title || interactive.id,
          targetPage: Array.isArray(interactive.url) ? interactive.url[0] : undefined,
        };
      }
    } catch (e) {
      logger.warn('Failed to load bundled interactives index', { error: e });
    }
  }

  // Case 2: Interactive Learning URL
  if (param.includes('interactive-learning.grafana')) {
    let url = param;
    if (!url.startsWith('http')) {
      url = 'https://' + url;
    }

    const title = getInteractiveLearningUrlTitle(url);
    if (!title) {
      logger.warn('Security: Rejected non-interactive-learning URL', { url });
      return null;
    }

    return {
      type: 'interactive',
      url: url,
      title: title,
    };
  }

  // Case 3: Check Static Links for curated content (Grafana.com docs)
  try {
    const staticLinksContext = (require as any).context('../bundled-interactives/static-links', false, /\.json$/);
    const allFilePaths = staticLinksContext.keys();

    for (const filePath of allFilePaths) {
      const staticData = staticLinksContext(filePath);
      if (staticData && staticData.rules && Array.isArray(staticData.rules)) {
        const rule = staticData.rules.find(
          (r: { type: string; url: string; title: string }) =>
            (r.type === 'docs-page' || r.type === 'learning-journey') && r.url === `https://grafana.com${param}`
        );
        if (rule) {
          return rule;
        }
      }
    }
  } catch (error) {
    logger.error('Failed to load static links', { error });
  }

  // Case 4: Any Grafana docs URL (fallback for non-curated content)
  const isPathOnly =
    param.startsWith('/docs/') ||
    (param.startsWith('/') && classifyDocsUrl(`https://grafana.com${param}`).family === 'tutorial');
  const isFullGrafanaUrl = param.startsWith('https://grafana.com/') || param.startsWith('https://docs.grafana.com/');

  if (isPathOnly || isFullGrafanaUrl) {
    const fullUrl = param.startsWith('https://') ? param : `https://grafana.com${param}`;

    // SECURITY: Validate using isGrafanaDocsUrl which checks:
    // 1. Hostname is in ALLOWED_GRAFANA_DOCS_HOSTNAMES (prevents subdomain hijacking)
    // 2. Protocol is https (prevents protocol injection)
    // 3. Path contains valid docs paths (prevents arbitrary URL injection)
    if (!isGrafanaDocsUrl(fullUrl)) {
      logger.warn('Security: Rejected non-Grafana docs URL', { url: fullUrl });
      return null;
    }

    const learnTitle = getLearnUrlPlaceholderTitle(fullUrl);
    if (learnTitle) {
      return { type: 'learning-journey', url: fullUrl, title: learnTitle };
    }

    const pathSegments = param
      .replace(/^https:\/\/[^/]+/, '')
      .split('/')
      .filter(Boolean);
    const titleSegments = pathSegments.slice(1);

    const product = titleSegments[0] || 'Grafana';

    const meaningfulSegments = titleSegments.filter(
      (seg) => !['latest', 'next'].includes(seg) && !/^v?\d+(\.\d+)*$/.test(seg)
    );
    const pageTitle = meaningfulSegments[meaningfulSegments.length - 1] || 'Documentation';

    const title = `${formatSlug(pageTitle)} - ${formatSlug(product)} Docs`;

    return {
      type: isLegacyJourneyFamily(classifyDocsUrl(fullUrl)) ? 'learning-journey' : 'docs-page',
      url: fullUrl,
      title: title,
    };
  }

  return null;
}
