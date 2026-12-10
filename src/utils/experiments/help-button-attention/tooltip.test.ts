import { createTheme } from '@grafana/data';
import { randomUUID } from 'crypto';
import { EXPIRE_AFTER_MS, showHelpButtonTooltip } from './tooltip';

let cleanup: () => void;
beforeEach(() => {
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
});
afterEach(() => {
  cleanup?.();
  document.body.replaceChildren();
});

it.each(['close', 'escape'])('dismisses with %s, restores focus and removes only its own description', (method) => {
  const anchor = document.createElement('button');
  anchor.setAttribute('aria-describedby', 'existing-description');
  document.body.append(anchor);
  const click = jest.fn();
  anchor.addEventListener('click', click);
  const dismiss = jest.fn(() => cleanup());
  cleanup = showHelpButtonTooltip(
    anchor,
    createTheme(),
    {
      message: 'Try interactive learning',
      dismiss: 'Dismiss learning hint',
    },
    dismiss,
    jest.fn()
  );
  const close = document.querySelector<HTMLButtonElement>('[aria-label="Dismiss learning hint"]')!;
  expect(document.body.textContent).toContain('Try interactive learning');
  expect(anchor.getAttribute('aria-describedby')).toContain('existing-description help-button-hint-');
  close.focus();
  if (method === 'close') {
    close.click();
  } else {
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(click).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(anchor);
  expect(anchor.getAttribute('aria-describedby')).toBe('existing-description');
  expect(document.querySelector('[data-testid="help-button-learning-hint"]')).toBeNull();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(dismiss).toHaveBeenCalledTimes(1);
});

it('ignores Escape pressed elsewhere or already handled, and dismisses from the Help button', () => {
  const anchor = document.createElement('button');
  const elsewhere = document.createElement('input');
  document.body.append(anchor, elsewhere);
  const dismiss = jest.fn();
  cleanup = showHelpButtonTooltip(
    anchor,
    createTheme(),
    { message: 'Try interactive learning', dismiss: 'Dismiss learning hint' },
    dismiss,
    jest.fn()
  );
  elsewhere.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  handled.preventDefault();
  anchor.dispatchEvent(handled);
  expect(dismiss).not.toHaveBeenCalled();
  anchor.focus();
  anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(anchor);
});

it("restores its description after Grafana's tooltip replaces aria-describedby", async () => {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  cleanup = showHelpButtonTooltip(
    anchor,
    createTheme(),
    { message: 'Try interactive learning', dismiss: 'Dismiss learning hint' },
    jest.fn(),
    jest.fn()
  );
  const hintId = anchor.getAttribute('aria-describedby')!;
  anchor.setAttribute('aria-describedby', 'core-tooltip');
  await Promise.resolve();
  expect(anchor.getAttribute('aria-describedby')).toBe(`core-tooltip ${hintId}`);
  anchor.removeAttribute('aria-describedby');
  await Promise.resolve();
  expect(anchor.getAttribute('aria-describedby')).toBe(hintId);
  cleanup();
  await Promise.resolve();
  expect(anchor.hasAttribute('aria-describedby')).toBe(false);
});

it('keeps its pointer aligned when the toolbar moves without resizing', () => {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  let anchorLeft = 500;
  let nextFrame: FrameRequestCallback | undefined;
  const raf = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    nextFrame = callback;
    return 1;
  });
  const rect = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return (
      this === anchor ? { left: anchorLeft, right: anchorLeft + 32, width: 32, bottom: 40 } : { width: 220 }
    ) as DOMRect;
  });
  try {
    cleanup = showHelpButtonTooltip(
      anchor,
      createTheme(),
      { message: 'Try interactive learning', dismiss: 'Dismiss learning hint' },
      jest.fn(),
      jest.fn()
    );
    const hint = document.querySelector<HTMLElement>('[data-testid="help-button-learning-hint"]')!;
    expect(hint.style.left).toBe('406px');
    anchorLeft = 420;
    nextFrame!(0);
    expect(hint.style.left).toBe('326px');
    const pointerCenter =
      Number.parseFloat(hint.style.left) + Number.parseFloat(hint.style.getPropertyValue('--help-hint-arrow')) + 4;
    expect(pointerCenter).toBe(anchorLeft + 16);
  } finally {
    cleanup();
    raf.mockRestore();
    rect.mockRestore();
  }
});

it('expires when the user reaches for the page, but not for its own buttons', () => {
  const anchor = document.createElement('button');
  const page = document.createElement('button');
  document.body.append(anchor, page);
  const dismiss = jest.fn();
  const expire = jest.fn();
  cleanup = showHelpButtonTooltip(
    anchor,
    createTheme(),
    { message: 'Try interactive learning', dismiss: 'Dismiss learning hint' },
    dismiss,
    expire
  );
  const close = document.querySelector<HTMLButtonElement>('[aria-label="Dismiss learning hint"]')!;
  close.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  anchor.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(expire).not.toHaveBeenCalled();
  page.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(expire).toHaveBeenCalledTimes(1);
  expect(dismiss).not.toHaveBeenCalled();
  cleanup();
  page.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(expire).toHaveBeenCalledTimes(1);
});

it('expires after ten seconds unless the hint holds focus', () => {
  jest.useFakeTimers();
  try {
    const anchor = document.createElement('button');
    document.body.append(anchor);
    const expire = jest.fn();
    cleanup = showHelpButtonTooltip(
      anchor,
      createTheme(),
      { message: 'Try interactive learning', dismiss: 'Dismiss learning hint' },
      jest.fn(),
      expire
    );
    document.querySelector<HTMLButtonElement>('[aria-label="Dismiss learning hint"]')!.focus();
    jest.advanceTimersByTime(EXPIRE_AFTER_MS);
    expect(expire).not.toHaveBeenCalled();
    anchor.focus();
    jest.advanceTimersByTime(EXPIRE_AFTER_MS);
    expect(expire).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    jest.useRealTimers();
  }
});

it('fades in over 600 ms and fades out over 300 ms before it is removed, unless motion is reduced', () => {
  const animate = jest.fn(() => ({ finished: new Promise<void>(() => {}) }));
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
  const originalMatchMedia = window.matchMedia;
  const reduced = (matches: boolean) =>
    (window.matchMedia = jest.fn((query: string) => ({ matches, media: query })) as never);
  const labels = { message: 'Try interactive learning', dismiss: 'Dismiss learning hint' };
  const hint = () => document.querySelector('[data-testid="help-button-learning-hint"]');
  try {
    reduced(false);
    cleanup = showHelpButtonTooltip(
      document.body.appendChild(document.createElement('button')),
      createTheme(),
      labels,
      jest.fn(),
      jest.fn()
    );
    expect(animate).toHaveBeenLastCalledWith([{ opacity: 0 }, { opacity: 1 }], { duration: 600, easing: 'ease-out' });
    cleanup();
    expect(animate).toHaveBeenLastCalledWith([{ opacity: 1 }, { opacity: 0 }], {
      duration: 300,
      easing: 'ease-in',
      fill: 'forwards',
    });
    expect(hint()).not.toBeNull();
    reduced(true);
    animate.mockClear();
    cleanup = showHelpButtonTooltip(
      document.body.appendChild(document.createElement('button')),
      createTheme(),
      labels,
      jest.fn(),
      jest.fn()
    );
    cleanup();
    expect(animate).not.toHaveBeenCalled();
  } finally {
    delete (Element.prototype as { animate?: unknown }).animate;
    window.matchMedia = originalMatchMedia;
  }
});
