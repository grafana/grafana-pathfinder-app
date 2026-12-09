import { css } from '@emotion/css';
import { colorManipulator, type GrafanaTheme2 } from '@grafana/data';

import type { LearnButton } from './controller';

const SVG_NS = 'http://www.w3.org/2000/svg';
// Grafana's `lightbulb-alt` icon.
export const LIGHTBULB_PATH =
  'M17.09,2.82a8,8,0,0,0-6.68-1.66A8,8,0,0,0,4.14,7.48a8.07,8.07,0,0,0,1.72,6.65A4.54,4.54,0,0,1,7,17v3a3,3,0,0,0,3,3h4a3,3,0,0,0,3-3V17.19A5.17,5.17,0,0,1,18.22,14a8,8,0,0,0-1.13-11.2ZM15,20a1,1,0,0,1-1,1H10a1,1,0,0,1-1-1V19h6Zm1.67-7.24A7.13,7.13,0,0,0,15,17H13V14a1,1,0,0,0-2,0v3H9a6.5,6.5,0,0,0-1.6-4.16,6,6,0,0,1,3.39-9.72A6,6,0,0,1,18,9,5.89,5.89,0,0,1,16.67,12.76Z';
function svg(attributes: Record<string, string>, paths: string[]): SVGSVGElement {
  const element = document.createElementNS(SVG_NS, 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' })) {
    element.setAttribute(name, value);
  }
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value);
  }
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    element.append(path);
  }
  return element;
}

export function getLearnAccentColors(theme: GrafanaTheme2) {
  const color = '#FF780A';
  return {
    color,
    background: colorManipulator
      .onBackground(colorManipulator.alpha(color, 0.08), theme.colors.background.primary)
      .toRgbString(),
    hover: colorManipulator
      .onBackground(colorManipulator.alpha(color, 0.16), theme.colors.background.primary)
      .toRgbString(),
  };
}

function getStyles(theme: GrafanaTheme2) {
  const accent = getLearnAccentColors(theme);
  return css({
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    height: theme.spacing(theme.components.height.md),
    padding: theme.spacing(0, 1),
    border: '1px solid transparent',
    borderRadius: theme.shape.radius.default,
    background: 'transparent',
    color: theme.colors.text.secondary,
    fontFamily: theme.typography.fontFamily,
    fontSize: theme.typography.body.fontSize,
    fontWeight: theme.typography.fontWeightMedium,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    '&:hover': { color: theme.colors.text.primary, background: theme.colors.action.hover },
    '&[data-attention="true"]': {
      borderColor: accent.color,
      background: accent.background,
      color: theme.colors.text.primary,
      '& > svg': { color: accent.color },
      '&:hover': { background: accent.hover },
    },
    // Mirrors Grafana's active ToolbarButton, so Learn reads as toggled alongside Help.
    '&[aria-expanded="true"]': {
      color: theme.colors.text.primary,
      background: theme.colors.secondary.main,
      borderColor: theme.colors.border.weak,
      '&::before': {
        content: '""',
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: 2,
        borderRadius: theme.shape.radius.default,
        backgroundImage: theme.colors.gradients.brandHorizontal,
      },
    },
    '&:focus-visible': { outline: `2px solid ${theme.colors.primary.main}`, outlineOffset: 1 },
  });
}

export function showLearnButton(
  help: HTMLButtonElement,
  theme: GrafanaTheme2,
  label: string,
  onClick: () => void,
  animate = true
): LearnButton {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.testid = 'help-button-learn';
  button.className = getStyles(theme);
  const icon = svg({ width: '18', height: '18', fill: 'currentColor' }, [LIGHTBULB_PATH]);
  const text = document.createElement('span');
  text.textContent = label;
  button.append(icon, text);
  button.addEventListener('click', onClick);
  help.before(button);
  let entrance: Animation | undefined;
  if (animate && button.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const width = button.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(help.parentElement!).columnGap) || 0;
    entrance = button.animate(
      [
        { marginInlineStart: `${-width - gap}px`, opacity: 0, transform: 'translateX(6px)' },
        { marginInlineStart: '0px', opacity: 1, transform: 'translateX(0)' },
      ],
      { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
    );
  }
  return {
    element: button,
    ready: entrance?.finished.then(
      () => {},
      () => {}
    ),
    setAttention: (attention) => {
      const value = String(attention);
      if (button.dataset.attention !== value) {
        button.dataset.attention = value;
      }
    },
    setActive: (active) => {
      const value = String(active);
      if (button.getAttribute('aria-expanded') !== value) {
        button.setAttribute('aria-expanded', value);
      }
    },
    remove: () => {
      entrance?.cancel();
      button.removeEventListener('click', onClick);
      button.remove();
    },
  };
}
