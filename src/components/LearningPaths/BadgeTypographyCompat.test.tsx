import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeContext } from '@grafana/data';

import { getPathsData } from '../../learning-paths';
import { typographyVariant } from '../../styles/typography-compat';
import { createPre13_3Theme } from '../../test-utils/pre-13-3-theme';
import type { EarnedBadge } from '../../types';
import { BadgeDetailCard } from './BadgeDetailCard';
import { BadgeMedallion } from './BadgeMedallion';
import { BadgeProgress } from './BadgeProgress';

jest.mock('../../learning-paths', () => ({ getPathsData: jest.fn() }));

const badge: EarnedBadge = {
  id: 'first-steps',
  title: 'First steps',
  description: 'Complete your first guide',
  icon: 'rocket',
  trigger: { type: 'guide-completed' },
  earnedAt: Date.now(),
};
const progress = { current: 1, total: 3, label: 'guides', percentage: 33 };

function renderOnPre13_3Host(ui: React.ReactElement) {
  return render(
    <MemoryRouter>
      <ThemeContext.Provider value={createPre13_3Theme()}>{ui}</ThemeContext.Provider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  jest.mocked(getPathsData).mockReturnValue({ paths: [], guideMetadata: {} });
});

it.each([
  ['small medallion', <BadgeMedallion key="sm" badge={badge} />],
  ['large medallion', <BadgeMedallion key="lg" badge={badge} size="lg" />],
  ['detail card', <BadgeDetailCard key="card" badge={badge} progress={progress} onClose={jest.fn()} />],
])('renders the %s on a host theme without the Grafana 13.3 typography variants', (_name, ui) => {
  expect(() => renderOnPre13_3Host(ui)).not.toThrow();
});

it('keeps the progress count at the small variant size on a host without it', () => {
  renderOnPre13_3Host(<BadgeProgress progress={progress} />);

  expect(getComputedStyle(screen.getByText('1/3')).fontSize).toBe(
    typographyVariant(createPre13_3Theme(), 'sm').fontSize
  );
});
