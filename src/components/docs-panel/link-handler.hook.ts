import { useEffect, useLayoutEffect, useRef } from 'react';
import { activePrPreview } from '../../lib/pr-preview-fetch';
import { mapPreviewContentUrl } from '../../lib/pr-preview-core';
import { GrafanaTheme2 } from '@grafana/data';
import { handleKioskLinkClick, prepareKioskLink } from '../../utils/kiosk-navigation';
import { safeEventHandler } from '../../utils/safe-event-handler.util';
import {
  reportAppInteraction,
  UserInteraction,
  enrichWithJourneyContext,
  enrichWithStepContext,
  getContentTypeForAnalytics,
  AnalyticsContentType,
  AnalyticsLinkType,
} from '../../lib/analytics';
import { logger } from '../../lib/logging';
import { classifyDocsUrl, isDocsRootedLegacyJourney } from '../../lib/docs-url-family';
import { getJourneyProgress } from '../../docs-retrieval';
import {
  parseUrlSafely,
  isAllowedContentUrl,
  isLocalhostUrl,
  isInteractiveLearningUrl,
  isGitHubRawUrl,
} from '../../security';
import { isDevModeEnabledGlobal } from '../../utils/dev-mode';
import { isLearnJourneyModeUrl } from '../../utils/learn-journey-mode';
import { LearningJourneyTab } from '../../types/content-panel.types';
import type { DocsPanelModelOperations, OpenDocsOptions, OpenLearningJourneyOptions } from './types';

/**
 * The only `data-interaction-location` values a trusted cover-page producer
 * ever sets. `startElement` can be an element from rendered guide content, so
 * an unrecognized value is treated as absent rather than forwarded verbatim —
 * unbounded values from remote content must never reach an analytics
 * dimension.
 */
const KNOWN_INTERACTION_LOCATIONS = new Set(['get_started_cta', 'resume_cta', 'module_row_click']);
const KNOWN_ROW_STATES = new Set(['up_next', 'completed', 'ahead']);

interface UseLinkClickHandlerProps {
  contentRef: React.RefObject<HTMLDivElement | null>;
  activeTab: LearningJourneyTab | null;
  theme: GrafanaTheme2;
  model: {
    loadTab: DocsPanelModelOperations['loadTab'];
    openLearningJourney: (url: string, title: string, options?: OpenLearningJourneyOptions) => void;
    openDocsPage?: (url: string, title: string, options?: OpenDocsOptions) => void;
    getActiveTab: () => LearningJourneyTab | null;
    navigateToNextMilestone: () => void;
    navigateToPreviousMilestone: () => void;
    canNavigateNext: () => boolean;
    canNavigatePrevious: () => boolean;
  };
}

// All link clicks intercepted by this hook are sourced from rendered guide
// content — the user is reading docs and clicking an embedded link. This
// surface needs the alignment check (it's in NEEDS_ALIGNMENT_CHECK_SOURCES)
// since clicking a link in the docs panel doesn't guarantee the user is on
// the right page for the new guide.
const CONTENT_LINK_OPTS = { source: 'content_link' as const };

/**
 * SECURITY: Validate URL is from a trusted Grafana source
 * Interactive learning URLs are handled separately in the link handler
 * This function is for Grafana.com docs and localhost/GitHub (dev mode)
 */
function isValidGrafanaContentUrl(url: string): boolean {
  const isDevMode = isDevModeEnabledGlobal();
  return isAllowedContentUrl(url) || (isDevMode && isLocalhostUrl(url)) || (isDevMode && isGitHubRawUrl(url));
}

