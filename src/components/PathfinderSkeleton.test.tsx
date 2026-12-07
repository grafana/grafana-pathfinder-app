import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { createTheme, type GrafanaTheme2, ThemeContext } from '@grafana/data';
import { PathfinderSkeleton } from './PathfinderSkeleton';

const mockPublish = jest.fn();
jest.mock('@grafana/runtime', () => ({ getAppEvents: () => ({ publish: mockPublish }) }));
jest.mock('../lib/storage/extension-sidebar', () => ({
  clearPathfinderExtensionSidebarDocked: jest.fn(),
  isExtensionSidebarOwnedByOther: jest.fn(() => false),
}));

describe('PathfinderSkeleton', () => {
  it("sketches the sidebar's header and home page and says it is loading", () => {
    render(<PathfinderSkeleton reason="suspense" />);

    const skeleton = screen.getByTestId('pathfinder-skeleton-suspense');
    expect(screen.getByRole('status')).toHaveTextContent('Loading interactive learning');
    expect(skeleton).toContainElement(screen.getByRole('status'));
    // The placeholders are drawing only; the status and close are all a screen reader gets.
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('closes only Pathfinder from its header while loading', () => {
    const { clearPathfinderExtensionSidebarDocked } = jest.requireMock('../lib/storage/extension-sidebar');
    render(<PathfinderSkeleton reason="settings" />);

    fireEvent.click(screen.getByRole('button', { name: 'Close sidebar' }));

    expect(mockPublish).toHaveBeenCalledWith({
      type: 'close-extension-sidebar',
      payload: { pluginId: 'grafana-pathfinder-app' },
    });
    expect(clearPathfinderExtensionSidebarDocked).toHaveBeenCalled();
  });
});

describe('PathfinderSkeleton fill', () => {
  it("paints core's docked page fill, as the Assistant's skeleton does, not the panel fill", () => {
    // The page fill under Grafana's visual refresh, where it differs from the panel fill.
    const theme = withPageFill('#090b0f');
    render(
      <ThemeContext.Provider value={theme}>
        <PathfinderSkeleton reason="suspense" />
      </ThemeContext.Provider>
    );

    expect(screen.getByTestId('pathfinder-skeleton-suspense')).toHaveStyle({
      backgroundColor: theme.colors.background.page,
    });
  });
});

/** A dark theme whose page fill differs from its panel fill, as with Grafana's visual refresh. */
function withPageFill(page: string): GrafanaTheme2 {
  const base = createTheme({ colors: { mode: 'dark' } });
  return { ...base, colors: { ...base.colors, background: { ...base.colors.background, page } } };
}
