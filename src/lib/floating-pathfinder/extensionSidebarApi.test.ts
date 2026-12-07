import { setExtensionSidebarApi } from '../extension-sidebar-placement';
import { fakeExtensionSidebarApi } from '../../test-utils/fake-extension-sidebar-api';
import { getExtensionSidebarAPI } from './extensionSidebarApi';

jest.mock('@grafana/runtime', () => ({ getAppEvents: () => ({ publish: jest.fn() }) }));

describe('getExtensionSidebarAPI', () => {
  afterEach(() => setExtensionSidebarApi(undefined));

  it('is null on a core that hands over no API, or one of a shape Pathfinder does not know', () => {
    expect(getExtensionSidebarAPI()).toBeNull();
    setExtensionSidebarApi({ canFloat: true });
    expect(getExtensionSidebarAPI()).toBeNull();
  });

  it("calls core's members", () => {
    const { api, collapse } = fakeExtensionSidebarApi();
    setExtensionSidebarApi(api);
    const sidebar = getExtensionSidebarAPI()!;

    expect(sidebar.canFloat()).toBe(true);
    expect(sidebar.canDragToFloat()).toBe(true);
    sidebar.setPresentation('floating');
    expect(api.setPresentation).toHaveBeenCalledWith('floating');

    const onCollapse = jest.fn();
    const stop = sidebar.subscribeToCollapse(onCollapse);
    collapse();
    expect(onCollapse).toHaveBeenCalledTimes(1);
    stop();
    collapse();
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it('reads members an older core lacks, or that throw, as unavailable', () => {
    setExtensionSidebarApi({
      canFloat: () => {
        throw new Error('flags not loaded');
      },
      setPresentation: jest.fn(),
    });
    const sidebar = getExtensionSidebarAPI()!;

    expect(sidebar.canFloat()).toBe(false);
    expect(sidebar.canDragToFloat()).toBe(false);
    expect(() => sidebar.subscribeToCollapse(jest.fn())()).not.toThrow();
  });
});
