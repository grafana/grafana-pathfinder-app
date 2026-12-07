import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { closePopOut } from '../../lib/floating-pathfinder/popOut/popOutStore';
import { setExtensionSidebarApi } from '../../lib/extension-sidebar-placement';
import { fakeExtensionSidebarApi } from '../../test-utils/fake-extension-sidebar-api';
import { installFakePictureInPicture } from '../../test-utils/fake-picture-in-picture';
import { LayoutMenuButton } from './LayoutMenuButton';

jest.mock('@grafana/runtime', () => ({
  getAppEvents: () => ({ publish: jest.fn() }),
  locationService: { push: jest.fn() },
}));

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

const mockGetMode = jest.fn(() => 'sidebar');
jest.mock('../../global-state/panel-mode', () => ({
  panelModeManager: { getMode: () => mockGetMode() },
}));

const openMenu = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Change layout' }));
  return screen.findAllByRole('menuitemradio');
};
const labels = (items: HTMLElement[]) => items.map((item) => item.textContent);
const item = (name: string) => screen.getByRole('menuitemradio', { name });

describe('LayoutMenuButton', () => {
  afterEach(() => {
    setExtensionSidebarApi(undefined);
    closePopOut();
    mockGetMode.mockReturnValue('sidebar');
  });

  it('shows the existing control on a core that can neither place nor float the sidebar', () => {
    render(<LayoutMenuButton mode="sidebar" canFloat fallback={<button>Floating</button>} />);

    expect(screen.getByRole('button', { name: 'Floating' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change layout' })).not.toBeInTheDocument();
  });

  describe('on a core that places and floats the sidebar', () => {
    it("offers the Assistant's layouts, with the current one checked", async () => {
      setExtensionSidebarApi(fakeExtensionSidebarApi({ placement: 'right' }).api);
      render(<LayoutMenuButton mode="sidebar" canFloat={false} />);

      // Core floats the whole sidebar, so Floating needs no guide.
      expect(labels(await openMenu())).toEqual(['Left', 'Right', 'Bottom', 'Floating']);
      expect(item('Right')).toHaveAttribute('aria-checked', 'true');
      expect(item('Floating')).toHaveAttribute('aria-checked', 'false');
    });

    it('checks Floating while core floats the sidebar', async () => {
      setExtensionSidebarApi(fakeExtensionSidebarApi({ placement: 'floating' }).api);
      render(<LayoutMenuButton mode="sidebar" canFloat />);

      await openMenu();
      expect(item('Floating')).toHaveAttribute('aria-checked', 'true');
    });

    it('moves the sidebar to the chosen edge', async () => {
      const { api } = fakeExtensionSidebarApi();
      setExtensionSidebarApi(api);
      render(<LayoutMenuButton mode="sidebar" canFloat />);

      await openMenu();
      fireEvent.click(item('Bottom'));

      expect(api.setPlacement).toHaveBeenCalledWith('bottom');
    });

    it("floats the sidebar in core, as the Assistant's does", async () => {
      const { api } = fakeExtensionSidebarApi();
      setExtensionSidebarApi(api);
      const legacyFloat = jest.fn();
      document.addEventListener('pathfinder-request-pop-out', legacyFloat);
      render(<LayoutMenuButton mode="sidebar" canFloat />);

      await openMenu();
      fireEvent.click(item('Floating'));

      expect(api.setPresentation).toHaveBeenCalledWith('floating');
      expect(legacyFloat).not.toHaveBeenCalled();
      document.removeEventListener('pathfinder-request-pop-out', legacyFloat);
    });

    it('docks the floating panel on the chosen edge, placing it before the guide docks', async () => {
      const { api } = fakeExtensionSidebarApi();
      setExtensionSidebarApi(api);
      mockGetMode.mockReturnValue('floating');
      const onDock = jest.fn(() => expect(api.setPlacement).toHaveBeenCalledWith('left'));
      render(<LayoutMenuButton mode="floating" canFloat onDock={onDock} />);

      await openMenu();
      fireEvent.click(item('Left'));

      expect(onDock).toHaveBeenCalledTimes(1);
    });

    it('floats from full screen by returning to the sidebar, which core opens floating', async () => {
      const { api } = fakeExtensionSidebarApi();
      setExtensionSidebarApi(api);
      mockGetMode.mockReturnValue('fullscreen');
      const dockRequests = jest.fn();
      document.addEventListener('pathfinder-request-dock', dockRequests);
      render(<LayoutMenuButton mode="fullscreen" canFloat />);

      await openMenu();
      fireEvent.click(item('Floating'));

      expect(api.setPresentation).toHaveBeenCalledWith('floating');
      expect(dockRequests).toHaveBeenCalledTimes(1);
      document.removeEventListener('pathfinder-request-dock', dockRequests);
    });

    describe('in a browser that can pop out', () => {
      let pip: ReturnType<typeof installFakePictureInPicture>;
      beforeEach(() => {
        pip = installFakePictureInPicture();
      });
      afterEach(() => pip.uninstall());

      it('pops the sidebar out into a window', async () => {
        setExtensionSidebarApi(fakeExtensionSidebarApi().api);
        render(<LayoutMenuButton mode="sidebar" canFloat />);

        expect(labels(await openMenu())).toEqual(['Left', 'Right', 'Bottom', 'Floating', 'Pop out']);
        fireEvent.click(item('Pop out'));

        await waitFor(() => expect(pip.requestWindow).toHaveBeenCalledTimes(1));
      });

      it('offers Pop out only from the sidebar', async () => {
        setExtensionSidebarApi(fakeExtensionSidebarApi().api);
        mockGetMode.mockReturnValue('fullscreen');
        render(<LayoutMenuButton mode="fullscreen" canFloat />);

        expect(labels(await openMenu())).not.toContain('Pop out');
      });
    });
  });

  it('offers Dock and Floating on a core that floats but cannot place the sidebar', async () => {
    const { api } = fakeExtensionSidebarApi({ placements: false });
    setExtensionSidebarApi(api);
    render(<LayoutMenuButton mode="sidebar" canFloat />);

    expect(labels(await openMenu())).toEqual(['Dock', 'Floating']);
    expect(item('Dock')).toHaveAttribute('aria-checked', 'true');
  });
});
