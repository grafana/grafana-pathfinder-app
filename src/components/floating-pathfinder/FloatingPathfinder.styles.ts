import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { FLOATING_PANEL_MIN_HEIGHT } from '../../constants/floating-panel';

/** The floating surface's height: core sizes only the width, and the guide needs room to read. */
const FLOATING_SURFACE_HEIGHT = 'min(560px, calc(100dvh - 96px))';

/**
 * Pathfinder's surface while core floats its sidebar. Core anchors a transparent, chrome-less container and drags it;
 * the plugin draws the surface: fill, hairline, core's floating radius and Grafana's popover shadow (z3), as the
 * Assistant's floating surface does. Shared with the loading skeleton, so the window does not jump when it loads.
 */
export const floatingSurface = (theme: GrafanaTheme2) =>
  ({
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    height: FLOATING_SURFACE_HEIGHT,
    maxHeight: '100dvh',
    // The page fill, as the Assistant's floating surface and core's docked sidebar paint: the guide sits on it as it
    // does docked, its cards and menus raised on it.
    background: theme.colors.background.page,
    color: theme.colors.text.primary,
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: `var(--extension-sidebar-floating-radius, ${theme.shape.radius.lg})`,
    boxShadow: theme.shadows.z3,
    // The tab bar and the guide paint square backgrounds; the surface rounds them off.
    overflow: 'hidden',
  }) as const;

export const getFloatingPathfinderStyles = (theme: GrafanaTheme2) => ({
  // Docked or popped out, the wrapper adds no box, so the sidebar lays out as it always has.
  root: css({
    display: 'contents',
  }),
  surface: css({
    ...floatingSurface(theme),
    [theme.transitions.handleMotion('no-preference', 'reduce')]: {
      transition: 'transform 200ms ease-out, border-color 300ms ease, box-shadow 300ms ease',
    },
  }),
  // No corner fits the whole guide while it dodges a highlight: it shrinks to what fits.
  surfaceCompact: css({
    height: FLOATING_PANEL_MIN_HEIGHT,
  }),
  // Flashes while the guide moves out of a highlight's way, as the floating panel does.
  surfaceDodging: css({
    borderColor: theme.colors.warning.border,
    boxShadow: `${theme.shadows.z3}, 0 0 6px ${theme.colors.warning.transparent}`,
  }),
  surfaceMinimized: css({
    display: 'none',
  }),
});
