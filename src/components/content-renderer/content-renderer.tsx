import { isBundledTutorial } from '../../lib/bundled-tutorial-identity';
import { CompletionObservationProvider } from './completion-observation-provider';
import type { CompletionSource } from '../../completion-records/types';

import { handleKioskLinkClick } from '../../utils/kiosk-navigation';
import { getGuideResponseId } from '../../lib/guide-response-id';
import { GuideLoadTelemetryContext, GuideRenderBoundary } from './GuideRenderBoundary';
import { finishGuideLoad, pauseGuideLoad, resumeGuideLoad } from '../../lib/telemetry/guide-load';
import { useIsAlignmentPaused } from '../../global-state/alignment-pending-context';
import React, { useRef, useEffect, useLayoutEffect, useMemo, useState, useCallback, useSyncExternalStore } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { TabsBar, Tab, TabContent, Badge, Tooltip, LoadingPlaceholder, Button, Icon, useStyles2 } from '@grafana/ui';
import { getSelectionStyles } from './content-renderer.styles';
import { getMilestoneScrollKey, useMilestoneScroll } from './useMilestoneScroll';
import { getContentHtmlClass, guideArticleHeadings } from '../../styles/content-html.styles';
import { getTypographyVariant } from '../../styles/typography-compat';

import { RawContent, ContentParseResult, GuideCountingSource, Milestone } from '../../types/content.types';
import { logger } from '../../lib/logging';
import { focusRequestedStepHeading } from '../../lib/step-focus';
import {
  parseHTMLToComponents,
  ParsedElement,
  parseJsonGuide,
  isJsonGuideContent,
  resolveRelativeUrls,
  CodeBlock,
  CollapsibleBlock,
  CalloutBlock,
  LearnCallout,
  LearnDirectory,
  LearnDirectoryItem,
  ExpandableTable,
  ImageRenderer,
  ContentParsingError,
  VideoRenderer,
  YouTubeVideoRenderer,
  VimeoVideoRenderer,
  MermaidDiagram,
  GuideResponseProvider,
  useGuideResponses,
  isJourneyCoverPage,
  omitLearnCoverTitle,
  getCurrentMilestone,
  resolveSurfaceCompletionIdentity,
  recordGuideCompletionForSurface,
  type SurfaceCompletionInput,
} from '../../docs-retrieval';
import { guideHasSnippetRefs, inlineSnippetRefsInGuideWithStatus, prSnippetResolver } from '../../snippet-engine';
import type { JsonGuide } from '../../types/json-guide.types';
import {
  InteractiveSection,
  InteractiveStep,
  InteractiveMultiStep,
  InteractiveGuided,
  InteractiveQuiz,
  InteractiveConditional,
  InputBlock,
  DatasourceCheckStep,
  TerminalStep,
  TerminalConnectStep,
  CodeBlockStep,
  ChallengeBlock,
  GrotGuideBlock,
  resetInteractiveCounters,
  registerSectionSteps,
  getDocumentStepPosition,
  DEFAULT_INTERACTIVE_SECTION_TITLE,
} from '../interactive-tutorial';
import { STEP_TYPE_PARSE_KEYS } from '../interactive-tutorial/step-type-registry';
import { GuideRequirementsProvider, SequentialRequirementsManager } from '../../requirements-manager';
import { isInteractiveLearningUrl } from '../../security';
import {
  useTextSelection,
  AssistantSelectionPopover,
  buildDocumentContext,
  AssistantCustomizable,
  AssistantBlockWrapper,
  TextSelectionState,
} from '../../integrations/assistant-integration';
import { substituteVariables } from '../../utils/variable-substitution';
import {
  STANDALONE_SECTION_ID,
  getGuideCompletionSource,
  peekGuidePercentage,
  isBlockEditorPreviewUrl,
  markGuideEndViewed,
  refreshGuidePercentageOnLoad,
  refreshAndNotifyGuideProgress,
  takeLoadCompletionCrossing,
} from '../../global-state/completion-store';
import { registerCompatibilityGuideId } from '../../global-state/guide-identity';
import { subscribeProgressEvent } from '../../global-state/progress-events';
import { assertExhaustive } from '../../lib/assert-exhaustive';
import { useGuideIdentityRegistration } from './useGuideIdentityRegistration';
import { GuideContentKeyContext } from '../interactive-tutorial/guide-content-key-context';
import { GuideAnalyticsIdentityContext } from '../interactive-tutorial/guide-analytics-identity-context';
import { useResolvedGuideContentKey } from '../../global-state/guide-content-key';
import { contentKeyForUrl } from '../../global-state/content-key';
import {
  evictGuideIndex,
  getGuideIndex,
  getGuideIndexEvictionRevision,
  publishGuideIndex,
  setGuideChoiceResponses,
  subscribeGuideIndexEvictions,
} from '../../global-state/active-guide-index';
import { resolveCountedBlockStepId } from '../../global-state/guide-step-id-resolver';
import { computeGuideBlockIndex } from '../../lib/guide-stats';
import { createChoiceProgressModel } from '../../lib/guide-stats/choice-progress';
import { selectCountingTree } from '../../lib/guide-counting-source';
import { StorageEvents } from '../../lib/event-names';
import {
  LearningPathTableOfContents,
  type LearningPathTableOfContentsProps,
} from '../LearningPaths/LearningPathTableOfContents';
import { LearningPathBadges } from '../LearningPaths/LearningPathBadges';
import { LearningPathOverviewTabs } from '../LearningPaths/LearningPathOverviewTabs';
import { getCourseCompletionBadges } from '../../learning-paths';
import { Prerequisites } from '../Prerequisites';
import { AUTHORING_GUIDE_FLAG } from '../../constants/authoring-guide';
import { isAuthoringGuideReference } from '../../utils/authoring-guide-enablement';
import { useBooleanFlag } from '../../utils/openfeature';
import { MarkCompleteFooter } from '../mark-complete';
import { getUserScope } from '../../lib/user-scope';
import { t } from '@grafana/i18n';
import { openLearningHome } from '../docs-panel/utils/open-catalog-browser';
import { MyLearningErrorBoundary } from '../docs-panel/components/MyLearningErrorBoundary';
import { resolveFullScreenFallbackLocation, resolveFullScreenManifestLocation } from './full-screen-fallback-location';
import { GuideEndSentinel } from './GuideEndSentinel';
import { CANONICAL_CONTENT_FILE, canonicalContentFileUrl, stripContentFile } from '../../lib/guide-content-file';

const ReaderCompletionPanel = React.lazy(() => import('../completion-panel/ReaderCompletionPanel'));

/**
 * Scroll to and highlight an element with the given fragment ID
 */
function scrollToFragment(fragment: string, container: HTMLElement): void {
  try {
    // Try multiple selectors to find the target element
    const selectors = [`#${fragment}`, `[id="${fragment}"]`, `[name="${fragment}"]`, `a[name="${fragment}"]`];

    let targetElement: HTMLElement | null = null;

    for (const selector of selectors) {
      targetElement = container.querySelector(selector) as HTMLElement;
      if (targetElement) {
        break;
      }
    }

    if (targetElement) {
      // Scroll to the element with smooth behavior
      targetElement.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'center',
      });

      // Add highlight effect
      targetElement.classList.add('fragment-highlight');

      // Remove highlight after animation
      setTimeout(() => {
        targetElement!.classList.remove('fragment-highlight');
      }, 3000);
    } else {
      logger.warn('Fragment element not found');
    }
  } catch {
    logger.warn('Error scrolling to fragment');
  }
}

/**
 * How a mount takes part in completion recording. Required, so a surface that
 * renders a guide cannot silently record nothing. `onComplete` runs after the
 * completion is recorded, for UI that reacts to it.
 */
export type ContentRendererCompletion =
  | { kind: 'tracked'; input: SurfaceCompletionInput; onComplete?: () => void }
  | { kind: 'untracked'; reason: 'preview' };

function recordCompletion(
  completion: ContentRendererCompletion,
  source: CompletionSource | undefined,
  contentKey: string,
  durationMs: number | undefined
): void {
  switch (completion.kind) {
    case 'tracked':
      recordGuideCompletionForSurface({ ...completion.input, source, contentKey, durationMs });
      completion.onComplete?.();
      return;
    case 'untracked':
      return;
    default:
      assertExhaustive(completion);
  }
}

interface ContentRendererProps {
  fullPageOverview?: boolean;
  panelOverviewActions?: React.ReactNode;
  showGeneratedTitle?: boolean;
  content: RawContent;
  milestoneScrollReader?: string;
  onContentReady?: () => void;
  completion: ContentRendererCompletion;
  /**
   * Advance to the next milestone, for the milestone form of the Mark complete
   * control. Surfaces that cannot navigate — or that are on the last milestone
   * — leave it unset, which downgrades the label to "Mark complete"; the
   * control itself is never conditional.
   */
  onContinueToNextMilestone?: () => void | Promise<void>;
  completionSequence?: { currentMilestone: number; milestones: Milestone[]; baseUrl?: string };
  completionPanelEnabled?: boolean;
  onCompletionPanelVisibilityChange?: (visible: boolean) => void;
  /** Forwards the cover page's own track-tab selection — see `LearningPathTableOfContents`'s prop doc. */
  onActiveTrackChange?: (trackId: string | null, milestones: Milestone[] | null) => void;
  /** Forwarded to `LearningPathTableOfContents`'s own prop of the same name — see its doc. */
  initialActiveTrackId?: string | null;
  className?: string;
  containerRef?: React.RefObject<HTMLDivElement | null>;
}

export const ContentRenderer = React.memo(function ContentRenderer(props: ContentRendererProps) {
  const input = props.completion.kind === 'tracked' ? props.completion.input : undefined;
  const url = input?.currentUrl || input?.baseUrl || props.content.url;
  const resolveKey = useCallback(() => contentKeyForUrl(url), [url]);
  return (
    <GuideContentKeyContext.Provider value={resolveKey}>
      {isAuthoringGuideReference(props.content.url) ? (
        <FlaggedAuthoringGuideRenderer {...props} />
      ) : (
        <ContentRendererWithLifecycle {...props} />
      )}
    </GuideContentKeyContext.Provider>
  );
});

function FlaggedAuthoringGuideRenderer(props: ContentRendererProps) {
  const enabled = useBooleanFlag(AUTHORING_GUIDE_FLAG, false);
  return enabled ? <ContentRendererWithLifecycle {...props} /> : null;
}

