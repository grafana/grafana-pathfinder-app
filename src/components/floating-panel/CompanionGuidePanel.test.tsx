import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { testIds } from '../../constants/testIds';
import type { LearningJourneyTab } from '../../types/content-panel.types';
import { CompanionGuidePanel } from './CompanionGuidePanel';
import { closeCompanionGuide, getCompanionGuide, openAuthoringGuide } from '../../global-state/companion-guide';

let mockAuthoringGuideEnabled = true;
jest.mock('../../utils/openfeature', () => ({
  useBooleanFlag: (flag: string, fallback: boolean) =>
    flag === 'pathfinder.authoring-guide' ? mockAuthoringGuideEnabled : fallback,
  getFeatureFlagValue: (flag: string, fallback: boolean) =>
    flag === 'pathfinder.authoring-guide' ? mockAuthoringGuideEnabled : fallback,
}));
beforeEach(() => {
  mockAuthoringGuideEnabled = true;
  closeCompanionGuide();
});
afterEach(closeCompanionGuide);

const guide: LearningJourneyTab = {
  id: 'instructions',
  type: 'docs',
  title: 'Instructions',
  baseUrl: 'bundled:instructions',
  currentUrl: 'bundled:instructions',
  isLoading: false,
  error: null,
  content: {
    content: '{}',
    type: 'single-doc',
    url: 'bundled:instructions',
    metadata: { title: 'Instructions' },
    lastFetched: '2026-11-24T00:00:00Z',
  },
};
const mockPanel = { setState: jest.fn(), useState: () => ({ tabs: [guide], activeTabId: guide.id }) };

jest.mock('../docs-panel/docs-panel', () => ({ CombinedLearningJourneyPanel: jest.fn(() => mockPanel) }));
jest.mock('../../hooks', () => ({
  useGuideProgressState: () => ({ hasInteractiveProgress: false, progressKey: null }),
}));
jest.mock('../docs-panel/hooks', () => ({ useContentReset: () => jest.fn() }));
jest.mock('./FloatingPanel', () => ({
  FloatingPanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('./FloatingPanelContent', () => ({
  FloatingPanelContent: ({ publishContentKey }: { publishContentKey?: boolean }) => (
    <div data-publish-content-key={String(publishContentKey)}>Ready to teach authoring</div>
  ),
}));
jest.mock('@grafana/i18n', () => ({ t: (_key: string, fallback: string) => fallback }));

it('closes only the lesson when its flag is disabled during authoring', () => {
  const editor = document.createElement('div');
  editor.dataset.testid = testIds.blockEditor.container;
  document.body.appendChild(editor);
  localStorage.setItem('existing-draft', 'keep the author text');
  openAuthoringGuide();
  try {
    const { rerender } = render(<CompanionGuidePanel guide={guide} />);
    expect(screen.getByText('Ready to teach authoring')).toHaveAttribute('data-publish-content-key', 'false');
    mockAuthoringGuideEnabled = false;
    rerender(<CompanionGuidePanel guide={guide} />);
    expect(screen.queryByText('Ready to teach authoring')).not.toBeInTheDocument();
    expect(getCompanionGuide()).toBeNull();
    expect(editor.isConnected).toBe(true);
    expect(localStorage.getItem('existing-draft')).toBe('keep the author text');
  } finally {
    editor.remove();
  }
});

it('waits for editor controls before evaluating instructional steps', async () => {
  render(<CompanionGuidePanel guide={guide} />);
  expect(screen.queryByText('Ready to teach authoring')).not.toBeInTheDocument();
  const editor = document.createElement('div');
  editor.dataset.testid = testIds.blockEditor.container;
  try {
    await act(async () => {
      document.body.appendChild(editor);
    });
    expect(await screen.findByText('Ready to teach authoring')).toBeInTheDocument();
  } finally {
    editor.remove();
  }
});
