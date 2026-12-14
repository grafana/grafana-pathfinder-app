import { createTheme } from '@grafana/data';

import { xtermTheme } from './xterm-theme';

describe('xtermTheme', () => {
  it.each(['dark', 'light'] as const)('takes its surface colours from the %s Grafana theme', (mode) => {
    const theme = createTheme({ colors: { mode } });
    const result = xtermTheme(theme);

    expect(result.background).toBe(theme.colors.background.canvas);
    expect(result.cursorAccent).toBe(theme.colors.background.canvas);
    expect(result.foreground).toBe(theme.colors.text.primary);
    expect(result.cursor).toBe(theme.colors.text.primary);
  });

  it('uses a different ANSI palette in light mode, so output stays readable on a light surface', () => {
    const dark = xtermTheme(createTheme({ colors: { mode: 'dark' } }));
    const light = xtermTheme(createTheme({ colors: { mode: 'light' } }));

    expect(light.white).not.toBe(dark.white);
    expect(light.yellow).not.toBe(dark.yellow);
  });
});
