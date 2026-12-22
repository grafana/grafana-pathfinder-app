/**
 * Analytics tracking utilities for the Grafana Docs Plugin
 *
 * This module handles all user interaction tracking and analytics reporting.
 * It provides structured event reporting to Rudder Stack via Grafana's runtime.
 */

import { reportInteraction } from '@grafana/runtime';
import { parseKioskName } from './kiosk-attribution';
import packageJson from '../../package.json';
import { isInteractiveLearningUrl } from '../security/url-validator';
// Bridge, not the Faro adapter: analytics is entry-eager and a direct
// adapter import would pull the telemetry package into module.js.
import { pushFaroUserAction } from './telemetry/bridge';
// url.ts is a dependency-free redactor (no Faro SDK import), safe to import
// directly even from this entry-eager module.
import { normalizeTelemetryUrl } from './telemetry/url';
import { takePanelSessionProperties } from './telemetry/surface';
import { logger } from './logging';
import { toAnalyticsValue } from './analytics-values';
import { checkValueCasing } from './analytics-value-check';
import { furthestEvidencedPosition } from './guide-stats/progress';
import { GUIDE_STATS_VERSION } from './guide-stats/version';
import type { GuideBlockIndex } from './guide-stats/block-index';
import { getGuideIndex, getHiddenGuideSections } from '../global-state/active-guide-index';
import { choicePathCompletionKeys } from './guide-stats/choice-progress';
import { getContentKey } from '../global-state/content-key';
import { lookupGuideIdentity } from '../completion-records/guide-identity-registry';
import { guideIdentityAnalyticsProperties } from '../completion-records/completion-identity';
import type { ExperimentConfig, ExperimentAnalyticsEntry } from '../utils/openfeature';
import type { LearningJourneyTabType } from '../types/content-panel.types';

type GetActiveExperimentsFn = () => ExperimentAnalyticsEntry[];
let _getActiveExperiments: GetActiveExperimentsFn | null = null;

/**
 * Late-binds the active-experiments provider after OpenFeature initializes.
 * Called from module.tsx to break the static import chain that would otherwise
 * pull the entire OpenFeature SDK into the entry-point bundle.
 */
export function bindExperimentsProvider(fn: GetActiveExperimentsFn): void {
  _getActiveExperiments = fn;
}

// ============================================================================
// USER INTERACTION TYPES
// ============================================================================

export enum UserInteraction {
  // Core Panel Interactions
  DocsPanelInteraction = 'docs_panel_interaction',
  HelpButtonEnrolled = 'help_button_enrolled',
  HelpButtonClickedToolbar = 'help_button_clicked_toolbar',
  HelpButtonDismissedHint = 'help_button_dismissed_hint',
  HelpButtonSkippedSmallScreen = 'help_button_skipped_small_screen',
  AutoOpenGuideEligible = 'auto_open_guide_eligible',
  CohortAutoOpenEligible = 'cohort_auto_open_eligible',
  OnboardingExploringEligible = 'onboarding_exploring_auto_open_eligible',
  SpotlightPopOutOpened = 'spotlight_pop_out_opened',
  PanelScroll = 'panel_scroll',
  CatalogInteraction = 'catalog_interaction',
  AuthoringGuideOpened = 'authoring_guide_opened',

  // Block editor
  BlockEditorOpened = 'block_editor_opened',
  BlockEditorBlockAction = 'block_editor_block_action',
  BlockEditorGuideAction = 'block_editor_guide_action',
  BlockEditorSave = 'block_editor_save',
  BlockEditorRecording = 'block_editor_recording',

  // Navigation & Tab Management
  CloseTabClick = 'close_tab_click',
  OpenExtraResource = 'open_extra_resource',

  // Content Interactions
  SummaryClick = 'summary_click',
  JumpIntoMilestoneClick = 'jump_into_milestone_click',
  StartLearningJourneyClick = 'start_learning_journey_click',
  OpenResourceClick = 'open_resource_click',
  CompletionPanelViewed = 'completion_panel_viewed',
  MilestoneArrowInteractionClick = 'milestone_arrow_interaction_click',

  // Media Interactions
  VideoPlayClick = 'video_play_click',
  VideoViewLength = 'video_view_length',

  // Feedback Systems
  GeneralPluginFeedbackButton = 'general_plugin_feedback_button',
  EnableRecommendationsBanner = 'enable_recommendations_banner',

