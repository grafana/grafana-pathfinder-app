import type { GrafanaTheme2, ThemeTypography, ThemeTypographyVariant } from '@grafana/data';

// Grafana 13.3 added these variants, but plugin.json still supports older hosts whose runtime theme lacks them.
// Delete this module once grafanaDependency is >=13.3.
export type Grafana13_3TypographyVariant = 'xxl' | 'xl' | 'lg' | 'md' | 'base' | 'sm';

export type HostTypography = Omit<ThemeTypography, Grafana13_3TypographyVariant> &
  Partial<Pick<ThemeTypography, Grafana13_3TypographyVariant>>;

interface FallbackSpec {
  fontSizePx?: number;
  lineHeightPx: number;
  letterSpacingPx: number;
}

// Mirrors the arguments @grafana/data 13.3 passes to buildVariant in createTypography.
const FALLBACK_SPECS: Record<Grafana13_3TypographyVariant, FallbackSpec> = {
  xxl: { fontSizePx: 28, lineHeightPx: 32, letterSpacingPx: -0.25 },
  xl: { fontSizePx: 24, lineHeightPx: 28, letterSpacingPx: 0 },
  lg: { fontSizePx: 22, lineHeightPx: 24, letterSpacingPx: 0 },
  md: { fontSizePx: 18, lineHeightPx: 22, letterSpacingPx: 0.25 },
  base: { lineHeightPx: 22, letterSpacingPx: 0.15 },
  sm: { fontSizePx: 12, lineHeightPx: 18, letterSpacingPx: 0.15 },
};

function fallbackVariant(typography: HostTypography, spec: FallbackSpec): ThemeTypographyVariant {
  const fontSizePx = spec.fontSizePx ?? typography.fontSize;
  return {
    fontFamily: typography.fontFamily,
    fontWeight: typography.fontWeightRegular,
    fontSize: typography.pxToRem(fontSizePx),
    lineHeight: spec.lineHeightPx / fontSizePx,
    letterSpacing: `${Math.round((spec.letterSpacingPx / fontSizePx) * 1e5) / 1e5}em`,
  };
}

export function typographyVariant(theme: GrafanaTheme2, name: Grafana13_3TypographyVariant): ThemeTypographyVariant {
  const typography: HostTypography = theme.typography;
  return typography[name] ?? fallbackVariant(typography, FALLBACK_SPECS[name]);
}
