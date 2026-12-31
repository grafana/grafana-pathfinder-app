import React from 'react';
import { act, render } from '@testing-library/react';
import { panelModeManager } from '../../global-state/panel-mode';
import { FloatingPanelManager } from './FloatingPanelManager';

const mockLocationListeners = new Set<(location: { pathname: string }) => void>();
const mockClearReachedAlignments = jest.fn();

jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: { id: 1 }, settings: { buildInfo: { versionString: 'Grafana' } } }, theme2: {} },
  getAppEvents: () => ({ publish: jest.fn(), subscribe: () => ({ unsubscribe: jest.fn() }) }),
  locationService: {
    getLocation: () => ({ pathname: '/', search: '' }),
    getHistory: () => ({
      listen: (listener: (location: { pathname: string }) => void) => {
        mockLocationListeners.add(listener);
        return () => mockLocationListeners.delete(listener);
      },
    }),
  },
}));
jest.mock('../docs-panel/docs-panel', () => ({
  CombinedLearningJourneyPanel: class {
    state = {
      activeTabId: 'guide',
      tabs: [{ id: 'guide', title: 'Guide', baseUrl: 'bundled:guide', pendingAlignment: {} }],
    };
    useState = () => this.state;
    clearReachedAlignments = mockClearReachedAlignments;
  },
}));
jest.mock('../docs-panel/pendingGuideRouter', () => ({
  consumePendingGuideOnMount: jest.fn(),
  initializePanelTabsOnMount: jest.fn(async () => true),
}));
jest.mock('./FloatingPanel', () => ({ FloatingPanel: () => null }));
jest.mock('./FloatingPanelContent', () => ({ FloatingPanelContent: () => null }));
jest.mock('./CompanionGuidePanel', () => ({ CompanionGuidePanel: () => null }));
jest.mock('../OpenFeatureProvider', () => ({
  PathfinderFeatureProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

afterEach(() => jest.restoreAllMocks());

it('reports page changes to the panel while a guide in the floating panel has a start prompt', async () => {
  jest.spyOn(panelModeManager, 'getMode').mockReturnValue('floating');
  const { unmount } = render(<FloatingPanelManager />);
  await act(async () => undefined);

  act(() => mockLocationListeners.forEach((listener) => listener({ pathname: '/connections' })));

  expect(mockClearReachedAlignments).toHaveBeenLastCalledWith('/connections');
  unmount();
  expect(mockLocationListeners.size).toBe(0);
});
