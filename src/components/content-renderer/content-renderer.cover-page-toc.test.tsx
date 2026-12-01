import React from 'react';
import { createTheme, ThemeContext } from '@grafana/data';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import type { RawContent } from '../../types/content.types';
import type { LearningProgress } from '../../types/learning-paths.types';
import { testIds } from '../../constants/testIds';
import { StorageEvents } from '../../lib/event-names';
import { learningProgressStorage } from '../../lib/user-storage';
import { ContentRenderer } from './content-renderer';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    vars ? fallback.replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key])) : fallback,
}));

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  Link: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
  TextLink: ({
    children,
    inline: _inline,
    variant: _variant,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { inline?: boolean; variant?: string }) => (
    <a {...props}>{children}</a>
  ),
}));

const baseUrl = 'https://grafana.com/docs/learning-paths/demo';
const milestones = [{ number: 1, title: 'Set up', duration: '', url: `${baseUrl}/set-up/`, isActive: false }];

function makeContent(overrides: Partial<RawContent> = {}): RawContent {
  return {
    content: '<p>Body</p>',
    type: 'learning-journey',
    url: baseUrl,
    lastFetched: '2026-07-31T00:00:00.000Z',
    metadata: {
      title: 'Demo',
      learningJourney: {
        currentMilestone: 0,
        totalMilestones: milestones.length,
        milestones,
        baseUrl,
      },
    },
    ...overrides,
  };
}

