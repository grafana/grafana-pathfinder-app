import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

import type { RawContent } from '../../types/content.types';
import { testIds } from '../../constants/testIds';
import { ContentRenderer } from './content-renderer';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import { LEARN_HOME_URL, readLearnFixture } from '../../test-utils/learn-presentation-fixtures';
import { renderLearnHomeDirectoryHtml } from '../../docs-retrieval/content-fetcher/learn-home';

// The cover pages are published Learn unstyled.html files (SOURCES.json in the fixture directory names each URL).
// The journey wrapper is built here, so the presentation is checked without the Learn journey flag.

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

const COVER = {
  'cover-duration-only.unstyled.html': {
    url: 'https://grafana.com/docs/learning-hub/get-started-grafana-cloud/',
    title: 'Get started with Grafana Cloud',
    description: /^Learn how to get data flowing into your own Grafana Cloud stack/,
    meta: ['Duration', '25 min'],
  },
  'cover-duration-and-level.unstyled.html': {
    url: 'https://grafana.com/docs/learning-hub/which-grafana/',
    title: 'Which Grafana is right for you?',
    description: /^Understand your Grafana deployment options/,
    meta: ['Duration', '19 min', 'Level', 'Beginner'],
  },
};

function makeCover(
  fixture: keyof typeof COVER,
  overrides: { milestones?: boolean; type?: RawContent['type']; html?: string } = {}
): RawContent {
  const { url, title } = COVER[fixture];
  const milestones =
    overrides.milestones === false ? [] : [{ number: 1, title: 'Welcome', url: `${url}01-intro/`, isActive: false }];
  return {
    content: overrides.html ?? readLearnFixture(fixture),
    type: overrides.type ?? 'learning-journey',
    url,
    lastFetched: '2026-11-30T00:00:00.000Z',
    metadata: {
      title,
      learningJourney: { currentMilestone: 0, totalMilestones: milestones.length, milestones, baseUrl: url },
    },
  };
}

const renderCover = (content: RawContent) =>
  render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

