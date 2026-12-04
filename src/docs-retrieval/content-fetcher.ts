import { markGuideLoadStage, identifyGuideLoad } from '../lib/telemetry/guide-load';
import { diagnoseGuideError, guideSource } from '../lib/guide-diagnostics';
// Unified content fetcher - replaces docs-fetcher.ts and single-docs-fetcher.ts
// This version ONLY fetches content and extracts basic metadata
// All DOM processing is moved to React components
import { RawContent, ContentFetchResult, ContentFetchOptions, ContentType } from '../types/content.types';
import { isTrustedFinalUrl, isInteractiveLearningUrl } from '../security';
import { isDevModeEnabledGlobal } from '../utils/dev-mode';
import { generateJourneyContentWithExtras } from './learning-journey-helpers';
import { resolveRelativeUrls } from './resolve-relative-urls';
import { validateGuide } from '../validation';
import { generateUrlId } from './content-fetcher/url-utils';
import { extractMetadata } from './content-fetcher/metadata-extract';
import { simpleMarkdownToHtml, injectJourneyExtrasIntoJsonGuide } from './content-fetcher/cover-page';
import { fetchBundledInteractive } from './content-fetcher/bundled';
import { fetchBackendInteractive } from './content-fetcher/backend-guide';
import { enforceHttps, fetchRawHtml, generateUserFriendlyError } from './content-fetcher/fetch-raw';
import { appendLearnHomeDirectory } from './content-fetcher/learn-home';
import { planLearnJourney } from './content-fetcher/learn-journey';
import { logger } from '../lib/logging';
import { contentFileSiblingUrl } from '../lib/guide-content-file';
import { fetchPrivateCDNContent, PRIVATE_CDN_GUIDE, PRIVATE_CDN_REF } from '../lib/private-cdn-client';
import { classifyDocsUrl, isJourneyContent } from '../lib/docs-url-family';
import { getPrTestFetchId, stripPrTestMarker, withPrTestMarker } from '../lib/pr-test-marker';
import { recordContentFetch, recordContentFetchFallback, type ContentFetchTier } from '../lib/telemetry';

// Re-exported to keep the barrel surface stable: `injectJourneyExtrasIntoJsonGuide`
// is consumed by `components/docs-panel`, and `simpleMarkdownToHtml` by the
// sibling `content-fetcher.test.ts`.
export { simpleMarkdownToHtml, injectJourneyExtrasIntoJsonGuide };

/**
 * Wrap content as a JSON guide for unified rendering.
 * - If content is already a valid JSON guide, return it as-is
 * - If content is HTML, wrap it in a JSON guide with a single html block
 */
function wrapContentAsJsonGuide(content: string, url: string, title: string): string {
  const trimmed = content.trim();

  // Check if already a valid JSON guide
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed.id && parsed.title && Array.isArray(parsed.blocks)) {
        return content; // Already a JSON guide
      }
    } catch {
      // Not valid JSON, treat as HTML
    }
  }

  // Wrap HTML in JSON guide structure
  const jsonGuide = {
    id: `external-${generateUrlId(url)}`,
    title: title || 'External Content',
    blocks: [{ type: 'html', content: content }],
  };

  return JSON.stringify(jsonGuide);
}

function restorePrTestMarker(result: ContentFetchResult, markedUrl: string): ContentFetchResult {
  const fetchId = getPrTestFetchId(markedUrl);
  if (!fetchId || !result.content) {
    return result;
  }
  return { ...result, content: { ...result.content, url: withPrTestMarker(result.content.url, fetchId) } };
}

/**
 * Main unified content fetcher
 * Determines content type and fetches accordingly
 */
