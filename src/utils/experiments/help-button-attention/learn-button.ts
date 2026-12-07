import { css, keyframes } from '@emotion/css';
import { colorManipulator, type GrafanaTheme2 } from '@grafana/data';

import type { LearnButton } from './controller';

const SVG_NS = 'http://www.w3.org/2000/svg';
// Grafana's `lightbulb-alt` icon.
export const LIGHTBULB_PATH =
  'M17.09,2.82a8,8,0,0,0-6.68-1.66A8,8,0,0,0,4.14,7.48a8.07,8.07,0,0,0,1.72,6.65A4.54,4.54,0,0,1,7,17v3a3,3,0,0,0,3,3h4a3,3,0,0,0,3-3V17.19A5.17,5.17,0,0,1,18.22,14a8,8,0,0,0-1.13-11.2ZM15,20a1,1,0,0,1-1,1H10a1,1,0,0,1-1-1V19h6Zm1.67-7.24A7.13,7.13,0,0,0,15,17H13V14a1,1,0,0,0-2,0v3H9a6.5,6.5,0,0,0-1.6-4.16,6,6,0,0,1,3.39-9.72A6,6,0,0,1,18,9,5.89,5.89,0,0,1,16.67,12.76Z';
const STAR_PATH = 'M12 1l2.2 8.8L23 12l-8.8 2.2L12 23l-2.2-8.8L1 12l8.8-2.2z';
const SPARKLES = [
  { size: 14, top: -7, right: -7, delay: 0 },
  { size: 10, bottom: -6, left: 10, delay: 0.7 },
  { size: 8, top: -5, left: 34, delay: 1.4 },
] as const;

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

function getStyles(theme: GrafanaTheme2) {
  const accent = theme.colors.warning.text;
  const twinkle = keyframes({
    '0%, 100%': { opacity: 0, transform: 'scale(0.4)' },
    '50%': { opacity: 1, transform: 'scale(1)' },
  });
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
      padding: theme.spacing(0, 1.5),
      borderColor: accent,
      background: `linear-gradient(180deg, ${colorManipulator.alpha(accent, 0.28)}, ${colorManipulator.alpha(accent, 0.12)})`,
      color: theme.colors.text.primary,
      '& > svg:first-of-type': { color: accent },
      '&:hover': { background: colorManipulator.alpha(accent, 0.32) },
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
    '& [data-sparkle]': {
      display: 'none',
      position: 'absolute',
      pointerEvents: 'none',
      fill: theme.isDark ? colorManipulator.lighten(accent, 0.6) : accent,
      animation: `${twinkle} 2.2s ease-in-out infinite`,
    },
    '&[data-attention="true"] [data-sparkle]': { display: 'block' },
    '@media (prefers-reduced-motion: reduce)': { '& [data-sparkle]': { animation: 'none', opacity: 0.8 } },
    '@media (forced-colors: active)': { '&[data-attention="true"] [data-sparkle]': { display: 'none' } },
  });
}

export function showLearnButton(
  help: HTMLButtonElement,
  theme: GrafanaTheme2,
  label: string,
  onClick: () => void
): LearnButton {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.testid = 'help-button-learn';
  button.className = getStyles(theme);
  const icon = svg({ width: '18', height: '18', fill: 'currentColor' }, [LIGHTBULB_PATH]);
  const text = document.createElement('span');
  text.textContent = label;
  button.append(icon, text);
  for (const { size, delay, ...offsets } of SPARKLES) {
    const sparkle = svg({ width: String(size), height: String(size) }, [STAR_PATH]);
    sparkle.dataset.sparkle = '';
    sparkle.style.animationDelay = `${delay}s`;
    for (const [side, value] of Object.entries(offsets)) {
      sparkle.style.setProperty(side, `${value}px`);
    }
    button.append(sparkle);
  }
  button.addEventListener('click', onClick);
  help.before(button);
  return {
    element: button,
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
      button.removeEventListener('click', onClick);
      button.remove();
    },
  };
}
