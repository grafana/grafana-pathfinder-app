/**
 * The footer of every guide and milestone. It shows the "Completed" state (or
 * the completion panel) once the guide is complete and renders nothing else:
 * there is no manual "Mark complete" button (`docs/design/COMPLETION-MODEL.md`,
 * decision 2). Marks written by earlier versions are still read, so a guide a
 * reader marked before the button was removed stays completed.
 */

import React, { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { Icon, useStyles2 } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';
import { t } from '@grafana/i18n';

import { getGuideIndex } from '../../global-state/active-guide-index';
import { guideCompletionMarkStorage } from '../../lib/user-storage';
import { logger } from '../../lib/logging';
import { StorageEvents } from '../../lib/event-names';
import { useResolvedGuideContentKey } from '../../global-state/guide-content-key';
import { peekGuidePercentage, subscribeProgress } from '../../global-state/completion-store';
import { testIds } from '../../constants/testIds';

export interface MarkCompleteFooterProps {
  /**
   * The rendered content's URL. Not itself the storage key — a journey's
   * `content.url` carries a `/content.json` suffix the rest of the progress
   * system does not — but it identifies the guide, so a change to it
   * re-resolves the key even when the footer is not remounted.
   */
  contentUrl?: string;
  renderCompleted?: () => React.ReactNode;
  onCompletionPanelVisibilityChange?: (visible: boolean) => void;
}

/** No key resolved yet, so there is nothing to subscribe to. */
const NO_SUBSCRIPTION = () => undefined;

export function MarkCompleteFooter({
  contentUrl,
  renderCompleted,
  onCompletionPanelVisibilityChange,
}: MarkCompleteFooterProps) {
  const resolveGuideContentKey = useResolvedGuideContentKey();
  const styles = useStyles2(getStyles);
  // Carries the resolved key alongside the mark and is tagged with the guide
  // both were read for, so a guide change re-arms the control by derivation
  // rather than by resetting state in an effect.
  const [mark, setMark] = useState<{ readFor: string | undefined; key: string; marked: boolean } | null>(null);
  const [markRevision, setMarkRevision] = useState(0);

  // `hydrated` is what makes "never twice" structural rather than a race: until
  // the stored mark has been read, a return visit cannot be told from a first
  // one.
  const hydrated = mark !== null && mark.readFor === contentUrl;
  const storedMarked = hydrated && mark.marked;
  const contentKey = hydrated ? mark.key : undefined;

  const percentage = useSyncExternalStore(
    useCallback(
      (listener: () => void) => (contentKey === undefined ? NO_SUBSCRIPTION : subscribeProgress(contentKey, listener)),
      [contentKey]
    ),
    useCallback(() => (contentKey === undefined ? 0 : peekGuidePercentage(contentKey)), [contentKey])
  );
  const activeGuide = contentKey ? getGuideIndex(contentKey) : undefined;
  const marked = storedMarked && (!activeGuide?.choiceModel || percentage === 100);
  const completed = marked || Boolean(renderCompleted && hydrated && percentage === 100);
  const completionPanelVisible = Boolean(renderCompleted && completed);
  useLayoutEffect(() => {
    onCompletionPanelVisibilityChange?.(completionPanelVisible);
    return () => onCompletionPanelVisibilityChange?.(false);
  }, [completionPanelVisible, onCompletionPanelVisibilityChange]);

  // Both producers of the content key publish it from a layout effect — the
  // panel's active tab URL and this renderer's own override — so resolving it
  // during render would latch the previous milestone's key, and the reader who
  // just marked that milestone would see the fresh one open at 100%.
  useEffect(() => {
    let cancelled = false;
    const key = resolveGuideContentKey(contentUrl);
    // Subscribe before reading so a completion during hydration triggers a fresh read.
    const unsubscribe = subscribeProgress(key, () => setMarkRevision((revision) => revision + 1));
    const settle = (isMarked: boolean) => {
      if (cancelled) {
        return;
      }
      setMark((previous) =>
        previous !== null && previous.readFor === contentUrl && previous.key === key && previous.marked === isMarked
          ? previous
          : { readFor: contentUrl, key, marked: isMarked }
      );
    };
    guideCompletionMarkStorage
      .get(key)
      .then((existing) => settle(existing === true))
      .catch((error) => {
        logger.warn('Failed to read guide completion mark', { error });
        settle(false);
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [contentUrl, markRevision, resolveGuideContentKey]);

  // A bulk reset clears the mark without remounting this footer, so the read
  // has to re-run on the signal every reset path already emits — otherwise the
  // control stays on "Completed" for a guide that no longer carries a mark.
  useEffect(() => {
    const handleCleared = (event: Event) => {
      const clearedKey = (event as CustomEvent).detail?.contentKey;
      if (clearedKey === '*' || clearedKey === resolveGuideContentKey(contentUrl)) {
        setMarkRevision((revision) => revision + 1);
      }
    };
    window.addEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
    return () => {
      window.removeEventListener(StorageEvents.InteractiveProgressCleared, handleCleared);
    };
  }, [contentUrl, resolveGuideContentKey]);

  return (
    <div
      className={completed ? (renderCompleted ? styles.panelFooter : styles.footer) : undefined}
      data-testid={testIds.markComplete.footer}
      data-test-progress-state={hydrated ? 'ready' : 'pending'}
    >
      {renderCompleted && completed && (
        <span role="status" className={styles.announcement}>
          {t('markComplete.completed', 'Completed')}
        </span>
      )}
      {completed && (
        <div
          role={renderCompleted ? 'group' : 'status'}
          aria-label={renderCompleted ? t('markComplete.completed', 'Completed') : undefined}
          tabIndex={-1}
          className={renderCompleted ? styles.panelContent : styles.completed}
          data-testid={testIds.markComplete.completed}
        >
          {renderCompleted ? (
            renderCompleted()
          ) : (
            <>
              <Icon name="check-circle" />
              <span>{t('markComplete.completed', 'Completed')}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function getStyles(theme: GrafanaTheme2) {
  const completedBase = {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    color: theme.colors.success.text,
    fontWeight: theme.typography.fontWeightMedium,
  } as const;

  return {
    announcement: css({
      position: 'absolute',
      width: 1,
      height: 1,
      padding: 0,
      margin: -1,
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
      border: 0,
    }),
    panelFooter: css({ width: '100%', minWidth: 0 }),
    panelContent: css({
      width: '100%',
      minWidth: 0,
      '&:focus-visible': { outline: `2px solid ${theme.colors.primary.border}`, outlineOffset: theme.spacing(0.5) },
    }),
    footer: css({
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: theme.spacing(2),
      flexWrap: 'wrap',
      marginTop: theme.spacing(3),
      paddingTop: theme.spacing(2),
      borderTop: `1px solid ${theme.colors.border.weak}`,
    }),
    completed: css(completedBase, {
      '&:focus-visible': {
        outline: `2px solid ${theme.colors.primary.border}`,
        outlineOffset: theme.spacing(0.5),
      },
    }),
  };
}