export async function fetchContent(url: string, options: ContentFetchOptions = {}): Promise<ContentFetchResult> {
  identifyGuideLoad(options.loadContext, url);
  const fetchStart = performance.now();
  let tier: ContentFetchTier = 'other';
  const execute = async (): Promise<ContentFetchResult> => {
    try {
      if (!url || typeof url !== 'string' || url.trim() === '') {
        logger.error('fetchContent called with invalid URL', { url });

        return {
          content: null,
          error: 'Invalid URL provided',
          errorType: 'other',
          diagnostic: { source: guideSource(url), stage: 'fetch', reason: 'invalid-url' },
        };
      }

      if (url.startsWith('bundled:')) {
        tier = 'bundled';
        return restorePrTestMarker(await fetchBundledInteractive(stripPrTestMarker(url)), url);
      }
      if (url.startsWith('backend-guide:')) {
        tier = 'backend-guide';
        return restorePrTestMarker(await fetchBackendInteractive(stripPrTestMarker(url), options.loadContext), url);
      }
      if (url === PRIVATE_CDN_REF) {
        try {
          const content = await fetchPrivateCDNContent();
          const guide = JSON.parse(content) as { id?: unknown; title?: unknown; blocks?: unknown };
          if (guide.id !== PRIVATE_CDN_GUIDE || typeof guide.title !== 'string' || !Array.isArray(guide.blocks)) {
            throw new Error('Invalid private guide');
          }
          return {
            content: {
              content,
              metadata: {
                title: guide.title,
                repository: 'private-cdn',
                packageManifest: { id: PRIVATE_CDN_GUIDE, type: 'guide', repository: 'private-cdn' },
              },
              type: 'interactive',
              url,
              lastFetched: new Date().toISOString(),
              isNativeJson: true,
            },
          };
        } catch {
          return {
            content: null,
            error: 'Private guide is unavailable',
            errorType: 'other',
            diagnostic: { source: 'other', stage: 'fetch', reason: 'backend-unavailable' },
          };
        }
      }

      // SECURITY: Validate URL is from a trusted source before fetching
      // Defense-in-depth: Even if callers validate, fetchContent provides final check
      // In production: Only Grafana docs, interactive learning domains, and bundled content
      // In dev mode: Also allows localhost and GitHub raw URLs for testing
      const isDevMode = isDevModeEnabledGlobal();
      const isTrustedSource = isTrustedFinalUrl(url);

      if (!isTrustedSource) {
        const errorMessage = isDevMode
          ? 'Only Grafana.com documentation, interactive learning URLs, localhost URLs, and GitHub raw URLs (dev mode) can be loaded'
          : 'Only Grafana.com documentation and interactive learning URLs can be loaded';

        return {
          content: null,
          error: errorMessage,
          errorType: 'other',
          diagnostic: { source: guideSource(url), stage: 'fetch', reason: 'blocked-url' },
        };
      }

      const hashFragment = parseHashFragment(stripPrTestMarker(url));
      const cleanUrl = removeHashFragment(url);
      const prTestFetchId = getPrTestFetchId(url);
      const contentUrl = (resolved: string) => (prTestFetchId ? withPrTestMarker(resolved, prTestFetchId) : resolved);

      // SECURITY: Enforce HTTPS to prevent MITM attacks
      if (!enforceHttps(cleanUrl)) {
        return {
          content: null,
          error: 'Only HTTPS URLs are allowed for security',
          errorType: 'other',
          diagnostic: { source: guideSource(url), stage: 'fetch', reason: 'blocked-url' },
        };
      }

      // Resolved before the page so a section URL can fetch its first step. Learn
      // publishes no content.json, so a Learn journey never tries that rung.
      const learnPlan = await planLearnJourney(cleanUrl, options.loadContext);
      const contentType = learnPlan ? 'learning-journey' : determineContentType(url);
      // Whether fetchRawHtml attempted the content.json ↔ unstyled.html ladder.
      // `learning-journey` is `isJourneyContent` (a path rule); interactive-learning
      // hosts reach the ladder through a separate branch, so they count too.
      const triedContentJsonLadder =
        (contentType === 'learning-journey' && !learnPlan) || isInteractiveLearningUrl(url);

      // fetchRawHtml resolves the content.json ↔ unstyled.html ladder
      // internally (tryGrafanaDocsContentLadder) — the tier isn't knowable
      // from the requested URL alone, only from its result.
      const fetchResult = await fetchRawHtml(learnPlan?.fetchUrl ?? cleanUrl, options);
      if (!fetchResult.html) {
        // Generate user-friendly error message based on error type
        const userFriendlyError = generateUserFriendlyError(fetchResult.error, cleanUrl);
        // Terminal ladder failure: both content.json and unstyled.html were
        // tried — classify as the deepest tier attempted, not `other`.
        if (triedContentJsonLadder) {
          tier = 'unstyled-html';
          recordContentFetchFallback({
            url,
            tierUsed: 'unstyled-html',
            ...(options.loadContext && { loadContext: options.loadContext }),
            errorType: fetchResult.error?.errorType || 'other',
          });
        }

        return {
          content: null,
          error: userFriendlyError,
          errorType: fetchResult.error?.errorType || 'other',
          statusCode: fetchResult.error?.statusCode,
          diagnostic: fetchResult.error?.diagnostic,
        };
      }

      // Use the final URL (after redirects) if available, otherwise use the requested URL
      const finalUrl = fetchResult.finalUrl || learnPlan?.fetchUrl || cleanUrl;

      // Determine if this is native JSON content (content.json) that doesn't need wrapping
      const isNativeJson = fetchResult.isNativeJson || false;
      tier = isNativeJson ? 'content-json' : 'unstyled-html';

      // These URLs always try content.json first (see tryGrafanaDocsContentLadder
      // / the isInteractiveLearningUrl branch in fetch-raw.ts) — landing on the
      // HTML tier for one of them means that ladder fell back.
      if (triedContentJsonLadder && tier === 'unstyled-html') {
        recordContentFetchFallback({
          url,
          ...(options.loadContext && { loadContext: options.loadContext }),
          tierUsed: 'unstyled-html',
          errorType: 'content-json-unavailable',
          ...(fetchResult.fallback && { diagnostic: fetchResult.fallback }),
        });
      }

      markGuideLoadStage(options.loadContext, 'decode');
      const metadata = await extractMetadata(fetchResult.html, finalUrl, contentType, isNativeJson, learnPlan);

      let jsonContent: string;

      if (isNativeJson) {
        try {
          const parsed = JSON.parse(fetchResult.html);

          // Check if the server returned null as a signal to fetch unstyled.html
          // JSON.parse("null") returns the JavaScript value null
          if (parsed === null) {
            tier = 'unstyled-html';
            recordContentFetchFallback({
              url,
              ...(options.loadContext && { loadContext: options.loadContext }),
              tierUsed: 'unstyled-html',
              errorType: 'content-json-null',
            });
            const htmlUrl = contentFileSiblingUrl(finalUrl, 'unstyled.html') ?? finalUrl;
            const htmlFetchResult = await fetchRawHtml(htmlUrl, options);

            if (!htmlFetchResult.html) {
              return {
                content: null,
                error: 'Content not available. The server returned null and no HTML fallback exists.',
                diagnostic: htmlFetchResult.error?.diagnostic,
                statusCode: htmlFetchResult.error?.statusCode,
                errorType: 'not-found',
              };
            }

            const htmlMetadata = await extractMetadata(htmlFetchResult.html, htmlUrl, contentType, false);
            let processedHtml = htmlFetchResult.html;

            if (contentType === 'learning-journey' && htmlMetadata.learningJourney) {
              // Defaults to skipped: the React cover-page TOC now renders its own
              // progress-aware Start/Resume CTA; an explicit `false` still opts
              // back into the legacy HTML button if a caller ever needs it.
              processedHtml = generateJourneyContentWithExtras(
                processedHtml,
                htmlMetadata.learningJourney,
                options.skipReadyToBegin ?? true
              );
            }

            jsonContent = wrapContentAsJsonGuide(processedHtml, htmlUrl, htmlMetadata.title);

            // Create content with HTML metadata
            const rawContent: RawContent = {
              content: jsonContent,
              metadata: htmlMetadata,
              type: contentType,
              url: contentUrl(htmlUrl),
              lastFetched: new Date().toISOString(),
              hashFragment,
              isNativeJson: false,
            };

            return { content: rawContent };
          }

          const validationResult = validateGuide(parsed, {
            allowDuplicateHeading: true,
            allowUnsupportedGuidedAction: true,
            allowGrotGraphErrors: true,
          });

          if (!validationResult.isValid) {
            const errorMessage = validationResult.errors[0]?.message || 'Schema validation failed';

            return {
              content: null,
              error: `Invalid guide: ${errorMessage}`,
              errorType: 'other',
              diagnostic: {
                source: guideSource(url),
                stage: 'validate',
                reason: 'schema-invalid',
                validationCount: validationResult.errors.length,
              },
            };
          }
          jsonContent = fetchResult.html; // Valid JSON guide
        } catch {
          return {
            content: null,
            error: 'The guide contains invalid JSON.',
            errorType: 'other',
            diagnostic: { source: guideSource(url), stage: 'decode', reason: 'invalid-json' },
          };
        }
      } else {
        // HTML content - apply learning journey extras then wrap
        let processedHtml = resolveRelativeUrls(fetchResult.html, finalUrl);
        processedHtml = await appendLearnHomeDirectory(processedHtml, finalUrl, options);
        if (contentType === 'learning-journey' && metadata.learningJourney) {
          processedHtml = generateJourneyContentWithExtras(
            processedHtml,
            metadata.learningJourney,
            options.skipReadyToBegin ?? true
          );
        }

        jsonContent = wrapContentAsJsonGuide(processedHtml, finalUrl, metadata.title);
      }

      const rawContent: RawContent = {
        content: jsonContent,
        metadata,
        type: contentType,
        url: contentUrl(finalUrl),
        lastFetched: new Date().toISOString(),
        hashFragment,
        isNativeJson,
      };

      return { content: rawContent };
    } catch (error) {
      logger.error('Failed to fetch guide content', { reason: diagnoseGuideError(error, guideSource(url)).reason });

      return {
        content: null,
        error: error instanceof SyntaxError ? 'The guide contains invalid JSON.' : 'Failed to load guide content.',
        errorType: 'other',
        diagnostic: diagnoseGuideError(error, guideSource(url)),
      };
    }
  };
  const result = await execute();
  if (!result.content && !result.diagnostic) {
    result.diagnostic = {
      source: guideSource(url),
      stage: 'fetch',
      reason: result.statusCode
        ? 'http-error'
        : result.errorType === 'not-found'
          ? 'not-found'
          : result.errorType === 'timeout'
            ? 'timeout'
            : 'unexpected-error',
      statusCode: result.statusCode,
    };
  }
  recordContentFetch({
    url,
    tier,
    durationMs: performance.now() - fetchStart,
    outcome: result.content ? 'ok' : 'error',
    diagnostic: result.diagnostic,
    loadContext: options.loadContext,
  });
  if (result.content && options.loadContext) {
    result.content = { ...result.content, loadContext: options.loadContext };
  }
  return result;
}

/**
 * Determine content type based on URL patterns
 * Uses proper URL parsing to prevent path injection attacks
 */
function determineContentType(url: string): ContentType {
  // Handle undefined or empty URL
  if (!url || typeof url !== 'string') {
    logger.warn('determineContentType called with invalid URL', { url });
    return 'single-doc';
  }

  // An unparseable URL classifies as `other`, which is a single doc
  return isJourneyContent(classifyDocsUrl(url)) ? 'learning-journey' : 'single-doc';
}

/**
 * Parse and remove hash fragment from URL
 */
function parseHashFragment(url: string): string | undefined {
  const hashIndex = url.indexOf('#');
  if (hashIndex >= 0) {
    return url.substring(hashIndex + 1);
  }
  return undefined;
}

function removeHashFragment(url: string): string {
  const hashIndex = url.indexOf('#');
  if (hashIndex >= 0) {
    return url.substring(0, hashIndex);
  }
  return url;
}
