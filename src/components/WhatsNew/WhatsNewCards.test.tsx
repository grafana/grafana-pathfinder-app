import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { testIds } from '../../constants/testIds';
import { UserInteraction } from '../../lib/analytics';
import { resetWhatsNewFeedForTests } from '../../lib/whats-new/feed';
import { readWhatsNewState, resetWhatsNewStateForTests } from '../../lib/whats-new/state';
import { WhatsNewCards, clearWhatsNewImpressionsForTests } from './WhatsNewCards';

let flagEnabled = true;
jest.mock('../../utils/whats-new-enablement', () => ({
  isWhatsNewEnabled: () => flagEnabled,
}));

const mockReportAppInteraction = jest.fn();
jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: (...args: unknown[]) => mockReportAppInteraction(...args),
}));

const GUIDED_GUID = 'https://grafana.com/whats-new/2026-12-01-cross-dashboard-variables-are-now-generally-available';
const DOCS_URL =
  'https://grafana.com/docs/grafana/latest/visualizations/dashboards/variables/cross-dashboard-variables/';
const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

function feedEntry(guid: string, days: number, overrides: Record<string, unknown> = {}) {
  return {
    guid,
    title: `Title ${guid.split('/').pop()}`,
    description: `<p>About ${guid.split('/').pop()}</p>`,
    release_date: daysAgo(days),
    tags: ['Dashboards and visualizations'],
    documentation_urls: [],
    ...overrides,
  };
}

const FEED = [
  feedEntry(GUIDED_GUID, 1, { title: 'Cross-dashboard variables', documentation_urls: [{ url: DOCS_URL }] }),
  feedEntry('https://grafana.com/whats-new/second', 2),
  feedEntry('https://grafana.com/whats-new/third', 3),
  feedEntry('https://grafana.com/whats-new/fourth', 4),
  feedEntry('https://grafana.com/whats-new/alerting', 1, { tags: ['Alerting'] }),
];

const fetchMock = jest.fn();

function serveFeed(feed: unknown = FEED) {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => feed });
}

function renderCards(currentPath = '/dashboards') {
  const onOpenDocsPage = jest.fn();
  const view = render(<WhatsNewCards currentPath={currentPath} onOpenDocsPage={onOpenDocsPage} />);
  return { onOpenDocsPage, ...view };
}

function eventsOf(type: UserInteraction) {
  return mockReportAppInteraction.mock.calls.filter(([name]) => name === type).map(([, properties]) => properties);
}