  // Interactive Elements
  ShowMeButtonClick = 'show_me_button_click',
  DoItButtonClick = 'do_it_button_click',
  DoSectionButtonClick = 'do_section_button_click',
  StepAutoCompleted = 'step_auto_completed',
  StepSkipped = 'step_skipped',
  ResetProgressClick = 'reset_progress_click',

  // Global Link Interception
  GlobalDocsLinkIntercepted = 'global_docs_link_intercepted',

  // Assistant Integration
  AssistantCustomizeClick = 'assistant_customize_click',
  AssistantCustomizeSuccess = 'assistant_customize_success',
  AssistantCustomizeError = 'assistant_customize_error',
  AssistantRevertClick = 'assistant_revert_click',
  AssistantTextSelectionMade = 'assistant_text_selection_made',
  AssistantAskButtonClick = 'assistant_ask_button_click',

  // Learning Paths & Gamification
  LearningPathProgress = 'learning_path_progress',
  BadgeUnlocked = 'badge_unlocked',
  GuideLaunchSurfaceChosen = 'guide_launch_surface_chosen',
  GuideProgress = 'guide_progress',
  GuideCompleted = 'guide_completed',
  JourneyCompleted = 'journey_completed',

  // Feature Flag Tracking
  FeatureFlagEvaluated = 'feature_flag_evaluated',

  // Input Block Interactions
  InputBlockSubmit = 'input_block_submit',

  // Data check on the datasource picker
  DataCheckRun = 'data_check_run',
  DataCheckPassed = 'data_check_passed',
  DataCheckFailed = 'data_check_failed',
  DataCheckSkipped = 'data_check_skipped',

  // Floating Panel
  FloatingPanelPopOut = 'floating_panel_pop_out',
  FloatingPanelDock = 'floating_panel_dock',
  FloatingPanelCopyLink = 'floating_panel_copy_link',
  FloatingPanelMoved = 'floating_panel_moved',

  // Full Screen
  FullScreenEnter = 'full_screen_enter',
  FullScreenExit = 'full_screen_exit',
  FullScreenCopyLink = 'full_screen_copy_link',

  // Kiosk Mode
  KioskDemoStarted = 'kiosk_demo_started',
  KioskInteraction = 'kiosk_interaction',
  KioskCatalogLoaded = 'kiosk_catalog_loaded',

  // Initial-state alignment ("implied 0th step") — Phase 1 auto-recovery
  AlignmentPromptShown = 'alignment_prompt_shown',
  AlignmentPromptConfirmed = 'alignment_prompt_confirmed',
  AlignmentPromptDismissed = 'alignment_prompt_dismissed',

  // Section recovery
  SectionRecoveryPaused = 'section_recovery_paused',
  SectionRecoveryRestore = 'section_recovery_restore',
  SectionRecoveryResolved = 'section_recovery_resolved',

  // AI auto-heal
  AiFixOffered = 'ai_fix_offered',
  AiFixAccepted = 'ai_fix_accepted',
  AiFixApplied = 'ai_fix_applied',
  AiFixFailed = 'ai_fix_failed',

  // Interactive-learning banner experiment
  InteractiveLearningBannerShown = 'interactive_learning_banner_shown',
  InteractiveLearningBannerDismissed = 'interactive_learning_banner_dismissed',

  // Guide declares a minGrafanaVersion the running instance does not meet.
  // No acted/dismissed pair — the notice offers nothing to act on.
  GuideVersionUnsupportedShown = 'guide_version_unsupported_shown',
}

// ============================================================================
// STANDARDIZED ATTRIBUTE VALUES
// ============================================================================

export enum AnalyticsContentType {
  Docs = 'docs',
  LearningJourney = 'learning_journey',
  InteractiveGuide = 'interactive_guide',
  Editor = 'editor',
  Devtools = 'devtools',
  PackageNavLink = 'package_nav_link',
}

export enum AnalyticsLinkType {
  BundledInteractive = 'bundled_interactive',
  Tutorial = 'tutorial',
  Docs = 'docs',
  InteractiveLearning = 'interactive_learning',
  ExternalBrowser = 'external_browser',
  SideJourney = 'side_journey',
  SideJourneyExternal = 'side_journey_external',
  RelatedJourney = 'related_journey',
  RelatedJourneyExternal = 'related_journey_external',
}

export const STEP_PERCENTAGE_RULE_VERSION = 'step-position-v1';
export const BLOCK_PROGRESS_RULE_VERSION = 'block-position-v2';
export const CHOICE_PROGRESS_RULE_VERSION = 'choice-path-v2';
export const AUTO_COMPLETION_RULE_VERSION = 'observed-block-v1';

