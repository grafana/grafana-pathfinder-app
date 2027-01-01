import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { panelModeManager } from '../../global-state/panel-mode';
import { cancelGuidedSession } from '../interactive-tutorial/guided-session';
import { FloatingPanelManager } from './FloatingPanelManager';

jest.mock('../docs-panel/docs-panel', () => ({
  CombinedLearningJourneyPanel: jest.fn(() => ({
    useState: () => ({ tabs: [], activeTabId: '' }),
    saveTabsToStorage: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('../docs-panel/pendingGuideRouter', () => ({
  consumePendingGuideOnMount: jest.fn(),
  initializePanelTabsOnMount: jest.fn(() => new Promise(() => {})),
}));
jest.mock('../docs-panel/hooks', () => ({
  useContentReset: jest.fn(),
  useAutoOpenListener: jest.fn(),
  useAssistantPathfinderListener: jest.fn(),
  useAlignmentArrival: jest.fn(),
}));
jest.mock('../docs-panel/keyboard-shortcuts.hook', () => ({ useKeyboardShortcuts: jest.fn() }));
jest.mock('../../hooks', () => ({
  useGuideProgressState: () => ({ hasInteractiveProgress: false, progressKey: '' }),
  useAutoLaunchTutorial: jest.fn(),
  useStepProgressFromEvents: jest.fn(),
}));
jest.mock('./useDrawerDodgeReturn', () => ({ useDrawerDodgeReturn: jest.fn() }));
jest.mock('./FloatingPanelContent', () => {
  const { usePanelSurface } = jest.requireActual('../../global-state/panel-surface-context');
  return { FloatingPanelContent: () => <output>{usePanelSurface()}</output> };
});
jest.mock('./FloatingPanel', () => ({
  FloatingPanel: ({ onClose, children }: { onClose: () => void; children: React.ReactNode }) => (
    <>
      <button onClick={onClose}>Close panel</button>
      {children}
    </>
  ),
}));
jest.mock('../OpenFeatureProvider', () => ({
  PathfinderFeatureProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../utils/experiments/interactive-learning-banner', () => ({
  enrollInteractiveLearningBannerExperiment: jest.fn(),
}));
jest.mock('../interactive-tutorial/guided-session', () => ({ cancelGuidedSession: jest.fn() }));

afterEach(() => jest.restoreAllMocks());

it('cancels a guided tour before closing moves the panel back to sidebar mode', async () => {
  jest.spyOn(panelModeManager, 'getMode').mockReturnValue('floating');
  const setMode = jest.spyOn(panelModeManager, 'setMode').mockImplementation(() => {});
  render(<FloatingPanelManager />);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
  });

  expect(setMode).toHaveBeenCalledWith('sidebar');
  expect(jest.mocked(cancelGuidedSession).mock.invocationCallOrder[0]).toBeLessThan(
    setMode.mock.invocationCallOrder[0]!
  );
});

it('tells its content that it is in the floating panel', () => {
  jest.spyOn(panelModeManager, 'getMode').mockReturnValue('floating');
  render(<FloatingPanelManager />);
  expect(screen.getByRole('status')).toHaveTextContent('floating');
});
