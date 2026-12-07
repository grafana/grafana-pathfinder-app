import React from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { IconButton, useStyles2 } from '@grafana/ui';
import { closePathfinderExtensionSidebar } from '../lib/extension-sidebar-placement';
import { clearPathfinderExtensionSidebarDocked } from '../lib/storage/extension-sidebar';
import {
  getLoadingColors,
  loadingRadius,
  loadingSpacing,
} from './floating-pathfinder/FloatingPathfinderLoading/loadingTokens';

const LOADING_LABEL = 'Loading interactive learning';

export interface PathfinderSkeletonProps {
  /** Identifies which loading stage is showing the skeleton (appears in data-testid for debugging). */
  reason: string;
}

/**
 * What the docked sidebar shows while Pathfinder loads: the Grafana Assistant's docked loading state
 * (`AssistantSkeleton`), with Pathfinder's label and without the chat input Pathfinder does not have. The header's
 * close works already. Floating in core, `FloatingPathfinderLoading` takes its place.
 */
export function PathfinderSkeleton({ reason }: PathfinderSkeletonProps) {
  const styles = useStyles2(getStyles);

  const handleClose = () => {
    closePathfinderExtensionSidebar();
    clearPathfinderExtensionSidebarDocked();
  };

  return (
    <div className={styles.container} data-testid={`pathfinder-skeleton-${reason}`}>
      {/* ─── Top bar ─── */}
      <div className={styles.topBar}>
        <div className={styles.topBarInner}>
          <div className={styles.leading} aria-hidden>
            <span className={styles.leadingIcon} />
            <span className={styles.leadingSeparator} />
          </div>
          <div className={styles.title}>
            <span className={styles.titlePlaceholder} aria-hidden />
          </div>
          <div className={styles.separator} />
          <IconButton name="times" aria-label="Close sidebar" onClick={handleClose} />
        </div>
      </div>

      {/* ─── Content area ─── */}
      <div className={styles.contentArea}>
        <div className={styles.contentWrapper}>
          <div className={styles.rowsArea} aria-hidden>
            <div className={styles.rowsList}>
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className={styles.rowItem} />
              ))}
            </div>
          </div>
          <div className={styles.hint} role="status">
            <div className={styles.hintTitle}>{LOADING_LABEL}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function getStyles(theme: GrafanaTheme2) {
  const colors = getLoadingColors(theme);
  // Core's docked sidebar fill, which the Assistant's skeleton paints too (its page background).
  const background = theme.colors.background.page;

  return {
    container: css({
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      width: '100%',
      overflow: 'hidden',
      background,
    }),
    topBar: css({
      height: '40px',
      display: 'flex',
      flexDirection: 'row',
      borderBottom: `1px solid ${theme.colors.border.weak}`,
    }),
    // Spaced as the Assistant's loaded header row, so the title and close sit where its loaded header's do.
    topBarInner: css({
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      width: '100%',
      margin: '0 auto',
      padding: theme.spacing(0.75),
      gap: theme.spacing(0.75),
      '& > button': { margin: 0 },
    }),
    leading: css({
      display: 'flex',
      alignItems: 'center',
      gap: theme.spacing(1.25),
      marginLeft: theme.spacing(0.25),
      marginRight: theme.spacing(0.75),
    }),
    leadingIcon: css({
      width: theme.spacing(2),
      height: theme.spacing(2),
    }),
    leadingSeparator: css({
      width: '1px',
      height: '20px',
      backgroundColor: theme.colors.border.weak,
    }),
    title: css({
      flex: 1,
      minWidth: 0,
      display: 'flex',
      alignItems: 'center',
    }),
    titlePlaceholder: css({
      flexShrink: 0,
      width: '112px',
      marginLeft: loadingSpacing.xs,
      height: loadingSpacing.sm,
      borderRadius: loadingRadius.full,
      backgroundColor: colors.placeholder,
    }),
    separator: css({
      width: '1px',
      height: '20px',
      backgroundColor: theme.colors.border.weak,
      margin: `0 ${theme.spacing(0.5)}`,
    }),

    /* ── Content area ── */
    contentArea: css({
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      position: 'relative',
      flex: 1,
    }),
    contentWrapper: css({
      display: 'flex',
      flexDirection: 'column',
      flex: 1,
      minHeight: 0,
      overflow: 'hidden',
      backgroundColor: background,
      width: '100%',
    }),

    /* ── Placeholder rows ── */
    rowsArea: css({
      display: 'flex',
      flexDirection: 'column',
      width: '100%',
      gap: theme.spacing(1),
      marginTop: theme.spacing(1),
      marginBottom: theme.spacing(2),
      marginLeft: theme.spacing(1),
      marginRight: theme.spacing(1),
    }),
    rowsList: css({
      display: 'flex',
      flexDirection: 'column',
      gap: theme.spacing(0.5),
      // Accounts for the parent's left margin.
      width: `calc(100% - ${theme.spacing(2)})`,
    }),
    rowItem: css({
      height: '40px',
      backgroundColor: colors.chatSurface,
      '&:first-child': {
        borderTopLeftRadius: '1em',
        borderTopRightRadius: '1em',
        cornerShape: 'squircle',
      },
      '&:last-child': {
        borderBottomLeftRadius: '1em',
        borderBottomRightRadius: '1em',
        cornerShape: 'squircle',
      },
    }),

    /* ── Loading hint ── */
    hint: css({
      alignSelf: 'center',
      color: theme.colors.text.secondary,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: theme.spacing(1),
      margin: 'auto',
      maxWidth: '42ch',
      opacity: 0.48,
      padding: theme.spacing(1, 2),
      textAlign: 'center',
      userSelect: 'none',
    }),
    hintTitle: css({
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: theme.typography.fontWeightMedium,
    }),
  };
}