export type ResetScope = 'guide' | 'path' | 'assignment' | 'all';

// ============================================================================
// CORE ANALYTICS FUNCTIONS
// ============================================================================

/**
 * Creates a properly namespaced interaction name for Grafana analytics
 */
export const createInteractionName = (type: UserInteraction): string => {
  return `pathfinder_${type}`;
};

function getExperimentsForAnalytics(): ExperimentAnalyticsEntry[] | null {
  if (!_getActiveExperiments) {
    return null;
  }
  try {
    return _getActiveExperiments();
  } catch {
    return null;
  }
}

/**
 * The enrolled experiment arms, via the provider bound in module.tsx.
 *
 * Exported so the Faro session stamper reads cohorts from here rather than
 * importing utils/experiments directly — that edge would pull the experiments
 * modules into the telemetry import cycle.
 *
 * @returns The enrolled arms, or an empty array before the provider is bound
 */
export function getBoundActiveExperiments(): ExperimentAnalyticsEntry[] {
  return getExperimentsForAnalytics() ?? [];
}

const EXPERIMENT_VARIANT_PRECEDENCE = {
  excluded: 0,
  control: 1,
  treatment: 2,
} satisfies Record<ExperimentConfig['variant'], number>;

function rollUpVariant(experiments: ExperimentAnalyticsEntry[]): ExperimentConfig['variant'] {
  return experiments.reduce<ExperimentConfig['variant']>((highest, experiment) => {
    return EXPERIMENT_VARIANT_PRECEDENCE[experiment.variant] > EXPERIMENT_VARIANT_PRECEDENCE[highest]
      ? experiment.variant
      : highest;
  }, 'excluded');
}

/**
 * Determines the appropriate content_type for analytics based on URL
 *
 * If the URL is from the interactive-learning CDN (interactive-learning.grafana.net
 * or interactive-learning.grafana-dev.net), returns 'interactive_guide'.
 * Otherwise returns the provided fallback type.
 *
 * @param url - The content URL to check
 * @param fallbackType - The type to use if URL is not from interactive-learning CDN
 * @returns 'interactive_guide' for CDN content, otherwise the fallback type
 *
 * @example
 * ```typescript
 * // Returns 'interactive_guide' for CDN URLs
 * getContentTypeForAnalytics('https://interactive-learning.grafana.net/guide/', AnalyticsContentType.Docs)
 *
 * // Returns 'learning_journey' for non-CDN URLs
 * getContentTypeForAnalytics('https://grafana.com/docs/tutorial/', AnalyticsContentType.LearningJourney)
 * ```
 */
export function getContentTypeForAnalytics(
  url: string | undefined | null,
  fallbackType: AnalyticsContentType = AnalyticsContentType.Docs
): AnalyticsContentType {
  if (url && isInteractiveLearningUrl(url)) {
    return AnalyticsContentType.InteractiveGuide;
  }
  return fallbackType;
}

const TAB_TYPE_TO_CONTENT_TYPE: Record<string, AnalyticsContentType> = {
  docs: AnalyticsContentType.Docs,
  'learning-journey': AnalyticsContentType.LearningJourney,
  devtools: AnalyticsContentType.Devtools,
  editor: AnalyticsContentType.Editor,
  interactive: AnalyticsContentType.InteractiveGuide,
};

/**
 * Maps a tab/content `type` string (e.g. `LearningJourneyTab.type`) onto the
 * canonical `AnalyticsContentType` used for the `content_type` property.
 * Centralizes the 'interactive' -> 'interactive_guide' mapping so every call
 * site reports the same content_type for the same kind of tab.
 */
export function tabTypeToContentType(tabType: string | undefined): AnalyticsContentType {
  return (tabType && TAB_TYPE_TO_CONTENT_TYPE[tabType]) || AnalyticsContentType.Docs;
}

const PRIVATE_IDENTITY_KEYS = ['guide_id', 'guide_title', 'journey_id', 'journey_title', 'path_id'];

/**
 * Identity of the guide that is open right now, for every event fired while it
 * is open.
 *
 * A surface registers the identity it renders (see `useGuideIdentityRegistration`),
 * so reading it back here gives the events that fire inside a guide the same
 * `guide_id` / `guide_source` / `guide_visibility` / `path_id` that
 * `guide_completed` sends, without each call site knowing them. Events fired
 * while no guide is open carry nothing.
 */