describe('WhatsNewCards', () => {
  beforeEach(() => {
    flagEnabled = true;
    localStorage.clear();
    sessionStorage.clear();
    resetWhatsNewFeedForTests();
    resetWhatsNewStateForTests();
    clearWhatsNewImpressionsForTests();
    mockReportAppInteraction.mockReset();
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  it('renders nothing and never fetches while the flag is off', async () => {
    flagEnabled = false;
    serveFeed();
    renderCards();

    await waitFor(() => expect(screen.queryByTestId(testIds.contextPanel.whatsNew)).not.toBeInTheDocument());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the three newest entries for the page area with their plain-text description', async () => {
    serveFeed();
    renderCards();

    expect(await screen.findAllByTestId(testIds.contextPanel.whatsNewCard)).toHaveLength(3);
    expect(screen.getByText('Cross-dashboard variables')).toBeInTheDocument();
    expect(screen.getByText('About second')).toBeInTheDocument();
    expect(screen.getByText('Title third')).toBeInTheDocument();
    expect(screen.queryByText('Title fourth')).not.toBeInTheDocument();
    expect(screen.queryByText('Title alerting')).not.toBeInTheDocument();
  });

  it('adds a fourth card for the newest guided entry when none of the three newest has a guide', async () => {
    serveFeed([
      feedEntry('https://grafana.com/whats-new/first', 1),
      feedEntry('https://grafana.com/whats-new/second', 2),
      feedEntry('https://grafana.com/whats-new/third', 3),
      feedEntry('https://grafana.com/whats-new/fourth', 4),
      feedEntry(GUIDED_GUID, 5, { title: 'Cross-dashboard variables' }),
    ]);
    renderCards();

    const cards = await screen.findAllByTestId(testIds.contextPanel.whatsNewCard);
    expect(cards).toHaveLength(4);
    expect(cards[3]).toHaveTextContent('Cross-dashboard variables');
    expect(screen.queryByText('Title fourth')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /try it/i })).toHaveLength(1);
  });

  it('renders nothing on a page outside every mapped area', async () => {
    serveFeed();
    renderCards('/explore');

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId(testIds.contextPanel.whatsNew)).not.toBeInTheDocument();
  });

  it('renders nothing when the feed is unavailable', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderCards();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId(testIds.contextPanel.whatsNew)).not.toBeInTheDocument();
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });

  it('offers Read only when the entry has a docs URL, and opens it through the docs path', async () => {
    serveFeed();
    const { onOpenDocsPage } = renderCards();

    const readButtons = await screen.findAllByRole('button', { name: /read/i });
    expect(readButtons).toHaveLength(1);
    fireEvent.click(readButtons[0]!);

    expect(onOpenDocsPage).toHaveBeenCalledWith(DOCS_URL, 'Cross-dashboard variables', {
      launchSource: 'whats_new_card',
    });
    expect(eventsOf(UserInteraction.WhatsNewReadClick)).toEqual([
      expect.objectContaining({ entry_id: GUIDED_GUID, content_url: DOCS_URL, area: 'dashboards' }),
    ]);
    expect(eventsOf(UserInteraction.OpenResourceClick)).toEqual([
      expect.objectContaining({
        content_url: DOCS_URL,
        content_type: 'docs',
        interaction_location: 'whats_new_card',
      }),
    ]);
  });

  it('offers Try it only for the entry mapped to a guide, and opens that guide', async () => {
    serveFeed();
    const { onOpenDocsPage } = renderCards();

    const tryButtons = await screen.findAllByRole('button', { name: /try it/i });
    expect(tryButtons).toHaveLength(1);
    fireEvent.click(tryButtons[0]!);

    expect(onOpenDocsPage).toHaveBeenCalledWith(
      'bundled:whats-new-cross-dashboard-variables/content.json',
      'Create a cross-dashboard variable',
      { launchSource: 'whats_new_card' }
    );
    expect(eventsOf(UserInteraction.WhatsNewTryItClick)).toEqual([
      expect.objectContaining({ entry_id: GUIDED_GUID, has_guide: true }),
    ]);
    expect(eventsOf(UserInteraction.OpenResourceClick)).toEqual([
      expect.objectContaining({ content_type: 'interactive_guide', interaction_location: 'whats_new_card' }),
    ]);
  });

  it('reports one impression per entry per page load and records the entries as seen', async () => {
    serveFeed();
    const first = renderCards();
    await screen.findAllByTestId(testIds.contextPanel.whatsNewCard);
    first.unmount();
    renderCards();
    await screen.findAllByTestId(testIds.contextPanel.whatsNewCard);

    const impressions = eventsOf(UserInteraction.WhatsNewCardShown);
    expect(impressions.map((properties) => properties.entry_id)).toEqual([
      GUIDED_GUID,
      'https://grafana.com/whats-new/second',
      'https://grafana.com/whats-new/third',
    ]);
    expect(impressions[0]).toEqual({
      entry_id: GUIDED_GUID,
      content_title: 'Cross-dashboard variables',
      area: 'dashboards',
      has_guide: true,
      interaction_location: 'whats_new_card',
    });
    expect(Object.keys(readWhatsNewState().seen)).toHaveLength(3);
  });

  it('hides a dismissed card, keeps it hidden after a remount, and backfills the next entry', async () => {
    serveFeed();
    const first = renderCards();

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss: Cross-dashboard variables' }));

    expect(screen.queryByText('Cross-dashboard variables')).not.toBeInTheDocument();
    expect(screen.getByText('Title fourth')).toBeInTheDocument();
    expect(eventsOf(UserInteraction.WhatsNewCardDismissed)).toEqual([
      expect.objectContaining({ entry_id: GUIDED_GUID }),
    ]);

    first.unmount();
    renderCards();
    await screen.findAllByTestId(testIds.contextPanel.whatsNewCard);
    expect(screen.queryByText('Cross-dashboard variables')).not.toBeInTheDocument();
  });
});
