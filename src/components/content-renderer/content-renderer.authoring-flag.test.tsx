import React from 'react';
import { act, render, screen } from '@testing-library/react';
import type { RawContent } from '../../types/content.types';
import { evictAllGuideIndexes, getGuideIndex } from '../../global-state/active-guide-index';
import { resetContentKeyForTests } from '../../global-state/content-key';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import { ContentRenderer } from './content-renderer';

let mockAuthoringGuideEnabled = false;
const mockFlagListeners = new Set<() => void>();
jest.mock('../../utils/openfeature', () => ({
  getFeatureFlagValue: (_flag: string, fallback: boolean) => fallback,
  useBooleanFlag: (flag: string, fallback: boolean) =>
    require('react').useSyncExternalStore(
      (listener: () => void) => {
        mockFlagListeners.add(listener);
        return () => mockFlagListeners.delete(listener);
      },
      () => (flag === 'pathfinder.authoring-guide' ? mockAuthoringGuideEnabled : fallback)
    ),
}));
jest.mock('@grafana/i18n', () => ({ t: (_key: string, fallback: string) => fallback }));

const content = (url: string): RawContent => ({
  url,
  type: 'interactive',
  isNativeJson: true,
  content: JSON.stringify({
    id: 'create-your-first-guide',
    title: 'Authoring lesson',
    blocks: [{ type: 'markdown', content: 'Instructions for the guide author.' }],
  }),
  metadata: { title: 'Authoring lesson' },
  lastFetched: '',
});

beforeEach(() => {
  mockAuthoringGuideEnabled = false;
  evictAllGuideIndexes();
  resetContentKeyForTests();
});

afterEach(() => {
  evictAllGuideIndexes();
  delete window.__DocsPluginActiveTabUrl;
  delete window.__DocsPluginContentKey;
});

it('does not render or initialize prefetched lesson content while disabled', () => {
  const guide = content('bundled:create-your-first-guide/content.json');
  const ready = jest.fn();
  render(<ContentRenderer content={guide} completion={UNTRACKED_COMPLETION} onContentReady={ready} />);
  expect(screen.queryByText('Instructions for the guide author.')).not.toBeInTheDocument();
  expect(getGuideIndex(guide.url)).toBeUndefined();
  expect(ready).not.toHaveBeenCalled();
});

it('removes an already-loaded lesson when the flag turns off', async () => {
  mockAuthoringGuideEnabled = true;
  const guide = content('bundled:create-your-first-guide/content.json');
  render(<ContentRenderer content={guide} completion={UNTRACKED_COMPLETION} />);
  expect(await screen.findByText('Instructions for the guide author.')).toBeInTheDocument();
  act(() => {
    mockAuthoringGuideEnabled = false;
    Array.from(mockFlagListeners).forEach((listener) => listener());
  });
  expect(screen.queryByText('Instructions for the guide author.')).not.toBeInTheDocument();
});

it('does not gate an authored preview even if its guide ID matches the lesson', async () => {
  render(
    <ContentRenderer
      content={content('block-editor://preview/create-your-first-guide')}
      completion={UNTRACKED_COMPLETION}
    />
  );
  expect(await screen.findByText('Instructions for the guide author.')).toBeInTheDocument();
});