const ContentRendererWithLifecycle = React.memo(function ContentRendererWithLifecycle(props: ContentRendererProps) {
  const context = props.content.loadContext;
  const paused = useIsAlignmentPaused();
  useGuideIdentityRegistration(props.content.url, props.completion.kind === 'tracked' ? props.completion.input : null);
  useEffect(() => {
    if (paused) {
      pauseGuideLoad(context, true);
    } else {
      resumeGuideLoad(context);
    }
    return () => pauseGuideLoad(context);
  }, [context, paused]);
  return (
    <GuideRenderBoundary key={context?.loadId ?? props.content.url} context={context}>
      <GuideLoadTelemetryContext.Provider value={context}>
        <ContentRendererInner {...props} />
      </GuideLoadTelemetryContext.Provider>
    </GuideRenderBoundary>
  );
});

const stripTrailingSlashes = (key: string): string => key.replace(/\/+$/, '');

/** How long old components get to unmount before a completion trigger is believed. */
const COMPLETION_SETTLE_MS = 200;

const ContentRendererInner = React.memo(function ContentRendererInner({
  fullPageOverview = false,
  panelOverviewActions,
  showGeneratedTitle = true,
  content,
  milestoneScrollReader,
  onContentReady,
  completion,
  onContinueToNextMilestone,
  completionSequence,
  completionPanelEnabled = false,
  onCompletionPanelVisibilityChange,
  onActiveTrackChange,
  initialActiveTrackId,
  className,
  containerRef,
}: ContentRendererProps) {
  const resolveGuideContentKey = useResolvedGuideContentKey();
  const internalRef = useRef<HTMLDivElement>(null);
  const activeRef = containerRef || internalRef;
  const scope = getUserScope();
  const guideCompleteCalledRef = useRef(false);
  const resolveOwnerContentKey = useCallback(
    () => resolveGuideContentKey(content.url),
    [content.url, resolveGuideContentKey]
  );

  // Text selection tracking for assistant integration
  const selectionState = useTextSelection(activeRef);

  // Build document context for assistant
  const documentContext = React.useMemo(() => buildDocumentContext(content), [content]);

  // Store completedSections in a ref so it persists across effect re-runs
  // (inline callbacks in parent cause effect to re-mount - R12 anti-pattern protection)
  const completedSectionsRef = useRef<Set<string>>(new Set());

  // Store completion in a ref so we can use the latest version without it
  // causing the event listener effect to re-mount (which would lose tracked sections)
  const completionRef = useRef(completion);
  useEffect(() => {
    completionRef.current = completion;
  }, [completion]);

  const markCompleteRearmedRef = useRef(false);
  const contentReadyAtRef = useRef<{ url: string; at: number } | undefined>(undefined);

  // The first terminal trigger owns the completion cause until a reset.
  // `measured: false` is for a completion found already earned at load, which is no read.
  const triggerGuideComplete = useCallback(
    (source?: CompletionSource, { measured = true }: { measured?: boolean } = {}) => {
      const key = resolveGuideContentKey(content.url);
      if (source !== 'manual' && getGuideIndex(key)?.choiceModel && peekGuidePercentage(key) !== 100) {
        return;
      }
      if (guideCompleteCalledRef.current) {
        return;
      }
      guideCompleteCalledRef.current = true;
      markCompleteRearmedRef.current = false;
      const contentKey = resolveGuideContentKey(content.url);
      const readyAt = contentReadyAtRef.current;
      const durationMs = measured && readyAt?.url === content.url ? Date.now() - readyAt.at : undefined;
      recordCompletion(completionRef.current, source ?? getGuideCompletionSource(contentKey), contentKey, durationMs);
    },
    [content.url, resolveGuideContentKey]
  );

  const triggerGuideCompleteFromMark = useCallback(() => {
    if (markCompleteRearmedRef.current) {
      markCompleteRearmedRef.current = false;
      guideCompleteCalledRef.current = false;
    }
    triggerGuideComplete('manual');
  }, [triggerGuideComplete]);

  useEffect(
    () =>
      subscribeProgressEvent((detail) => {
        const key = resolveGuideContentKey(content.url);
        if (detail.kind !== 'guide' || detail.contentKey !== key || !getGuideIndex(key)?.choiceModel) {
          return;
        }
        if (detail.percentage < 100) {
          guideCompleteCalledRef.current = false;
          completedSectionsRef.current.clear();
        } else if (peekGuidePercentage(key) === 100) {
          triggerGuideComplete(undefined, { measured: !takeLoadCompletionCrossing(key) });
        }
      }),
    [content.url, resolveGuideContentKey, triggerGuideComplete]
  );

  // Reset tracking state when content changes (new guide = fresh start)
  useEffect(() => {
    guideCompleteCalledRef.current = false;
    completedSectionsRef.current = new Set();
    markCompleteRearmedRef.current = false;
  }, [content?.url]);

  // A reset clears a guide's progress without remounting this renderer, so a
  // re-mark afterwards would otherwise write progress and record no completion.
  // This arms the Mark complete route only: the automatic routes read the
  // shared gate at their own invocation time and a reset must not change what
  // they see, so nothing here touches the gate or the tracked sections.
  useEffect(() => {
    const handleCleared = (event: Event) => {
      const clearedKey = (event as CustomEvent).detail?.contentKey;
      if (clearedKey === '*' || clearedKey === resolveGuideContentKey(content?.url)) {
        markCompleteRearmedRef.current = true;
      }
    };
    window.addEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
    return () => {
      window.removeEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
    };
  }, [content?.url, resolveGuideContentKey]);

  // Ref to track the current content URL - updated synchronously before effects run
  // This allows handlers to detect if they're stale (created for different content)
  const currentContentUrlRef = useRef<string | undefined>(content?.url);
  // eslint-disable-next-line react-hooks/refs -- intentional: updated synchronously so handlers can detect stale content (see comment above)
  currentContentUrlRef.current = content?.url;

  // Track interactive section completions for guide-level completion
  // Use debounced check to ensure DOM is stable before counting sections
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    // Capture the content URL at effect creation time
    const effectContentUrl = content?.url;

    // CRITICAL: Prevent handlers from triggering completion until content has "settled"
    // Old components may still fire events during the transition period.
    // Wait a short time before allowing completion to ensure old events have flushed.
    let isSettled = false;
    const settleTimer = setTimeout(() => {
      isSettled = true;
    }, COMPLETION_SETTLE_MS);

    // Count interactive sections from the DOM
    const countSections = (): number => {
      const container = activeRef.current;
      if (!container) {
        return 0;
      }
      const sections = container.querySelectorAll('[data-interactive-section="true"]');
      return sections.length;
    };

    // Debounced completion check to ensure DOM is fully rendered
    const debouncedCompletionCheck = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        if (guideCompleteCalledRef.current) {
          return;
        }
        // CRITICAL: Don't trigger completion until content has settled
        if (!isSettled) {
          return;
        }
        // CRITICAL: Validate this check is still for the current content
        if (effectContentUrl !== currentContentUrlRef.current) {
          return; // This check was scheduled for different content
        }
        const totalSections = countSections();
        if (totalSections > 0 && completedSectionsRef.current.size >= totalSections) {
          triggerGuideComplete();
        }
      }, 100); // Small delay to ensure DOM is stable
    };

    const handleSectionComplete = (event: Event) => {
      const { sectionId, contentKey, hydrated } = (event as CustomEvent).detail;
      if (stripTrailingSlashes(contentKey) !== stripTrailingSlashes(resolveGuideContentKey(effectContentUrl))) {
        return;
      }
      completedSectionsRef.current.add(sectionId);

      // A hydrated section counts toward the tally but cannot itself complete the guide.
      if (hydrated) {
        return;
      }

      // CRITICAL: Don't trigger completion until content has settled
      // This prevents old component events from triggering completion on new content
      if (!isSettled) {
        return; // Content hasn't settled yet
      }

      // Also validate handler is for current content
      if (effectContentUrl !== currentContentUrlRef.current) {
        return; // This handler was created for different content
      }

      // Count sections at the time of completion to ensure accurate count
      const totalSections = countSections();

      // Check if all sections complete - trigger immediately if count is accurate
      if (totalSections > 0 && completedSectionsRef.current.size >= totalSections) {
        triggerGuideComplete();
      } else {
        // If count seems off, use debounced check as fallback
        debouncedCompletionCheck();
      }
    };

    // Fallback: also check completion state when individual steps complete
    // This catches edge cases where section completion events aren't fired properly
    const handleStepComplete = () => {
      // Check if all sections are now completed by examining DOM state
      const container = activeRef.current;
      if (!container || guideCompleteCalledRef.current) {
        return;
      }

      // CRITICAL: Don't trigger completion until content has settled
      if (!isSettled) {
        return;
      }

      // CRITICAL: Validate this handler is still for the current content
      if (effectContentUrl !== currentContentUrlRef.current) {
        return; // This handler was created for different content
      }

      const sections = container.querySelectorAll('[data-interactive-section="true"]');
      if (sections.length === 0) {
        return;
      }

      // Check each section's completion state via CSS class
      const allComplete = Array.from(sections).every((section) => section.classList.contains('completed'));

      if (allComplete) {
        triggerGuideComplete();
      }
    };

    // Listen for unified progress events (covers standalone steps outside sections)
    // Standalone steps don't dispatch interactive-step-completed; they use
    // interactive-progress-saved with a unified completionPercentage instead.
    // IMPORTANT: Must verify the event's contentKey matches the current page to avoid
    // cross-milestone contamination (stale events from a previous milestone triggering
    // completion on the newly loaded milestone).
    const handleProgressSaved = (event: Event) => {
      if (guideCompleteCalledRef.current) {
        return;
      }
      // CRITICAL: Don't trigger completion until content has settled
      if (!isSettled) {
        return;
      }
      // CRITICAL: Check if this handler is still for the current content
      if (effectContentUrl !== currentContentUrlRef.current) {
        return; // This handler was created for different content
      }
      const detail = (event as CustomEvent).detail;
      if (detail?.completionPercentage >= 100 && detail?.contentKey) {
        // Only trigger if the event is for the rendered guide (strict equality after normalization).
        // Bidirectional startsWith would produce false matches when URLs share a common prefix
        // (e.g., /docs/dashboard matching /docs/dashboard-variables).
        const eventKeyNorm = detail.contentKey.replace(/\/+$/, '');
        const ownKeyNorm = resolveGuideContentKey(effectContentUrl).replace(/\/+$/, '');
        if (eventKeyNorm === ownKeyNorm) {
          triggerGuideComplete();
        }
      }
    };

    // Unified `pathfinder:progress` event routes to the appropriate handler
    // based on the discriminant.
    const unsubscribeProgress = subscribeProgressEvent((detail) => {
      if (detail.kind === 'section' && detail.completed) {
        handleSectionComplete(
          new CustomEvent('section', {
            detail: { sectionId: detail.sectionId, contentKey: detail.contentKey, hydrated: detail.hydrated },
          })
        );
      } else if (detail.kind === 'step' && detail.completed) {
        handleStepComplete();
      } else if (detail.kind === 'guide') {
        // Mimic the legacy `interactive-progress-saved` payload so the
        // existing handler logic stays put.
        handleProgressSaved(
          new CustomEvent('progress', {
            detail: {
              contentKey: detail.contentKey,
              hasProgress: detail.hasProgress,
              completionPercentage: detail.percentage,
            },
          })
        );
      }
    });

    return () => {
      unsubscribeProgress();
      clearTimeout(settleTimer);
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
    };
  }, [activeRef, content?.url, resolveGuideContentKey, triggerGuideComplete]); // completion is read through a ref

  // Expose current content key globally for interactive persistence.
  // MUST be useLayoutEffect so the global is set before children's useEffect
  // (progress restoration) runs — prevents stale key from a previous milestone.
  useLayoutEffect(() => {
    try {
      window.__DocsPluginContentKey = content?.url || '';
    } catch {
      // no-op
    }
  }, [content?.url]);

  const processedContent = React.useMemo(() => {
    let guideContent = content.content;
    // Skip URL resolution for JSON guides (they don't have relative URLs and DOMParser would corrupt them)
    // Note: Learning journey extras are now applied in the content fetcher before wrapping
    if (!isJsonGuideContent(guideContent)) {
      guideContent = resolveRelativeUrls(guideContent, content.url);
    }
    return guideContent;
  }, [content]);

  const guideId = useMemo(() => getGuideResponseId(content.url, window.location.origin), [content.url]);

  // Mirror this guide for compatibility callers outside the scoped provider.
  useLayoutEffect(() => registerCompatibilityGuideId(guideId), [guideId]);

  const journey = content.metadata.learningJourney;
  const packageManifestId = content.metadata.packageManifest?.id;
  const packageManifestDescription = content.metadata.packageManifest?.description;
  const pathId = typeof packageManifestId === 'string' ? packageManifestId : undefined;
  const pathDescription = typeof packageManifestDescription === 'string' ? packageManifestDescription : undefined;
  // Full-screen handoff prefers milestone, member, then owning journey location.
  // `/` and empty/missing both mean "no real signal" for this feature specifically
  // — the existing alignment system (resolveStartingLocation) treats `/` as a
  // real, confirmation-gated target for its own unrelated purpose; this handoff
  // has no confirmation step, so a bare default must not silently relocate the user.
  const fullScreenFallbackLocation =
    resolveFullScreenFallbackLocation(getCurrentMilestone(content)?.startingLocation) ??
    resolveFullScreenManifestLocation(content.metadata.packageManifest) ??
    resolveFullScreenManifestLocation(content.metadata.journeyManifest);
  const isCoverPage = isJourneyCoverPage(content);
  const tracked = completion.kind === 'tracked' && !isBlockEditorPreviewUrl(content.url);

  // A load-time recompute announces 100% inside the settle window, where every
  // trigger above ignores it; a load that first crosses to 100% must still record.
  useEffect(() => {
    if (isCoverPage) {
      return;
    }
    const timer = setTimeout(() => {
      const key = resolveGuideContentKey(content.url);
      if (takeLoadCompletionCrossing(key) && peekGuidePercentage(key) === 100) {
        triggerGuideComplete(undefined, { measured: false });
      }
    }, COMPLETION_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [content.url, isCoverPage, resolveGuideContentKey, triggerGuideComplete]);

  const onContentReadyRef = useRef(onContentReady);
  useEffect(() => {
    onContentReadyRef.current = onContentReady;
  }, [onContentReady]);
  const [readyFor, setReadyFor] = useState<{ url: string; contentKey: string } | null>(null);
  const contentReady = readyFor?.url === content.url;
  const restorePendingScroll = useMilestoneScroll(
    activeRef,
    milestoneScrollReader,
    getMilestoneScrollKey(content),
    contentReady ? content.hashFragment : undefined,
    scrollToFragment,
    contentReady
  );
  const handleContentReady = useCallback(() => {
    if (contentReadyAtRef.current?.url !== content.url) {
      contentReadyAtRef.current = { url: content.url, at: Date.now() };
    }
    setReadyFor({ url: content.url, contentKey: resolveGuideContentKey(content.url) });
    onContentReadyRef.current?.();
    focusRequestedStepHeading(activeRef, content.url, milestoneScrollReader);
  }, [content.url, resolveGuideContentKey, activeRef, milestoneScrollReader]);
  const handleEndViewed = useCallback(() => {
    const contentKey = resolveGuideContentKey(content.url);
    if (readyFor?.contentKey !== contentKey || !markGuideEndViewed(contentKey, isJsonGuideContent(content.content))) {
      return false;
    }
    triggerGuideComplete('objectives');
    return true;
  }, [resolveGuideContentKey, content.url, content.content, readyFor?.contentKey, triggerGuideComplete]);

  const packageManifest = content.metadata.packageManifest;
  const prerequisites =
    !isCoverPage && journey && (packageManifest?.type === 'path' || packageManifest?.type === 'journey')
      ? undefined
      : packageManifest?.prerequisites;
  const hasPrerequisites = Array.isArray(prerequisites) && prerequisites.length > 0;
  const organization = (content.metadata.repository ?? packageManifest?.repository) === 'app-platform';
  const pathContents =
    isCoverPage && journey?.milestones.length
      ? {
          fullPage: fullPageOverview,
          panelActions: panelOverviewActions,
          organization,
          estimatedMinutes:
            typeof packageManifest?.estimatedMinutes === 'number' ? packageManifest.estimatedMinutes : undefined,
          category: typeof packageManifest?.category === 'string' ? packageManifest.category : undefined,
          milestones: journey.milestones,
          baseUrl: journey.baseUrl,
          pathId,
          title: content.metadata.title,
          description: pathDescription,
          tracks: journey.tracks,
          onActiveTrackChange,
          initialActiveTrackId,
        }
      : undefined;
  const overview =
    fullPageOverview && pathContents
      ? { path: pathContents, prerequisites, hashFragment: content.hashFragment }
      : undefined;
  const beforeContent =
    !overview && (hasPrerequisites || pathContents) ? (
      <>
        <Prerequisites prerequisites={prerequisites} />
        {pathContents && <LearningPathTableOfContents {...pathContents} />}
      </>
    ) : null;

  // Unconditional for every guide and every milestone (COMPLETION-MODEL.md,
  // decision 2). A path's cover page is the one thing it is absent from, and
  // that is not the deleted predicate: a table of contents is neither a guide
  // nor a milestone, and marking it complete would record a guide nobody read.
  const { baseUrl: completionBaseUrl, currentUrl: completionCurrentUrl } =
    completion.kind === 'tracked' ? completion.input : { baseUrl: undefined, currentUrl: content.url };
  const completionIdentity = useMemo(
    () =>
      resolveSurfaceCompletionIdentity({
        baseUrl: completionBaseUrl,
        contentUrl: content.url,
        currentUrl: completionCurrentUrl,
        metadata: content.metadata,
      }),
    [completionBaseUrl, completionCurrentUrl, content.url, content.metadata]
  );
  const afterContent = isCoverPage ? null : (
    <>
      <GuideEndSentinel
        armed={tracked && readyFor?.url === content.url}
        contentRootRef={activeRef}
        contentKey={readyFor?.contentKey ?? content.url}
        onViewed={handleEndViewed}
      />
      <MarkCompleteFooter
        key={completionPanelEnabled ? `${scope}:${content.url}` : undefined}
        context={
          (completionPanelEnabled && completionSequence) || (content.type === 'learning-journey' && journey)
            ? 'milestone'
            : 'guide'
        }
        contentUrl={content.url}
        completionIdentity={completionIdentity}
        guideTitle={
          completion.kind === 'tracked'
            ? (completion.input.guideTitle ?? content.metadata.title)
            : content.metadata.title
        }
        currentMilestone={
          (completionPanelEnabled ? completionSequence?.currentMilestone : undefined) ?? journey?.currentMilestone
        }
        totalMilestones={
          (completionPanelEnabled ? completionSequence?.milestones.length : undefined) ?? journey?.totalMilestones
        }
        onMarkComplete={triggerGuideCompleteFromMark}
        onCompletionPanelVisibilityChange={onCompletionPanelVisibilityChange}
        onContinue={onContinueToNextMilestone}
        renderCompleted={
          completionPanelEnabled && completion.kind === 'tracked' && !isBlockEditorPreviewUrl(content.url)
            ? (celebrating) => (
                <MyLearningErrorBoundary
                  fallbackMessage={t('completionPanel.unavailable', 'Completed. Next steps could not be loaded.')}
                  fallbackActions={
                    <>
                      <Button
                        variant="secondary"
                        onClick={() => openLearningHome({ source: 'content_completion_panel' })}
                      >
                        {t('completionPanel.myLearning', 'My learning')}
                      </Button>
                      <Button variant="secondary" onClick={() => window.location.reload()}>
                        {t('completionPanel.reload', 'Reload page')}
                      </Button>
                    </>
                  }
                >
                  <React.Suspense fallback={<LoadingPlaceholder text={t('completionPanel.loading', 'Completed')} />}>
                    <ReaderCompletionPanel
                      content={content}
                      completionIdentity={completionIdentity}
                      sequence={completionSequence ?? journey}
                      onContinue={onContinueToNextMilestone}
                      celebrating={celebrating}
                    />
                  </React.Suspense>
                </MyLearningErrorBoundary>
              )
            : undefined
        }
      />
    </>
  );

  return (
    <GuideContentKeyContext.Provider value={resolveOwnerContentKey}>
      <GuideAnalyticsIdentityContext.Provider value={completionIdentity}>
        <GuideResponseProvider guideId={guideId}>
          <GuideRequirementsProvider guideId={guideId}>
            <CompletionObservationProvider key={content.url} contentKey={content.url}>
              <ContentWithVariables
                processedContent={processedContent}
                countingSource={content.countingSource}
                contentType={content.type}
                baseUrl={content.url}
                title={showGeneratedTitle ? content.metadata.title : undefined}
                isNativeJson={content.isNativeJson ?? false}
                onContentReady={handleContentReady}
                onLayoutReady={restorePendingScroll}
                activeRef={activeRef}
                className={className}
                selectionState={selectionState}
                documentContext={documentContext}
                beforeContent={beforeContent}
                isCoverPage={isCoverPage}
                coverTocSuppliesTitle={Boolean(pathContents)}
                overview={overview}
                afterContent={afterContent}
                fullScreenFallbackLocation={fullScreenFallbackLocation}
              />
            </CompletionObservationProvider>
          </GuideRequirementsProvider>
        </GuideResponseProvider>
      </GuideAnalyticsIdentityContext.Provider>
    </GuideContentKeyContext.Provider>
  );
});

