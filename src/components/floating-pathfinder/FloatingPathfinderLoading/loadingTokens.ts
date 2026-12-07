import type { GrafanaTheme2 } from '@grafana/data';

/**
 * The values the Grafana Assistant's loading states resolve to (its `components/startupTokens.ts`), so Pathfinder's
 * loading states look the same beside it. Literal where the Assistant's are literal: they render before anything
 * defines the design system's variables.
 */
const literalColors = {
  white: '#FFFFFF',
  gray: {
    200: 'oklch(92.76% 0.0058 264.53)',
    400: 'oklch(70.83% 0.0201 265.93)',
    500: 'oklch(55.45% 0.02 264.4)',
    800: 'oklch(24.3% 0.0123 264.31)',
    900: 'oklch(17.38% 0.0084 274.39)',
  },
  neutral: { 500: 'oklch(55.6% 0 0)' },
  smoke: { 400: 'oklch(70.7% 0.014 262)' },
};

export const loadingSpacing = { xxs: '2px', xs: '4px', sm: '6px', md: '8px', lg: '12px' };

export const loadingRadius = { lg: '0.625rem', full: '9999px' };

/** The colours that differ by color mode, as the Assistant's loading states pick them. */
export function getLoadingColors(theme: GrafanaTheme2) {
  const dark = theme.isDark;
  return {
    borderWeak: theme.colors.border.weak,
    shadowZ3: dark ? '0 8px 24px #000000' : '0 8px 24px rgba(24, 27, 31, 0.18)',
    // The loading text, as the input's placeholder text.
    text: dark ? literalColors.gray[500] : literalColors.gray[400],
    icon: dark ? literalColors.smoke[400] : literalColors.neutral[500],
    // The title's and the send button's place, before they load.
    placeholder: dark ? literalColors.gray[800] : literalColors.gray[200],
    // The chat surface's fill: the starter cards in the docked skeleton.
    chatSurface: dark
      ? `color-mix(in srgb, ${literalColors.gray[800]}, ${literalColors.gray[900]})`
      : literalColors.white,
  };
}
