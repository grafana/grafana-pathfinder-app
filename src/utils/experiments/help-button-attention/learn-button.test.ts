import { createTheme } from '@grafana/data';
import { showLearnButton } from './learn-button';

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  document.body.replaceChildren();
  delete (Element.prototype as { animate?: unknown }).animate;
  window.matchMedia = originalMatchMedia;
});

function stubAnimation({ reducedMotion = false } = {}) {
  let finish = () => {};
  let fail = () => {};
  const finished = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = () => reject(new DOMException('cancelled', 'AbortError'));
  });
  const cancel = jest.fn(fail);
  const animate = jest.fn((_keyframes: Keyframe[], _options: KeyframeAnimationOptions) => ({ finished, cancel }));
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
  window.matchMedia = jest.fn((query: string) => ({ matches: reducedMotion, media: query })) as never;
  return { animate, cancel, finish };
}

function mount(animateEntrance?: boolean) {
  const help = document.createElement('button');
  document.body.append(help);
  return showLearnButton(help, createTheme(), 'Learn', jest.fn(), animateEntrance);
}

it('renders a labelled Learn button before Help, toggles its states without sparkles, and cleans up', () => {
  const help = document.createElement('button');
  document.body.append(help);
  const onClick = jest.fn();
  const learn = showLearnButton(help, createTheme(), 'Learn', onClick);
  expect(learn.element.nextElementSibling).toBe(help);
  expect(learn.element.type).toBe('button');
  expect(learn.element.textContent).toBe('Learn');
  expect(learn.element.querySelectorAll('[data-sparkle]')).toHaveLength(0);
  expect(learn.element.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
  learn.setAttention(true);
  expect(learn.element.dataset.attention).toBe('true');
  learn.setAttention(false);
  expect(learn.element.dataset.attention).toBe('false');
  learn.setActive(true);
  expect(learn.element.getAttribute('aria-expanded')).toBe('true');
  learn.setActive(false);
  expect(learn.element.getAttribute('aria-expanded')).toBe('false');
  learn.element.click();
  expect(onClick).toHaveBeenCalledTimes(1);
  learn.remove();
  expect(document.querySelector('[data-testid="help-button-learn"]')).toBeNull();
  learn.element.click();
  expect(onClick).toHaveBeenCalledTimes(1);
});

it('opens space for 400 ms, then reveals the button, and reports when the border is drawn', async () => {
  const { animate, finish } = stubAnimation();
  const learn = mount();
  expect(animate).toHaveBeenCalledTimes(7);
  const calls = animate.mock.calls.map(([keyframes, options]) => ({ keyframes, options }));
  const space = calls.find((c) => c.keyframes.some((k) => k.marginInlineStart))!;
  expect([space.options.delay, space.options.duration]).toEqual([undefined, 400]);
  const others = calls.filter((c) => c !== space);
  others.forEach((c) => expect(c.options.delay).toBeGreaterThanOrEqual(400));
  const ring = calls.find((c) => c.keyframes.some((k) => k['--learn-ring-angle'] !== undefined))!;
  expect([ring.options.pseudoElement, ring.options.delay, ring.options.duration]).toEqual(['::after', 400, 200]);
  const sheen = calls.find((c) => c.keyframes.some((k) => k['--learn-sheen'] !== undefined))!;
  expect([sheen.options.delay, sheen.options.duration]).toEqual([400, 800]);
  const background = calls.find((c) => c.keyframes.some((k) => k.backgroundColor))!;
  expect((background.options.delay as number) + (background.options.duration as number)).toBe(1200);
  // A lone keyframe must sit at offset 0: it is the start, and the end is the styled value.
  for (const c of [ring, sheen, background]) {
    expect(c.keyframes).toHaveLength(1);
    expect(c.keyframes[0]!.offset).toBe(0);
  }
  let ready = false;
  void learn.ready!.then(() => (ready = true));
  await Promise.resolve();
  expect(ready).toBe(false);
  finish();
  await learn.ready;
  expect(ready).toBe(true);
});

it('cancels the entrance on removal without rejecting', async () => {
  const { cancel } = stubAnimation();
  const learn = mount();
  learn.remove();
  expect(cancel).toHaveBeenCalledTimes(7);
  await expect(learn.ready).resolves.toBeUndefined();
});

it('skips the entrance for reduced motion', () => {
  const { animate } = stubAnimation({ reducedMotion: true });
  const learn = mount();
  expect(window.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
  expect(animate).not.toHaveBeenCalled();
  expect(learn.ready).toBeUndefined();
});

it('skips the entrance when asked not to animate', () => {
  const { animate } = stubAnimation();
  const learn = mount(false);
  expect(animate).not.toHaveBeenCalled();
  expect(learn.ready).toBeUndefined();
});

it.each([true, false])(
  'provides static ring and sheen fallbacks without property registration (reduced motion: %s)',
  (reducedMotion) => {
    stubAnimation({ reducedMotion });
    const learn = mount();
    learn.setAttention(true);
    const rules = Array.from(document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
      .join('\n');
    expect(rules).toContain('var(--learn-ring-angle, 360deg)');
    expect(rules).toContain('var(--learn-sheen, 150%)');
    learn.remove();
  }
);
