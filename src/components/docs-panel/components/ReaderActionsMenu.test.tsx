import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { testIds } from '../../../constants/testIds';
import { usePanelModeControls } from '../../../global-state/use-panel-mode';
import { ReaderActionsMenu } from './ReaderActionsMenu';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

jest.mock('../../../global-state/use-panel-mode', () => ({
  usePanelModeControls: jest.fn(),
}));

const controls = (panelMode: 'sidebar' | 'floating' | 'fullscreen') => {
  const handleTogglePanelMode = jest.fn();
  const handleGoFullScreen = jest.fn();
  jest.mocked(usePanelModeControls).mockReturnValue({ panelMode, handleTogglePanelMode, handleGoFullScreen });
  return { handleTogglePanelMode, handleGoFullScreen };
};

const openMenu = () => fireEvent.click(screen.getByTestId(testIds.docsPanel.milestoneMoreActionsButton));

describe('ReaderActionsMenu', () => {
  it('floats the guide from the docked sidebar', () => {
    const { handleTogglePanelMode } = controls('sidebar');
    render(<ReaderActionsMenu />);
    openMenu();

    const item = screen.getByTestId(testIds.docsPanel.popOutButton);
    expect(item).toHaveTextContent('Floating');
    expect(screen.getByRole('menuitem', { name: 'Floating' })).toBe(item);
    expect(screen.queryByText('Pop out')).not.toBeInTheDocument();

    fireEvent.click(item);
    expect(handleTogglePanelMode).toHaveBeenCalledTimes(1);
  });

  it.each(['floating'] as const)('docks the guide back from %s', (mode) => {
    const { handleTogglePanelMode } = controls(mode);
    render(<ReaderActionsMenu />);
    openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Dock guide' }));
    expect(handleTogglePanelMode).toHaveBeenCalledTimes(1);
  });

  it('opens full screen, except when already there', () => {
    const { handleGoFullScreen } = controls('sidebar');
    const { unmount } = render(<ReaderActionsMenu />);
    openMenu();
    fireEvent.click(screen.getByTestId(testIds.docsPanel.fullScreenButton));
    expect(handleGoFullScreen).toHaveBeenCalledTimes(1);
    unmount();

    controls('fullscreen');
    render(<ReaderActionsMenu />);
    openMenu();
    expect(screen.queryByTestId(testIds.docsPanel.fullScreenButton)).not.toBeInTheDocument();
  });

  it('leaves the layout items out where the surface shows its own', () => {
    controls('sidebar');
    const onReset = jest.fn();
    render(<ReaderActionsMenu onReset={onReset} showPanelModeActions={false} />);
    openMenu();

    expect(screen.queryByTestId(testIds.docsPanel.popOutButton)).not.toBeInTheDocument();
    expect(screen.queryByTestId(testIds.docsPanel.fullScreenButton)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(testIds.docsPanel.resetGuideButton));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
