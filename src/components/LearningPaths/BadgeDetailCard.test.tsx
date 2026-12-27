import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { getPathsData } from '../../learning-paths';
import type { EarnedBadge } from '../../types';
import { testIds } from '../../constants/testIds';
import { panelModeManager } from '../../global-state/panel-mode';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { prepareGuideLaunch, type PreparedGuideLaunch } from '../docs-panel/utils/prepare-guide-launch';
import { BadgeDetailCard } from './BadgeDetailCard';

jest.mock('../../learning-paths', () => ({ getPathsData: jest.fn() }));
jest.mock('../docs-panel/utils/prepare-guide-launch', () => ({ prepareGuideLaunch: jest.fn() }));
jest.mock('../../global-state/panel-mode', () => ({
  panelModeManager: {
    getMode: jest.fn(() => 'sidebar'),
    setModeTransient: jest.fn(),
    setPendingGuide: jest.fn(),
    capturePriorPath: jest.fn(),
  },
}));
jest.mock('../../global-state/sidebar', () => ({
  sidebarState: {
    getIsSidebarMounted: jest.fn(() => false),
    setPendingOpenSource: jest.fn(),
    openSidebar: jest.fn(),
  },
}));
jest.mock('../../global-state/guide-launch', () => ({ guideLaunchStore: { stage: jest.fn(() => 'launch-key') } }));
jest.mock('../../global-state/link-interception', () => ({ linkInterceptionState: { addToQueue: jest.fn() } }));
jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));
jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  locationService: {
    push: jest.fn(),
    getLocation: () => ({ pathname: '/a/grafana-pathfinder-app', search: '', hash: '' }),
  },
}));

const badge: EarnedBadge = {
  id: 'penguin-wrangler',
  title: 'Penguin Wrangler',
  description: 'Complete the Linux path',
  icon: 'rocket',
  trigger: { type: 'path-completed', pathId: 'linux-server-integration' },
};

function setPath(url?: string) {
  jest.mocked(getPathsData).mockReturnValue({
    paths: [
      {
        id: 'linux-server-integration',
        title: 'Monitor a Linux server',
        description: '',
        guides: [],
        badgeId: badge.id,
        url,
      },
    ],
    guideMetadata: {},
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  setPath('https://grafana.com/docs/learning-paths/linux-server-integration/');
});

const PATH_URL = 'https://grafana.com/docs/learning-paths/linux-server-integration/';

function prepareAs(requiresGrafanaUi: boolean) {
  jest.mocked(prepareGuideLaunch).mockImplementation(async (url, { title, source }) => ({
    ok: true,
    launch: {
      url,
      title,
      source,
      requiresGrafanaUi,
      type: 'learning-journey',
      preparedContent: {} as PreparedGuideLaunch['preparedContent'],
    },
  }));
}

it('links to the exact required path', () => {
  render(<BadgeDetailCard badge={badge} progress={null} onClose={jest.fn()} />, { wrapper: MemoryRouter });

  const link = screen.getByRole('link', { name: 'Monitor a Linux server' });
  const destination = new URL(link.getAttribute('href')!, 'https://grafana.example');
  expect(destination.searchParams.get('doc')).toBe(PATH_URL);
  expect(destination.searchParams.get('type')).toBe('learning-journey');
  expect(destination.searchParams.get('panelMode')).toBe('sidebar');
});

it.each([
  [true, 'sidebar'],
  [false, 'fullscreen'],
] as const)(
  'opens the path by its content and closes the details (requires Grafana: %s)',
  async (requires, surface) => {
    prepareAs(requires);
    const close = jest.fn();
    render(<BadgeDetailCard badge={badge} progress={null} onClose={close} />, { wrapper: MemoryRouter });

    const link = screen.getByRole('link', { name: 'Monitor a Linux server' });
    fireEvent.click(link);
    fireEvent.click(link);

    await waitFor(() => expect(panelModeManager.setModeTransient).toHaveBeenCalledWith(surface));
    expect(close).toHaveBeenCalledTimes(1);
    expect(prepareGuideLaunch).toHaveBeenCalledTimes(1);
    expect(prepareGuideLaunch).toHaveBeenCalledWith(PATH_URL, {
      title: 'Monitor a Linux server',
      source: 'content_link',
    });
    expect(reportAppInteraction).toHaveBeenCalledWith(
      UserInteraction.GuideLaunchSurfaceChosen,
      expect.objectContaining({ surface, requires_grafana_ui: requires })
    );
  }
);

it('keeps the details open and says so when the path cannot be loaded', async () => {
  jest.mocked(prepareGuideLaunch).mockResolvedValue({ ok: false, error: 'nope', errorCode: 'fetch-failed' });
  const close = jest.fn();
  render(<BadgeDetailCard badge={badge} progress={null} onClose={close} />, { wrapper: MemoryRouter });

  fireEvent.click(screen.getByRole('link', { name: 'Monitor a Linux server' }));

  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  expect(panelModeManager.setModeTransient).not.toHaveBeenCalled();
});

it('does not open the path after the learner closes the details', async () => {
  prepareAs(false);
  render(<BadgeDetailCard badge={badge} progress={null} onClose={jest.fn()} />, { wrapper: MemoryRouter });

  fireEvent.click(screen.getByRole('link', { name: 'Monitor a Linux server' }));
  fireEvent.click(screen.getByTestId(testIds.learningPaths.badgesModalClose));
  await act(async () => {});

  expect(panelModeManager.setModeTransient).not.toHaveBeenCalled();
});

it.each([undefined, 'javascript:alert(1)', 'https://example.com/unrelated'])(
  'keeps the requirement readable without a link for an unavailable or disallowed destination (%s)',
  (url) => {
    setPath(url);
    render(<BadgeDetailCard badge={badge} progress={null} onClose={jest.fn()} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Complete all guides in the "Monitor a Linux server" learning path')).toBeInTheDocument();
  }
);

it('keeps streak requirements unlinked and shows the labelled progress section after the requirement', () => {
  render(
    <BadgeDetailCard
      badge={{ ...badge, trigger: { type: 'streak', days: 3 } }}
      progress={{ current: 1, total: 3, label: 'day streak', percentage: 33 }}
      onClose={jest.fn()}
    />
  );

  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.getByText('Maintain a 3-day learning streak')).toBeInTheDocument();
  expect(screen.getByText('1/3 day streak')).toBeInTheDocument();
  const requirement = screen.getByText('Requirement');
  const progressLabel = screen.getByText('Progress');
  const progressBar = screen.getByRole('progressbar');
  expect(requirement.compareDocumentPosition(progressLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(progressLabel.compareDocumentPosition(progressBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(progressBar.compareDocumentPosition(screen.getByText('33%')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
