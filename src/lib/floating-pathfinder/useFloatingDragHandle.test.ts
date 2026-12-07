import { renderHook } from '@testing-library/react';
import { setExtensionSidebarApi } from '../extension-sidebar-placement';
import { fakeExtensionSidebarApi } from '../../test-utils/fake-extension-sidebar-api';
import { setSidebarPresentation } from './floatingPathfinderStore';
import { useFloatingDragHandle } from './useFloatingDragHandle';

jest.mock('@grafana/runtime', () => ({
  locationService: { push: jest.fn() },
  getAppEvents: () => ({ publish: jest.fn() }),
}));

const DOCKED = { 'data-extension-floating-drag-handle': '', 'aria-hidden': true };
const FLOATING = { 'data-extension-floating-drag-handle': '', role: 'button', tabIndex: 0, 'aria-label': 'Move guide' };

describe('useFloatingDragHandle', () => {
  afterEach(() => {
    setExtensionSidebarApi(undefined);
    setSidebarPresentation('docked');
  });

  it('marks nothing on a core without the drag', () => {
    expect(renderHook(() => useFloatingDragHandle()).result.current).toBeNull();
  });

  it('gives the docked header a pointer-only drag area where core drags the sidebar', () => {
    setExtensionSidebarApi(fakeExtensionSidebarApi().api);
    expect(renderHook(() => useFloatingDragHandle()).result.current).toEqual(DOCKED);
  });

  it('drags between edges even where core cannot float the sidebar', () => {
    setExtensionSidebarApi(fakeExtensionSidebarApi({ canFloat: false }).api);
    expect(renderHook(() => useFloatingDragHandle()).result.current).toEqual(DOCKED);
  });

  it('makes the floating drag area a keyboard control', () => {
    setExtensionSidebarApi(fakeExtensionSidebarApi({ canFloat: true, placements: false }).api);
    setSidebarPresentation('floating');
    expect(renderHook(() => useFloatingDragHandle()).result.current).toEqual(FLOATING);
  });
});