export function useLinkClickHandler({ contentRef, activeTab, theme, model }: UseLinkClickHandlerProps) {
  // Synchronous re-entrancy guard for data-journey-start clicks: loadTab's own
  // isLoading is React state (not readable until the next render), so a rapid
  // double-click on the cover-page CTA or a module row could re-enter before
  // the first call's loading state ever becomes visible. Both clicks target
  // the same (tabId, url) pair, so this is a wasted-fetch/duplicate-analytics
  // concern rather than a correctness one — a ref latch is enough.
  const journeyStartInFlightRef = useRef(false);

  useEffect(() => {
    const navigationUrl = (value: string) => {
      const source = activeTab?.content?.url ?? activeTab?.baseUrl ?? '';
      const snapshot = activePrPreview(source);
      if (!snapshot || value.startsWith('bundled:')) {
        return value;
      }
      return mapPreviewContentUrl(new URL(value, source).href, snapshot, snapshot.fetchId);
    };
    const loadJourneyTab = (tabId: string, url: string, explicitGuideId?: string) => {
      return model.loadTab(tabId, navigationUrl(url), { explicitGuideId });
    };
    const handleLinkClick = (event: MouseEvent) => {
      if (handleKioskLinkClick(event, true)) {
        return;
      }
      const target = event.target as HTMLElement;

      // Handle both button and anchor elements with data-journey-start
      const startElement = target.closest('[data-journey-start="true"]') as HTMLElement;

      if (startElement) {
        safeEventHandler(event, {
          preventDefault: true,
          stopPropagation: true,
        });

        if (journeyStartInFlightRef.current) {
          return;
        }

        const startJourneyTab = (tabId: string, url: string, explicitGuideId?: string) => {
          journeyStartInFlightRef.current = true;
          loadJourneyTab(tabId, url, explicitGuideId).finally(() => {
            journeyStartInFlightRef.current = false;
          });
        };

        // Get the milestone URL (and, when the click target carried one, the
        // manifest guide id it resolved from — GuideList's rows and
        // the cover-page CTA both set this) from the button's data attributes.
        const milestoneUrl = startElement.getAttribute('data-milestone-url');
        const milestoneId = startElement.getAttribute('data-milestone-id') ?? undefined;
        const activeTab = model.getActiveTab();

        if (milestoneUrl && activeTab) {
          // Cover-page producers (LearningPathTableOfContents, GuideList) tag
          // their own trigger via data-interaction-location so a fresh start,
          // a resume, and a direct module-row click stay distinguishable in
          // analytics; the legacy injected HTML button carries none, so it
          // keeps its original label.
          const rawInteractionLocation = startElement.getAttribute('data-interaction-location');
          const interactionLocation =
            rawInteractionLocation && KNOWN_INTERACTION_LOCATIONS.has(rawInteractionLocation)
              ? rawInteractionLocation
              : 'ready_to_begin_button';
          const rawRowState = startElement.getAttribute('data-row-state');
          const rowState =
            interactionLocation === 'module_row_click' && rawRowState && KNOWN_ROW_STATES.has(rawRowState)
              ? rawRowState
              : undefined;
          reportAppInteraction(UserInteraction.StartLearningJourneyClick, {
            content_title: activeTab.title,
            content_url: activeTab.baseUrl,
            interaction_location: interactionLocation,
            total_milestones: activeTab.content?.metadata?.learningJourney?.totalMilestones || 0,
            ...(rowState && { row_state: rowState }),
          });

          // Navigate directly to the first milestone URL. Use the unified
          // dispatcher so package-backed journeys re-run their docs loader.
          startJourneyTab(activeTab.id, milestoneUrl, milestoneId);
        } else if (
          activeTab?.content?.metadata?.learningJourney?.milestones &&
          activeTab.content.metadata.learningJourney.milestones.length > 0
        ) {
          // Fallback: use the first milestone from content metadata
          const firstMilestone = activeTab.content.metadata.learningJourney.milestones[0];
          if (firstMilestone?.url) {
            reportAppInteraction(UserInteraction.StartLearningJourneyClick, {
              content_title: activeTab.title,
              content_url: activeTab.baseUrl,
              interaction_location: 'ready_to_begin_button_fallback',
              total_milestones: activeTab.content.metadata.learningJourney.milestones.length,
            });

            startJourneyTab(activeTab.id, firstMilestone.url, firstMilestone.id);
          }
        } else {
          logger.warn('No milestone URL found to navigate to');
        }
        return;
      }

      // Handle regular anchor links for Grafana docs and bundled interactives
      const anchor = target.closest('a[href]') as HTMLAnchorElement;

      if (
        anchor &&
        anchor.target !== '_blank' &&
        !startElement &&
        !target.closest('[data-side-journey-link]') &&
        !target.closest('[data-related-journey-link]') &&
        !target.closest('img.content-image')
      ) {
        const href = anchor.getAttribute('href');

        if (href) {
          // Support bundled interactives: href like bundled:prometheus-grafana-101
          if (href.startsWith('bundled:')) {
            safeEventHandler(event, {
              preventDefault: true,
              stopPropagation: true,
            });
            const linkText = anchor.textContent?.trim() || 'interactive guide';
            if ('openDocsPage' in model && typeof model.openDocsPage === 'function') {
              model.openDocsPage(navigationUrl(href), linkText, CONTENT_LINK_OPTS);
            } else {
              model.openLearningJourney(navigationUrl(href), linkText, CONTENT_LINK_OPTS);
            }
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext({
                content_url: href,
                content_type: getContentTypeForAnalytics(href, AnalyticsContentType.Docs),
                link_text: linkText,
                source_page: activeTab?.content?.url || 'unknown',
                link_type: AnalyticsLinkType.BundledInteractive,
                interaction_location: 'bundled_link',
              })
            );
            return;
          }
          // Handle relative fragment links (like #section-name)
          if (href.startsWith('#')) {
            // Let the browser handle fragment navigation naturally
            return;
          }

          // Resolve relative URLs against current page base URL
          let resolvedUrl = href;
          if (!href.startsWith('http') && !href.startsWith('/')) {
            // This is a relative link like "alertmanager/" or "../parent/"
            const currentPageUrl = activeTab?.content?.url;
            if (currentPageUrl) {
              try {
                const baseUrl = new URL(currentPageUrl);
                resolvedUrl = new URL(href, baseUrl).href;
              } catch (error) {
                logger.warn('Failed to resolve relative URL', { href, base: currentPageUrl, error });
                // Fallback: assume it's relative to Grafana docs root
                resolvedUrl = `https://grafana.com/docs/${href}`;
              }
            } else {
              // No base URL available, assume it's relative to Grafana docs root
              resolvedUrl = `https://grafana.com/docs/${href}`;
            }
          }

          // Handle Grafana docs and guides links (including resolved relative links)
          // Use secure URL validation to prevent domain hijacking
          // Resolve any remaining relative paths against the current page's base URL
          let fullUrl: string;
          if (resolvedUrl.startsWith('http')) {
            fullUrl = resolvedUrl;
          } else {
            // Absolute path like "/docs/something" - resolve against current page base
            const baseUrl = activeTab?.content?.url || 'https://grafana.com';
            try {
              fullUrl = new URL(resolvedUrl, baseUrl).href;
            } catch (error) {
              logger.warn('Failed to resolve URL against base', { url: resolvedUrl, base: baseUrl, error });
              // Fallback to grafana.com only if resolution fails
              fullUrl = `https://grafana.com${resolvedUrl}`;
            }
          }

          if (isValidGrafanaContentUrl(fullUrl)) {
            safeEventHandler(event, {
              preventDefault: true,
              stopPropagation: true,
            });

            const linkText = anchor.textContent?.trim() || 'Documentation';

            // Parse URL to check pathname (already validated by isValidGrafanaContentUrl)
            const urlObj = parseUrlSafely(fullUrl);
            const classification = classifyDocsUrl(fullUrl);
            const isLearningJourney =
              isDocsRootedLegacyJourney(classification) || isLearnJourneyModeUrl(classification);

            const journey = activeTab?.content?.metadata?.learningJourney;
            const activeLearn = journey?.baseUrl ? classifyDocsUrl(journey.baseUrl).learn : undefined;
            const targetLearn = classification.learn;
            const milestone =
              targetLearn?.kind === 'step' &&
              targetLearn.journeyBaseUrl &&
              targetLearn.journeyBaseUrl === activeLearn?.journeyBaseUrl
                ? journey?.milestones?.find((item) => {
                    const location = classifyDocsUrl(item.url).learn;
                    return (
                      location?.journeyBaseUrl === targetLearn.journeyBaseUrl &&
                      location?.relativePath === targetLearn.relativePath
                    );
                  })
                : undefined;
            const isSameJourneyStep = Boolean(isLearningJourney && activeTab && milestone);
            if (isSameJourneyStep && activeTab && milestone) {
              loadJourneyTab(activeTab.id, fullUrl, milestone.id);
            } else if (isLearningJourney) {
              model.openLearningJourney(navigationUrl(fullUrl), linkText, CONTENT_LINK_OPTS);
            } else {
              // For regular docs and guides, use openDocsPage if available, otherwise openLearningJourney
              if ('openDocsPage' in model && typeof model.openDocsPage === 'function') {
                model.openDocsPage(navigationUrl(fullUrl), linkText, CONTENT_LINK_OPTS);
              } else {
                model.openLearningJourney(navigationUrl(fullUrl), linkText, CONTENT_LINK_OPTS);
              }
            }

            // Track analytics for opening extra resources (docs/tutorials)
            const contentType = isLearningJourney ? AnalyticsContentType.LearningJourney : AnalyticsContentType.Docs;
            const isTutorial = urlObj?.pathname.startsWith('/tutorials/');
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext({
                content_url: fullUrl,
                content_type: getContentTypeForAnalytics(fullUrl, contentType),
                link_text: linkText,
                source_page: activeTab?.content?.url || 'unknown',
                link_type: isTutorial ? AnalyticsLinkType.Tutorial : AnalyticsLinkType.Docs,
                interaction_location: isSameJourneyStep ? 'same_journey_step_link' : 'content_link',
              })
            );
          }
          // Handle interactive learning links - open in app
          else if (isInteractiveLearningUrl(href)) {
            safeEventHandler(event, {
              preventDefault: true,
              stopPropagation: true,
            });

            const linkText = anchor.textContent?.trim() || 'Interactive Learning';

            // Open interactive learning content in app
            if ('openDocsPage' in model && typeof model.openDocsPage === 'function') {
              model.openDocsPage(navigationUrl(resolvedUrl), linkText, CONTENT_LINK_OPTS);
            } else {
              model.openLearningJourney(navigationUrl(resolvedUrl), linkText, CONTENT_LINK_OPTS);
            }

            // Track analytics for interactive learning link
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext(
                enrichWithJourneyContext(
                  {
                    content_url: resolvedUrl,
                    content_type: getContentTypeForAnalytics(resolvedUrl, AnalyticsContentType.Docs),
                    link_text: linkText,
                    source_page: activeTab?.content?.url || 'unknown',
                    link_type: AnalyticsLinkType.InteractiveLearning,
                    interaction_location: 'interactive_learning_link',
                  },
                  activeTab?.content,
                  activeTab?.content ? getJourneyProgress(activeTab.content) : 0
                )
              )
            );
          }
          // For ALL other external links, immediately open in new browser tab
          else if (href.startsWith('http')) {
            safeEventHandler(event, {
              preventDefault: true,
              stopPropagation: true,
            });

            const linkText = anchor.textContent?.trim() || 'External Link';

            // Track analytics for external link clicks opening in browser
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext(
                enrichWithJourneyContext(
                  {
                    content_url: resolvedUrl,
                    content_type: getContentTypeForAnalytics(resolvedUrl, AnalyticsContentType.Docs),
                    link_text: linkText,
                    source_page: activeTab?.content?.url || 'unknown',
                    link_type: AnalyticsLinkType.ExternalBrowser,
                    interaction_location: 'external_link',
                  },
                  activeTab?.content,
                  activeTab?.content ? getJourneyProgress(activeTab.content) : 0
                )
              )
            );

            // Delay to ensure analytics event is sent before opening new tab
            setTimeout(() => {
              window.open(resolvedUrl, '_blank', 'noopener,noreferrer');
            }, 100);
          }
        }
      }

      // Handle image lightbox clicks
      const image = target.closest('img.content-image') as HTMLImageElement;

      if (image) {
        safeEventHandler(event, {
          preventDefault: true,
          stopPropagation: true,
        });

        const imageSrc = image.src;
        const imageAlt = image.alt || 'Image';

        createImageLightbox(imageSrc, imageAlt, theme);
      }

      // Handle side journey links
      const sideJourneyLink = target.closest('[data-side-journey-link]') as HTMLAnchorElement;

      if (sideJourneyLink) {
        safeEventHandler(event, {
          preventDefault: true,
          stopPropagation: true,
        });

        // Get URL from href attribute instead of data attribute
        const linkUrl = sideJourneyLink.getAttribute('href');
        const linkTitle = sideJourneyLink.textContent?.trim() || 'Side Journey';

        if (linkUrl) {
          // Convert relative URLs to full URLs
          // Side journey links come from metadata and should resolve against the journey base
          let fullUrl: string;
          if (linkUrl.startsWith('http')) {
            fullUrl = linkUrl;
          } else {
            // Resolve against current learning journey's base URL
            const baseUrl = activeTab?.content?.metadata?.learningJourney?.baseUrl || 'https://grafana.com';
            try {
              fullUrl = new URL(linkUrl, baseUrl).href;
            } catch (error) {
              logger.warn('Failed to resolve side journey URL', { url: linkUrl, error });
              // Fallback to grafana.com only if resolution fails
              fullUrl = linkUrl.startsWith('/')
                ? `https://grafana.com${linkUrl}`
                : `https://grafana.com/docs/${linkUrl}`;
            }
          }

          // Check if URL passes security validation for in-app opening
          if (isValidGrafanaContentUrl(fullUrl)) {
            // Open side journey links in new app tabs (as docs pages)
            if ('openDocsPage' in model && typeof model.openDocsPage === 'function') {
              model.openDocsPage(navigationUrl(fullUrl), linkTitle, CONTENT_LINK_OPTS);
            } else {
              // Fallback to learning journey handler
              model.openLearningJourney(navigationUrl(fullUrl), linkTitle, CONTENT_LINK_OPTS);
            }

            // Track analytics for side journey clicks as extra resource
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext(
                enrichWithJourneyContext(
                  {
                    content_url: fullUrl,
                    content_type: getContentTypeForAnalytics(fullUrl, AnalyticsContentType.Docs),
                    link_text: linkTitle,
                    source_page: activeTab?.content?.url || 'unknown',
                    link_type: AnalyticsLinkType.SideJourney,
                    interaction_location: 'side_journey_link',
                  },
                  activeTab?.content,
                  activeTab?.content ? getJourneyProgress(activeTab.content) : 0
                )
              )
            );
          } else if (fullUrl.startsWith('http')) {
            // External URL - open in browser tab instead of blocking
            // Track analytics for external side journey link clicks
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext(
                enrichWithJourneyContext(
                  {
                    content_url: fullUrl,
                    content_type: getContentTypeForAnalytics(fullUrl, AnalyticsContentType.Docs),
                    link_text: linkTitle,
                    source_page: activeTab?.content?.url || 'unknown',
                    link_type: AnalyticsLinkType.SideJourneyExternal,
                    interaction_location: 'side_journey_link',
                  },
                  activeTab?.content,
                  activeTab?.content ? getJourneyProgress(activeTab.content) : 0
                )
              )
            );

            // Delay to ensure analytics event is sent before opening new tab
            setTimeout(() => {
              window.open(fullUrl, '_blank', 'noopener,noreferrer');
            }, 100);
          }
        }
      }

      // Handle related journey links (open in new app tabs)
      const relatedJourneyLink = target.closest('[data-related-journey-link]') as HTMLAnchorElement;

      if (relatedJourneyLink) {
        safeEventHandler(event, {
          preventDefault: true,
          stopPropagation: true,
        });

        // Get URL from href attribute and title from text content (like side journeys)
        const linkUrl = relatedJourneyLink.getAttribute('href');
        const linkTitle = relatedJourneyLink.textContent?.trim() || 'Related Journey';

        if (linkUrl) {
          // Convert relative URLs to full URLs
          // Related journey links come from metadata and should resolve against the journey base
          let fullUrl: string;
          if (linkUrl.startsWith('http')) {
            fullUrl = linkUrl;
          } else {
            // Resolve against current learning journey's base URL
            const baseUrl = activeTab?.content?.metadata?.learningJourney?.baseUrl || 'https://grafana.com';
            try {
              fullUrl = new URL(linkUrl, baseUrl).href;
            } catch (error) {
              logger.warn('Failed to resolve related journey URL', { url: linkUrl, error });
              // Fallback to grafana.com only if resolution fails
              fullUrl = linkUrl.startsWith('/')
                ? `https://grafana.com${linkUrl}`
                : `https://grafana.com/docs/${linkUrl}`;
            }
          }

          // Check if URL passes security validation for in-app opening
          if (isValidGrafanaContentUrl(fullUrl)) {
            model.openLearningJourney(navigationUrl(fullUrl), linkTitle, CONTENT_LINK_OPTS);

            // Track analytics for related journey clicks
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext(
                enrichWithJourneyContext(
                  {
                    content_url: fullUrl,
                    content_type: getContentTypeForAnalytics(fullUrl, AnalyticsContentType.LearningJourney),
                    link_text: linkTitle,
                    source_page: activeTab?.content?.url || 'unknown',
                    link_type: AnalyticsLinkType.RelatedJourney,
                    interaction_location: 'related_journey_link',
                  },
                  activeTab?.content,
                  activeTab?.content ? getJourneyProgress(activeTab.content) : 0
                )
              )
            );
          } else if (fullUrl.startsWith('http')) {
            // External URL - open in browser tab instead of blocking
            // Track analytics for external related journey link clicks
            reportAppInteraction(
              UserInteraction.OpenExtraResource,
              enrichWithStepContext(
                enrichWithJourneyContext(
                  {
                    content_url: fullUrl,
                    content_type: getContentTypeForAnalytics(fullUrl, AnalyticsContentType.Docs),
                    link_text: linkTitle,
                    source_page: activeTab?.content?.url || 'unknown',
                    link_type: AnalyticsLinkType.RelatedJourneyExternal,
                    interaction_location: 'related_journey_link',
                  },
                  activeTab?.content,
                  activeTab?.content ? getJourneyProgress(activeTab.content) : 0
                )
              )
            );

            // Delay to ensure analytics event is sent before opening new tab
            setTimeout(() => {
              window.open(fullUrl, '_blank', 'noopener,noreferrer');
            }, 100);
          }
        }
      }

      // Handle bottom navigation buttons (Previous/Next) with data-journey-nav attribute
      const journeyNavButton = target.closest('[data-journey-nav]') as HTMLElement;

      if (journeyNavButton) {
        safeEventHandler(event, {
          preventDefault: true,
          stopPropagation: true,
        });

        const navDirection = journeyNavButton.getAttribute('data-journey-nav');
        const activeTab = model.getActiveTab();

        if (navDirection === 'prev' && model.canNavigatePrevious()) {
          // Log the destination milestone (where the user is heading TO), not
          // the origin — mirrors the toolbar handler in
          // LearningJourneyMilestoneToolbar.tsx so the two surfaces agree.
          const ljPrev = activeTab?.content?.metadata.learningJourney;
          reportAppInteraction(UserInteraction.MilestoneArrowInteractionClick, {
            content_title: activeTab?.title || 'unknown',
            content_url: activeTab?.baseUrl || 'unknown',
            current_milestone: Math.max(0, (ljPrev?.currentMilestone ?? 0) - 1),
            total_milestones: ljPrev?.totalMilestones || 0,
            direction: 'backward',
            interaction_location: 'bottom_navigation',
            completion_percentage: activeTab?.content ? getJourneyProgress(activeTab.content) : 0,
          });
          model.navigateToPreviousMilestone();
        } else if (navDirection === 'next' && model.canNavigateNext()) {
          const ljNext = activeTab?.content?.metadata.learningJourney;
          reportAppInteraction(UserInteraction.MilestoneArrowInteractionClick, {
            content_title: activeTab?.title || 'unknown',
            content_url: activeTab?.baseUrl || 'unknown',
            current_milestone: Math.min(ljNext?.totalMilestones ?? 0, (ljNext?.currentMilestone ?? 0) + 1),
            total_milestones: ljNext?.totalMilestones || 0,
            direction: 'forward',
            interaction_location: 'bottom_navigation',
            completion_percentage: activeTab?.content ? getJourneyProgress(activeTab.content) : 0,
          });

          model.navigateToNextMilestone();
        }
      }

      // Also handle buttons with specific text content as fallback
      const button = target.closest('button') as HTMLButtonElement;

      if (button && !journeyNavButton) {
        const buttonText = button.textContent?.trim().toLowerCase();

        // Check if this looks like a navigation button in the content area
        if (
          (buttonText?.includes('previous') || buttonText?.includes('prev') || buttonText?.includes('←')) &&
          button.closest('[class*="content"]')
        ) {
          safeEventHandler(event, {
            preventDefault: true,
            stopPropagation: true,
          });
          if (model.canNavigatePrevious()) {
            model.navigateToPreviousMilestone();
          }
        } else if (
          (buttonText?.includes('next') || buttonText?.includes('→')) &&
          button.closest('[class*="content"]')
        ) {
          safeEventHandler(event, {
            preventDefault: true,
            stopPropagation: true,
          });
          if (model.canNavigateNext()) {
            model.navigateToNextMilestone();
          }
        }
      }
    };

    const contentElement = contentRef.current;
    if (contentElement) {
      contentElement.addEventListener('click', handleLinkClick);
      return () => {
        contentElement.removeEventListener('click', handleLinkClick);
      };
    }
    return undefined;
  }, [contentRef, theme, activeTab, model]);

  // Whenever the legacy bottom nav is emitted (appendBottomNavigationToContent) both buttons render — real
  // disabled state is decided here, live, against the track-aware model.
  useLayoutEffect(() => {
    const contentElement = contentRef.current;
    if (!contentElement) {
      return;
    }

    const syncBottomNavDisabled = () => {
      contentElement.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((anchor) => prepareKioskLink(anchor, true));
      const nextButton = contentElement.querySelector<HTMLButtonElement>('.journey-nav-next');
      const prevButton = contentElement.querySelector<HTMLButtonElement>('.journey-nav-prev');
      if (nextButton) {
        nextButton.disabled = !model.canNavigateNext();
      }
      if (prevButton) {
        prevButton.disabled = !model.canNavigatePrevious();
      }
    };

    syncBottomNavDisabled();

    // ContentProcessor can swap the DOM tree without activeTab.content
    // changing (e.g. async snippet inlining) — re-sync on any such mutation.
    // childList/subtree only, so the `disabled` writes above don't retrigger this.
    const observer = new MutationObserver(syncBottomNavDisabled);
    observer.observe(contentElement, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
    };
  }, [contentRef, activeTab?.content, activeTab?.activeTrackId, activeTab?.activeTrackMilestones, model]);
}

