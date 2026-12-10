import { css } from '@emotion/css';
import { colorManipulator, type GrafanaTheme2 } from '@grafana/data';

import type { LearnButton } from './controller';

// The entrance first opens space in the toolbar, then reveals the button. The hint fades in once the ring is drawn.
const SPACE_MS = 400;
const REVEAL_MS = 800;
const RING_MS = 200;
export const HINT_FADE_MS = REVEAL_MS - RING_MS;
// When attention ends, the hint and the highlight fade out together.
export const ATTENTION_FADE_OUT_MS = 300;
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

// Freya tokens, so the highlight follows the theme: badge/orange/border and theme/accent/subtleBackground.
// The fallbacks are Freya's dark values, for a host that does not define the tokens.
export function getLearnAccentColors(theme: GrafanaTheme2) {
  const background = theme.colors.accent?.subtleBackground ?? '#2d1301';
  const orange = theme.components?.badge?.orange;
  return {
    color: orange?.text ?? '#e7935a',
    border: orange?.border ?? '#803205',
    background,
    hover: colorManipulator.emphasize(background, 0.08),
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
    '@media (prefers-reduced-motion: no-preference)': {
      transition: `background-color ${ATTENTION_FADE_OUT_MS}ms, color ${ATTENTION_FADE_OUT_MS}ms`,
      '& > svg': { transition: `color ${ATTENTION_FADE_OUT_MS}ms` },
    },
    // The attention border is a ring, so the entrance can draw it around the button.
    '&::after': {
      content: '""',
      position: 'absolute',
      inset: -1,
      padding: 1,
      borderRadius: 'inherit',
      pointerEvents: 'none',
      opacity: 0,
      background: `conic-gradient(${accent.border} var(--learn-ring-angle), transparent 0)`,
      WebkitMask: 'linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)',
      WebkitMaskComposite: 'xor',
      maskComposite: 'exclude',
      '@media (prefers-reduced-motion: no-preference)': { transition: `opacity ${ATTENTION_FADE_OUT_MS}ms` },
    },
    '&:hover': { color: theme.colors.text.primary, background: theme.colors.action.hover },
    '&[data-attention="true"]': {
      background: accent.background,
      // A tilted sheen across the whole button. At rest it sits past the right edge, where it is invisible.
      backgroundImage: `linear-gradient(100deg, transparent calc(var(--learn-sheen) - 35%), color-mix(in srgb, ${accent.color} 20%, transparent) var(--learn-sheen), transparent calc(var(--learn-sheen) + 35%))`,
      '&::after': { opacity: 1 },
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
  let entrance: Animation[] = [];
  let ready: Promise<void> | undefined;
  if (animate && button.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // Registered so they can be animated. Without support the ring just shows, with no sweep or sheen.
    for (const [name, syntax, initialValue] of [
      ['--learn-ring-angle', '<angle>', '360deg'],
      ['--learn-sheen', '<percentage>', '150%'],
    ] as const) {
      try {
        CSS.registerProperty({ name, syntax, inherits: false, initialValue });
      } catch {
        // Already registered, or unsupported.
      }
    }
    const width = button.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(help.parentElement!).columnGap) || 0;
    // Phase 1 opens space for the button. Phase 2 reveals it, after SPACE_MS. A lone keyframe at offset 0
    // is the start, and the animation ends at the styled value, so the colors stay in the CSS.
    const reveal = (delay: number, duration: number, easing: string) =>
      ({ delay: SPACE_MS + delay, duration, easing, fill: 'backwards' }) as const;
    const ring = button.animate([{ '--learn-ring-angle': '0deg', offset: 0 }], {
      pseudoElement: '::after',
      ...reveal(0, RING_MS, 'ease-in-out'),
    });
    entrance = [
      button.animate([{ marginInlineStart: `${-width - gap}px` }, { marginInlineStart: '0px' }], {
        duration: SPACE_MS,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
        fill: 'backwards',
      }),
      button.animate(
        [{ transform: 'translateX(6px)' }, { transform: 'translateX(0)' }],
        reveal(0, REVEAL_MS, 'cubic-bezier(0.2, 0, 0, 1)')
      ),
      ...[icon, text].map((el) => el.animate([{ opacity: 0 }, { opacity: 1 }], reveal(0, REVEAL_MS / 2, 'ease-out'))),
      ring,
      button.animate([{ '--learn-sheen': '-35%', offset: 0 }], reveal(0, REVEAL_MS, 'ease-in-out')),
      button.animate(
        [{ backgroundColor: 'transparent', offset: 0 }],
        reveal(REVEAL_MS * 0.4, REVEAL_MS * 0.6, 'ease-in-out')
      ),
    ];
    // Resolves when the ring is drawn: the hint starts to fade in then.
    ready = ring.finished.then(
      () => {},
      () => {}
    );
  }
  return {
    element: button,
    ready,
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
      entrance.forEach((animation) => animation.cancel());
      button.removeEventListener('click', onClick);
      button.remove();
    },
  };
}