interface LearningPathOverview {
  path: LearningPathTableOfContentsProps;
  prerequisites?: unknown;
  hashFragment?: string;
}

/** Inner component that has access to GuideResponseContext for variable substitution */
interface ContentWithVariablesProps {
  processedContent: string;
  /** @see RawContent.countingSource */
  countingSource?: GuideCountingSource;
  contentType: 'learning-journey' | 'single-doc' | 'interactive';
  baseUrl: string;
  title?: string;
  isNativeJson: boolean;
  onContentReady?: () => void;
  onLayoutReady: () => void;
  activeRef: React.RefObject<HTMLDivElement | null>;
  className?: string;
  selectionState: TextSelectionState;
  documentContext: ReturnType<typeof buildDocumentContext>;
  beforeContent?: React.ReactNode;
  isCoverPage: boolean;
  coverTocSuppliesTitle: boolean;
  overview?: LearningPathOverview;
  afterContent?: React.ReactNode;
  /** Resolved step/milestone/course location for the full-screen → sidebar handoff. See interactive.hook.ts. */
  fullScreenFallbackLocation?: string;
}

function ContentWithVariables({
  processedContent,
  countingSource,
  contentType,
  baseUrl,
  title,
  isNativeJson,
  onContentReady,
  onLayoutReady,
  activeRef,
  className,
  selectionState,
  documentContext,
  beforeContent,
  isCoverPage,
  coverTocSuppliesTitle,
  overview,
  afterContent,
  fullScreenFallbackLocation,
}: ContentWithVariablesProps) {
  const selectionStyle = useStyles2(getSelectionStyles);
  const overviewArticleStyles = useStyles2(getOverviewArticleStyles);
  // Get responses for variable substitution - passed to renderer, NOT used for pre-parsing
  // This avoids breaking JSON structure when user values contain special characters
  const { responses, isLoading: responsesLoading } = useGuideResponses();

  // Intercept clicks on interactive-learning links inside content.
  // Instead of navigating away, open the guide as a new tab in the sidebar.
  const handleContentClick = useCallback((e: React.MouseEvent) => {
    if (handleKioskLinkClick(e.nativeEvent, true)) {
      return;
    }
    const anchor = (e.target as Element).closest?.('a[href]');
    if (!anchor || anchor.getAttribute('target')?.toLowerCase() === '_blank') {
      return;
    }
    const href = anchor.getAttribute('href');
    if (!href) {
      return;
    }

    // Resolve relative URLs
    let fullUrl: string;
    try {
      fullUrl = new URL(href, window.location.href).href;
    } catch {
      return;
    }

    if (!isInteractiveLearningUrl(fullUrl)) {
      return;
    }

    e.preventDefault();

    // A localized content file opens under its canonical URL; any other URL gets content.json appended
    let contentUrl = canonicalContentFileUrl(fullUrl).url;
    if (!contentUrl.endsWith('.json')) {
      contentUrl = `${contentUrl.replace(/\/+$/, '')}/${CANONICAL_CONTENT_FILE}`;
    }

    // Derive readable title from the path
    const cleanedPath = stripContentFile(fullUrl).replace(/\/unstyled\.html$/i, '');
    const segments = cleanedPath.split('/').filter(Boolean);
    const slug = segments[segments.length - 1] || 'Interactive tutorial';
    const title = slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

    // Open as a new tab in the sidebar
    document.dispatchEvent(
      new CustomEvent('pathfinder-auto-open-docs', {
        detail: { url: contentUrl, title, source: 'content_link' },
      })
    );
  }, []);

  const titleStyle = css`
    font-size: 28px;
    font-weight: 500;
    line-height: 1.3;
    padding: 0;
    color: inherit;

    && {
      margin: 0 0 ${isCoverPage ? 24 : 12}px;
    }
  `;

  const overviewArticleClassName = overview
    ? cx(
        contentType === 'learning-journey' ? overviewArticleStyles.journey : overviewArticleStyles.docs,
        overview.path.panelActions !== undefined && overviewArticleStyles.panel
      )
    : undefined;

  return (
    <div
      ref={activeRef}
      data-guide-content-root="true"
      data-guide-admonitions={contentType !== 'single-doc' || undefined}
      data-journey-cover-page={isCoverPage || undefined}
      className={`${className} ${selectionStyle}`}
      data-pathfinder-content="true"
      onClick={handleContentClick}
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        overflow: 'visible',
        position: 'relative',
      }}
    >
      {title && isNativeJson && !coverTocSuppliesTitle && <h1 className={titleStyle}>{title}</h1>}
      {beforeContent}
      <ContentProcessor
        html={processedContent}
        countingSource={countingSource}
        contentType={contentType}
        baseUrl={baseUrl}
        onReady={onContentReady}
        onLayoutReady={onLayoutReady}
        responses={responses}
        responsesLoading={responsesLoading}
        fullScreenFallbackLocation={fullScreenFallbackLocation}
        coverTitleInHero={coverTocSuppliesTitle && Boolean(title)}
        overviewArticleClassName={overviewArticleClassName}
        overview={overview}
      />
      {afterContent}
      {selectionState.isValid && (
        <AssistantSelectionPopover
          selectedText={selectionState.selectedText}
          position={selectionState.position}
          context={documentContext}
        />
      )}
    </div>
  );
}

