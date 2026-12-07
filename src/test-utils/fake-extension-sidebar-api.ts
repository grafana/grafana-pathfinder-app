/**
 * Test double for core's `extensionSidebar` restricted API, as a core with `grafana.extensionSidebarFloating` and
 * `grafana.extensionSidebarPlacements` hands it to Pathfinder. Pass `placements: false` for a core that floats but
 * has no placement members.
 */
export function fakeExtensionSidebarApi({
  placement = 'right',
  placements = true,
  canFloat = true,
}: { placement?: string; placements?: boolean; canFloat?: boolean } = {}) {
  const collapseListeners = new Set<() => void>();
  const api = {
    canFloat: jest.fn(() => canFloat),
    setPresentation: jest.fn(),
    subscribeToCollapse: jest.fn((listener: () => void) => {
      collapseListeners.add(listener);
      return () => collapseListeners.delete(listener);
    }),
    canDragToFloat: jest.fn(() => canFloat),
    ...(placements && {
      getPlacement: jest.fn(() => placement),
      setPlacement: jest.fn(),
      subscribeToPlacement: jest.fn(() => () => {}),
    }),
  };
  return {
    api,
    /** Core asking to collapse, after the user drags the floating sidebar to the bottom edge. */
    collapse: () => collapseListeners.forEach((listener) => listener()),
    collapseListenerCount: () => collapseListeners.size,
  };
}