// `_theme` is unread: the modal is still hard-coded to fixed colours.
function createImageLightbox(imageSrc: string, imageAlt: string, _theme: GrafanaTheme2) {
  // Prevent multiple modals
  if (document.querySelector('.journey-image-modal')) {
    return;
  }

  // SECURITY: Use DOM methods instead of innerHTML to prevent XSS
  // Building the modal structure safely using createElement and textContent

  const imageModal = document.createElement('div');
  imageModal.className = 'journey-image-modal';

  const backdrop = document.createElement('div');
  backdrop.className = 'journey-image-modal-backdrop';

  const container = document.createElement('div');
  container.className = 'journey-image-modal-container';

  // Header section
  const header = document.createElement('div');
  header.className = 'journey-image-modal-header';

  // Title - SECURITY: Use textContent to prevent HTML injection
  const title = document.createElement('h3');
  title.className = 'journey-image-modal-title';
  title.textContent = imageAlt; // Safe: textContent escapes HTML

  // Close button
  const closeButton = document.createElement('button');
  closeButton.className = 'journey-image-modal-close';
  closeButton.setAttribute('aria-label', 'Close image');

  // eslint-disable-next-line no-restricted-syntax -- Static SVG literal, no user input
  closeButton.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <line x1="18" y1="6" x2="6" y2="18"></line>
      <line x1="6" y1="6" x2="18" y2="18"></line>
    </svg>
  `;

  header.appendChild(title);
  header.appendChild(closeButton);

  // Content section
  const content = document.createElement('div');
  content.className = 'journey-image-modal-content';

  // Image - SECURITY: Use setAttribute to safely set src and alt
  const image = document.createElement('img');
  image.className = 'journey-image-modal-image';
  image.setAttribute('src', imageSrc); // Safe: setAttribute escapes
  image.setAttribute('alt', imageAlt); // Safe: setAttribute escapes

  content.appendChild(image);

  // Assemble modal structure
  container.appendChild(header);
  container.appendChild(content);
  backdrop.appendChild(container);
  imageModal.appendChild(backdrop);

  document.body.appendChild(imageModal);

  // Close modal utility
  const closeModal = () => {
    document.body.removeChild(imageModal);
    document.body.style.overflow = '';
  };

  // Close on backdrop click - use direct reference instead of querySelector
  backdrop.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) {
      closeModal();
    }
  });

  // Close on close button click - use direct reference instead of querySelector
  closeButton.addEventListener('click', closeModal);

  // Close on Escape key
  const handleEscape = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      closeModal();
      document.removeEventListener('keydown', handleEscape);
    }
  };
  document.addEventListener('keydown', handleEscape);

  // Prevent background scroll
  document.body.style.overflow = 'hidden';
}
