import React from 'react';
import { render, screen } from '@testing-library/react';
import { createTheme, type GrafanaTheme2, ThemeContext } from '@grafana/data';
import { FloatingPathfinderLoading, FloatingPathfinderLoadingBar } from './FloatingPathfinderLoading';

describe('FloatingPathfinderLoading', () => {
  it('draws the header row over the loading row from the first frame, out of the accessibility tree', () => {
    render(<FloatingPathfinderLoading />);

    const status = screen.getByRole('status');
    const header = screen.getByTestId('floating-pathfinder-loading-header');
    expect(status).toContainElement(header);
    expect(header).toHaveAttribute('aria-hidden', 'true');
    // Only the label is announced; the spinner's well is decoration.
    expect(status).toHaveTextContent('Loading interactive learning');
    expect(status.querySelector('[aria-hidden] [class*="spinner"], [aria-hidden] svg, [aria-hidden] i')).not.toBeNull();
  });

  it('leaves the header out under a loaded header', () => {
    render(<FloatingPathfinderLoadingBar header={false} />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading interactive learning');
    expect(screen.queryByTestId('floating-pathfinder-loading-header')).not.toBeInTheDocument();
  });

  it('shows a failed load in the surface instead of the loading bar', () => {
    render(<FloatingPathfinderLoading error={<p>Unable to load interactive learning</p>} />);

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Unable to load interactive learning')).toBeInTheDocument();
  });

  it("paints the page fill on its surface, as the Assistant's floating surface does", () => {
    // The page fill under Grafana's visual refresh, where it differs from the panel fill.
    const theme = withPageFill('#090b0f');
    render(
      <ThemeContext.Provider value={theme}>
        <FloatingPathfinderLoading />
      </ThemeContext.Provider>
    );

    expect(screen.getByRole('status')).toHaveStyle({ backgroundColor: theme.colors.background.page });
  });
});

/** A dark theme whose page fill differs from its panel fill, as with Grafana's visual refresh. */
function withPageFill(page: string): GrafanaTheme2 {
  const base = createTheme({ colors: { mode: 'dark' } });
  return { ...base, colors: { ...base.colors, background: { ...base.colors.background, page } } };
}
