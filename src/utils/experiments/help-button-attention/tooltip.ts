import { css } from '@emotion/css';
import { type GrafanaTheme2 } from '@grafana/data';

import { ATTENTION_FADE_OUT_MS, getLearnAccentColors, HINT_FADE_MS, LIGHTBULB_PATH } from './learn-button';

export const EXPIRE_AFTER_MS = 6_000;

export function showHelpButtonTooltip(
  anchor: HTMLButtonElement,
  theme: GrafanaTheme2,
  labels: { message: string; dismiss: string },
  onDismiss: () => void,
  onExpire: () => void
): () => void {
  const accent = getLearnAccentColors(theme);
  const container = document.createElement('div');
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('width', '18');
  icon.setAttribute('height', '18');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('focusable', 'false');
  icon.style.flexShrink = '0';
  icon.style.color = accent.color;
  const iconPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  iconPath.setAttribute('fill', 'currentColor');
  iconPath.setAttribute('d', LIGHTBULB_PATH);
  icon.append(iconPath);
  const message = document.createElement('span');
  const close = document.createElement('button');
  const descriptionId = `help-button-hint-${crypto.randomUUID()}`;
  message.id = descriptionId;
  message.textContent = labels.message;
  container.setAttribute('role', 'note');
  container.dataset.testid = 'help-button-learning-hint';
  close.type = 'button';
  close.setAttribute('aria-label', labels.dismiss);
  close.textContent = '\u00d7';
  container.className = css({
    position: 'fixed',
    zIndex: theme.zIndex.tooltip,
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    maxWidth: 'calc(100vw - 24px)',
    padding: theme.spacing(0.5, 0.5, 0.5, 1.5),
    background: theme.colors.background.primary,
    color: theme.colors.text.primary,
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    boxShadow: theme.shadows.z2,
    fontFamily: theme.typography.fontFamily,
    fontSize: theme.typography.bodySmall.fontSize,
    lineHeight: theme.typography.bodySmall.lineHeight,
    '&::before': {
      content: '""',
      position: 'absolute',
      width: 8,
      height: 8,
      top: -5,
      left: 'var(--help-hint-arrow)',
      transform: 'rotate(45deg)',
      background: theme.colors.background.primary,
      borderTop: `1px solid ${theme.colors.border.medium}`,
      borderLeft: `1px solid ${theme.colors.border.medium}`,
    },
    '& button': {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: 28,
      height: 28,
      flexShrink: 0,
      padding: 0,
      border: 0,
      borderRadius: theme.shape.radius.default,
      background: 'transparent',
      color: theme.colors.text.secondary,
      fontSize: 20,
      cursor: 'pointer',
      '&:hover': { background: theme.colors.action.hover, color: theme.colors.text.primary },
      '&:focus-visible': { outline: `2px solid ${theme.colors.primary.main}`, outlineOffset: 1 },
    },
  });
  container.append(icon, message, close);
  document.body.append(container);
  const animated =
    typeof container.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (animated) {
    container.animate([{ opacity: 0 }, { opacity: 1 }], { duration: HINT_FADE_MS, easing: 'ease-out' });
  }
  const describe = () => {
    const descriptions = anchor.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
    if (!descriptions.includes(descriptionId)) {
      anchor.setAttribute('aria-describedby', [...descriptions, descriptionId].join(' '));
    }
  };
  describe();
  // Grafana's Tooltip replaces the anchor's aria-describedby whenever it opens or closes.
  const described = new MutationObserver(describe);
  described.observe(anchor, { attributes: true, attributeFilter: ['aria-describedby'] });
  const position = () => {
    const rect = anchor.getBoundingClientRect();
    const width = container.getBoundingClientRect().width;
    const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
    const top = `${rect.bottom + 8}px`;
    const x = `${left}px`;
    const arrow = `${Math.max(12, Math.min(width - 16, rect.left + rect.width / 2 - left - container.clientLeft - 4))}px`;
    if (container.style.left !== x) {
      container.style.left = x;
    }
    if (container.style.top !== top) {
      container.style.top = top;
    }
    if (container.style.getPropertyValue('--help-hint-arrow') !== arrow) {
      container.style.setProperty('--help-hint-arrow', arrow);
    }
  };
  const dismiss = () => {
    const restoreFocus = document.activeElement === close;
    onDismiss();
    if (restoreFocus && anchor.isConnected) {
      anchor.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      dismiss();
    }
  };
  // The hint floats over page controls, so it yields once read or once the user reaches for the page.
  const onPointerDown = (event: PointerEvent) => {
    if (!(event.target instanceof Node) || (!close.contains(event.target) && !anchor.contains(event.target))) {
      onExpire();
    }
  };
  let timer: ReturnType<typeof setTimeout>;
  const expire = () => {
    if (container.matches(':hover') || container.contains(document.activeElement)) {
      timer = setTimeout(expire, EXPIRE_AFTER_MS);
    } else {
      onExpire();
    }
  };
  timer = setTimeout(expire, EXPIRE_AFTER_MS);
  document.addEventListener('pointerdown', onPointerDown, true);
  close.addEventListener('click', dismiss);
  container.addEventListener('keydown', onKeyDown);
  anchor.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', position);
  window.addEventListener('scroll', position, true);
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position);
  resize?.observe(anchor);
  resize?.observe(container);
  let frame: number;
  const followAnchor = () => {
    position();
    frame = requestAnimationFrame(followAnchor);
  };
  followAnchor();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('pointerdown', onPointerDown, true);
    cancelAnimationFrame(frame);
    resize?.disconnect();
    described.disconnect();
    close.removeEventListener('click', dismiss);
    container.removeEventListener('keydown', onKeyDown);
    anchor.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', position);
    window.removeEventListener('scroll', position, true);
    const remaining = anchor
      .getAttribute('aria-describedby')
      ?.split(/\s+/)
      .filter((id) => id !== descriptionId)
      .join(' ');
    if (remaining) {
      anchor.setAttribute('aria-describedby', remaining);
    } else {
      anchor.removeAttribute('aria-describedby');
    }
    if (animated) {
      // Fade out together with the Learn highlight, then remove.
      container.style.pointerEvents = 'none';
      const remove = () => container.remove();
      container
        .animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: ATTENTION_FADE_OUT_MS,
          easing: 'ease-in',
          fill: 'forwards',
        })
        .finished.then(remove, remove);
    } else {
      container.remove();
    }
  };
}
