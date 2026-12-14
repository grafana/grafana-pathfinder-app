import React, { useState } from 'react';
import { getAppEvents } from '@grafana/runtime';
import { ConfirmModal, IconButton } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { usePathLessonProgress } from '../../LearningPaths/PathLessonProgressBar';
import { resolveLearnJourneyCompletionIdentity } from '../../../completion-records';
import {
  learnJourneyRestartBlocker,
  resolveActiveMilestoneToolbarContext,
  restartLearnJourney,
} from '../../../docs-retrieval';
import {
  reportAppInteraction,
  UserInteraction,
  getContentTypeForAnalytics,
  tabTypeToContentType,
  type ResetScope,
} from '../../../lib/analytics';
import { logger } from '../../../lib/logging';
import { testIds } from '../../../constants/testIds';
import type { LearningJourneyTab } from '../../../types/content-panel.types';

interface RestartLearnJourneyModalProps {
  baseUrl: string;
  stepUrls: readonly string[];
  hasUnavailableMilestones?: boolean;
  tabType: LearningJourneyTab['type'];
  onClose: () => void;
}

export function RestartLearnJourneyModal({
  baseUrl,
  stepUrls,
  hasUnavailableMilestones,
  tabType,
  onClose,
}: RestartLearnJourneyModalProps) {
  const handleRestart = async () => {
    onClose();
    try {
      await restartLearnJourney(baseUrl, stepUrls, { hasUnavailableMilestones });
      reportAppInteraction(UserInteraction.ResetProgressClick, {
        content_url: baseUrl,
        content_type: getContentTypeForAnalytics(baseUrl, tabTypeToContentType(tabType)),
        interaction_location: 'learn_journey_cover',
        reset_scope: 'path' satisfies ResetScope,
      });
    } catch (error) {
      logger.error('[DocsPanel] Failed to restart Learn journey', { error });
      getAppEvents().publish({
        type: 'alert-error',
        payload: [
          t('docsPanel.restartJourneyErrorTitle', 'Restart failed'),
          t('docsPanel.restartJourneyErrorMessage', "Couldn't restart the journey. Reload the page and try again."),
        ],
      });
    }
  };

  return (
    <ConfirmModal
      isOpen
      title={t('docsPanel.restartJourneyTitle', 'Restart journey?')}
      body={t(
        'docsPanel.restartJourneyBody',
        'This clears your progress on every step of this journey, and you start again at step 1. Your completion history is kept.'
      )}
      confirmText={t('docsPanel.restartJourneyConfirm', 'Restart')}
      dismissText={t('docsPanel.restartJourneyCancel', 'Cancel')}
      onConfirm={handleRestart}
      onDismiss={onClose}
    />
  );
}

/** The full-screen cover has no actions menu, so it offers Restart journey as a header button. */
export function FullScreenRestartJourneyButton({ activeTab }: { activeTab: LearningJourneyTab }) {
  const [confirming, setConfirming] = useState(false);
  const context =
    activeTab.content &&
    resolveActiveMilestoneToolbarContext(activeTab.content, activeTab.activeTrackId, activeTab.activeTrackMilestones);
  const progress = usePathLessonProgress(context || null);

  if (
    !context ||
    context.currentMilestone !== 0 ||
    resolveLearnJourneyCompletionIdentity(context.baseUrl) === undefined ||
    !progress.percentages.some(({ percent }) => (percent ?? 0) > 0) ||
    learnJourneyRestartBlocker({
      stepUrls: context.milestones.map(({ url }) => url),
      hasUnavailableMilestones: context.hasUnavailableMilestones,
    }) !== null
  ) {
    return null;
  }

  return (
    <>
      <IconButton
        name="history"
        size="md"
        tooltip={t('docsPanel.restartJourney', 'Restart journey')}
        aria-label={t('docsPanel.restartJourney', 'Restart journey')}
        onClick={() => setConfirming(true)}
        data-testid={testIds.docsPanel.restartJourneyButton}
      />
      {confirming && (
        <RestartLearnJourneyModal
          baseUrl={context.baseUrl}
          stepUrls={context.milestones.map(({ url }) => url)}
          hasUnavailableMilestones={context.hasUnavailableMilestones}
          tabType={activeTab.type}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}
