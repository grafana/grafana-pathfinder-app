import {
  getFloatingPathfinderState,
  isPathfinderFloating,
  keepFloatingAfterPopOut,
  markFloatedForPopOut,
  setSidebarPresentation,
} from './floatingPathfinderStore';

jest.mock('@grafana/runtime', () => ({ locationService: { push: jest.fn() } }));

describe('floatingPathfinderStore', () => {
  afterEach(() => setSidebarPresentation('docked'));

  it("mirrors core's presentation", () => {
    setSidebarPresentation('floating');
    expect(getFloatingPathfinderState().presentation).toBe('floating');
    expect(isPathfinderFloating(false)).toBe(true);
    // Popped out, Pathfinder fills its window as the docked sidebar does.
    expect(isPathfinderFloating(true)).toBe(false);
  });

  it('is not a floating surface while core floats only to free the page for a pop-out', () => {
    markFloatedForPopOut();
    setSidebarPresentation('floating');
    expect(isPathfinderFloating(false)).toBe(false);

    // Docking ends it.
    setSidebarPresentation('docked');
    expect(getFloatingPathfinderState().floatedForPopOut).toBe(false);
  });

  it('keeps floating that the user chose while popped out', () => {
    markFloatedForPopOut();
    setSidebarPresentation('floating');
    keepFloatingAfterPopOut();
    expect(isPathfinderFloating(false)).toBe(true);
  });
});
