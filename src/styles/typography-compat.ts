import type { GrafanaTheme2 } from '@grafana/data';

// Grafana 13.1 and 13.2 only expose the older variant names.
const fallbackVariants = {
  xxl: 'h1',
  xl: 'h2',
  lg: 'h3',
  md: 'h4',
  base: 'body',
  sm: 'bodySmall',
} as const;

export function getTypographyVariantName<Size extends keyof typeof fallbackVariants>(theme: GrafanaTheme2, size: Size) {
  return theme.typography[size] ? size : fallbackVariants[size];
}

export function getTypographyVariant(theme: GrafanaTheme2, size: keyof typeof fallbackVariants) {
  return theme.typography[getTypographyVariantName(theme, size)];
}
