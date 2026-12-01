import { createTheme } from '@grafana/data';

import { createPre13_3Theme } from '../test-utils/pre-13-3-theme';
import { typographyVariant, type Grafana13_3TypographyVariant, type HostTypography } from './typography-compat';

const VARIANTS: Grafana13_3TypographyVariant[] = ['xxl', 'xl', 'lg', 'md', 'base', 'sm'];

describe('typographyVariant', () => {
  it.each(VARIANTS)('returns the host theme %s variant itself on Grafana 13.3', (name) => {
    const theme = createTheme();
    const hostTypography: HostTypography = theme.typography;

    expect(typographyVariant(theme, name)).toBe(hostTypography[name]);
  });

  it.each(VARIANTS)('falls back to the exact 13.3 %s values on hosts without the variant', (name) => {
    const hostTypography: HostTypography = createTheme().typography;

    expect(typographyVariant(createPre13_3Theme(), name)).toEqual(hostTypography[name]);
  });

  it.each(VARIANTS)('scales the %s fallback with a custom base font size like 13.3 does', (name) => {
    const options = { typography: { fontSize: 16, htmlFontSize: 16 } };
    const hostTypography: HostTypography = createTheme(options).typography;

    expect(typographyVariant(createPre13_3Theme(options), name)).toEqual(hostTypography[name]);
  });
});
