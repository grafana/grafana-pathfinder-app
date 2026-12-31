/** A "Show me" highlight goes when the reader leaves the guide it explains. */
import React from 'react';
import { act, render } from '@testing-library/react';

import { NavigationManager } from '../../interactive-engine';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import type { RawContent } from '../../types/content.types';
import { ContentRenderer } from './content-renderer';

jest.mock('@grafana/i18n', () => ({ t: (_key: string, fallback: string) => fallback }));

const guide = (name: string): RawContent => ({
  content: '<p>Read this.</p>',
  type: 'single-doc',
  url: `https://grafana.com/docs/guides/${name}/`,
  lastFetched: '2026-12-29T00:00:00.000Z',
  metadata: { title: name },
});
const view = (name: string) => <ContentRenderer content={guide(name)} completion={UNTRACKED_COMPLETION} />;
const highlight = () => document.querySelector('.interactive-highlight-outline');

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
});
afterEach(() => jest.useRealTimers());

it.each([
  ['closes the guide', ({ unmount }: ReturnType<typeof render>) => unmount()],
  ['switches to another guide', ({ rerender }: ReturnType<typeof render>) => rerender(view('second'))],
])('clears the highlight when the reader %s', async (_name, leave) => {
  jest.useFakeTimers();
  const target = document.createElement('button');
  target.getBoundingClientRect = () => new DOMRect(100, 100, 50, 50);
  document.body.append(target);
  const rendered = render(view('first'));
  await act(async () => {
    const shown = new NavigationManager().highlightWithComment(target, 'Read me');
    await jest.advanceTimersByTimeAsync(3000);
    await shown;
  });
  rendered.rerender(view('first'));
  expect(highlight()).not.toBeNull();

  await act(async () => leave(rendered));

  expect(highlight()).toBeNull();
  target.remove();
});
