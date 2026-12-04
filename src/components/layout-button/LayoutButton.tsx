import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Tooltip, useStyles2 } from '@grafana/ui';
import type { LayoutGlyphProps } from './glyphs';

export interface LayoutButtonProps {
  /** Accessible name; it also shows as the tooltip. */
  label: string;
  /** The layout glyph, such as `PanelsTopLeftIcon` to change layout or `PanelFloatingIcon` to float. */
  icon: React.ComponentType<LayoutGlyphProps>;
  onClick: () => void;
  'data-testid'?: string;
}

/**
 * The button that moves the guide to another layout (docked, floating). It shows one of the Grafana Assistant's
 * layout glyphs, so the two panels' window controls read the same, drawn like the IconButtons beside it.
 */
export function LayoutButton({ label, icon: GlyphIcon, onClick, 'data-testid': testId }: LayoutButtonProps) {
  const styles = useStyles2(getStyles);
  return (
    // Tooltip apart from the button, which would otherwise make the tooltip its accessible name.
    <Tooltip content={label}>
      <button type="button" className={styles.button} onClick={onClick} aria-label={label} data-testid={testId}>
        <GlyphIcon />
      </button>
    </Tooltip>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  // Mirrors @grafana/ui's IconButton, which only renders Grafana's own icons.
  button: css({
    position: 'relative',
    zIndex: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: theme.spacing(2),
    height: theme.spacing(2),
    padding: 0,
    // IconButton's trailing margin, so a row of both spaces evenly.
    margin: theme.spacing(0, 0.5, 0, 0),
    border: 0,
    borderRadius: theme.shape.radius.default,
    background: 'transparent',
    color: theme.colors.secondary.text,
    cursor: 'pointer',
    '&::before': {
      content: '""',
      position: 'absolute',
      zIndex: -1,
      width: theme.spacing(3),
      height: theme.spacing(3),
      borderRadius: theme.shape.radius.default,
      backgroundColor: theme.colors.action.hover,
      opacity: 0,
      [theme.transitions.handleMotion('no-preference', 'reduce')]: {
        transition: 'opacity 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
      },
    },
    '&:hover::before': { opacity: 1 },
    '&:focus-visible': {
      outline: `2px solid ${theme.colors.primary.main}`,
      outlineOffset: 2,
    },
  }),
});
