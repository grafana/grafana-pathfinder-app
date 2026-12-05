import { fireEvent } from '@testing-library/react';

// jsdom sends no click after an uncancelled keydown, and dnd-kit's sensor reads `nativeEvent.code`.
export function pressEnter(button: HTMLElement): boolean {
  return pressActivationKey(button, 'Enter', 'Enter');
}

export function pressSpace(button: HTMLElement): boolean {
  return pressActivationKey(button, ' ', 'Space');
}

function pressActivationKey(button: HTMLElement, key: string, code: string): boolean {
  const notPrevented = fireEvent.keyDown(button, { key, code });
  if (notPrevented) {
    fireEvent.click(button);
  }
  return notPrevented;
}

export const sortableRow = (child: HTMLElement) => child.closest('[aria-roledescription="sortable"]')!;

// jsdom has no layout, so dnd-kit's scroll-into-view on pickup would throw.
export function stubRowScrollIntoView(): void {
  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn();
  });

  afterAll(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
}