function activeGuideIdentityProperties(): Record<string, string> {
  const identity = lookupGuideIdentity(getContentKey());
  if (!identity) {
    return {};
  }
  return {
    ...guideIdentityAnalyticsProperties({ kind: 'guide', ...identity }),
    ...(identity.pathId ? { path_id: identity.pathId } : {}),
  };
}

export function reportAppInteraction(
  type: UserInteraction,
  properties: Record<string, string | number | boolean> = {},
  options: { mirrorToFaro?: boolean; privatePath?: boolean } = {}
): void {
  try {
    const interactionName = createInteractionName(type);

    if (process.env.NODE_ENV !== 'production') {
      checkValueCasing(interactionName, properties);
    }

    // Evaluating experiments while reporting their evaluation would recurse.
    const shouldEnrichWithExperiments = type !== UserInteraction.FeatureFlagEvaluated;
    const activeExperiments = shouldEnrichWithExperiments ? getExperimentsForAnalytics() : null;
    const experiments = activeExperiments && activeExperiments.length > 0 ? activeExperiments : null;
    const variant = experiments ? rollUpVariant(experiments) : null;

    const kioskSessionId = properties.kiosk_session_id ?? window.__pathfinderKioskSessionId;
    const kioskName =
      parseKioskName(properties.kiosk_name) ??
      (kioskSessionId === window.__pathfinderKioskSessionId
        ? parseKioskName(window.__pathfinderKioskName)
        : undefined) ??
      'unknown';

    const enrichedProperties: Record<string, unknown> = {
      plugin_version: packageJson.version,
      ...activeGuideIdentityProperties(),
      ...properties,
      ...(variant && { variant }),
      ...(experiments && { experiments }),
      ...takePanelSessionProperties(),
      ...(kioskSessionId && { kiosk_session_id: kioskSessionId, kiosk_name: kioskName }),
    };

    try {
      reportInteraction(interactionName, enrichedProperties);
    } finally {
      // Preserve the Faro mirror even when RudderStack reporting throws.
      const faroProperties = { ...enrichedProperties };
      // Faro carries experiments once per session.
      delete faroProperties.experiments;
      if (options.privatePath) {
        delete faroProperties.path_id;
      }
      const privateGuide = Object.values(faroProperties).some(
        (value) =>
          typeof value === 'string' &&
          (value.startsWith('backend-guide:') || value === 'app_platform' || value.includes('/interactiveguides/'))
      );
      if (privateGuide) {
        for (const key of Object.keys(faroProperties)) {
          if (
            ![
              'plugin_version',
              'action',
              'launch_source',
              'content_type',
              'variant',
              'pathfinder_session_id',
              'session_started_at',
            ].includes(key) &&
            !/url$/i.test(key)
          ) {
            delete faroProperties[key];
          }
        }
      } else if (faroProperties.guide_visibility === 'private') {
        for (const key of PRIVATE_IDENTITY_KEYS) {
          delete faroProperties[key];
        }
      }
      // Strip URL queries and fragments at the final Faro boundary.
      for (const key of Object.keys(faroProperties)) {
        const value = faroProperties[key];
        if (typeof value === 'string' && /url$/i.test(key)) {
          faroProperties[key] = normalizeTelemetryUrl(value);
        }
      }
      if (options.mirrorToFaro !== false) {
        pushFaroUserAction(interactionName, faroProperties);
      }
    }
  } catch (error) {
    logger.warn('Analytics reporting failed', { error });
  }
}

// ============================================================================
// SCROLL TRACKING FUNCTIONALITY
// ============================================================================

/**
 * Type definition for tabs compatible with scroll tracking
 */
export interface ScrollTrackingTab {
  type?: LearningJourneyTabType;
  content?: {
    url?: string;
    metadata?: {
      learningJourney?: {
        currentMilestone?: number;
        totalMilestones?: number;
      };
    };
  } | null;
  currentUrl?: string;
  baseUrl?: string;
}

// Global tracking sets to prevent duplicate events across all instances
const scrolledPages = new Set<string>();
const bottomReachedPages = new Set<string>();

/**
 * Sets up scroll tracking for a content element that fires analytics once per unique page
 *
 * This function attaches a scroll event listener with debouncing and deduplication
 * to track when users scroll on different documentation pages. Each unique page
 * will only fire the analytics event once per session to prevent spam.
 *
 * @param contentElement - The scrollable content element to track
 * @param activeTab - The currently active tab object containing content info
 * @param isRecommendationsTab - Whether the recommendations tab is currently active
 * @returns Cleanup function to remove event listeners and clear timers
 */
