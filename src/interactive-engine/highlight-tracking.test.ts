/** A "Show me" highlight on a page that moves, replaces or removes its target (#1997). */
import { waitForReactUpdates } from '../lib/async-utils';
import { HIGHLIGHT_CHANGED_EVENT } from '../lib/event-names';
import type { InteractiveElementData } from '../types/interactive.types';
import { FocusHandler, NavigateHandler, PopoutHandler, clearAndInsertCode } from './action-handlers';
import { InteractiveStateManager } from './interactive-state-manager';
import { NavigationManager, dismissReaderHighlight } from './navigation-manager';

jest.mock('../lib/async-utils', () => ({
  ...jest.requireActual('../lib/async-utils'),
  waitForReactUpdates: jest.fn().mockResolvedValue(undefined),
  sleep: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  locationService: { push: jest.fn(), getLocation: () => ({ pathname: '/', search: '', hash: '' }) },
}));

const SELECTOR = '.filter';
const place = (el: HTMLElement, left: number, size = 50) => {
  el.getBoundingClientRect = () => new DOMRect(left, 100, size, size);
};
const addTarget = (text: string, left: number) => {
  const el = document.createElement('button');
  el.className = 'filter';
  el.textContent = text;
  place(el, left);
  document.body.append(el);
  return el;
};
const outline = () => document.querySelector<HTMLElement>('.interactive-highlight-outline');
const tooltip = () => document.querySelector<HTMLElement>('.interactive-comment-box');
const left = () => outline()?.style.getPropertyValue('--highlight-left');
const isShown = (el: HTMLElement | null) => el !== null && el.style.display !== 'none';
const step = (fields: Partial<InteractiveElementData>): InteractiveElementData => ({
  refTarget: SELECTOR,
  targetAction: 'highlight',
  tagName: 'button',
  textContent: '',
  timestamp: 0,
  ...fields,
});

let manager: NavigationManager;
const state = new InteractiveStateManager();

async function showMe(targetComment: string | undefined = 'Read me') {
  const shown = new FocusHandler(state, manager, waitForReactUpdates).execute(step({ targetComment }), false);
  await jest.advanceTimersByTimeAsync(3000);
  expect(await shown).toEqual({ outcome: 'ok' });
  expect(isShown(outline())).toBe(true);
}
const wait = () => jest.advanceTimersByTimeAsync(1000);

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
});
beforeEach(() => {
  jest.useFakeTimers();
  document.body.innerHTML = '';
  manager = new NavigationManager();
});
afterEach(() => {
  manager.clearAllHighlights();
  jest.useRealTimers();
});

