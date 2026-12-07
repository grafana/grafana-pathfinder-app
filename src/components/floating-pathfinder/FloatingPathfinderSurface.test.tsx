import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createTheme, ThemeContext } from '@grafana/data';
import { setSidebarPresentation } from '../../lib/floating-pathfinder/floatingPathfinderStore';
import { setExtensionSidebarApi } from '../../lib/extension-sidebar-placement';
import { FloatingPanelEvents } from '../../lib/event-names';
import { fakeExtensionSidebarApi } from '../../test-utils/fake-extension-sidebar-api';
import { FloatingPathfinderSurface } from './FloatingPathfinderSurface';
import { useFloatingPathfinderSurface } from './FloatingPathfinderSurfaceContext';

jest.mock('@grafana/runtime', () => ({
  locationService: { push: jest.fn() },
  getAppEvents: () => ({ publish: jest.fn() }),
}));
jest.mock('../../interactive-engine', () => ({ getVisibleModalRects: () => [] }));
jest.mock('../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: { FloatingPanelMoved: 'floating_panel_moved' },
}));

function Guide() {
  const surface = useFloatingPathfinderSurface();
  return (
    <div>
      <h1>Tour of Grafana</h1>
      {surface && <button onClick={surface.minimize}>Minimize panel</button>}
    </div>
  );
}

const renderSurface = () =>
  render(
    <FloatingPathfinderSurface>
      <Guide />
    </FloatingPathfinderSurface>
  );
const surfaceOf = () =>
  screen.getByRole('heading', { name: 'Tour of Grafana', hidden: true }).closest('[data-panel-state]');

describe('FloatingPathfinderSurface', () => {
  let core: ReturnType<typeof fakeExtensionSidebarApi>;

  beforeEach(() => {
    core = fakeExtensionSidebarApi();
    setExtensionSidebarApi(core.api);
  });

  afterEach(() => {
    setExtensionSidebarApi(undefined);
    act(() => setSidebarPresentation('docked'));
  });

  it('adds nothing while docked, and offers no Minimize', () => {
    renderSurface();

    expect(surfaceOf()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Minimize panel' })).not.toBeInTheDocument();
  });

  it('draws the surface while core floats it, without remounting the guide', () => {
    const { container } = renderSurface();
    const heading = screen.getByRole('heading');

    act(() => setSidebarPresentation('floating'));

    expect(surfaceOf()).toHaveAttribute('data-panel-state', 'full');
    expect(screen.getByRole('heading')).toBe(heading);
    expect(container.firstElementChild).toContainElement(heading);
  });

  it('minimizes to the pill and keeps the guide mounted, then restores', () => {
    act(() => setSidebarPresentation('floating'));
    renderSurface();

    fireEvent.click(screen.getByRole('button', { name: 'Minimize panel' }));

    expect(surfaceOf()).toHaveAttribute('data-panel-state', 'minimized');
    expect(screen.getByRole('heading', { hidden: true })).toBeInTheDocument();
    // The floating panel's own pill; its click restores through the dodge session, as here.
    expect(screen.getByRole('button', { name: 'Restore floating panel' })).toBeInTheDocument();
    act(() => {
      document.dispatchEvent(new CustomEvent(FloatingPanelEvents.RestoreFull));
    });

    expect(surfaceOf()).toHaveAttribute('data-panel-state', 'full');
  });

  it("minimizes when core's collapse drag asks to, and listens only while there is something to collapse", () => {
    act(() => setSidebarPresentation('floating'));
    renderSurface();
    expect(core.collapseListenerCount()).toBe(1);

    act(() => core.collapse());

    expect(surfaceOf()).toHaveAttribute('data-panel-state', 'minimized');
    expect(core.collapseListenerCount()).toBe(0);
  });

  it("moves its own surface out of a highlight's way, not core's container, and back after", () => {
    act(() => setSidebarPresentation('floating'));
    renderSurface();
    const surface = surfaceOf() as HTMLElement;
    jest.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(600, 400, 300, 300));

    act(() => {
      document.dispatchEvent(new CustomEvent(FloatingPanelEvents.Dodge, { detail: { x: 20, y: 30 } }));
    });
    expect(surface.style.transform).toBe('translate(-580px, -370px)');

    act(() => {
      document.dispatchEvent(new CustomEvent(FloatingPanelEvents.RestorePosition, { detail: { x: 600, y: 400 } }));
    });
    expect(surface.style.transform).toBe('');
  });

  it("paints the page fill, as the Assistant's floating surface and its loading state do", () => {
    // A theme whose page fill differs from the panel fill, as with Grafana's visual refresh.
    const base = createTheme({ colors: { mode: 'dark' } });
    const theme = { ...base, colors: { ...base.colors, background: { ...base.colors.background, page: '#090b0f' } } };
    act(() => setSidebarPresentation('floating'));
    render(
      <ThemeContext.Provider value={theme}>
        <FloatingPathfinderSurface>
          <Guide />
        </FloatingPathfinderSurface>
      </ThemeContext.Provider>
    );

    expect(surfaceOf()).toHaveStyle({ backgroundColor: '#090b0f' });
  });
});