export function setupScrollTracking(
  contentElement: HTMLElement | null,
  activeTab: ScrollTrackingTab | null,
  isRecommendationsTab: boolean
): () => void {
  if (!contentElement) {
    return () => {}; // Return no-op cleanup if no element provided
  }

  let scrollTimer: NodeJS.Timeout;

  const handleScroll = (): void => {
    // Debounce scroll events to avoid excessive firing during rapid scrolling
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const pageIdentifier = determinePageIdentifier(activeTab, isRecommendationsTab);

      // Exit early if no valid page identifier
      if (!pageIdentifier) {
        return;
      }

      // Track "started scrolling" - fires once per document with scrolled_to_bottom: false
      if (!scrolledPages.has(pageIdentifier)) {
        scrolledPages.add(pageIdentifier);
        const properties = buildScrollEventProperties(activeTab, isRecommendationsTab, pageIdentifier);
        reportAppInteraction(UserInteraction.PanelScroll, { ...properties, scrolled_to_bottom: false });
      }

      // Track "reached bottom" - fires once per document with scrolled_to_bottom: true
      if (!bottomReachedPages.has(pageIdentifier)) {
        const threshold = 50; // pixels from absolute bottom
        const isAtBottom =
          contentElement.scrollTop + contentElement.clientHeight >= contentElement.scrollHeight - threshold;

        if (isAtBottom) {
          bottomReachedPages.add(pageIdentifier);
          const properties = buildScrollEventProperties(activeTab, isRecommendationsTab, pageIdentifier);
          reportAppInteraction(UserInteraction.PanelScroll, { ...properties, scrolled_to_bottom: true });
        }
      }
    }, 150); // 150ms debounce to balance responsiveness and performance
  };

  // Attach scroll listener with passive flag for better performance
  contentElement.addEventListener('scroll', handleScroll, { passive: true });

  // Return cleanup function
  return (): void => {
    contentElement.removeEventListener('scroll', handleScroll);
    clearTimeout(scrollTimer);
  };
}

/**
 * Determines a unique identifier for the current page/content
 */
function determinePageIdentifier(activeTab: ScrollTrackingTab | null, isRecommendationsTab: boolean): string | null {
  if (isRecommendationsTab) {
    return 'recommendations';
  }

  if (!activeTab) {
    return null;
  }

  // Helper to check if tab is docs-like (docs or interactive)
  const isDocsLike = activeTab.type === 'docs' || activeTab.type === 'interactive';

  // For docs and interactive tabs, use the content URL or fallback to currentUrl/baseUrl
  if (isDocsLike) {
    return activeTab.content?.url || activeTab.currentUrl || activeTab.baseUrl || 'unknown-docs';
  }

  // For learning journey tabs, use the content URL or fallback to currentUrl/baseUrl
  if (activeTab.type === 'learning-journey' || !activeTab.type) {
    return activeTab.content?.url || activeTab.currentUrl || activeTab.baseUrl || 'unknown-journey';
  }

  // Fallback for any other tab types
  return activeTab.currentUrl || activeTab.baseUrl || 'unknown-tab';
}

/**
 * Builds the properties object for scroll events
 */
function buildScrollEventProperties(
  activeTab: ScrollTrackingTab | null,
  isRecommendationsTab: boolean,
  pageIdentifier: string
): Record<string, string | number | boolean> {
  // Matches determinePageIdentifier's treatment of a missing type as a learning journey,
  // so page_type and content_type never diverge for the same tab.
  const tabTypeFallback = activeTab?.type || 'learning-journey';
  const pageType = isRecommendationsTab ? 'recommendations' : toAnalyticsValue(tabTypeFallback);

  const properties: Record<string, string | number | boolean> = {
    page_type: pageType,
    content_url: pageIdentifier,
    content_type: isRecommendationsTab ? '' : tabTypeToContentType(tabTypeFallback),
  };

  // Add additional context for learning journeys
  if (activeTab?.type === 'learning-journey' && activeTab?.content?.metadata?.learningJourney) {
    properties.current_milestone = activeTab.content.metadata.learningJourney.currentMilestone || 0;
    properties.total_milestones = activeTab.content.metadata.learningJourney.totalMilestones || 0;
  }

  return properties;
}

/**
 * Clears the scroll tracking cache
 *
 * Useful for testing scenarios or when you need to reset the tracking state
 * to allow events to fire again for previously tracked pages.
 */
export function clearScrollTrackingCache(): void {
  scrolledPages.clear();
  bottomReachedPages.clear();
}