describe('ContentRenderer cover-page table of contents', () => {
  it('renders on a learning journey cover with milestones', () => {
    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={makeContent()} />);

    expect(screen.getByTestId(testIds.learningPaths.tableOfContents)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'About this path' })).not.toBeInTheDocument();
  });

  it('introduces the authored body after the full-page module list', () => {
    const content = makeContent({
      content: '<div><h2 id="expect">What to expect</h2><p>Body</p><h3>More detail</h3></div>',
    });
    render(<ContentRenderer fullPageOverview completion={UNTRACKED_COMPLETION} content={content} />);

    const toc = screen.getByTestId(testIds.learningPaths.tableOfContents);
    expect(screen.getByRole('tab', { name: 'Outline' })).toHaveAttribute('aria-selected', 'true');
    expect(toc).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'About this path' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    const heading = screen.getByRole('heading', { level: 2, name: 'About this path' });
    expect(toc).not.toBeVisible();
    expect(heading.compareDocumentPosition(screen.getByText('Body')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'What to expect' })).toHaveAttribute('id', 'expect');
    expect(screen.getByRole('heading', { level: 4, name: 'More detail' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Outline' }));
    expect(toc).toBeVisible();
  });

  it.each([false, true])('preserves course typography with newer theme tokens: %s', async (hasNewTokens) => {
    const theme = createTheme({
      typography: {
        xxl: { fontSize: 32 },
        xl: { fontSize: 26 },
        lg: { fontSize: 24 },
        md: { fontSize: 20 },
        base: { fontSize: 16 },
        sm: { fontSize: 14 },
      },
    });
    if (!hasNewTokens) {
      for (const token of ['xxl', 'xl', 'lg', 'md', 'base', 'sm']) {
        Reflect.deleteProperty(theme.typography, token);
      }
    }
    const content = makeContent({
      content: '<div><h2>What to expect</h2><p>Body</p><h3>More detail</h3></div>',
      metadata: {
        ...makeContent().metadata,
        packageManifest: { id: 'drilldown-metrics', type: 'path', category: 'visualization' },
      },
    });
    const expectedSize = (newSize: number, fallbackSize: number) =>
      theme.typography.pxToRem(hasNewTokens ? newSize : fallbackSize);

    await act(async () => {
      render(
        <ThemeContext.Provider value={theme}>
          <ContentRenderer fullPageOverview completion={UNTRACKED_COMPLETION} content={content} />
        </ThemeContext.Provider>
      );
    });

    expect(getComputedStyle(screen.getByRole('heading', { name: 'Demo' })).fontSize).toBe(expectedSize(32, 28));
    expect(getComputedStyle(screen.getByText('Set up')).fontSize).toBe(expectedSize(16, 14));
    expect(getComputedStyle(screen.getByText('Dashboards')).fontSize).toBe(expectedSize(14, 12));
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    for (const [name, newSize, fallbackSize] of [
      ['About this path', 26, 24],
      ['What to expect', 24, 22],
      ['More detail', 20, 18],
    ] as const) {
      expect(getComputedStyle(screen.getByRole('heading', { name })).fontSize).toBe(
        expectedSize(newSize, fallbackSize)
      );
    }
    fireEvent.click(screen.getByRole('button', { name: 'Metric Miner' }));
    expect(getComputedStyle(screen.getByRole('heading', { name: 'Metric Miner' })).fontSize).toBe(expectedSize(20, 18));
  });

  it('disables Details when a path has an empty cover body', () => {
    const content = makeContent({
      isNativeJson: true,
      content: JSON.stringify({
        id: 'demo',
        title: 'Demo',
        blocks: [{ type: 'html', content: '<div><p>&nbsp;</p></div>' }],
      }),
    });

    render(<ContentRenderer fullPageOverview completion={UNTRACKED_COMPLETION} content={content} />);

    const details = screen.getByRole('tab', { name: 'Details' });
    expect(details).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(details);
    expect(screen.getByRole('tab', { name: 'Outline' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId(testIds.learningPaths.tableOfContents)).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'About this path' })).not.toBeInTheDocument();
  });

  it('lists badge icons after the authored body and updates their shared details', async () => {
    const learningProgress: LearningProgress = {
      completedGuides: [],
      earnedBadges: [],
      streakDays: 0,
      lastActivityDate: '',
      pendingCelebrations: [],
    };
    const getProgress = jest.spyOn(learningProgressStorage, 'get').mockResolvedValue(learningProgress);
    try {
      const content = makeContent({
        content: '<p>Authored body</p>',
        metadata: { ...makeContent().metadata, packageManifest: { id: 'drilldown-metrics', type: 'path' } },
      });
      render(<ContentRenderer fullPageOverview completion={UNTRACKED_COMPLETION} content={content} />);

      fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
      const heading = screen.getByRole('heading', { level: 3, name: 'Badges you can earn' });
      const body = screen.getByText('Authored body');
      const badge = screen.getByRole('button', { name: 'Metric Miner' });
      expect(body.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(heading.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(badge).not.toHaveTextContent('Metric Miner');
      fireEvent.click(badge);
      const details = screen.getByTestId(testIds.learningPaths.badgesModal);
      expect(await within(details).findByText('🔒 Locked')).toBeInTheDocument();
      expect(within(details).getByText('Requirement')).toBeInTheDocument();

      getProgress.mockResolvedValue({
        ...learningProgress,
        earnedBadges: [{ id: 'metric-miner', earnedAt: Date.UTC(2026, 10, 11, 12) }],
      });
      act(() => window.dispatchEvent(new CustomEvent(StorageEvents.LearningProgressUpdated)));
      expect(await within(details).findByText('✨ Unlocked')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId(testIds.learningPaths.badgesModalClose));
      expect(screen.queryByTestId(testIds.learningPaths.badgesModal)).not.toBeInTheDocument();
    } finally {
      getProgress.mockRestore();
    }
  });

  it('shows a badge section below the module list when there is no authored body', async () => {
    const content = makeContent({
      content: '<div></div>',
      metadata: {
        ...makeContent().metadata,
        packageManifest: { id: 'drilldown-metrics', type: 'path', estimatedMinutes: 15 },
      },
    });
    await act(async () => {
      render(<ContentRenderer fullPageOverview completion={UNTRACKED_COMPLETION} content={content} />);
    });

    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-disabled', 'true');
    const modules = screen.getByRole('tabpanel', { name: 'Outline' });
    expect(within(modules).getByRole('heading', { level: 2, name: 'Badges you can earn' })).toBeVisible();
    expect(within(screen.getByTestId(testIds.learningPaths.coverHero)).getByText('15 min')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'About this path' })).not.toBeInTheDocument();
  });

  it.each([false, true])(
    'places full-page prerequisites below the introduction for native JSON: %s',
    (isNativeJson) => {
      const content = makeContent({
        isNativeJson,
        content: isNativeJson
          ? JSON.stringify({ id: 'demo', title: 'Demo', blocks: [{ type: 'markdown', content: 'Course details' }] })
          : '<p>Course details</p>',
        metadata: {
          ...makeContent().metadata,
          packageManifest: {
            id: 'demo-path',
            type: 'path',
            description: 'Course introduction',
            prerequisites: [{ id: 'stack', label: 'Access to a Grafana Cloud stack.' }],
          },
        },
      });

      render(<ContentRenderer fullPageOverview completion={UNTRACKED_COMPLETION} content={content} />);

      const introduction = screen.getByText('Course introduction');
      const banner = screen.getByRole('note');
      expect(banner).toHaveTextContent('Prerequisites');
      expect(banner).toHaveTextContent('Access to a Grafana Cloud stack.');
      expect(introduction.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(
        banner.compareDocumentPosition(screen.getByRole('tab', { name: 'Outline' })) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
      expect(screen.getByText('Course details')).toBeVisible();
      expect(banner).toBeVisible();
      expect(screen.getAllByRole('note')).toHaveLength(1);
    }
  );

  it('renders path prerequisites before the cover actions', () => {
    const content = makeContent({
      isNativeJson: true,
      metadata: {
        ...makeContent().metadata,
        packageManifest: {
          id: 'demo-path',
          type: 'path',
          prerequisites: [{ id: 'mysql', label: '<b>Literal</b> & **plain text**' }],
        },
      },
    });

    const { container } = render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    const prerequisite = screen.getByText('<b>Literal</b> & **plain text**');
    const tableOfContents = screen.getByTestId(testIds.learningPaths.tableOfContents);
    expect(prerequisite.tagName).toBe('LI');
    expect(container.querySelector('li b')).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1, name: 'Demo' })).toHaveLength(1);
    expect(screen.getByTestId(testIds.learningPaths.coverHero)).toHaveTextContent('Demo');
    expect(prerequisite.compareDocumentPosition(tableOfContents) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders Markdown prerequisite links on the path cover as secure new-tab links', () => {
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        packageManifest: {
          id: 'demo-path',
          type: 'path',
          prerequisites: [
            { id: 'docs', label: '[Read the docs](https://example.com/prerequisites)', format: 'markdown' },
          ],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    const link = screen.getByRole('link', { name: 'Read the docs' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows a directly opened milestone’s own prerequisites without path inheritance', () => {
    const content = makeContent({
      isNativeJson: true,
      metadata: {
        ...makeContent().metadata,
        learningJourney: { ...makeContent().metadata.learningJourney!, currentMilestone: 1 },
        packageManifest: {
          id: 'milestone-guide',
          type: 'guide',
          prerequisites: [{ id: 'own', label: 'Guide-only need' }],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    const prerequisite = screen.getByText('Guide-only need');
    const body = screen.getByText('Body');
    expect(prerequisite).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1, name: 'Demo' })).toHaveLength(1);
    expect(screen.queryByText('Path-only need')).not.toBeInTheDocument();
    expect(prerequisite.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId(testIds.markComplete.button)).toBeInTheDocument();
  });

  it('renders Markdown prerequisite links in the guide body as secure new-tab links', () => {
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        learningJourney: { ...makeContent().metadata.learningJourney!, currentMilestone: 1 },
        packageManifest: {
          id: 'milestone-guide',
          type: 'guide',
          prerequisites: [{ id: 'docs', label: '[Guide prerequisite](https://example.com/guide)', format: 'markdown' }],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    const link = screen.getByRole('link', { name: 'Guide prerequisite' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it.each([
    { placement: 'path cover', packageType: 'path' as const, currentMilestone: 0 },
    { placement: 'member guide', packageType: 'guide' as const, currentMilestone: 1 },
  ])('does not intercept a new-tab prerequisite link on the $placement', ({ packageType, currentMilestone }) => {
    const href = 'https://interactive-learning.grafana.net/packages/setup/content.json';
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        learningJourney: { ...makeContent().metadata.learningJourney!, currentMilestone },
        packageManifest: {
          id: 'prerequisite-link-test',
          type: packageType,
          prerequisites: [{ id: 'setup', label: `[Setup documentation](${href})`, format: 'markdown' }],
        },
      },
    });
    const openDocs = jest.fn();
    document.addEventListener('pathfinder-auto-open-docs', openDocs);

    try {
      render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);
      const link = screen.getByRole('link', { name: 'Setup documentation' });
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });

      expect(fireEvent(link, click)).toBe(true);
      expect(click.defaultPrevented).toBe(false);
      expect(openDocs).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('pathfinder-auto-open-docs', openDocs);
    }
  });

  it('still opens an ordinary interactive-learning content link inside the panel', () => {
    const href = 'https://interactive-learning.grafana.net/packages/setup/content.json';
    const content = makeContent({ content: `<p><a href="${href}">Open guide</a></p>` });
    const openDocs = jest.fn();
    document.addEventListener('pathfinder-auto-open-docs', openDocs);

    try {
      render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });

      expect(fireEvent(screen.getByRole('link', { name: 'Open guide' }), click)).toBe(false);
      expect(click.defaultPrevented).toBe(true);
      expect(openDocs).toHaveBeenCalledTimes(1);
      expect((openDocs.mock.calls[0][0] as CustomEvent).detail).toEqual(
        expect.objectContaining({ url: href, source: 'content_link' })
      );
    } finally {
      document.removeEventListener('pathfinder-auto-open-docs', openDocs);
    }
  });

  it('opens a localized interactive-learning content link under its canonical URL', () => {
    const href = 'https://interactive-learning.grafana.net/packages/setup/content.ja.json';
    const content = makeContent({ content: `<p><a href="${href}">Open guide</a></p>` });
    const openDocs = jest.fn();
    document.addEventListener('pathfinder-auto-open-docs', openDocs);

    try {
      render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);
      fireEvent.click(screen.getByRole('link', { name: 'Open guide' }));

      expect((openDocs.mock.calls[0][0] as CustomEvent).detail).toEqual(
        expect.objectContaining({
          url: 'https://interactive-learning.grafana.net/packages/setup/content.json',
          title: 'Setup',
        })
      );
    } finally {
      document.removeEventListener('pathfinder-auto-open-docs', openDocs);
    }
  });

  it('suppresses owning journey prerequisites on a later milestone while preserving member prerequisites', () => {
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        learningJourney: { ...makeContent().metadata.learningJourney!, currentMilestone: 1 },
        packageManifest: {
          id: 'member-guide',
          type: 'guide',
          prerequisites: [{ id: 'own', label: 'Member-only need' }],
        },
        journeyManifest: {
          id: 'owner-journey',
          type: 'journey',
          prerequisites: [{ id: 'parent', label: 'Journey-only need' }],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    expect(screen.getByText('Member-only need')).toBeInTheDocument();
    expect(screen.queryByText('Journey-only need')).not.toBeInTheDocument();
  });

  it('suppresses journey-type owner prerequisites on a later milestone', () => {
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        learningJourney: { ...makeContent().metadata.learningJourney!, currentMilestone: 1 },
        packageManifest: {
          id: 'owner-journey',
          type: 'journey',
          prerequisites: [{ id: 'journey', label: 'Journey-only need' }],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    expect(screen.queryByText('Journey-only need')).not.toBeInTheDocument();
  });

  it('does not repeat path prerequisites on a later milestone', () => {
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        learningJourney: { ...makeContent().metadata.learningJourney!, currentMilestone: 1 },
        packageManifest: {
          id: 'demo-path',
          type: 'path',
          prerequisites: [{ id: 'path-need', label: 'Path-only need' }],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    expect(screen.queryByText('Path-only need')).not.toBeInTheDocument();
  });

  it.each([undefined, []])('omits prerequisites for missing or empty declarations: %s', (prerequisites) => {
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        packageManifest: { id: 'demo-path', type: 'path', ...(prerequisites === undefined ? {} : { prerequisites }) },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    expect(screen.queryByRole('heading', { name: 'Prerequisites' })).not.toBeInTheDocument();
  });

  it('renders for package-backed path covers', () => {
    const content = makeContent({
      metadata: {
        ...makeContent().metadata,
        packageManifest: { id: 'demo-path', type: 'path' },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    expect(screen.getByTestId(testIds.learningPaths.tableOfContents)).toBeInTheDocument();
  });

  it.each([
    [
      'a milestone page',
      makeContent({
        metadata: {
          ...makeContent().metadata,
          learningJourney: { ...makeContent().metadata.learningJourney!, currentMilestone: 1 },
        },
      }),
    ],
    [
      'an empty journey',
      makeContent({
        metadata: {
          ...makeContent().metadata,
          learningJourney: { ...makeContent().metadata.learningJourney!, milestones: [], totalMilestones: 0 },
        },
      }),
    ],
    ['non-journey content', makeContent({ type: 'single-doc' })],
  ])('does not render on %s', (_label, content) => {
    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    expect(screen.queryByTestId(testIds.learningPaths.tableOfContents)).not.toBeInTheDocument();
  });

  it('does not duplicate the title once the hero card owns it', () => {
    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={makeContent({ isNativeJson: true })} />);

    // The hero renders its own <h1> with the title; the standalone one above
    // it must be suppressed, not both — a document-wide role query catches
    // duplication regardless of which element it comes from.
    expect(screen.getAllByRole('heading', { level: 1, name: 'Demo' })).toHaveLength(1);
    expect(screen.getByTestId(testIds.learningPaths.coverHero)).toHaveTextContent('Demo');
  });

  it('keeps the native standalone title when a guide has valid prerequisites', () => {
    const content = makeContent({
      isNativeJson: true,
      type: 'single-doc',
      metadata: {
        ...makeContent().metadata,
        packageManifest: {
          id: 'standalone-guide',
          type: 'guide',
          prerequisites: [{ id: 'server', label: 'A running server' }],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    const title = screen.getByRole('heading', { level: 1, name: 'Demo' });
    const prerequisite = screen.getByText('A running server');
    expect(screen.getAllByRole('heading', { level: 1, name: 'Demo' })).toHaveLength(1);
    expect(prerequisite.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(
      prerequisite.compareDocumentPosition(screen.getByText('Body')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('keeps the native title when a cover has no table of contents', () => {
    const content = makeContent({
      isNativeJson: true,
      metadata: {
        ...makeContent().metadata,
        learningJourney: { ...makeContent().metadata.learningJourney!, milestones: [], totalMilestones: 0 },
        packageManifest: {
          id: 'empty-path',
          type: 'path',
          prerequisites: [{ id: 'server', label: 'A running server' }],
        },
      },
    });

    render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

    expect(screen.getAllByRole('heading', { level: 1, name: 'Demo' })).toHaveLength(1);
    expect(screen.queryByTestId(testIds.learningPaths.tableOfContents)).not.toBeInTheDocument();
  });

  it('still shows the standalone title on non-cover content', () => {
    render(
      <ContentRenderer
        completion={UNTRACKED_COMPLETION}
        content={makeContent({ isNativeJson: true, type: 'single-doc' })}
      />
    );

    expect(screen.getAllByRole('heading', { level: 1, name: 'Demo' })).toHaveLength(1);
    expect(screen.queryByTestId(testIds.learningPaths.coverHero)).not.toBeInTheDocument();
  });
});
