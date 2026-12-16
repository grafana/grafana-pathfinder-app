/**
 * Security utilities barrel export
 *
 * Centralizes exports for all security-related utilities including:
 * - URL validation and sanitization
 * - HTML sanitization (XSS protection)
 * - Log sanitization (injection protection)
 * - Regex safety (ReDoS protection)
 */

// URL validation and sanitization
export {
  parseUrlSafely,
  isGrafanaDomain,
  isGrafanaDocsUrl,
  isInteractiveLearningUrl,
  isGitHubRawUrl,
  isLocalhostUrl,
  isAllowedContentUrl,
  isPrivateGuideContentUrl,
  isTrustedFinalUrl,
  validateTutorialUrl,
  validateRedirectPath,
  isYouTubeDomain,
  isVimeoDomain,
  type UrlValidation,
} from './url-validator';

// HTML sanitization
export { sanitizeDocumentationHTML, sanitizeTextForDisplay, escapeHtml, sanitizeHtmlUrl } from './html-sanitizer';
export { sanitizeDiagramSvg } from './svg-sanitizer';

// Log sanitization
export { sanitizeForLogging } from './log-sanitizer';
