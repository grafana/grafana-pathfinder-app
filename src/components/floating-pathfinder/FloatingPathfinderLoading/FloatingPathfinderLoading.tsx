import React, { type ReactNode } from 'react';
import { css, cx } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Spinner, useStyles2 } from '@grafana/ui';
import { getLoadingColors, loadingRadius, loadingSpacing as spacing } from './loadingTokens';

const LOADING_LABEL = 'Loading interactive learning';

const getStyles = (theme: GrafanaTheme2) => {
  const colors = getLoadingColors(theme);
  return {
    // The header row supplies the top inset, as in the Assistant's floating surface.
    surface: css({
      padding: `0 ${spacing.sm} ${spacing.sm}`,
      // The page fill, as the Assistant's floating surface paints.
      background: theme.colors.background.page,
      border: `1px solid ${colors.borderWeak}`,
      borderRadius: loadingRadius.lg,
      boxShadow: colors.shadowZ3,
    }),
    // The Assistant's loading header row: 32px high, under a 2px top margin.
    header: css({
      display: 'flex',
      alignItems: 'center',
      height: '32px',
      marginTop: spacing.xxs,
    }),
    // About as wide as a short title.
    titlePlaceholder: css({
      flexShrink: 0,
      width: '112px',
      marginLeft: spacing.xs,
      height: spacing.sm,
      borderRadius: loadingRadius.full,
      backgroundColor: colors.placeholder,
    }),
    // The Assistant's loading row, at its height, insets and text, but not drawn as an input: Pathfinder has none.
    row: css({
      display: 'flex',
      alignItems: 'center',
      gap: spacing.sm,
      height: '42px',
      padding: `0 calc(${spacing.md} + 4px + 1px)`,
      borderRadius: loadingRadius.lg,
      color: colors.text,
      fontFamily: theme.typography.fontFamily,
      fontSize: '13px',
      userSelect: 'none',
    }),
    label: css({
      flex: 1,
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    }),
    // The Assistant's round 24px well, holding the progress.
    spinnerSlot: css({
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      width: '24px',
      height: '24px',
      borderRadius: loadingRadius.full,
      backgroundColor: colors.placeholder,
      color: colors.icon,
      // Spinner's own wrapper sits its icon on a text baseline; a flex box centres it in the circle.
      '& > div': {
        display: 'flex',
      },
    }),
    // No header row above an error, so the surface supplies its own top inset.
    errorSurface: css({
      paddingTop: spacing.sm,
    }),
  };
};

export interface FloatingPathfinderLoadingBarProps {
  className?: string;
  /** Without the header row, for loading under the loaded floating surface's own header. */
  header?: boolean;
}

/**
 * The loading bar inside the floating surface, shaped as the Grafana Assistant's (`FloatingAssistantLoadingBar`):
 * a header row with a title placeholder, over a row with the label and the progress in a round well. Only the label is
 * announced; the rest is decoration.
 */
export function FloatingPathfinderLoadingBar({ className, header = true }: FloatingPathfinderLoadingBarProps) {
  const styles = useStyles2(getStyles);
  return (
    <div className={className} role="status" data-testid="floating-pathfinder-loading">
      {header && (
        <div className={styles.header} aria-hidden data-testid="floating-pathfinder-loading-header">
          <span className={styles.titlePlaceholder} />
        </div>
      )}
      <div className={styles.row}>
        <span className={styles.label}>{LOADING_LABEL}</span>
        <span className={styles.spinnerSlot} aria-hidden>
          <Spinner size="sm" inline />
        </span>
      </div>
    </div>
  );
}

export interface FloatingPathfinderLoadingProps {
  /** Shown in the surface instead of the loading bar when loading failed, such as the retry alert. */
  error?: ReactNode;
}

/**
 * Stands in for Pathfinder in core's floating sidebar while it loads: the Grafana Assistant's floating loading state
 * (`FloatingAssistantLoading`), with Pathfinder's label. Docked, `PathfinderSkeleton` takes its place.
 */
export function FloatingPathfinderLoading({ error }: FloatingPathfinderLoadingProps) {
  const styles = useStyles2(getStyles);
  if (error) {
    return <div className={cx(styles.surface, styles.errorSurface)}>{error}</div>;
  }
  return <FloatingPathfinderLoadingBar className={styles.surface} />;
}