// ============================================================================
// LEARNING JOURNEY ANALYTICS HELPERS
// ============================================================================

/**
 * Content interface compatible with journey progress calculations
 * Accepts both RawContent and legacy content formats
 */
export interface JourneyContent {
  type?: 'learning-journey' | 'docs' | 'single-doc' | 'interactive'; // Include single-doc and interactive for RawContent compatibility
  metadata?: {
    learningJourney?: {
      currentMilestone?: number;
      totalMilestones?: number;
    };
  };
}

/**
 * Extracts journey metadata properties for analytics events.
 *
 * `completionPercentage` is a required parameter, not computed here:
 * `analytics.ts` is tier 1 and the shared percentage calculation
 * (`getJourneyProgress`, `src/docs-retrieval/learning-journey-helpers.ts`)
 * is tier 2, so a tier-1 module cannot call into it — every caller is tier 4
 * and already has the figure from the surface it's instrumenting.
 *
 * @param content - The content object containing journey metadata
 * @param completionPercentage - The journey's current percentage, from the shared calculation
 * @returns Object with journey properties or empty object if not a journey
 */
export function getJourneyProperties(
  content: JourneyContent | null | undefined,
  completionPercentage: number
): Record<string, number> {
  if (!content || content.type !== 'learning-journey' || !content.metadata?.learningJourney) {
    return {};
  }

  const { currentMilestone, totalMilestones } = content.metadata.learningJourney;

  return {
    completion_percentage: completionPercentage,
    current_milestone: currentMilestone || 0,
    total_milestones: totalMilestones || 0,
  };
}

/**
 * Enriches analytics properties with journey context if content is a learning journey
 *
 * This is the primary helper for adding journey progress to any analytics event.
 * It conditionally adds journey properties only when the content is a learning journey.
 *
 * @param baseProperties - Base properties for the analytics event
 * @param content - Optional content object to extract journey data from
 * @param completionPercentage - The journey's current percentage, from the shared calculation
 * @returns Enriched properties object with journey data if applicable
 *
 * @example
 * ```typescript
 * reportAppInteraction(
 *   UserInteraction.OpenExtraResource,
 *   enrichWithJourneyContext({
 *     content_url: url,
 *     link_type: AnalyticsLinkType.ExternalBrowser,
 *   }, activeTab?.content, activeTab?.content ? getJourneyProgress(activeTab.content) : 0)
 * );
 * ```
 */
export function enrichWithJourneyContext(
  baseProperties: Record<string, string | number | boolean>,
  content: JourneyContent | null | undefined,
  completionPercentage: number
): Record<string, string | number | boolean> {
  const journeyProps = getJourneyProperties(content, completionPercentage);

  // Only add journey properties if they exist (non-empty object)
  if (Object.keys(journeyProps).length > 0) {
    return { ...baseProperties, ...journeyProps };
  }

  return baseProperties;
}

// ============================================================================
// INTERACTIVE STEP ANALYTICS HELPERS
// ============================================================================

/**
 * Gets the current source document and step ID from global window variables
 *
 * This helper extracts document context that's set by the docs panel for
 * analytics tracking purposes. It's used across all interactive components.
 *
 * @param stepId - Optional step identifier to include in the result
 * @returns Object with source_document and step_id for analytics
 */
export function getSourceDocument(stepId?: string): { source_document: string; step_id: string } {
  try {
    const tabUrl = window.__DocsPluginActiveTabUrl;
    const contentKey = window.__DocsPluginContentKey;
    const sourceDocument = tabUrl || contentKey || window.location.pathname || 'unknown';

    return {
      source_document: sourceDocument,
      step_id: stepId || 'unknown',
    };
  } catch {
    return {
      source_document: 'unknown',
      step_id: stepId || 'unknown',
    };
  }
}

/**
 * Calculates completion percentage for an interactive step within a document
 *
 * Converts 0-indexed step position to 1-indexed for analytics and calculates
 * percentage progress through the document's total steps.
 *
 * @param stepIndex - 0-indexed position of the step in the document
 * @param totalSteps - Total number of steps in the document
 * @returns Completion percentage (0-100) or undefined if data is incomplete
 *
 * @example
 * ```typescript
 * calculateStepCompletion(2, 10) // Returns 30 (step 3 of 10 = 30%)
 * calculateStepCompletion(9, 10) // Returns 100 (step 10 of 10 = 100%)
 * ```
 */