describe('when Grafana replaces the target', () => {
  it('moves the highlight and the tooltip to the new element', async () => {
    const target = addTarget('Firing 3', 100);
    await showMe();
    const tooltipLeft = tooltip()!.style.left;

    target.remove();
    addTarget('Firing 4', 600);
    await wait();

    expect([isShown(outline()), isShown(tooltip())]).toEqual([true, true]);
    expect(left()).toBe('596px');
    expect(tooltip()!.style.left).not.toBe(tooltipLeft);
  });

  it('hides both without a match and shows them again when one appears', async () => {
    const onChange = jest.fn();
    document.addEventListener(HIGHLIGHT_CHANGED_EVENT, onChange);
    const target = addTarget('Firing', 100);
    await showMe();

    target.remove();
    await wait();
    expect([isShown(outline()), isShown(tooltip())]).toEqual([false, false]);
    expect(onChange).toHaveBeenCalledTimes(1);

    addTarget('Firing', 300);
    await wait();
    expect([isShown(outline()), isShown(tooltip())]).toEqual([true, true]);
    expect(left()).toBe('296px');
    expect(onChange).toHaveBeenCalledTimes(2);
    document.removeEventListener(HIGHLIGHT_CHANGED_EVENT, onChange);
  });

  it('follows more than one replacement', async () => {
    let target = addTarget('Firing', 100);
    await showMe();
    for (const position of [200, 300]) {
      target.remove();
      target = addTarget('Firing', position);
      await wait();
      expect(left()).toBe(`${position - 4}px`);
    }
  });

  it('does not bring back a tooltip that the reader closed', async () => {
    const target = addTarget('Firing', 100);
    await showMe();
    document.querySelector<HTMLElement>('.interactive-comment-close')!.click();

    target.remove();
    addTarget('Firing', 300);
    await wait();

    expect(isShown(outline())).toBe(true);
    expect(tooltip()).toBeNull();
  });

  it.each([
    ['the reader clicked somewhere else', () => document.body.click()],
    ['another action cleared', () => new NavigationManager().clearAllHighlights()],
  ])('does not bring back a highlight that %s', async (_name, clear) => {
    const target = addTarget('Firing', 100);
    await showMe();
    target.remove();
    await wait();

    clear();
    addTarget('Firing', 300);
    await wait();

    expect([outline(), tooltip()]).toEqual([null, null]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('treats a click on the new element as a click on the target', async () => {
    const target = addTarget('Firing', 100);
    await showMe();
    target.remove();
    const replacement = addTarget('Firing', 300);
    await wait();

    replacement.click();

    expect(outline()).not.toBeNull();
  });
});

describe('when the reader goes to another page', () => {
  const start = window.location.pathname + window.location.search;
  const goTo = (url: string) => window.history.pushState({}, '', url);
  beforeEach(() => goTo('/alerting/alerts?state=firing'));
  afterEach(() => goTo(start));

  it('dismisses the highlight instead of moving it to a match on the new page', async () => {
    const target = addTarget('Save', 100);
    await showMe();

    goTo('/dashboards?state=firing');
    target.remove();
    addTarget('Save', 300);
    await wait();

    expect([outline(), tooltip()]).toEqual([null, null]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('dismisses a highlight that was already hidden, and going back does not restore it', async () => {
    const target = addTarget('Save', 100);
    await showMe();
    target.remove();
    await wait();
    expect(isShown(outline())).toBe(false);

    goTo('/dashboards');
    await wait();
    expect([outline(), tooltip()]).toEqual([null, null]);

    goTo('/alerting/alerts?state=firing');
    addTarget('Save', 100);
    await wait();
    expect([outline(), tooltip()]).toEqual([null, null]);
  });

  it('keeps the highlight while the target is still on the page', async () => {
    const target = addTarget('Save', 100);
    await showMe();

    goTo('/dashboards');
    place(target, 300);
    await wait();

    expect([isShown(outline()), isShown(tooltip()), left()]).toEqual([true, true, '296px']);
  });

  it('follows the new element when only the query string changes', async () => {
    const target = addTarget('Firing', 100);
    await showMe();

    goTo('/alerting/alerts?state=pending');
    target.remove();
    addTarget('Firing', 300);
    await wait();

    expect([isShown(outline()), isShown(tooltip()), left()]).toEqual([true, true, '296px']);
  });

  it('leaves the highlight of a guided run to the run', async () => {
    const target = addTarget('Save', 100);
    const shown = manager.highlightWithComment(target, 'Click me', false);
    await jest.advanceTimersByTimeAsync(3000);
    await shown;

    goTo('/dashboards');
    target.remove();
    await wait();
    expect(isShown(outline())).toBe(false);

    document.body.append(target);
    await wait();
    expect(isShown(outline())).toBe(true);
  });
});

describe('when the new element needs a different highlight', () => {
  const dot = () => document.querySelector<HTMLElement>('.interactive-highlight-dot');
  const note = () => document.querySelector('.interactive-comment-visibility-note');

  it('switches between an outline and a dot by size', async () => {
    let target = addTarget('Firing', 100);
    await showMe();

    target.remove();
    target = addTarget('Firing', 300);
    place(target, 300, 4);
    await wait();
    expect([outline(), isShown(dot())]).toEqual([null, true]);
    expect(dot()!.style.getPropertyValue('--highlight-left')).toBe('302px');

    target.remove();
    addTarget('Firing', 500);
    await wait();
    expect([dot(), isShown(outline())]).toEqual([null, true]);
    expect(left()).toBe('496px');
    expect(outline()!.style.getPropertyValue('--highlight-width')).toBe('58px');
  });

  it('waits until the new element has been laid out', async () => {
    const target = addTarget('Firing', 100);
    await showMe();

    target.remove();
    const replacement = addTarget('Firing', 300);
    replacement.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    await wait();
    expect([dot(), isShown(outline()), isShown(tooltip())]).toEqual([null, false, false]);

    place(replacement, 300);
    await wait();
    expect([isShown(outline()), isShown(tooltip()), left()]).toEqual([true, true, '296px']);
  });

  it('shows the hidden-item note only while the element is hidden', async () => {
    let target = addTarget('Firing', 100);
    await showMe();
    expect(note()).toBeNull();

    target.remove();
    target = addTarget('Firing', 300);
    target.style.visibility = 'hidden';
    await wait();
    expect(note()).not.toBeNull();

    target.remove();
    addTarget('Firing', 500);
    await wait();
    expect(note()).toBeNull();
    expect(tooltip()!.textContent).toContain('Read me');
  });

  it('adds a tooltip for the hidden-item note when the highlight has no comment', async () => {
    let target = addTarget('Firing', 100);
    await showMe('');
    expect(tooltip()).toBeNull();

    target.remove();
    target = addTarget('Firing', 300);
    target.style.visibility = 'hidden';
    await wait();
    expect(isShown(tooltip())).toBe(true);
    expect(note()).not.toBeNull();

    target.remove();
    addTarget('Firing', 500);
    await wait();
    expect(tooltip()).toBeNull();
  });

  it('does not add the note tooltip again after the reader closed it', async () => {
    let target = addTarget('Firing', 100);
    await showMe('');
    const replaceTarget = async (left: number, visibility: string) => {
      target.remove();
      target = addTarget('Firing', left);
      target.style.visibility = visibility;
      await jest.advanceTimersByTimeAsync(400);
    };

    await replaceTarget(300, 'hidden');
    tooltip()!.querySelector<HTMLElement>('.interactive-comment-close')!.click();
    await replaceTarget(500, 'visible');
    await replaceTarget(700, 'hidden');

    expect(tooltip()).toBeNull();
  });

  it('marks the highlight as internal only inside the Pathfinder panel', async () => {
    const panel = document.createElement('div');
    panel.setAttribute('data-pathfinder-content', 'true');
    document.body.append(panel);
    const target = addTarget('Firing', 100);
    await showMe();
    const internal = () => [outline(), tooltip()].map((el) => el!.hasAttribute('data-pathfinder-internal'));
    expect(internal()).toEqual([false, false]);

    target.remove();
    panel.append(addTarget('Firing', 300));
    await wait();

    expect(internal()).toEqual([true, true]);
  });
});

describe('when the selector matches several elements', () => {
  // The highlight action shows every match in turn, so the last one keeps the highlight.
  it('does not jump to one that was already there', async () => {
    addTarget('Normal', 500);
    const target = addTarget('Firing', 100);
    await showMe();

    target.remove();
    await wait();

    expect(isShown(outline())).toBe(false);
  });

  it('moves only to the new element that looks like the target', async () => {
    const other = addTarget('Normal', 500);
    const target = addTarget('Firing', 100);
    await showMe();

    [other, target].forEach((el) => el.remove());
    addTarget('Normal', 700);
    addTarget('Firing', 300);
    await wait();

    expect(isShown(outline())).toBe(true);
    expect(left()).toBe('296px');
  });

  it('stays hidden when it cannot tell the elements apart', async () => {
    const twins = [addTarget('Edit', 500), addTarget('Edit', 100)];
    await showMe();

    twins.forEach((el) => el.remove());
    addTarget('Edit', 700);
    await wait();

    expect(isShown(outline())).toBe(false);
  });
});

it('follows a target that moves without a scroll or resize event', async () => {
  const target = addTarget('Firing', 100);
  await showMe();

  place(target, 400);
  await wait();

  expect(left()).toBe('396px');
});

describe('actions without a target of their own', () => {
  const run = (action: () => Promise<unknown>) => async () => {
    addTarget('Firing', 100);
    await showMe();
    const done = action();
    await jest.advanceTimersByTimeAsync(5000);
    await done;
    expect([outline(), tooltip()]).toEqual([null, null]);
  };

  it(
    'navigate clears the highlight',
    run(() => new NavigateHandler(state, waitForReactUpdates).execute(step({ refTarget: '/explore' }), true))
  );
  it(
    'pop-out clears the highlight',
    run(() => new PopoutHandler(state, waitForReactUpdates).execute(step({ targetValue: 'floating' }), true))
  );
  it(
    'inserting code clears the highlight',
    run(() => clearAndInsertCode('.missing-editor', 'up'))
  );
});

it('keeps the highlight of a guided run when the reader leaves the guide', async () => {
  const target = addTarget('Firing', 100);
  const shown = manager.highlightWithComment(target, 'Click me', false);
  await jest.advanceTimersByTimeAsync(3000);
  await shown;

  dismissReaderHighlight();

  expect(outline()).not.toBeNull();
});