interface ContentProcessorProps {
  html: string;
  /** @see RawContent.countingSource — absent when `html` is itself the pre-inlining tree. */
  countingSource?: GuideCountingSource;
  contentType: 'learning-journey' | 'single-doc' | 'interactive';
  theme?: GrafanaTheme2;
  baseUrl: string;
  onReady?: () => void;
  onLayoutReady: () => void;
  /** User responses for variable substitution at render time */
  responses: Record<string, unknown>;
  responsesLoading: boolean;
  /** Resolved step/milestone/course location for the full-screen → sidebar handoff. See interactive.hook.ts. */
  fullScreenFallbackLocation?: string;
  /** The cover's table-of-contents hero already shows the title, so a Learn cover drops its own heading. */
  coverTitleInHero?: boolean;
  overviewArticleClassName?: string;
  overview?: LearningPathOverview;
}

const overviewMediaElements = new Set(['img', 'audio', 'video', 'svg', 'iframe', 'canvas']);

function hasOverviewBody(element: ParsedElement | string): boolean {
  if (typeof element === 'string') {
    return element.trim().length > 0;
  }
  return (
    overviewMediaElements.has(element.type) || element.type.includes('-') || element.children.some(hasOverviewBody)
  );
}

function getOverviewHeadingOffset(elements: Array<ParsedElement | string>): number {
  let offset = 0;
  for (const element of elements) {
    if (typeof element === 'string') {
      continue;
    }
    const headingOffset = element.type === 'h1' ? 2 : element.type === 'h2' ? 1 : 0;
    offset = Math.max(offset, headingOffset, getOverviewHeadingOffset(element.children));
  }
  return offset;
}

function nestOverviewHeading(element: ParsedElement, offset: number): ParsedElement {
  const match = /^h([1-6])$/.exec(element.type);
  return {
    ...element,
    type: match ? `h${Math.min(6, Number(match[1]) + offset)}` : element.type,
    children: element.children.map((child) => (typeof child === 'string' ? child : nestOverviewHeading(child, offset))),
  };
}

