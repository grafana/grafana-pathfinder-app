import React, { useState } from 'react';
import { IconButton, Tooltip, useStyles2 } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { PathLessonHeader } from '../../LearningPaths/PathLessonHeader';
import { ReaderAssistantIconButton } from '../../reader-assistant/ReaderAssistant';
import { useIsAssistantAvailable } from '../../../integrations/assistant-integration/assistant-dev-mode';
import { usePathLessonProgress } from '../../LearningPaths/PathLessonProgressBar';

import {
  reportAppInteraction,
  UserInteraction,
  getContentTypeForAnalytics,
  tabTypeToContentType,
  AnalyticsLinkType,
} from '../../../lib/analytics';
import {
  learnJourneyRestartBlocker,
  percentagesToProgress,
  resolveActiveMilestoneToolbarContext,
} from '../../../docs-retrieval';
import { resolveLearnJourneyCompletionIdentity } from '../../../completion-records';
import { getMilestoneStyles } from '../../../styles/docs-panel.styles';
import { testIds } from '../../../constants/testIds';
import type { LearningJourneyTab } from '../../../types/content-panel.types';
import type { DocsPanelModelOperations } from '../types';
import { cleanDocsUrl } from '../utils';
import { usePathfinderPluginConfig } from '../../../hooks';
import { parseUrlSafely } from '../../../security';
import { pickControllerTabOpenAction } from '../utils/controller-tab-open-action';
import { ReaderActionsMenu } from './ReaderActionsMenu';
import { RestartLearnJourneyModal } from './RestartLearnJourney';
import { isBackendGuideUrl } from '../../../constants/backend-guide';

export type MilestoneToolbarSurface = 'sidebar' | 'fullscreen' | 'floating';

export interface LearningJourneyMilestoneToolbarProps {
  panel: DocsPanelModelOperations;
  activeTab: LearningJourneyTab;
  /**
   * Where this toolbar lives — drives the analytics `interaction_location`
   * for the external-link "Open" button so dashboards can distinguish
   * sidebar from fullscreen interactions.
   */
  surface: MilestoneToolbarSurface;
  actionsOnly?: boolean;
  /**
   * From `useGuideProgressState`. Drives the visibility of the
   * "Reset guide" button.
   */
  hasInteractiveProgress: boolean;
  /** From `useGuideProgressState`. Required by the reset handler. */
  progressKey: string | null;
  /**
   * Resolved by the consumer via `useContentReset({ model: panel })` so
   * the toolbar doesn't double-mount that hook (it owns DOM cleanup that
   * must stay aligned with the parent's lifecycle).
   */
  onResetGuide: (progressKey: string, tab: LearningJourneyTab) => Promise<void> | void;
}

/**
 * Returns null when the active tab is not a learning-journey or its
 * content hasn't loaded the journey metadata yet — the consumer can
 * always render this component unconditionally.
 */
