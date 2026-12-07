import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';

/** A layer over the whole window that only its popovers take clicks on. */
const portalHost = {
  // Overrides the `position: relative` `@grafana/ui`'s Portal sets inline; the type has no `!important` form.
  position: 'absolute !important' as 'absolute',
  inset: 0,
  pointerEvents: 'none',
  '& *': { pointerEvents: 'auto' },
} as const;

/** `zoom` scales the pop-out's content to the tab's browser zoom. */
export const getPopOutStyles = (theme: GrafanaTheme2, zoom: number) => ({
  // Fills the window after the scale; a transform rather than `zoom`, which floating-ui misplaces popovers under.
  content: css({
    // Overrides the `position: relative` the Portal sets inline.
    position: 'fixed !important' as 'fixed',
    top: 0,
    left: 0,
    width: `${100 / zoom}%`,
    height: `${100 / zoom}%`,
    transform: zoom === 1 ? undefined : `scale(${zoom})`,
    transformOrigin: '0 0',
    display: 'flex',
    flexDirection: 'column',
    background: theme.colors.background.primary,
    color: theme.colors.text.primary,
    // `@grafana/ui` portals nest here; they lay over the guide rather than below it.
    '& > div[style*="z-index"]': portalHost,
  }),
});