describe('Learn journey cover presentation', () => {
  it.each(Object.keys(COVER) as Array<keyof typeof COVER>)('shows the title once, in the hero, for %s', (fixture) => {
    renderCover(makeCover(fixture));

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId(testIds.learningPaths.coverHero)).toHaveTextContent(COVER[fixture].title);
    expect(screen.getByTestId(testIds.learningPaths.tableOfContents)).toBeInTheDocument();
  });

  it.each(Object.keys(COVER) as Array<keyof typeof COVER>)(
    'keeps the cover description and renders the published dl as compact metadata rows for %s',
    (fixture) => {
      const { container } = renderCover(makeCover(fixture));

      expect(screen.getByText(COVER[fixture].description)).toBeInTheDocument();
      const dl = container.querySelector('dl.learn-cover-meta');
      expect(dl).toBeInTheDocument();
      expect(Array.from(dl!.querySelectorAll('dt, dd')).map((node) => node.textContent)).toEqual(COVER[fixture].meta);
    }
  );

  it('shows a published course title once when Details is open', () => {
    const fixture = 'cover-duration-only.unstyled.html';
    const { title, description } = COVER[fixture];
    render(<ContentRenderer fullPageOverview completion={UNTRACKED_COMPLETION} content={makeCover(fixture)} />);

    expect(within(screen.getByRole('tabpanel', { name: 'Outline' })).getByText('Welcome')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));

    const details = within(screen.getByRole('tabpanel', { name: 'Details' }));
    expect(details.getByText(description)).toBeVisible();
    expect(details.getByText('25 min')).toBeVisible();
    expect(screen.getAllByRole('heading', { name: title })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeVisible();
  });

  it('keeps the cover title when no table of contents replaces it', () => {
    renderCover(makeCover('cover-duration-only.unstyled.html', { milestones: false }));

    expect(screen.getByRole('heading', { level: 1, name: 'Get started with Grafana Cloud' })).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.learningPaths.coverHero)).not.toBeInTheDocument();
  });

  it('opens a Learn cover as a plain document today, with its heading and metadata row', () => {
    const { container } = renderCover(makeCover('cover-duration-and-level.unstyled.html', { type: 'single-doc' }));

    expect(screen.getAllByRole('heading', { level: 1, name: 'Which Grafana is right for you?' })).toHaveLength(1);
    expect(screen.queryByTestId(testIds.learningPaths.coverHero)).not.toBeInTheDocument();
    expect(container.querySelector('dl.learn-cover-meta')).toBeInTheDocument();
  });

  it('renders a cover with no metadata as readable content under the hero', () => {
    const { container } = renderCover(
      makeCover('cover-duration-only.unstyled.html', {
        html: '<article><h1>Get started with Grafana Cloud</h1><p>No metadata published.</p></article>',
      })
    );

    expect(screen.getByText('No metadata published.')).toBeInTheDocument();
    expect(container.querySelector('dl')).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('leaves a legacy learning-path cover heading exactly as before', () => {
    const url = 'https://grafana.com/docs/learning-paths/demo/';
    const content: RawContent = {
      ...makeCover('cover-duration-only.unstyled.html', { html: '<h1>Body heading</h1><p>Body</p>' }),
      url,
      metadata: {
        title: 'Demo',
        learningJourney: {
          currentMilestone: 0,
          totalMilestones: 1,
          milestones: [{ number: 1, title: 'Set up', url: `${url}set-up/`, isActive: false }],
          baseUrl: url,
        },
      },
    };

    renderCover(content);

    expect(screen.getByRole('heading', { level: 1, name: 'Body heading' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Demo' })).toBeInTheDocument();
  });
});

describe('Learn step callouts', () => {
  const stepUrl =
    'https://grafana.com/docs/learning-hub/intro-to-agent-observability/02-what-agent-observability-records/07-paths-into-agent-observability/';

  function renderStep(fixture: string, url = stepUrl) {
    return renderCover({
      content: readLearnFixture(fixture),
      type: 'single-doc',
      url,
      lastFetched: '2026-11-30T00:00:00.000Z',
      metadata: { title: 'Paths into Agent Observability' },
    });
  }

  it('renders Caution and Note as Alerts with their labels as titles', () => {
    const { container } = renderStep('step-caution-and-note.unstyled.html');

    const caution = container.querySelector('[data-learn-callout="caution"]');
    const note = container.querySelector('[data-learn-callout="note"]');
    expect(caution).toHaveAttribute('aria-label', 'Caution');
    expect(caution).toHaveTextContent(/Avoid exporting the same call/);
    expect(caution?.querySelector('[data-testid="data-testid Alert warning"]')).toBeInTheDocument();
    expect(note).toHaveAttribute('aria-label', 'Note');
    expect(note?.querySelector('[data-testid="data-testid Alert info"]')).toBeInTheDocument();
    expect(note?.querySelector('a')).toBeInTheDocument();
    expect(container.querySelector('blockquote')).not.toBeInTheDocument();
  });

  it('announces callouts as notes rather than as assertive alerts', () => {
    renderStep('step-caution-and-note.unstyled.html');

    expect(screen.getAllByRole('note')).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders the callouts when the fixture arrives wrapped as a JSON guide, as fetchContent delivers it', () => {
    const guide = {
      id: 'external-learn-step',
      title: 'Paths into Agent Observability',
      blocks: [{ type: 'html', content: readLearnFixture('step-caution-and-note.unstyled.html') }],
    };
    const { container } = renderCover({
      content: JSON.stringify(guide),
      type: 'single-doc',
      url: stepUrl,
      lastFetched: '2026-11-30T00:00:00.000Z',
      metadata: { title: guide.title },
    });

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(container.querySelector('[data-learn-callout="caution"]')).toBeInTheDocument();
  });

  it('keeps prompt examples and bold lead-ins as ordinary quotations', () => {
    for (const fixture of ['step-prompt-quotes.unstyled.html', 'step-bold-lead-in-tip.unstyled.html']) {
      const { container, unmount } = renderStep(fixture);

      expect(container.querySelector('[data-learn-callout]')).not.toBeInTheDocument();
      expect(container.querySelectorAll('blockquote').length).toBeGreaterThan(0);
      unmount();
    }
  });

  it('leaves the same markup alone outside Learn', () => {
    const { container } = renderStep('step-caution-and-note.unstyled.html', 'https://grafana.com/docs/grafana/latest/');

    expect(container.querySelector('[data-learn-callout]')).not.toBeInTheDocument();
    expect(container.querySelectorAll('blockquote')).toHaveLength(2);
  });
});

describe('Learn home directory', () => {
  const journey = (slug: string, title: string, description?: string, duration?: string) => ({
    title,
    url: `https://grafana.com/docs/learning-hub/${slug}/`,
    description,
    duration,
  });

  function renderHome(url = LEARN_HOME_URL) {
    const html = `<h1>Grafana Learn</h1>${renderLearnHomeDirectoryHtml([
      journey('one', 'First journey', 'Start here.', '25 min'),
      journey('two', 'Second journey'),
    ])}`;
    return renderCover({
      content: html,
      type: 'single-doc',
      url,
      lastFetched: '2026-11-30T00:00:00.000Z',
      metadata: { title: 'Grafana Learn' },
    });
  }

  it('lists each journey as a card inside an ordered list, linking to the journey', () => {
    const { container } = renderHome();

    const list = container.querySelector('ol');
    expect(list).toBeInTheDocument();
    const items = within(list as HTMLElement).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole('link', { name: 'First journey' })).toHaveAttribute(
      'href',
      'https://grafana.com/docs/learning-hub/one/'
    );
    expect(items[0]).toHaveTextContent('Start here.');
    expect(items[0]).toHaveTextContent('25 min');
    expect(within(items[1]!).getByRole('link', { name: 'Second journey' })).toBeInTheDocument();
    expect(screen.getAllByTestId('data-testid Card heading')).toHaveLength(2);
  });

  it('renders the duration as plain text outside Card.Meta so it stays inside the clickable card overlay', () => {
    renderHome();

    const duration = screen.getByText('25 min');
    expect(duration.tagName).toBe('P');
    expect(duration.closest('li')).toContainElement(screen.getByRole('link', { name: 'First journey' }));
    expect(duration.parentElement).toContainElement(screen.getByText('Start here.'));
    expect(duration.closest('ul')).toBeNull();
  });

  it('keeps the plain list outside the Learn home', () => {
    renderHome('https://grafana.com/docs/grafana/latest/');

    expect(screen.queryByTestId('data-testid Card heading')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'First journey' })).toBeInTheDocument();
  });
});