export function calculateStepCompletion(stepIndex?: number, totalSteps?: number): number | undefined {
  if (stepIndex === undefined || totalSteps === undefined || totalSteps === 0) {
    return undefined;
  }

  // Convert 0-indexed to 1-indexed and calculate percentage
  return Math.round(((stepIndex + 1) / totalSteps) * 100);
}

/**
 * Interface for step context used in analytics
 */
export interface StepContext {
  stepId?: string;
  stepIndex?: number;
  totalSteps?: number;
  sectionId?: string;
  sectionTitle?: string;
}

/**
 * Builds a complete analytics properties object for interactive step interactions
 *
 * This is the primary helper for all interactive step analytics (Show me, Do it, etc.).
 * Centralizes the property building logic used across all interactive components.
 *
 * @param baseProperties - Base properties specific to the interaction
 * @param stepContext - Step position and section context
 * @returns Complete properties object ready for reportAppInteraction
 *
 * @example
 * ```typescript
 * reportAppInteraction(
 *   UserInteraction.DoItButtonClick,
 *   buildInteractiveStepProperties(
 *     {
 *       target_action: 'button',
 *       ref_target: 'Save',
 *       interaction_location: 'interactive_step',
 *     },
 *     { stepId, stepIndex, totalSteps, sectionId, sectionTitle }
 *   )
 * );
 * ```
 */
export function buildInteractiveStepProperties(
  baseProperties: Record<string, string | number | boolean>,
  stepContext: StepContext
): Record<string, string | number | boolean> {
  const { stepId, stepIndex, totalSteps, sectionId, sectionTitle } = stepContext;
  const completionPercentage = calculateStepCompletion(stepIndex, totalSteps);

  return {
    ...getSourceDocument(stepId),
    ...baseProperties,
    ...(baseProperties.target_action && { target_action: toAnalyticsValue(String(baseProperties.target_action)) }),
    content_type: AnalyticsContentType.InteractiveGuide,
    ...(stepIndex !== undefined && { current_step: stepIndex + 1 }),
    ...(totalSteps !== undefined && { total_document_steps: totalSteps }),
    ...(completionPercentage !== undefined && {
      completion_percentage: completionPercentage,
      percentage_rule_version: STEP_PERCENTAGE_RULE_VERSION,
    }),
    ...(sectionId && { section_id: sectionId }),
    ...(sectionTitle && { section_title: sectionTitle }),
    ...getStepBlockPositionProperties(stepId),
  };
}

function blockCountProperties(index: GuideBlockIndex): Record<string, string | number> {
  return {
    block_progress_rule_version: BLOCK_PROGRESS_RULE_VERSION,
    guide_stats_version: GUIDE_STATS_VERSION,
    total_block_count: index.totalBlockCount,
    completable_block_count: index.completableBlockCount,
    section_count: index.sectionCount,
  };
}

export function getGuideBlockCountProperties(contentKey: string): Record<string, string | number> {
  const active = getGuideIndex(contentKey);
  if (!active) {
    return {};
  }
  return {
    ...blockCountProperties(active.index),
    ...(active.choiceModel && {
      block_progress_rule_version: CHOICE_PROGRESS_RULE_VERSION,
      active_block_count: choicePathCompletionKeys(
        active.choiceModel,
        active.responses ?? {},
        getHiddenGuideSections(contentKey)
      ).length,
    }),
  };
}

export function getStepBlockPositionProperties(stepId: string | undefined): Record<string, string | number> {
  if (!stepId) {
    return {};
  }
  const active = getGuideIndex(getContentKey());
  if (!active) {
    return {};
  }
  const blockPosition = furthestEvidencedPosition(active.index, [{ kind: 'do-it', blockId: stepId }]);
  if (blockPosition === 0) {
    return {};
  }
  return { block_position: blockPosition, ...getGuideBlockCountProperties(active.contentKey) };
}

export type StepSkipReason = 'user' | 'requirements_unmet' | 'section_run_auto' | 'after_failure';

interface StepSkip {
  targetAction: string;
  interactionLocation: string;
  skipReason: StepSkipReason;
}

export function reportStepSkipped(
  { targetAction, interactionLocation, skipReason }: StepSkip,
  stepContext: StepContext
): void {
  reportAppInteraction(
    UserInteraction.StepSkipped,
    buildInteractiveStepProperties(
      { target_action: targetAction, interaction_location: interactionLocation, skip_reason: skipReason },
      stepContext
    )
  );
}

