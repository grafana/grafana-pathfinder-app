import { createTheme, type GrafanaTheme2 } from '@grafana/data';

const GRAFANA_13_3_VARIANTS = new Set<string>(['xxl', 'xl', 'lg', 'md', 'base', 'sm']);

export function createPre13_3Theme(options?: Parameters<typeof createTheme>[0]): GrafanaTheme2 {
  const theme = createTheme(options);
  const typography = Object.fromEntries(
    Object.entries(theme.typography).filter(([key]) => !GRAFANA_13_3_VARIANTS.has(key))
  ) as GrafanaTheme2['typography'];
  return { ...theme, typography };
}
