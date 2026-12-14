import React, { useEffect, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { getConfigWithDefaults } from '../../constants';
import { usePathfinderPluginConfig } from '../../hooks';
import { CombinedLearningJourneyPanel } from '../docs-panel/docs-panel';
import MemoizedContextPanel from './ContextPanel';

jest.mock('../../hooks', () => ({
  usePathfinderPluginConfig: jest.fn(),
}));
jest.mock('../OpenFeatureProvider', () => ({
  PathfinderFeatureProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../global-state/panel-mode', () => ({
  panelModeManager: { getMode: () => 'sidebar' },
}));
jest.mock('../docs-panel/docs-panel', () => ({ CombinedLearningJourneyPanel: jest.fn() }));

const hook = jest.mocked(usePathfinderPluginConfig);
const construct = jest.mocked(CombinedLearningJourneyPanel);
const sync = jest.fn();
let mockPublicDemo = false;
jest.mock('../../lib/play-public-catalog', () => ({ isPlayPublicCatalogHost: () => mockPublicDemo }));

function Panel({ model }: { model: { syncPluginConfig: typeof sync } }) {
  const { config } = usePathfinderPluginConfig();
  const [draft, setDraft] = useState('loaded content');
  useEffect(() => model.syncPluginConfig(config), [config, model]);
  return <input aria-label="Open tab content" value={draft} onChange={(event) => setDraft(event.target.value)} />;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPublicDemo = false;
  hook.mockReturnValue({ config: getConfigWithDefaults({}), isResolved: false });
  construct.mockImplementation(() => ({ Component: Panel, syncPluginConfig: sync }) as never);
});

it('mounts Play browsing before settings resolve without publishing a resolved config', () => {
  mockPublicDemo = true;
  render(<MemoizedContextPanel />);
  expect(construct).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Loading interactive learning settings')).not.toBeInTheDocument();
  expect(hook()).toMatchObject({ isResolved: false });
});

it('waits for authoritative settings and preserves the scene and open content on later hydration', () => {
  const { rerender } = render(<MemoizedContextPanel />);
  expect(construct).not.toHaveBeenCalled();
  expect(screen.getByText('Loading interactive learning settings')).toBeInTheDocument();

  const first = getConfigWithDefaults({ enableLiveSessions: true });
  hook.mockReturnValue({ config: first, isResolved: true });
  rerender(<MemoizedContextPanel />);
  expect(construct).toHaveBeenCalledWith(first);
  fireEvent.change(screen.getByLabelText('Open tab content'), { target: { value: 'unsaved content' } });

  const hydrated = getConfigWithDefaults({ enableLiveSessions: false });
  hook.mockReturnValue({ config: hydrated, isResolved: true });
  rerender(<MemoizedContextPanel />);
  expect(construct).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Open tab content')).toHaveValue('unsaved content');
  expect(sync).toHaveBeenLastCalledWith(hydrated);
});

it('keeps browsing available during a settings failure and preserves content after recovery', () => {
  hook.mockReturnValue({ config: getConfigWithDefaults({}), isResolved: false, hasError: true });
  const { rerender } = render(<MemoizedContextPanel />);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(construct).toHaveBeenCalledWith(getConfigWithDefaults({}));
  fireEvent.change(screen.getByLabelText('Open tab content'), { target: { value: 'unsaved content' } });

  const recovered = getConfigWithDefaults({ enableLiveSessions: true });
  hook.mockReturnValue({ config: recovered, isResolved: true });
  rerender(<MemoizedContextPanel />);

  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(construct).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Open tab content')).toHaveValue('unsaved content');
  expect(sync).toHaveBeenLastCalledWith(recovered);
});