/**
 * Gets the current interactive step context from global window variables
 *
 * This extracts step position tracking that's set by interactive sections
 * to provide context about where the user is in an interactive document.
 *
 * @returns Step context properties or empty object if not in an interactive document
 */
export function getCurrentStepContext(): Record<string, string | number> {
  try {
    const stepIndex = window.__DocsPluginCurrentStepIndex;
    const totalSteps = window.__DocsPluginTotalSteps;

    if (stepIndex === undefined || totalSteps === undefined) {
      return {};
    }

    const completionPercentage = calculateStepCompletion(stepIndex, totalSteps);

    return {
      current_step: stepIndex + 1, // 1-indexed for analytics
      total_document_steps: totalSteps,
      ...(completionPercentage !== undefined && {
        completion_percentage: completionPercentage,
        percentage_rule_version: STEP_PERCENTAGE_RULE_VERSION,
      }),
    };
  } catch {
    return {};
  }
}

/**
 * Enriches analytics properties with current step context if available
 *
 * This helper adds step position information to events like OpenExtraResource
 * to track what step the user was on when they navigated away or clicked a link.
 *
 * @param baseProperties - Base properties for the analytics event
 * @returns Enriched properties with step context if available
 *
 * @example
 * ```typescript
 * reportAppInteraction(
 *   UserInteraction.OpenExtraResource,
 *   enrichWithStepContext({
 *     content_url: url,
 *     link_type: AnalyticsLinkType.ExternalBrowser,
 *   })
 * );
 * ```
 */
export function enrichWithStepContext(
  baseProperties: Record<string, string | number | boolean>
): Record<string, string | number | boolean> {
  const stepContext = getCurrentStepContext();

  // Only add step context if it exists (non-empty object)
  if (Object.keys(stepContext).length > 0) {
    return { ...baseProperties, ...stepContext };
  }

  return baseProperties;
}

// ============================================================================
// ASSISTANT INTEGRATION ANALYTICS HELPERS
// ============================================================================

/**
 * Context information for assistant customizable elements
 */
export interface AssistantCustomizableContext {
  assistantId: string;
  assistantType: string;
  contentKey: string;
  inline: boolean;
}

/**
 * Builds analytics properties for assistant customizable interactions
 *
 * @param context - The customizable element context
 * @param additionalProps - Additional properties to include
 * @returns Properties object ready for reportAppInteraction
 *
 * @example
 * ```typescript
 * reportAppInteraction(
 *   UserInteraction.AssistantCustomizeClick,
 *   buildAssistantCustomizableProperties(
 *     { assistantId, assistantType, contentKey, inline },
 *     { datasource_type: 'prometheus' }
 *   )
 * );
 * ```
 */
export function buildAssistantCustomizableProperties(
  context: AssistantCustomizableContext,
  additionalProps: Record<string, string | number | boolean> = {}
): Record<string, string | number | boolean> {
  const { assistantId, assistantType, contentKey, inline } = context;
  const docInfo = getSourceDocument(assistantId);

  return {
    ...docInfo,
    assistant_id: assistantId,
    assistant_type: assistantType,
    content_key: contentKey,
    display_mode: inline ? 'inline' : 'block',
    ...additionalProps,
  };
}

/**
 * Context information for assistant text selection
 */
export interface AssistantTextSelectionContext {
  selectedText: string;
  selectionLength: number;
  buttonPlacement: 'top' | 'bottom';
}

/**
 * Builds analytics properties for assistant text selection interactions
 *
 * @param context - The text selection context
 * @param additionalProps - Additional properties to include
 * @returns Properties object ready for reportAppInteraction
 *
 * @example
 * ```typescript
 * reportAppInteraction(
 *   UserInteraction.AssistantAskButtonClick,
 *   buildAssistantTextSelectionProperties({
 *     selectedText: 'How do I query metrics?',
 *     selectionLength: 25,
 *     buttonPlacement: 'top'
 *   })
 * );
 * ```
 */
export function buildAssistantTextSelectionProperties(
  context: AssistantTextSelectionContext,
  additionalProps: Record<string, string | number | boolean> = {}
): Record<string, string | number | boolean> {
  const { selectedText, selectionLength, buttonPlacement } = context;
  const docInfo = getSourceDocument();

  // Truncate selected text for analytics (avoid sending very long text)
  const truncatedText = selectedText.length > 100 ? selectedText.substring(0, 100) + '...' : selectedText;

  return {
    ...docInfo,
    selected_text_preview: truncatedText,
    selection_length: selectionLength,
    button_placement: buttonPlacement,
    ...additionalProps,
  };
}
