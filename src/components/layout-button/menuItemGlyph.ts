import { css } from '@emotion/css';

// The same shapes as `PanelFloatingIcon` in ./glyphs, as a mask for CSS.
const PANEL_FLOATING_SVG =
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' " +
  "stroke-linecap='round' stroke-linejoin='round'><rect width='18' height='18' x='3' y='3' rx='2'/>" +
  "<rect width='7' height='6' x='11' y='12' rx='1'/></svg>";
const PANEL_FLOATING_MASK = `url("data:image/svg+xml,${encodeURIComponent(PANEL_FLOATING_SVG)}") center / contain no-repeat`;

/**
 * Gives a @grafana/ui `Menu.Item` without an `icon` the Grafana Assistant's "Floating" glyph: `Menu.Item` only renders
 * Grafana's own icons, so this draws the glyph where it draws them, as the first item of its row, at the same 16px
 * size and dimmed the same way.
 */
export const floatingMenuItemIcon = css({
  '& > div:first-child::before': {
    content: '""',
    flexShrink: 0,
    width: 16,
    height: 16,
    backgroundColor: 'currentColor',
    opacity: 0.7,
    WebkitMask: PANEL_FLOATING_MASK,
    mask: PANEL_FLOATING_MASK,
  },
});
