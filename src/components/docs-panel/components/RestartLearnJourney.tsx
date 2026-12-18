import React, { useEffect, useRef, useState } from 'react';
import { getAppEvents } from '@grafana/runtime';
import { ConfirmModal, IconButton } from '@grafana/ui';
import { t } from '@grafana/i18n';

import { usePathLessonProgress } from '../../LearningPaths/PathLessonProgressBar';
import { resolveLearnJourneyCompletionIdentity } from '../../../completion-records';
import {
  LearnJourneyRestartBlockedError,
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
import { focusReaderHeading } from '../../../lib/step-focus';
import { testIds } from '../../../constants/testIds';
import type { LearningJourneyTab } from '../../../types/content-panel.types';

type RestartOutcome = 'blocked' | 'failed';

function reportRestartNotCompleted(
  baseUrl: string,
  tabType: LearningJourneyTab['type'],
  outcome: RestartOutcome,
  reason: string
): void {
  reportAppInteraction(UserInteraction.ResetProgressFailed, {
    content_url: baseUrl,
    content_type: getContentTypeForAnalytics(baseUrl, tabTypeToContentType(tabType)),
    interaction_location: 'learn_journey_cover',
    reset_scope: 'path' satisfies ResetScope,
    outcome,
    reason,
  });
}

interface RestartLearnJourneyModalProps {
  baseUrl: string;
  stepUrls: readonly string[];
  hasUnavailableMilestones?: boolean;
  tabType: LearningJourneyTab['type'];
  onClose: () => void;
  /** Tells the host a restart is running, so it can show a busy state until it settles. */
  onBusyChange?: (busy: boolean) => void;
  /** Runs after a restart succeeded. */
  onRestarted?: () => void;
}

export function RestartLearnJourneyModal({
  baseUrl,
  stepUrls,
  hasUnavailableMilestones,
  tabType,
  onClose,
  onBusyChange,
  onRestarted,
}: RestartLearnJourneyModalProps) {
  const handleRestart = async () => {
    onClose();
    onBusyChange?.(true);
    try {
      await restartLearnJourney(baseUrl, stepUrls, { hasUnavailableMilestones });
      reportAppInteraction(UserInteraction.ResetProgressClick, {
        content_url: baseUrl,
        content_type: getContentTypeForAnalytics(baseUrl, tabTypeToContentType(tabType)),
        interaction_location: 'learn_journey_cover',
        reset_scope: 'path' satisfies ResetScope,
      });
      onRestarted?.();
    } catch (error) {
      logger.error('[DocsPanel] Failed to restart Learn journey', { error });
      const blocked = error instanceof LearnJourneyRestartBlockedError;
      reportRestartNotCompleted(
        baseUrl,
        tabType,
        blocked ? 'blocked' : 'failed',
        blocked ? error.blocker : 'storage-error'
      );
      getAppEvents().publish({
        type: 'alert-error',
        payload: [
          t('docsPanel.restartJourneyErrorTitle', 'Restart failed'),
          t('docsPanel.restartJourneyErrorMessage', "Couldn't restart the journey. Try again."),
        ],
      });
    } finally {
      onBusyChange?.(false);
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
  const [restarting, setRestarting] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const readerRef = useRef<HTMLElement | null>(null);
  const context =
    activeTab.content &&
    resolveActiveMilestoneToolbarContext(activeTab.content, activeTab.activeTrackId, activeTab.activeTrackMilestones);
  const progress = usePathLessonProgress(context || null);

  const stepUrls = context ? context.milestones.map(({ url }) => url) : [];
  const blocker = context
    ? learnJourneyRestartBlocker({ stepUrls, hasUnavailableMilestones: context.hasUnavailableMilestones })
    : null;
  const eligible =
    !!context &&
    context.currentMilestone === 0 &&
    resolveLearnJourneyCompletionIdentity(context.baseUrl) !== undefined &&
    progress.percentages.some(({ percent }) => (percent ?? 0) > 0);
  const baseUrl = context?.baseUrl;
  const tabType = activeTab.type;

  useEffect(() => {
    if (eligible && blocker && baseUrl) {
      reportRestartNotCompleted(baseUrl, tabType, 'blocked', blocker);
    }
  }, [eligible, blocker, baseUrl, tabType]);

  if (!context || (!restarting && (!eligible || blocker !== null))) {
    return null;
  }

  return (
    <>
      <IconButton
        ref={buttonRef}
        name={restarting ? 'fa fa-spinner' : 'history'}
        size="md"
        tooltip={t('docsPanel.restartJourney', 'Restart journey')}
        aria-label={t('docsPanel.restartJourney', 'Restart journey')}
        aria-busy={restarting}
        disabled={restarting}
        onClick={() => {
          // The button unmounts once progress reads zero, so the reader that takes focus is found beforehand.
          readerRef.current =
            buttonRef.current
              ?.closest('[data-pathfinder-content]')
              ?.querySelector<HTMLElement>('[data-milestone-scroll-container]') ?? null;
          setConfirming(true);
        }}
        data-testid={testIds.docsPanel.restartJourneyButton}
      />
      {confirming && (
        <RestartLearnJourneyModal
          baseUrl={context.baseUrl}
          stepUrls={stepUrls}
          hasUnavailableMilestones={context.hasUnavailableMilestones}
          tabType={activeTab.type}
          onClose={() => setConfirming(false)}
          onBusyChange={setRestarting}
          onRestarted={() => focusReaderHeading(readerRef.current)}
        />
      )}
    </>
  );
}