export function LearningJourneyMilestoneToolbar({
  panel,
  activeTab,
  surface,
  actionsOnly = false,
  hasInteractiveProgress,
  progressKey,
  onResetGuide,
}: LearningJourneyMilestoneToolbarProps) {
  const styles = useStyles2(getMilestoneStyles, surface);
  const assistantAvailable = useIsAssistantAvailable();
  const { config: pluginConfig } = usePathfinderPluginConfig();
  // Scoped to whichever sequence the reader actually navigated through —
  // base Foundations or their active Path Track (`activeTab.activeTrackId`/
  // `activeTrackMilestones`) — so a track-only guide (no `learningJourney` at
  // all) still gets nav/label/progress, and a guide that's a member of BOTH
  // sequences shows the one the reader is actually in rather than always the
  // base sequence. See `resolveActiveMilestoneToolbarContext`.
  const activeMilestoneContext =
    activeTab.type === 'learning-journey' && activeTab.content
      ? resolveActiveMilestoneToolbarContext(
          activeTab.content,
          activeTab.activeTrackId,
          activeTab.activeTrackMilestones
        )
      : null;
  const progress = usePathLessonProgress(activeMilestoneContext);
  const [confirmingRestart, setConfirmingRestart] = useState(false);

  if (!activeMilestoneContext) {
    return null;
  }

  const currentTitle =
    activeMilestoneContext.milestones.find(({ number }) => number === activeMilestoneContext.currentMilestone)?.title ||
    activeTab.title;
  const completionPercentage = percentagesToProgress(progress.percentages);

  const handlePrev = () => {
    // Log the destination milestone (where the user is heading TO), not the
    // origin. For a 6-milestone journey, a backward click from M2 logs
    // current_milestone: 1 — matching the toolbar value the user sees after
    // navigation lands. The Math.max clamp is defence-in-depth; the
    // `panel.canNavigatePrevious()` disabled-button gate already prevents
    // navigating past milestone 0 (cover).
    reportAppInteraction(UserInteraction.MilestoneArrowInteractionClick, {
      content_title: activeTab.title,
      content_url: activeTab.baseUrl,
      current_milestone: Math.max(0, activeMilestoneContext.currentMilestone - 1),
      total_milestones: activeMilestoneContext.totalMilestones,
      direction: 'backward',
      interaction_location: 'milestone_progress_bar',
      completion_percentage: completionPercentage,
    });
    panel.navigateToPreviousMilestone();
  };

  const handleNext = () => {
    // Log the destination milestone (where the user is heading TO), not the
    // origin. For a 6-milestone journey, a forward click from M5 logs
    // current_milestone: 6 — so the analytics agrees with the toolbar's
    // "Milestone 6 of 6" on the end milestone. The Math.min clamp is
    // defence-in-depth; `panel.canNavigateNext()` already disables the
    // arrow on the last milestone.
    reportAppInteraction(UserInteraction.MilestoneArrowInteractionClick, {
      content_title: activeTab.title,
      content_url: activeTab.baseUrl,
      current_milestone: Math.min(activeMilestoneContext.totalMilestones, activeMilestoneContext.currentMilestone + 1),
      total_milestones: activeMilestoneContext.totalMilestones,
      direction: 'forward',
      interaction_location: 'milestone_progress_bar',
      completion_percentage: completionPercentage,
    });
    panel.navigateToNextMilestone();
  };

  const currentMs = activeMilestoneContext.milestones.find((m) => m.number === activeMilestoneContext.currentMilestone);
  const websiteUrl = currentMs?.websiteUrl ?? activeMilestoneContext.websiteUrl;
  const fallbackUrl = activeTab.content?.url || activeTab.baseUrl;
  const isPrivatePath =
    isBackendGuideUrl(activeMilestoneContext.baseUrl) ||
    activeTab.content?.metadata.repository === 'app-platform' ||
    activeTab.content?.metadata.journeyManifest?.repository === 'app-platform' ||
    activeTab.content?.metadata.packageManifest?.repository === 'app-platform';
  const candidateUrl = !isPrivatePath && (websiteUrl || fallbackUrl);
  const parsedUrl = candidateUrl ? parseUrlSafely(candidateUrl) : null;
  const externalUrl =
    parsedUrl && (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:')
      ? cleanDocsUrl(parsedUrl.href)
      : undefined;
  const showReset = hasInteractiveProgress || activeTab.type === 'interactive';

  // Distinguish surfaces in analytics for the external-link "Open" button.
  // Arrow-nav analytics intentionally stays on `'milestone_progress_bar'`
  // for both surfaces — the sidebar / fullscreen split is only meaningful
  // for the explicit "Open in browser" outbound, not for in-guide nav.
  const openInteractionLocation =
    surface === 'fullscreen'
      ? 'full_screen_milestone_progress_bar'
      : surface === 'floating'
        ? 'floating_panel_milestone_progress_bar'
        : 'milestone_progress_bar';

  const handleOpen = () => {
    if (!externalUrl) {
      return;
    }
    reportAppInteraction(UserInteraction.OpenExtraResource, {
      content_url: externalUrl,
      content_type: getContentTypeForAnalytics(externalUrl, tabTypeToContentType(activeTab.type)),
      link_text: activeTab.title,
      source_page: activeTab.content?.url || activeTab.baseUrl || 'unknown',
      link_type: AnalyticsLinkType.ExternalBrowser,
      interaction_location: openInteractionLocation,
      current_milestone: activeMilestoneContext.currentMilestone,
      total_milestones: activeMilestoneContext.totalMilestones,
    });
    setTimeout(() => {
      window.open(externalUrl, '_blank', 'noopener,noreferrer');
    }, 100);
  };

  const handleReset = async () => {
    if (progressKey) {
      await onResetGuide(progressKey, activeTab);
    }
  };

  const { createControllerUrl } = pickControllerTabOpenAction(activeMilestoneContext.baseUrl, activeTab.type, {
    milestoneUrl: currentMs?.url,
    trackId: activeTab.activeTrackId,
  });
  // A Learn journey is read inside the product, so it has no Open and no second window.
  const isLearnJourney = resolveLearnJourneyCompletionIdentity(activeMilestoneContext.baseUrl) !== undefined;
  const openController = !isLearnJourney && pluginConfig.enableTwoTabController && createControllerUrl;
  const openExternal = !isLearnJourney && externalUrl ? handleOpen : undefined;
  const isLesson = activeMilestoneContext.currentMilestone !== 0;
  const hasJourneyProgress = progress.percentages.some(({ percent }) => (percent ?? 0) > 0);
  const canRestart =
    learnJourneyRestartBlocker({
      stepUrls: activeMilestoneContext.milestones.map(({ url }) => url),
      hasUnavailableMilestones: activeMilestoneContext.hasUnavailableMilestones,
    }) === null;
  const showRestart = isLearnJourney && !isLesson && hasJourneyProgress && canRestart;
  const showPanelModeActions = surface !== 'floating';
  const showMenu =
    showPanelModeActions || (actionsOnly && Boolean(openExternal || openController || showReset || showRestart));

  const showModuleNavigation = isLesson || !activeTab.content?.metadata.learningJourney?.milestones.length;
  const previousDisabled = activeTab.isLoading || !panel.canNavigatePrevious();
  const nextDisabled = activeTab.isLoading || !panel.canNavigateNext();

  return (
    <PathLessonHeader
      className={actionsOnly ? undefined : styles.milestoneProgress}
      title={actionsOnly ? undefined : currentTitle}
      titleElement={isLesson && activeTab.content?.isNativeJson ? 'h1' : undefined}
      progress={progress}
      showProgressBar={isLesson && !actionsOnly}
      actions={
        <>
          {showModuleNavigation && (
            <>
              <Tooltip
                content={t('docsPanel.previousMilestoneTooltip', 'Previous milestone (Alt + ←)')}
                placement="top"
              >
                <IconButton
                  name={isLesson ? 'angle-left' : 'arrow-left'}
                  size="md"
                  aria-label={t('docsPanel.previousMilestone', 'Previous milestone')}
                  onClick={previousDisabled ? undefined : handlePrev}
                  aria-disabled={previousDisabled || undefined}
                  className={styles.milestoneNavButton}
                  data-testid={testIds.docsPanel.previousMilestoneButton}
                />
              </Tooltip>
              <Tooltip content={t('docsPanel.nextMilestoneTooltip', 'Next milestone (Alt + →)')} placement="top">
                <IconButton
                  name={isLesson ? 'angle-right' : 'arrow-right'}
                  size="md"
                  aria-label={t('docsPanel.nextMilestone', 'Next milestone')}
                  onClick={nextDisabled ? undefined : handleNext}
                  aria-disabled={nextDisabled || undefined}
                  className={styles.milestoneNavButton}
                  data-testid={testIds.docsPanel.nextMilestoneButton}
                />
              </Tooltip>
            </>
          )}
          {surface !== 'fullscreen' && assistantAvailable && activeTab.content && (
            <ReaderAssistantIconButton content={activeTab.content} activeTab={activeTab} />
          )}
          {showMenu && (
            <ReaderActionsMenu
              showPanelModeActions={showPanelModeActions}
              onOpen={openExternal}
              onOpenController={
                openController ? () => window.open(openController(), '_blank', 'noopener,noreferrer') : undefined
              }
              onReset={showReset ? handleReset : undefined}
              resetLabel={isLearnJourney && isLesson ? t('docsPanel.resetStep', 'Reset step') : undefined}
              onRestart={showRestart ? () => setConfirmingRestart(true) : undefined}
              fullScreenDockLabel={isLearnJourney ? t('docsPanel.continueInSidebar', 'Continue in sidebar') : undefined}
            />
          )}
          {confirmingRestart && (
            <RestartLearnJourneyModal
              baseUrl={activeMilestoneContext.baseUrl}
              stepUrls={activeMilestoneContext.milestones.map(({ url }) => url)}
              hasUnavailableMilestones={activeMilestoneContext.hasUnavailableMilestones}
              tabType={activeTab.type}
              onClose={() => setConfirmingRestart(false)}
            />
          )}
        </>
      }
    />
  );
}
