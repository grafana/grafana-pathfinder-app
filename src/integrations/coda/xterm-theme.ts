import { GrafanaTheme2 } from '@grafana/data';
import type { ITheme } from '@xterm/xterm';

/**
 * The terminal's colours, matching the Coda plugin's workspace terminal
 * (`grafana-coda-app` `src/components/Terminal/xtermTheme.ts`) so a learner
 * sees the same terminal in the sidebar and in the IDE.
 *
 * The 16 ANSI colours are the shell's vocabulary, not Grafana's: `ls` expects
 * its red to look red, so they stay fixed per mode. Only the surface colours
 * follow the Grafana theme.
 */
const ANSI_DARK = {
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#ffffff',
} as const;

const ANSI_LIGHT = {
  black: '#000000',
  red: '#cd3131',
  green: '#00bc00',
  yellow: '#949800',
  blue: '#0451a5',
  magenta: '#bc05bc',
  cyan: '#0598bc',
  white: '#555555',
  brightBlack: '#666666',
  brightRed: '#cd3131',
  brightGreen: '#14ce14',
  brightYellow: '#b5ba00',
  brightBlue: '#0451a5',
  brightMagenta: '#bc05bc',
  brightCyan: '#0598bc',
  brightWhite: '#a5a5a5',
} as const;

export const TERMINAL_FONT_FAMILY = '"Roboto Mono", Menlo, Monaco, Consolas, "Courier New", monospace';

export function xtermTheme(theme: GrafanaTheme2): ITheme {
  return {
    ...(theme.isDark ? ANSI_DARK : ANSI_LIGHT),
    background: theme.colors.background.canvas,
    foreground: theme.colors.text.primary,
    cursor: theme.colors.text.primary,
    cursorAccent: theme.colors.background.canvas,
    selectionBackground: theme.colors.action.selected,
  };
}
