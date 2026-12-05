/**
 * Helpers for exercising keyboard activation of action buttons that live inside
 * the block editor's dnd-kit sortable rows.
 */

import { fireEvent } from '@testing-library/react';

/**
 * Press Enter on a button inside a sortable row, returning false when the
 * keydown was default-prevented.
 *
 * dnd-kit's keyboard sensor reads `event.nativeEvent.code`, so `code` has to be
 * set or the sensor stays dormant and the test proves nothing. jsdom never
 * synthesizes the click a browser fires after an uncancelled keydown, so this
 * does it, and only when the keydown survived.
 */
export function pressEnter(button: HTMLElement): boolean {
  const notPrevented = fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
  if (notPrevented) {
    fireEvent.click(button);
  }
  return notPrevented;
}

/** The dnd-kit sortable row that owns `child`. */
export const sortableRow = (child: HTMLElement) => child.closest('[aria-roledescription="sortable"]')!;

/**
 * Register a `scrollIntoView` stub for a describe block that starts a keyboard
 * drag: dnd-kit scrolls the row it picks up into view, and jsdom has no layout.
 */
export function stubRowScrollIntoView(): void {
  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn();
  });

  afterAll(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
}
