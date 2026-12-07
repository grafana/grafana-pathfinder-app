import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Dropdown, Menu } from '@grafana/ui';
import {
  keepFloatingAfterPopOut,
  setSidebarPresentation,
} from '../../../lib/floating-pathfinder/floatingPathfinderStore';
import { closePopOut, getPopOutWindow, popOutPathfinder } from '../../../lib/floating-pathfinder/popOut/popOutStore';
import { setExtensionSidebarApi } from '../../../lib/extension-sidebar-placement';
import { fakeExtensionSidebarApi } from '../../../test-utils/fake-extension-sidebar-api';
import { installFakePictureInPicture } from '../../../test-utils/fake-picture-in-picture';
import { PathfinderPopOutHost } from './PathfinderPopOutHost';

jest.mock('@grafana/runtime', () => ({
  locationService: { push: jest.fn() },
  getAppEvents: () => ({ publish: jest.fn() }),
}));

function Guide() {
  return (
    <div>
      <h1>Tour of Grafana</h1>
      <Dropdown overlay={<Menu>{<Menu.Item label="Reset guide" />}</Menu>}>
        <button>More actions</button>
      </Dropdown>
    </div>
  );
}

describe('PathfinderPopOutHost', () => {
  let pip: ReturnType<typeof installFakePictureInPicture>;
  let core: ReturnType<typeof fakeExtensionSidebarApi>;

  beforeEach(() => {
    pip = installFakePictureInPicture();
    core = fakeExtensionSidebarApi();
    setExtensionSidebarApi(core.api);
  });

  afterEach(() => {
    closePopOut();
    pip.uninstall();
    setExtensionSidebarApi(undefined);
    setSidebarPresentation('docked');
  });

  const popOut = async () => {
    await act(async () => {
      await popOutPathfinder();
    });
    return within(getPopOutWindow()!.document.body);
  };

  it('renders the sidebar in the tab until it pops out, then in the window, menus included', async () => {
    render(
      <PathfinderPopOutHost>
        <Guide />
      </PathfinderPopOutHost>
    );
    expect(screen.getByRole('heading', { name: 'Tour of Grafana' })).toBeInTheDocument();

    const windowBody = await popOut();
    expect(await windowBody.findByRole('heading', { name: 'Tour of Grafana' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Tour of Grafana' })).not.toBeInTheDocument();

    fireEvent.click(windowBody.getByRole('button', { name: 'More actions' }));
    expect(await windowBody.findByRole('menuitem', { name: 'Reset guide' })).toBeInTheDocument();
  });

  it('floats the docked slot empty while popped out and docks it back when the window closes', async () => {
    render(
      <PathfinderPopOutHost>
        <Guide />
      </PathfinderPopOutHost>
    );

    await popOut();
    expect(core.api.setPresentation).toHaveBeenLastCalledWith('floating');

    act(() => getPopOutWindow()!.close());
    expect(core.api.setPresentation).toHaveBeenLastCalledWith('docked');
    expect(screen.getByRole('heading', { name: 'Tour of Grafana' })).toBeInTheDocument();
  });

  it('leaves a floating sidebar floating', async () => {
    setSidebarPresentation('floating');
    render(
      <PathfinderPopOutHost>
        <Guide />
      </PathfinderPopOutHost>
    );

    await popOut();
    act(() => getPopOutWindow()!.close());
    expect(core.api.setPresentation).not.toHaveBeenCalled();
  });

  it('keeps floating the user chose while popped out', async () => {
    render(
      <PathfinderPopOutHost>
        <Guide />
      </PathfinderPopOutHost>
    );

    await popOut();
    setSidebarPresentation('floating');
    keepFloatingAfterPopOut();
    act(() => getPopOutWindow()!.close());
    expect(core.api.setPresentation).not.toHaveBeenCalledWith('docked');
  });

  it('closes the window when Pathfinder closes', async () => {
    const { unmount } = render(
      <PathfinderPopOutHost>
        <Guide />
      </PathfinderPopOutHost>
    );

    await popOut();
    unmount();
    expect(getPopOutWindow()).toBeNull();
  });
});