function ContentProcessor({
  html,
  countingSource,
  baseUrl,
  coverTitleInHero,
  responses,
  responsesLoading,
  fullScreenFallbackLocation,
  overviewArticleClassName,
  overview,
  onReady,
  onLayoutReady,
}: ContentProcessorProps) {
  const ref = useRef<HTMLDivElement>(null);
  const loadContext = React.useContext(GuideLoadTelemetryContext);
  const alignmentPaused = useIsAlignmentPaused();

  // Reset interactive counters only when content changes (not on every render)
  // This must run BEFORE parsing to ensure clean state for section registration
  useMemo(
    () => {
      resetInteractiveCounters();
      return null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [html]
  );

  // Synchronous parse for first paint. Always derived from the inputs, so a
  // prop change is reflected immediately with no intermediate stale render.
  const baseParseResult: ContentParseResult = useMemo(() => {
    const result = isJsonGuideContent(html) ? parseJsonGuide(html, baseUrl) : parseHTMLToComponents(html, baseUrl);
    if (!coverTitleInHero || !result.data) {
      return result;
    }
    return { ...result, data: { ...result.data, elements: omitLearnCoverTitle(result.data.elements, baseUrl) } };
  }, [html, baseUrl, coverTitleInHero]);

  // Raw parse of the tree as received — pre-inlining on a direct open,
  // already-expanded on the launch path (`prepare-guide-launch.ts`). Shared
  // by the snippet-ref detection below and the frozen block index, so a
  // guide-shaped `html` is only ever JSON.parsed once here.
  const rawGuide = useMemo<JsonGuide | null>(() => {
    if (!isJsonGuideContent(html)) {
      return null;
    }
    try {
      return JSON.parse(html) as JsonGuide;
    } catch {
      return null;
    }
  }, [html]);

  // A guide may reference snippets that resolve asynchronously from the CDN.
  const guideWithSnippetRefs = useMemo<JsonGuide | null>(() => {
    return rawGuide && guideHasSnippetRefs(rawGuide) ? rawGuide : null;
  }, [rawGuide]);

  // The tree the canonical index is counted from. `rawGuide` is the tree that
  // RENDERS, which on the prepared-launch path arrives already snippet-expanded
  // and therefore holds more blocks than the counting rule gives it — a
  // `snippet-ref` is one position however many blocks it resolves to. `null`
  // means a known-expanded payload arrived without the pre-inlining tree it was
  // expanded from, which is the one case with nothing honest to count.
  const countingGuide = useMemo<JsonGuide | null>(() => {
    if (!rawGuide) {
      return null;
    }
    const selection = selectCountingTree(html, countingSource);
    if (!selection.available) {
      return null;
    }
    if (selection.guideJson === html) {
      return rawGuide;
    }
    try {
      return JSON.parse(selection.guideJson) as JsonGuide;
    } catch {
      return null;
    }
  }, [rawGuide, html, countingSource]);

  // Resets evict the index while mounted; this seam must publish the pre-inlining tree again.
  const guideIndexEvictionRevision = useSyncExternalStore(
    subscribeGuideIndexEvictions,
    getGuideIndexEvictionRevision,
    getGuideIndexEvictionRevision
  );

  // The freeze contract's premise — a content key's content is immutable —
  // holds for a real guide but not for a block-editor preview, whose key
  // (block-editor://preview/<id>) stays constant for the whole editing
  // session while the content underneath it changes on every edit. Tracking
  // the last rawGuide this component published under a given preview key
  // lets the effect below tell "content actually changed" apart from
  // "this render was caused by the eviction this same effect just made" —
  // without that distinction, evicting on every run would notify, which
  // re-renders, which re-runs the effect, forever.
  const resolveGuideContentKey = useResolvedGuideContentKey();
  const lastPublishedPreviewGuideRef = useRef<{ contentKey: string; guide: JsonGuide } | null>(null);

  useEffect(() => {
    if (!rawGuide) {
      return;
    }
    const contentKey = resolveGuideContentKey(baseUrl);
    if (!countingGuide) {
      // Rendering survives; a canonical index does not get invented from the
      // expanded tree, because that denominator is not the canonical one and
      // the freeze would keep it for the life of this content key.
      logger.warn(
        '[ContentRenderer] Expanded guide carries no usable pre-inlining tree; no canonical index published',
        {
          reason: 'counting-source-unavailable',
        }
      );
      return;
    }
    if (isBlockEditorPreviewUrl(baseUrl)) {
      const last = lastPublishedPreviewGuideRef.current;
      if (last && last.contentKey === contentKey && last.guide !== rawGuide) {
        // Content changed under the same stable preview key — republish
        // rather than silently keep serving the index from before this
        // edit, which is what publishGuideIndex's ordinary idempotency
        // would otherwise do.
        evictGuideIndex(contentKey);
      }
      lastPublishedPreviewGuideRef.current = { contentKey, guide: rawGuide };
    }
    const index = computeGuideBlockIndex(countingGuide.blocks, { resolveStepId: resolveCountedBlockStepId });
    publishGuideIndex({
      contentKey,
      ...(contentKey.startsWith('bundled:') && isBundledTutorial(contentKey.slice('bundled:'.length))
        ? { contentRevision: JSON.stringify(countingGuide.blocks) }
        : {}),
      index,
      denominatorSource: 'live-pre-inlining',
      choiceModel: createChoiceProgressModel(countingGuide.blocks, index),
    });
    // A percentage persisted under the deleted step-count rule is read back
    // verbatim by the new position-based one and is systematically higher,
    // with no version on the record to tell old from new — reopening a
    // guide with real evidence is the point this becomes recomputable
    // (old-rule-percentages-reinterpreted). No-ops for a guide with no
    // evidence at all, so this never fills the capped percentage namespace
    // with zeros just from being opened.
    refreshGuidePercentageOnLoad(contentKey);
  }, [rawGuide, countingGuide, baseUrl, guideIndexEvictionRevision, resolveGuideContentKey]);

  React.useLayoutEffect(() => {
    if (responsesLoading) {
      setGuideChoiceResponses(resolveGuideContentKey(baseUrl), undefined);
    }
  }, [responsesLoading, baseUrl, resolveGuideContentKey]);

  useEffect(() => {
    const key = resolveGuideContentKey(baseUrl);
    if (!responsesLoading && getGuideIndex(key)?.choiceModel) {
      setGuideChoiceResponses(key, responses);
      refreshAndNotifyGuideProgress(key, getGuideIndex(key)?.contentRevision ? 'load' : undefined);
    }
  }, [responses, responsesLoading, baseUrl, rawGuide, guideIndexEvictionRevision, resolveGuideContentKey]);

  // The resolved overlay is keyed to the inputs it was computed from, so an
  // overlay from a previous guide never paints after html/baseUrl change.
  const overlayKey = `${html}\x00${baseUrl}`;
  const [snippetOverlay, setSnippetOverlay] = useState<{
    key: string;
    result: ContentParseResult;
    degraded: boolean;
  } | null>(null);

  useEffect(() => {
    if (!guideWithSnippetRefs) {
      return;
    }
    let cancelled = false;
    (async () => {
      const resolved = await inlineSnippetRefsInGuideWithStatus(guideWithSnippetRefs, prSnippetResolver(baseUrl));
      if (cancelled) {
        return;
      }
      setSnippetOverlay({
        key: overlayKey,
        result: parseJsonGuide(resolved.guide, baseUrl),
        degraded: resolved.unresolvedSnippetIds.length > 0,
      });
    })().catch(() => {
      if (!cancelled) {
        setSnippetOverlay({ key: overlayKey, result: baseParseResult, degraded: true });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [guideWithSnippetRefs, baseUrl, overlayKey, baseParseResult]);

  const overlayMatchesCurrent = snippetOverlay?.key === overlayKey;
  const currentSnippetOverlay = overlayMatchesCurrent ? snippetOverlay : null;
  const parseResult = currentSnippetOverlay?.result ?? baseParseResult;
  const isResolvingSnippets = guideWithSnippetRefs !== null && !overlayMatchesCurrent;

  useLayoutEffect(() => {
    const article = ref.current;
    if (!article) {
      return;
    }

    let previousLevel = 6;
    for (const heading of article.querySelectorAll(guideArticleHeadings)) {
      const level = Number(heading.tagName.slice(1));
      heading.toggleAttribute('data-guide-subheading', level > previousLevel);
      previousLevel = level;
    }
  }, [parseResult]);

  useLayoutEffect(() => {
    if (!isResolvingSnippets && !alignmentPaused && parseResult.isValid && parseResult.data?.elements.length) {
      onLayoutReady();
    }
  }, [alignmentPaused, isResolvingSnippets, onLayoutReady, parseResult]);

  const readyReported = useRef<string | null>(null);
  useEffect(() => {
    if (isResolvingSnippets || alignmentPaused || readyReported.current === overlayKey) {
      return;
    }
    readyReported.current = overlayKey;
    const source = loadContext?.source ?? 'other';
    if (!parseResult.isValid || !parseResult.data) {
      finishGuideLoad(loadContext, 'error', { source, stage: 'render', reason: 'parse-error' });
    } else if (parseResult.data.elements.length === 0) {
      finishGuideLoad(loadContext, 'error', { source, stage: 'render', reason: 'empty-content' });
    } else {
      if (parseResult.warnings.length > 0 && !currentSnippetOverlay?.degraded) {
        finishGuideLoad(loadContext, 'degraded', { source, stage: 'render', reason: 'parse-error' });
      }
      if (currentSnippetOverlay?.degraded) {
        finishGuideLoad(loadContext, 'degraded', { source, stage: 'render', reason: 'snippet-unavailable' });
      }
      finishGuideLoad(loadContext, 'rendered');
      onReady?.();
    }
  }, [parseResult, isResolvingSnippets, alignmentPaused, overlayKey, loadContext, onReady, currentSnippetOverlay]);

  // Start DOM monitoring if interactive elements are present
  useEffect(() => {
    if (parseResult.isValid && parseResult.data) {
      const hasInteractiveElements = parseResult.data.elements.some(
        (el) => el.type === 'interactive-section' || el.type === 'interactive-step'
      );

      if (hasInteractiveElements) {
        const manager = SequentialRequirementsManager.getInstance();
        manager.startDOMMonitoring();

        return () => {
          manager.stopDOMMonitoring();
        };
      }
    }
    return undefined;
  }, [parseResult]);

  // Pre-register ALL interactive entries (sections + standalone steps) in visual
  // document order. This runs before children render (parent useMemo executes first)
  // so that getDocumentStepPosition returns correct offsets during this render.
  //
  // Without explicit documentOrder, the global registry would use Map insertion
  // order — and because this parent useMemo always fires before child useMemos,
  // standalone steps would always get offset 0 regardless of their actual position
  // in the document.
  //
  // For sections, we predict the sectionId (matching InteractiveSection's logic)
  // and count steps from the parsed tree. When InteractiveSection later re-registers
  // the same sectionId, only the stepCount is updated; the documentOrder is preserved.
  //
  // Known limitation: interleaved standalone steps (standalone steps between
  // different sections) are grouped into a single registry entry positioned at the
  // first standalone step's document location. Fully interleaved numbering would
  // require splitting into per-position groups — acceptable trade-off for now.
  const documentLayout: DocumentLayoutInfo = useMemo(() => {
    if (!parseResult.isValid || !parseResult.data) {
      return { standaloneGroupMap: new Map(), totalStandaloneSteps: 0 };
    }

    const elements = parseResult.data.elements;
    let docOrder = 0;
    let sectionCounter = 0; // Simulates interactiveSectionCounter (reset at top of ContentProcessor)
    let standaloneCount = 0;
    let standaloneDocOrder: number | null = null;
    const groupMap = new Map<number, StandaloneGroupInfo>();

    elements.forEach((el, idx) => {
      if (el.type === 'interactive-section') {
        // Same precedence InteractiveSection's own useMemo applies: the
        // parser-stamped sectionId (sectionRuntimeId) wins outright. Falling
        // through to the id-based/counter derivation here for an id-less
        // section double-registers it under a second key the parser-stamped
        // id has already claimed, inflating the total (section-registry
        // -third-deriver-double-count).
        const sectionId =
          el.props.sectionId ?? (el.props.id ? `section-${el.props.id}` : `section-${++sectionCounter}`);
        const stepCount = countStepsInSection(el);
        registerSectionSteps(sectionId, stepCount, docOrder);
        docOrder++;
      } else if (isInteractiveStepElement(el)) {
        // First standalone step reserves a document-order slot for the group
        if (standaloneDocOrder === null) {
          standaloneDocOrder = docOrder;
          docOrder++;
        }
        groupMap.set(idx, { groupId: STANDALONE_SECTION_ID, indexInGroup: standaloneCount });
        standaloneCount++;
      }
    });

    // Register standalone group with correct document order
    if (standaloneCount > 0 && standaloneDocOrder !== null) {
      registerSectionSteps(STANDALONE_SECTION_ID, standaloneCount, standaloneDocOrder);
    }

    return { standaloneGroupMap: groupMap, totalStandaloneSteps: standaloneCount };
  }, [parseResult]);

  const hasOverviewContent = Boolean(
    overviewArticleClassName && parseResult.isValid && parseResult.data?.elements.some(hasOverviewBody)
  );
  const hasBadges = overview && getCourseCompletionBadges(overview.path).length > 0;
  const renderContent = (children: React.ReactNode) => {
    const article = (
      <div ref={ref} className={overviewArticleClassName} data-guide-article="true">
        {hasOverviewContent && (
          <h2 className="course-about-heading">{t('coverPage.aboutThisPath', 'About this path')}</h2>
        )}
        {children}
        {hasBadges && <LearningPathBadges path={overview.path} nested={hasOverviewContent} />}
      </div>
    );

    if (!overview) {
      return article;
    }
    return (
      <LearningPathTableOfContents
        {...overview.path}
        renderSections={(header, modules) => (
          <>
            {header}
            <Prerequisites prerequisites={overview.prerequisites} />
            <LearningPathOverviewTabs
              key={overview.hashFragment}
              modules={
                hasOverviewContent ? (
                  modules
                ) : (
                  <>
                    {modules}
                    {article}
                  </>
                )
              }
              details={hasOverviewContent ? article : null}
              openDetails={Boolean(overview.hashFragment)}
            />
          </>
        )}
      />
    );
  };

  // Single decision point: either we have valid React components or we display errors
  if (!parseResult.isValid) {
    // Parser details can contain private guide content; only the typed outcome is reported.
    return renderContent(
      <ContentParsingError
        errors={parseResult.errors}
        warnings={parseResult.warnings}
        fallbackHtml={html}
        onRetry={() => {
          window.location.reload();
        }}
      />
    );
  }

  // Success case: render parsed content
  const { data: parsedContent } = parseResult;

  if (!parsedContent) {
    logger.error('[DocsPlugin] Parsing succeeded but no data returned');
    return renderContent(
      <ContentParsingError
        errors={[
          {
            type: 'html_parsing',
            message: 'Parsing succeeded but no content data was returned',
            location: 'ContentProcessor',
          },
        ]}
        warnings={parseResult.warnings}
        fallbackHtml={html}
      />
    );
  }

  // A guide composed entirely of snippet refs has no renderable elements until
  // those refs resolve; show a loading state rather than the empty-content splash.
  if (parsedContent.elements.length === 0 && isResolvingSnippets) {
    return renderContent(<LoadingPlaceholder text="Loading snippets" />);
  }

  // Check for empty content where parsing succeeded but produced no renderable elements.
  // If there are parse failure warnings, promote them to errors.
  // When we render unstyled HTML, it is first converted to a single JSON HTML block.
  // The block parser only emits warnings so a single block doesn't break overall rendering, but for this case, a single block failing to render means the whole HTML failed to render because there's only a single block.
  if (parsedContent.elements.length === 0) {
    const parseFailureWarnings = (parseResult.warnings || []).filter(
      (w) => w.includes('Failed to parse') || w.includes('Empty HTML block')
    );

    if (parseFailureWarnings.length > 0) {
      // Promote parse failure warnings to errors.
      const promotedErrors = parseFailureWarnings.map((w) => {
        // Clean up the error message for single HTML block errors since the block context isn't meaningful.
        const cleanMessage = w
          .replace(/^Failed to parse HTML block at blocks\[\d+\]:\s*/, '')
          .replace(/^Empty HTML block at blocks\[\d+\]$/, 'The HTML content is empty');

        return {
          type: 'html_parsing' as const,
          message: cleanMessage,
          location: undefined,
        };
      });

      // Remove promoted warnings from the list
      const remainingWarnings = (parseResult.warnings || []).filter(
        (w) => !w.includes('Failed to parse') && !w.includes('Empty HTML block')
      );

      return renderContent(
        <ContentParsingError errors={promotedErrors} warnings={remainingWarnings} fallbackHtml={html} />
      );
    }

    return renderContent(
      <ContentParsingError
        errors={[
          {
            type: 'html_parsing',
            message:
              'Content was parsed successfully but produced no renderable elements. The content may be empty, contain only whitespace, or use an unsupported format.',
            location: 'ContentProcessor',
          },
        ]}
        warnings={parseResult.warnings}
        fallbackHtml={html}
      />
    );
  }

  const headingOffset = overviewArticleClassName ? getOverviewHeadingOffset(parsedContent.elements) : 0;

  return renderContent(
    parsedContent.elements.map((element, index) => {
      // Look up standalone step position from precomputed document layout
      const groupInfo = documentLayout.standaloneGroupMap.get(index);
      const stepPosition = groupInfo ? getDocumentStepPosition(groupInfo.groupId, groupInfo.indexInGroup) : undefined;
      return renderParsedElement(
        headingOffset > 0 ? nestOverviewHeading(element, headingOffset) : element,
        `element-${index}`,
        baseUrl,
        responses,
        stepPosition,
        fullScreenFallbackLocation
      );
    })
  );
}

// Legacy: Grafana UI components were previously supported as custom HTML elements
// but are no longer used. Kept mapping for backward compatibility if needed in future.
const allowedUiComponents: Record<string, React.ElementType> = {
  // Note: These are never used in current HTML but kept for potential future use
  badge: Badge,
  tooltip: Tooltip,
};

// TabsWrapper manages tabs state
function TabsWrapper({ element }: { element: ParsedElement }) {
  // Extract tab data first to determine initial state
  const tabsBarElement = element.children?.find(
    (child) => typeof child !== 'string' && (child as any).props?.['data-element'] === 'tabs-bar'
  ) as ParsedElement | undefined;

  const tabContentElement = element.children?.find(
    (child) => typeof child !== 'string' && (child as any).props?.['data-element'] === 'tab-content'
  ) as ParsedElement | undefined;

  // Extract tab data from tabs-bar children
  const tabElements =
    (tabsBarElement?.children?.filter(
      (child) => typeof child !== 'string' && (child as any).props?.['data-element'] === 'tab'
    ) as ParsedElement[]) || [];

  const tabsData = tabElements.map((tabEl) => ({
    key: tabEl.props?.['data-key'] || '',
    label: tabEl.props?.['data-label'] || '',
  }));

  const [selectedTab, setSelectedTab] = React.useState('');
  const activeTab = selectedTab || tabsData[0]?.key || '';

  if (!tabsBarElement || !tabContentElement) {
    logger.warn('Missing required tabs elements');
    return null;
  }

  // Extract content for each tab from tab-content children
  // The content items are direct children of tab-content (like <pre> elements), not div[data-element="tab-content-item"]
  const tabContentItems = tabContentElement.children || [];

  return (
    <div>
      <TabsBar>
        {tabsData.map((tab) => (
          <Tab
            key={tab.key}
            label={tab.label}
            active={activeTab === tab.key}
            onChangeTab={() => setSelectedTab(tab.key)}
          />
        ))}
      </TabsBar>
      <TabContent className="tab-content">
        {(() => {
          const contentIndex = parseInt(activeTab, 10) || 0;
          const content = tabContentItems[contentIndex];

          if (content && typeof content !== 'string') {
            // Render the content as raw HTML to avoid HTML parser interference
            const originalHTML = (content as any).originalHTML;
            if (originalHTML) {
              return <TabContentRenderer html={originalHTML} />;
            }
            // Fallback to normal rendering if no originalHTML
            return renderParsedElement(content, 'tab-content', undefined);
          }
          return null;
        })()}
      </TabContent>
    </div>
  );
}

// Convert tab-content <pre> elements to CodeBlock components
// SECURITY: All content goes through parser - no raw HTML fallback
function TabContentRenderer({ html }: { html: string }) {
  // Parse the HTML to find <pre> elements and convert them to CodeBlock components
  const parseResult = parseHTMLToComponents(html);

  if (!parseResult.isValid || !parseResult.data) {
    // SECURITY: No dangerouslySetInnerHTML fallback - return null on parse failure
    logger.error('TabContentRenderer: Failed to parse content.');
    return null;
  }

  // Render the parsed content using the existing component system
  return (
    <div>
      {parseResult.data.elements.map((element, index) =>
        renderParsedElement(element, `tab-content-${index}`, undefined)
      )}
    </div>
  );
}

// ============================================================================
// STANDALONE STEP POSITION TRACKING
// ============================================================================

/**
 * Position override for standalone interactive elements (not inside a section).
 * Sections handle their own step position tracking internally.
 * This provides equivalent tracking for sectionless guides.
 */
interface StandaloneStepPosition {
  stepIndex: number;
  totalSteps: number;
}

/**
 * Set of ParsedElement types that represent completable interactive steps.
 * Derived from the step-type registry (`STEP_TYPE_PARSE_KEYS`), which is
 * the single source of truth — see
 * `src/components/interactive-tutorial/step-type-registry.ts`.
 *
 * Note: input-block is intentionally excluded — it doesn't track completion
 * and would inflate the total step count, putting a step-derived 100% out of
 * reach.
 * An `input` block emits `datasource-check-step` instead when its author asked
 * a failing data check to block, and only that form is tracked here.
 *
 * ⚠ TRACKED STEP TYPE REGISTRY — site 1 of 4. Adding a new interactive step
 * component type requires updates in 3 places:
 *   1. step-type-registry.ts STEP_TYPE_SCHEMAS (parse + orchestration)
 *   2. section-child-classifier.ts INTERACTIVE_STEP_COMPONENT_TYPES
 *      (#842 acknowledgement-gate classification)
 *   3. lib/guide-stats/completion-affordance.ts (the stamped denominator's
 *      notion of "can emit completion evidence")
 * The `step-type-registry.tripwire.test.ts` and
 * `completion-affordance.parity.test.ts` parity tests fail if any registry
 * entry disagrees with the derived sets.
 */
const INTERACTIVE_STEP_TYPES: ReadonlySet<string> = new Set<string>(STEP_TYPE_PARSE_KEYS);

/**
 * Check if a ParsedElement is an interactive step (or wraps one).
 * Used to count standalone interactive elements for position tracking.
 */
function isInteractiveStepElement(element: ParsedElement): boolean {
  if (INTERACTIVE_STEP_TYPES.has(element.type)) {
    return true;
  }
  // Check inside assistant-block-wrapper (wraps a single interactive child)
  if (element.type === 'assistant-block-wrapper' && element.children) {
    return element.children.some(
      (child) => typeof child !== 'string' && INTERACTIVE_STEP_TYPES.has((child as ParsedElement).type)
    );
  }
  return false;
}

/**
 * Count the number of steps inside a parsed interactive-section element.
 * Mirrors InteractiveSection's stepComponents extraction: only counts direct
 * children of the tracked step types (not wrapped children like assistant-block-wrapper).
 *
 * Parser-side recognition uses the same `INTERACTIVE_STEP_TYPES` set as
 * standalone-step counting — the registry has one parse-time key per kind.
 */
function countStepsInSection(element: ParsedElement): number {
  if (!element.children) {
    return 0;
  }
  return element.children.reduce((count, child) => {
    if (typeof child === 'string') {
      return count;
    }
    const childEl = child as ParsedElement;
    return count + (INTERACTIVE_STEP_TYPES.has(childEl.type) ? 1 : 0);
  }, 0);
}

/**
 * Layout information for standalone steps, computed once during document layout
 * analysis. Maps element indices to their registry group and position within group.
 */
interface StandaloneGroupInfo {
  groupId: string;
  indexInGroup: number;
}

/**
 * Document layout information computed from the parsed element tree.
 * Used to pre-register all interactive entries in correct document order
 * and to look up standalone step positions during rendering.
 */
interface DocumentLayoutInfo {
  standaloneGroupMap: Map<number, StandaloneGroupInfo>;
  totalStandaloneSteps: number;
}

const guideAdmonitions = [
  { className: 'admonition-tip', tone: 'success', icon: 'lightbulb-alt' },
  { className: 'admonition-note', tone: 'info', icon: 'info-circle' },
  { className: 'admonition-warning', tone: 'warning', icon: 'exclamation-triangle' },
  { className: 'admonition-caution', tone: 'warning', icon: 'exclamation-triangle' },
] as const;

function getGuideAdmonition(element: ParsedElement) {
  if (
    element.type !== 'div' ||
    typeof element.props.className !== 'string' ||
    !element.children.some((child) => typeof child !== 'string' && child.type === 'blockquote')
  ) {
    return undefined;
  }
  const classes = element.props.className.split(/\s+/);
  return guideAdmonitions.find(({ className }) => classes.includes(className));
}

function renderParsedElement(
  element: ParsedElement | ParsedElement[],
  key: string | number,
  contentKey?: string,
  responses: Record<string, unknown> = {},
  standaloneStepPosition?: StandaloneStepPosition,
  fullScreenFallbackLocation?: string
): React.ReactNode {
  if (Array.isArray(element)) {
    return element.map((child, i) =>
      renderParsedElement(child, `${key}-${i}`, contentKey, responses, undefined, fullScreenFallbackLocation)
    );
  }

  // Helper to substitute variables in strings at render time
  // This is safe because it happens AFTER JSON parsing
  const sub = (value: string | undefined): string | undefined => {
    if (!value) {
      return value;
    }
    // Cast responses - they may contain any JSON value but substituteVariables
    // only reads string/boolean/number which it stringifies
    return substituteVariables(value, responses as Record<string, string | boolean | number>, {
      preserveUnmatched: true,
    });
  };

  // Helper to substitute in string children
  // Optional childStepPosition allows passing standalone step position through wrappers
  const renderChildren = (children: Array<ParsedElement | string>, childStepPosition?: StandaloneStepPosition) =>
    children.map((child: ParsedElement | string, childIndex: number) =>
      typeof child === 'string'
        ? sub(child)
        : renderParsedElement(
            child,
            `${key}-child-${childIndex}`,
            contentKey,
            responses,
            childStepPosition,
            fullScreenFallbackLocation
          )
    );

  // Helper to substitute variables in internal actions (for multistep/guided blocks)
  // Uses generic to preserve the input array type (InternalAction[], GuidedAction[], etc.)
  const subInternalActions = <T extends { refTarget?: string; targetValue?: string }>(actions: T[]): T[] => {
    return actions.map((action) => ({
      ...action,
      refTarget: sub(action.refTarget) ?? action.refTarget,
      targetValue: sub(action.targetValue),
    }));
  };

  // Handle special cases first
  switch (element.type) {
    case 'badge':
      return <Badge key={key} text={element.props.text} color={element.props.color} className="mr-1" />;
    case 'badge-tooltip':
      return (
        <Badge
          key={key}
          text={element.props.text}
          color={element.props.color}
          icon={element.props.icon}
          tooltip={element.props.tooltip}
          className="mr-1"
        />
      );
    case 'interactive-section':
      return (
        <InteractiveSection
          key={key}
          title={sub(element.props.title) || DEFAULT_INTERACTIVE_SECTION_TITLE}
          isSequence={element.props.isSequence}
          skippable={element.props.skippable}
          requirements={element.props.requirements}
          objectives={element.props.objectives}
          hints={element.props.hints}
          id={element.props.id} // Pass the HTML id attribute
          sectionId={element.props.sectionId}
          autoCollapse={element.props.autoCollapse}
          whenRequirementsUnmet={element.props.whenRequirementsUnmet}
        >
          {renderChildren(element.children)}
        </InteractiveSection>
      );
    case 'interactive-conditional':
      return (
        <InteractiveConditional
          key={key}
          id={element.props.id}
          conditions={element.props.conditions || []}
          description={element.props.description}
          display={element.props.display || 'inline'}
          refTarget={element.props.refTarget}
          whenTrueSectionConfig={element.props.whenTrueSectionConfig}
          whenFalseSectionConfig={element.props.whenFalseSectionConfig}
          whenTrueChildren={element.props.whenTrueChildren || []}
          whenFalseChildren={element.props.whenFalseChildren || []}
          renderElement={(child: ParsedElement, childKey: string) =>
            renderParsedElement(child, childKey, contentKey, undefined, undefined, fullScreenFallbackLocation)
          }
          keyPrefix={String(key)}
        />
      );
    case 'interactive-step':
      return (
        <InteractiveStep
          key={key}
          stepId={element.props.stepId}
          targetAction={element.props.targetAction}
          refTarget={sub(element.props.refTarget) ?? element.props.refTarget}
          targetValue={sub(element.props.targetValue)}
          targetState={element.props.targetState}
          hints={element.props.hints}
          targetComment={element.props.targetComment}
          doIt={element.props.doIt}
          showMe={element.props.showMe}
          showMeText={element.props.showMeText}
          skippable={element.props.skippable}
          completeEarly={element.props.completeEarly}
          requirements={element.props.requirements}
          objectives={element.props.objectives}
          postVerify={element.props.postVerify}
          formHint={element.props.formHint}
          validateInput={element.props.validateInput}
          openGuide={element.props.openGuide}
          title={sub(element.props.title)}
          lazyRender={element.props.lazyRender}
          scrollContainer={element.props.scrollContainer}
          // Standalone step position (for guides without sections)
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
          fullScreenFallbackLocation={fullScreenFallbackLocation}
        >
          {renderChildren(element.children)}
        </InteractiveStep>
      );
    case 'interactive-multi-step':
      return (
        <InteractiveMultiStep
          key={key}
          stepId={element.props.stepId}
          internalActions={subInternalActions(element.props.internalActions ?? [])}
          skippable={element.props.skippable}
          completeEarly={element.props.completeEarly}
          requirements={element.props.requirements}
          objectives={element.props.objectives}
          hints={element.props.hints}
          title={sub(element.props.title)}
          // Standalone step position (for guides without sections)
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
          fullScreenFallbackLocation={fullScreenFallbackLocation}
        >
          {renderChildren(element.children)}
        </InteractiveMultiStep>
      );
    case 'interactive-guided':
      return (
        <InteractiveGuided
          key={key}
          stepId={element.props.stepId}
          internalActions={subInternalActions(element.props.internalActions ?? [])}
          stepTimeout={element.props.stepTimeout}
          skippable={element.props.skippable}
          completeEarly={element.props.completeEarly}
          requirements={element.props.requirements}
          objectives={element.props.objectives}
          hints={element.props.hints}
          title={sub(element.props.title)}
          // Standalone step position (for guides without sections)
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
          fullScreenFallbackLocation={fullScreenFallbackLocation}
        >
          {renderChildren(element.children)}
        </InteractiveGuided>
      );
    case 'quiz-block':
      return (
        <InteractiveQuiz
          key={key}
          stepId={element.props.stepId}
          question={sub(element.props.question) ?? element.props.question}
          choices={element.props.choices}
          multiSelect={element.props.multiSelect}
          completionMode={element.props.completionMode}
          maxAttempts={element.props.maxAttempts}
          requirements={element.props.requirements}
          skippable={element.props.skippable}
          shuffle={element.props.shuffle}
          // Standalone step position (for guides without sections)
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
        >
          {renderChildren(element.children)}
        </InteractiveQuiz>
      );
    case 'terminal-step':
      return (
        <TerminalStep
          key={key}
          stepId={element.props.stepId}
          command={sub(element.props.command) ?? element.props.command}
          requirements={element.props.requirements}
          objectives={element.props.objectives}
          skippable={element.props.skippable}
          hints={element.props.hints}
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
        >
          {renderChildren(element.children)}
        </TerminalStep>
      );
    case 'terminal-connect-step':
      return (
        <TerminalConnectStep
          key={key}
          stepId={element.props.stepId}
          buttonText={element.props.buttonText}
          vmTemplate={element.props.vmTemplate}
          vmApp={element.props.vmApp}
          vmScenario={element.props.vmScenario}
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
        >
          {renderChildren(element.children)}
        </TerminalConnectStep>
      );
    case 'challenge-block':
      return (
        <ChallengeBlock
          key={key}
          stepId={element.props.stepId}
          title={sub(element.props.title) ?? element.props.title}
          brief={renderChildren(element.children)}
          mode={element.props.mode}
          vmTemplate={element.props.vmTemplate}
          vmScenario={element.props.vmScenario}
          vmApp={element.props.vmApp}
          setupCommands={element.props.setupCommands}
          setupScript={element.props.setupScript}
          successCriteria={element.props.successCriteria}
          hintLevels={element.props.hintLevels}
          failureMessage={element.props.failureMessage}
          requirements={element.props.requirements}
          objectives={element.props.objectives}
          skippable={element.props.skippable}
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
        />
      );
    case 'code-block-step':
      return (
        <CodeBlockStep
          key={key}
          stepId={element.props.stepId}
          code={sub(element.props.code) ?? element.props.code}
          language={element.props.language}
          refTarget={sub(element.props.refTarget) ?? element.props.refTarget}
          requirements={element.props.requirements}
          objectives={element.props.objectives}
          skippable={element.props.skippable}
          hints={element.props.hints}
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
          fullScreenFallbackLocation={fullScreenFallbackLocation}
        >
          {renderChildren(element.children)}
        </CodeBlockStep>
      );
    case 'grot-guide':
      return (
        <GrotGuideBlock
          key={key}
          welcome={element.props.welcome}
          screens={element.props.screens}
          responses={responses}
        />
      );
    case 'input-block':
      return (
        <InputBlock
          key={key}
          prompt={sub(element.props.prompt) ?? element.props.prompt}
          inputType={element.props.inputType}
          variableName={element.props.variableName}
          placeholder={sub(element.props.placeholder)}
          checkboxLabel={sub(element.props.checkboxLabel)}
          choices={element.props.choices}
          defaultValue={element.props.defaultValue}
          required={element.props.required}
          pattern={element.props.pattern}
          format={element.props.format}
          validationMessage={sub(element.props.validationMessage)}
          requirements={element.props.requirements}
          skippable={element.props.skippable}
          datasourceFilter={element.props.datasourceFilter}
          dataCheckQuery={element.props.dataCheckQuery}
          dataCheckFailureMessage={sub(element.props.dataCheckFailureMessage)}
          dataCheckTimeFrom={element.props.dataCheckTimeFrom}
          dataCheckTimeTo={element.props.dataCheckTimeTo}
        >
          {renderChildren(element.children)}
        </InputBlock>
      );
    case 'datasource-check-step':
      return (
        <DatasourceCheckStep
          key={key}
          stepId={element.props.stepId}
          variableName={element.props.variableName}
          query={element.props.query}
          datasourceFilter={element.props.datasourceFilter}
          placeholder={sub(element.props.placeholder)}
          failureMessage={sub(element.props.failureMessage)}
          timeFrom={element.props.timeFrom}
          timeTo={element.props.timeTo}
          requirements={element.props.requirements}
          skippable={element.props.skippable}
          stepIndex={standaloneStepPosition?.stepIndex}
          totalSteps={standaloneStepPosition?.totalSteps}
        >
          {renderChildren(element.children)}
        </DatasourceCheckStep>
      );
    case 'video':
      return (
        <VideoRenderer
          key={key}
          src={element.props.src}
          baseUrl={element.props.baseUrl}
          title={element.props.title}
          onClick={element.props.onClick}
          start={element.props.start}
          end={element.props.end}
        />
      );
    case 'vimeo-video':
      // Pass only whitelisted props — deliberately NOT `{...element.props}`
      // (unlike the youtube-video case). Untrusted iframe attributes from
      // guide HTML must not reach the Vimeo embed.
      return (
        <VimeoVideoRenderer
          key={key}
          src={element.props.src}
          width={element.props.width}
          height={element.props.height}
          title={element.props.title}
          className={element.props.className}
          start={element.props.start}
        />
      );
    case 'youtube-video':
      return (
        <YouTubeVideoRenderer
          key={key}
          src={element.props.src}
          width={element.props.width}
          height={element.props.height}
          title={element.props.title}
          className={element.props.className}
          start={element.props.start}
          end={element.props.end}
          {...element.props}
        />
      );
    case 'image-renderer':
      return (
        <ImageRenderer
          key={key}
          src={element.props.src}
          dataSrc={element.props.dataSrc}
          alt={element.props.alt}
          className={element.props.className}
          title={element.props.title}
          baseUrl={element.props.baseUrl}
          width={element.props.width}
          height={element.props.height}
        />
      );
    case 'code-block':
      return (
        <CodeBlock
          key={key}
          code={element.props.code}
          language={element.props.language}
          showCopy={element.props.showCopy}
          inline={element.props.inline}
        />
      );
    case 'mermaid-diagram':
      return <MermaidDiagram key={key} code={element.props.code} sourceUrl={element.props.sourceUrl} />;
    case 'collapsible':
      return (
        <CollapsibleBlock
          key={key}
          id={element.props.id}
          title={sub(element.props.title)}
          collapsed={element.props.collapsed}
        >
          {renderChildren(element.children)}
        </CollapsibleBlock>
      );
    case 'callout':
      return (
        <CalloutBlock key={key} id={element.props.id} title={sub(element.props.title) ?? ''}>
          {renderChildren(element.children)}
        </CalloutBlock>
      );
    case 'learn-callout':
      return (
        <LearnCallout
          key={key}
          title={element.props.title}
          severity={element.props.severity}
          calloutType={element.props['data-learn-callout']}
        >
          {renderChildren(element.children)}
        </LearnCallout>
      );
    case 'learn-directory':
      return <LearnDirectory key={key}>{renderChildren(element.children)}</LearnDirectory>;
    case 'learn-directory-item':
      return (
        <LearnDirectoryItem
          key={key}
          title={element.props.title}
          href={element.props.href}
          description={element.props.description}
          duration={element.props.duration}
        />
      );
    case 'expandable-table':
      return (
        <ExpandableTable
          key={key}
          defaultCollapsed={element.props.defaultCollapsed}
          toggleText={sub(element.props.toggleText)}
          className={element.props.className}
          isCollapseSection={element.props.isCollapseSection}
        >
          {renderChildren(element.children)}
        </ExpandableTable>
      );
    case 'assistant-customizable':
      return (
        <AssistantCustomizable
          key={key}
          defaultValue={element.props.defaultValue}
          assistantId={element.props.assistantId}
          assistantType={element.props.assistantType}
          inline={element.props.inline}
          contentKey={contentKey || ''}
        />
      );
    case 'assistant-block-wrapper':
      return (
        <AssistantBlockWrapper
          key={key}
          assistantId={element.props.assistantId}
          assistantType={element.props.assistantType}
          defaultValue={element.props.defaultValue}
          blockType={element.props.blockType}
          contentKey={contentKey || ''}
          surroundingContext={element.props.surroundingContext}
        >
          {/* Pass standalone step position through wrapper to interactive child */}
          {renderChildren(element.children, standaloneStepPosition)}
        </AssistantBlockWrapper>
      );
    case 'raw-html':
      // SECURITY: raw-html type is removed - all HTML must go through the parser
      logger.error('raw-html element type encountered - this should have been caught during parsing');
      return null;
    default:
      // Handle tabs root
      if (element.props?.['data-element'] === 'tabs') {
        // Create a TabsWrapper component to manage state
        return <TabsWrapper key={key} element={element} />;
      }

      // Handle tabs bar and content
      if (typeof element.type === 'string' && element.type === 'div' && element.children) {
        const hasTabsBar = element.children.some(
          (child) => typeof child !== 'string' && (child as any).props?.['data-element'] === 'tabs-bar'
        );
        const hasTabContent = element.children.some(
          (child) => typeof child !== 'string' && (child as any).props?.['data-element'] === 'tab-content'
        );

        if (hasTabsBar && hasTabContent) {
          // Create a TabsWrapper component to manage state
          return <TabsWrapper key={key} element={element} />;
        }
      }

      // Also check if this is a tab-content div that should be handled specially
      if (
        typeof element.type === 'string' &&
        element.type === 'div' &&
        element.props?.['data-element'] === 'tab-content'
      ) {
        return null;
      }

      // Legacy Grafana UI components mapping (rarely used but kept for compatibility)
      if (typeof element.type === 'string') {
        const lowerType = element.type.toLowerCase();
        const comp = allowedUiComponents[lowerType];
        if (comp) {
          const children = element.children
            ?.map((child: ParsedElement | string, childIndex: number) =>
              typeof child === 'string'
                ? sub(child)
                : renderParsedElement(
                    child,
                    `${key}-child-${childIndex}`,
                    contentKey,
                    responses,
                    undefined,
                    fullScreenFallbackLocation
                  )
            )
            .filter((child: React.ReactNode) => child !== null);

          // Use props as-is (no custom attribute extraction needed for badge/tooltip)
          return React.createElement(
            comp,
            { key, ...element.props },
            ...(children && children.length > 0 ? children : [])
          );
        }
      }

      // Standard HTML elements - strict validation
      if (!element.type || (typeof element.type !== 'string' && typeof element.type !== 'function')) {
        logger.error('Invalid element type for parsed element');
        throw new Error(`Invalid element type: ${element.type}. This should have been caught during parsing.`);
      }

      // Handle void/self-closing elements that shouldn't have children
      const voidElements = new Set([
        'area',
        'base',
        'br',
        'col',
        'embed',
        'hr',
        'img',
        'input',
        'link',
        'meta',
        'param',
        'source',
        'track',
        'wbr',
      ]);

      if (typeof element.type === 'string' && voidElements.has(element.type)) {
        // Void elements should not have children
        return React.createElement(element.type, { key, ...element.props });
      } else {
        // Regular elements can have children - apply variable substitution to text
        const children = element.children
          ?.map((child: ParsedElement | string, childIndex: number) => {
            if (typeof child === 'string') {
              // Apply variable substitution and preserve whitespace
              const substituted = sub(child);
              return substituted && substituted.length > 0 ? substituted : null;
            }
            return renderParsedElement(
              child,
              `${key}-child-${childIndex}`,
              contentKey,
              responses,
              undefined,
              fullScreenFallbackLocation
            );
          })
          .filter((child: React.ReactNode) => child !== null);

        const admonition = getGuideAdmonition(element);
        const icon = admonition && (
          <span key="admonition-icon" className="guide-admonition-icon" aria-hidden="true">
            <Icon name={admonition.icon} size="lg" />
          </span>
        );
        const rendered = React.createElement(
          element.type,
          { key, ...element.props, 'data-guide-admonition': admonition?.tone },
          ...(icon ? [icon] : []),
          ...(children ?? [])
        );
        if (element.type === 'table') {
          return (
            <div
              key={key}
              className="guide-table-scroll"
              role="region"
              tabIndex={0}
              aria-label={t('contentRenderer.scrollableTable', 'Scrollable table')}
            >
              {rendered}
            </div>
          );
        }
        return rendered;
      }
  }
}

const getOverviewArticleStyles = (theme: GrafanaTheme2) => {
  const layout = {
    padding: 0,
    overflow: 'visible',
    flex: 'none',
    '&:has(> .course-about-heading)': { marginTop: theme.spacing(1) },
    '& h2, & h3, & h4, & h5, & h6': {
      marginTop: theme.spacing(4),
      marginBottom: theme.spacing(1),
      '&:first-child': { marginTop: theme.spacing(4) },
    },
    '& h2.course-about-heading': {
      fontSize: getTypographyVariant(theme, 'xl').fontSize,
      margin: theme.spacing(0, 0, 1),
    },
    '& h3': { fontSize: getTypographyVariant(theme, 'lg').fontSize },
    '& h4': { fontSize: getTypographyVariant(theme, 'md').fontSize },
    '& .orange-outline-list .icon-heading h3': { margin: 0 },
    '& p:has(+ :is(ul, ol))': { marginBottom: theme.spacing(1) },
    '& :is(ul, ol) > li': {
      marginBottom: theme.spacing(0.5),
      '&:last-child, & > p:last-child': { marginBottom: 0 },
    },
  };
  return {
    journey: css(getContentHtmlClass(theme, 'journey'), layout),
    docs: css(getContentHtmlClass(theme, 'docs'), layout),
    panel: css({
      '&& > :last-child, && > :is(.markdown-block, .html-block):last-child > :last-child': { marginBottom: 0 },
    }),
  };
};
