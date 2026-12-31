import React from 'react';
import { locationService } from '@grafana/runtime';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import { LearningPathTableOfContents } from './LearningPathTableOfContents';
import { interactiveCompletionStorage, milestoneCompletionStorage } from '../../lib/user-storage';
import { resetMilestoneBackfillGuardForTests } from '../../docs-retrieval';
import { testIds } from '../../constants/testIds';
import type { CoverPageTrack, Milestone } from '../../types/content.types';

jest.mock('@grafana/ui', () => ({
  useStyles2: () => new Proxy({}, { get: (_t, p) => String(p) }),
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TextLink: ({
    children,
    inline: _inline,
    variant: _variant,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { inline?: boolean; variant?: string }) => (
    <a {...props}>{children}</a>
  ),
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
  Link: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
  Badge: ({ text }: { text: React.ReactNode }) => <span>{text}</span>,
  InlineLabel: ({ children, htmlFor }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  Combobox: ({
    id,
    value,
    options,
    onChange,
  }: {
    id: string;
    value: string;
    options: Array<{ value: string; label: string }>;
    onChange: (option: { value: string }) => void;
  }) => (
    <select id={id} value={value} onChange={(event) => onChange({ value: event.target.value })}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
  Button: ({ children, icon: _icon, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: string }) => (
    <button {...props}>{children}</button>
  ),
  TabsBar: ({ children, ...rest }: { children: React.ReactNode }) => (
    <div role="tablist" {...rest}>
      {children}
    </div>
  ),
  Tab: ({
    label,
    active,
    onChangeTab,
    'data-testid': testId,
  }: {
    label: string;
    active?: boolean;
    onChangeTab?: () => void;
    'data-testid'?: string;
  }) => (
    <button type="button" role="tab" aria-selected={active} data-testid={testId} onClick={onChangeTab}>
      {label}
    </button>
  ),
  TabContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  // `@grafana/runtime`'s own module init reaches for these two, and the real
  // percentage calculation this file exercises imports it transitively
  // (docs-retrieval -> security -> dev-mode -> @grafana/runtime).
  createLogger: () => ({
    logger: () => undefined,
    enable: () => undefined,
    disable: () => undefined,
    isEnabled: () => false,
  }),
  attachDebugger: () => undefined,
}));

// The percentage the cover page shows is the real shared calculation, so the
// modules it reaches through have to load. Only the Grafana platform surface
// is stubbed — never the calculation itself, or this file would agree with a
// reimplementation instead of the code that ships.
jest.mock('@grafana/runtime', () => ({
  config: {
    bootData: { user: { id: 1, orgId: 1 }, settings: { cloudMigrationIsTarget: true } },
    namespace: 'stacks-123',
    featureToggles: {},
  },
  getAppEvents: () => ({ publish: jest.fn() }),
  getBackendSrv: () => ({ fetch: jest.fn(), get: jest.fn(), post: jest.fn() }),
  locationService: { push: jest.fn(), getSearchObject: () => ({}) },
  usePluginUserStorage: jest.fn(),
  reportInteraction: jest.fn(),
}));

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    vars ? fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k])) : fallback,
}));

jest.mock('../../lib/user-storage', () => ({
  // Legacy read only — the component reads completion through the shared
  // percentage calculation, which folds this in for pre-existing data
  // (see `journeyMilestonePercentages`'s backfill).
  milestoneCompletionStorage: { getCompletedSync: jest.fn(() => new Set()) },
  interactiveCompletionStorage: {
    peekAll: jest.fn(() => ({})),
    set: jest.fn(() => Promise.resolve()),
    trackResets: () => () => true,
  },
  // Reached by the real calculation's module graph, never called from a
  // render path here.
  journeyCompletionStorage: { getAll: jest.fn(), set: jest.fn(), clear: jest.fn() },
}));

const getBadgeForPathMock = jest.fn();
jest.mock('../../learning-paths', () => ({
  BADGES: jest.requireActual('../../learning-paths/badges').BADGES,
  findPathByUrl: jest.requireActual('../../learning-paths/paths-data').findPathByUrl,
  getPathsData: jest.requireActual('../../learning-paths/paths-data').getPathsData,
  getBadgeForPath: (...args: unknown[]) => getBadgeForPathMock(...args),
}));

const getCompletedSyncMock = milestoneCompletionStorage.getCompletedSync as jest.MockedFunction<
  typeof milestoneCompletionStorage.getCompletedSync
>;
const peekAllMock = interactiveCompletionStorage.peekAll as jest.MockedFunction<
  typeof interactiveCompletionStorage.peekAll
>;

/** Sets the legacy completed-slugs read the shared calculation folds in,
 *  keyed by milestone slug — matching what `milestoneCompletionStorage`
 *  persisted before this store existed. */
function setCompletedSlugs(slugs: Set<string>): void {
  getCompletedSyncMock.mockReturnValue(slugs);
}

const baseUrl = 'https://grafana.com/docs/learning-paths/demo/';
const milestones: Milestone[] = [
  { number: 1, title: 'Set up', url: `${baseUrl}set-up/content.json`, isActive: false },
  { number: 2, title: 'Explore', url: `${baseUrl}explore/content.json`, isActive: false },
];

describe('LearningPathTableOfContents', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMilestoneBackfillGuardForTests();
    peekAllMock.mockReturnValue({});
    getCompletedSyncMock.mockReturnValue(new Set());
  });

  it('renders every milestone title with a heading', () => {
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    expect(screen.getByText('In this path')).toBeInTheDocument();
    expect(screen.getByText('Set up')).toBeInTheDocument();
    expect(screen.getByText('Explore')).toBeInTheDocument();
  });

  it('shows a check for completed milestones and a play icon for the next (current) one', () => {
    setCompletedSlugs(new Set(['set-up']));
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    expect(document.querySelectorAll('[data-icon="check"]')).toHaveLength(1);
    // Scoped to the module-list rows — the "Resume" CTA button above also
    // renders its own play icon, which a document-wide query would double-count.
    expect(document.querySelectorAll('.guideIconBadge [data-icon="play"]')).toHaveLength(1);
  });

  // The shared calculation is synchronous (storage-backed, not a promise),
  // so real progress is what the very first render sees — no loading
  // window where an in-progress path could briefly read as 0%.
  it('shows the real CTA target on the very first render, with no loading window', () => {
    setCompletedSlugs(new Set(['set-up']));
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    expect(screen.getByText('Resume')).toBeInTheDocument();
    expect(document.querySelector('[data-journey-start]')).toHaveAttribute('data-milestone-url', milestones[1]!.url);
  });

  // The module list's React key falls back to an ordinal (e.g. "2") when a
  // Milestone carries no real manifest id (the `milestones` fixture above
  // never sets one) — GuideList must never forward that fallback as
  // data-milestone-id, since an ordinal would never match a real manifest
  // id and would misclassify the next load as the cover page.
  it('never sends a fallback ordinal id as data-milestone-id when milestones carry no real id', () => {
    setCompletedSlugs(new Set(['set-up']));
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    expect(document.querySelector('[data-journey-start]')).not.toHaveAttribute('data-milestone-id');
  });

  it('sends the real manifest guide id as data-milestone-id when milestones carry one', () => {
    const milestonesWithIds: Milestone[] = [
      { id: 'set-up', number: 1, title: 'Set up', url: `${baseUrl}set-up/content.json`, isActive: false },
      { id: 'explore', number: 2, title: 'Explore', url: `${baseUrl}explore/content.json`, isActive: false },
    ];
    setCompletedSlugs(new Set(['set-up']));
    render(<LearningPathTableOfContents milestones={milestonesWithIds} baseUrl={baseUrl} />);

    expect(document.querySelector('[data-journey-start]')).toHaveAttribute('data-milestone-id', 'explore');
  });

  it('shows a Get started CTA targeting the first milestone, with no progress ring, at 0%', () => {
    setCompletedSlugs(new Set());
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    const cta = screen.getByText('Get started');
    expect(cta.closest('button')).toHaveAttribute('data-journey-start', 'true');
    expect(cta.closest('button')).toHaveAttribute('data-milestone-url', milestones[0]!.url);
    expect(cta.closest('button')).toHaveAttribute('data-interaction-location', 'get_started_cta');
    expect(screen.queryByText('40%')).not.toBeInTheDocument();
  });

  it('shows a progress ring and a Resume CTA targeting the next incomplete milestone', () => {
    setCompletedSlugs(new Set(['set-up']));
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    const cta = screen.getByText('Resume');
    expect(cta.closest('button')).toHaveAttribute('data-milestone-url', milestones[1]!.url);
    expect(cta.closest('button')).toHaveAttribute('data-interaction-location', 'resume_cta');
    expect(screen.getByText('50%')).toBeInTheDocument();
  });

  it.each([false, true])('gives the CTA the same click-handler attributes with fullPage=%s', (fullPage) => {
    setCompletedSlugs(new Set(['set-up']));
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} fullPage={fullPage} />);

    const cta = screen.getByTestId(testIds.learningPaths.tableOfContentsCta);
    expect(cta.tagName).toBe('BUTTON');
    expect(cta).toHaveTextContent('Resume');
    expect(cta).toHaveAttribute('data-journey-start', 'true');
    expect(cta).toHaveAttribute('data-milestone-url', milestones[1]!.url);
    expect(cta).toHaveAttribute('data-interaction-location', 'resume_cta');
  });

  // The number on this page is the mean of the milestones' OWN percentages,
  // not a completed-count fraction: one module finished and the next 40%
  // through reads 70%, where counting completed modules would read 50%.
  it("averages the milestones' own percentages, not the count of completed ones", () => {
    setCompletedSlugs(new Set(['set-up']));
    peekAllMock.mockReturnValue({ [milestones[1]!.url]: 40 });
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    expect(screen.getByText('70%')).toBeInTheDocument();
    expect(screen.queryByText('50%')).not.toBeInTheDocument();
  });

  it('hides the CTA once every milestone is completed', () => {
    setCompletedSlugs(new Set(['set-up', 'explore']));
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    // Both milestone rows plus the now-100%-complete progress ring each render
    // their own checkmark — the ring shows a checkmark rather than "100%" text.
    expect(document.querySelectorAll('[data-icon="check"]')).toHaveLength(3);
    expect(screen.queryByText('Get started')).not.toBeInTheDocument();
    expect(screen.queryByText('Resume')).not.toBeInTheDocument();
  });

  it("renders each milestone's description when the source provides one", () => {
    const withDescriptions: Milestone[] = [
      { ...milestones[0]!, description: 'Connect Grafana to your first data source.' },
      milestones[1]!,
    ];
    render(<LearningPathTableOfContents milestones={withDescriptions} baseUrl={baseUrl} />);

    expect(screen.getByText('Connect Grafana to your first data source.')).toBeInTheDocument();
  });

  it('shows an "Earns X badge" preview when the path has a completion badge', () => {
    getBadgeForPathMock.mockReturnValue({ id: 'core-badge', title: 'Core Concepts', icon: 'grafana' });
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} pathId="core-grafana-concepts-lj" />);

    expect(getBadgeForPathMock).toHaveBeenCalledWith('core-grafana-concepts-lj');
    expect(screen.getByText('Earns Core Concepts badge')).toBeInTheDocument();
  });

  it('omits the badge preview when no pathId is known or no badge is defined for it', () => {
    getBadgeForPathMock.mockReturnValue(undefined);
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    expect(getBadgeForPathMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Earns .* badge/)).not.toBeInTheDocument();
  });

  it('shows a hero card with the title, description, and module count when provided', () => {
    render(
      <LearningPathTableOfContents
        milestones={milestones}
        baseUrl={baseUrl}
        title="Connect your first data source"
        description="Learn how Grafana connects to data."
      />
    );

    expect(screen.getByTestId('learning-paths-cover-hero')).toBeInTheDocument();
    expect(screen.getByText('Connect your first data source')).toBeInTheDocument();
    expect(screen.getByText('Learn how Grafana connects to data.')).toBeInTheDocument();
    expect(screen.getByText('2 modules')).toBeInTheDocument();
  });

  it('shows the hero card from title alone, with no description and no badge', () => {
    getBadgeForPathMock.mockReturnValue(undefined);
    render(
      <LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} title="Connect your first data source" />
    );

    expect(screen.getByTestId('learning-paths-cover-hero')).toBeInTheDocument();
    expect(screen.getByText('Connect your first data source')).toBeInTheDocument();
  });

  it('omits the hero card entirely when there is no title, description, or badge', () => {
    getBadgeForPathMock.mockReturnValue(undefined);
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    expect(screen.queryByTestId('learning-paths-cover-hero')).not.toBeInTheDocument();
  });

  it('shows the total estimated duration when every milestone has one authored', () => {
    const timedMilestones: Milestone[] = [
      { ...milestones[0]!, estimatedMinutes: 15 },
      { ...milestones[1]!, estimatedMinutes: 20 },
    ];
    render(<LearningPathTableOfContents milestones={timedMilestones} baseUrl={baseUrl} description="Summary" />);

    expect(screen.getByText('35 min')).toBeInTheDocument();
  });

  it('formats the total as hours once it reaches 60 minutes, rounded', () => {
    const timedMilestones: Milestone[] = [
      { ...milestones[0]!, estimatedMinutes: 100 },
      { ...milestones[1]!, estimatedMinutes: 130 },
    ];
    render(<LearningPathTableOfContents milestones={timedMilestones} baseUrl={baseUrl} description="Summary" />);

    // 230 min = 3.83h, rounds to 4h.
    expect(screen.getByText('~4 hr')).toBeInTheDocument();
  });

  it('omits the total duration from the hero when any milestone lacks an authored estimate', () => {
    // milestones[0] has its own authored estimate (rendered on its own row
    // regardless), but milestones[1] doesn't — the hero total requires all.
    const partiallyTimedMilestones: Milestone[] = [{ ...milestones[0]!, estimatedMinutes: 15 }, milestones[1]!];
    render(
      <LearningPathTableOfContents milestones={partiallyTimedMilestones} baseUrl={baseUrl} description="Summary" />
    );

    const hero = screen.getByTestId('learning-paths-cover-hero');
    expect(hero).not.toHaveTextContent('min');
    expect(hero).not.toHaveTextContent('hr');
  });

  describe('milestone row links', () => {
    const threeMilestones: Milestone[] = [
      { id: 'one', number: 1, title: 'One', url: `${baseUrl}one/content.json`, isActive: false },
      { id: 'two', number: 2, title: 'Two', url: `${baseUrl}two/content.json`, isActive: false },
      { id: 'three', number: 3, title: 'Three', url: `${baseUrl}three/content.json`, isActive: false },
    ];
    const rowTargets = () => Array.from(document.querySelectorAll('[data-interaction-location="module_row_click"]'));

    it('makes every published milestone a click target, with nothing locked, before any progress', () => {
      render(<LearningPathTableOfContents milestones={threeMilestones} baseUrl={baseUrl} />);

      expect(rowTargets().map((el) => el.getAttribute('data-milestone-url'))).toEqual(
        threeMilestones.map((m) => m.url)
      );
      expect(screen.queryByText('Locked')).not.toBeInTheDocument();
      expect(document.querySelectorAll('.guideIconBadge [data-icon="lock"]')).toHaveLength(0);
    });

    it('never sends a fallback ordinal id as data-milestone-id on any row when milestones carry no real id', () => {
      setCompletedSlugs(new Set(['set-up']));
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

      expect(rowTargets()).toHaveLength(2);
      rowTargets().forEach((row) => expect(row).not.toHaveAttribute('data-milestone-id'));
    });

    it('keeps only publish-locked milestones locked and out of the click targets', () => {
      const withUnpublished: Milestone[] = [
        threeMilestones[0]!,
        { ...threeMilestones[1]!, isLocked: true },
        threeMilestones[2]!,
      ];
      render(<LearningPathTableOfContents milestones={withUnpublished} baseUrl={baseUrl} />);

      expect(screen.getAllByText('Locked')).toHaveLength(1);
      expect(screen.getByText('Two').closest('div')).not.toHaveAttribute('data-journey-start');
      expect(rowTargets().map((el) => el.getAttribute('data-milestone-url'))).toEqual([
        threeMilestones[0]!.url,
        threeMilestones[2]!.url,
      ]);
    });

    it('keeps "Up next" on the first incomplete milestone, even when a later one is done', () => {
      setCompletedSlugs(new Set(['one', 'three']));
      render(<LearningPathTableOfContents milestones={threeMilestones} baseUrl={baseUrl} />);

      expect(screen.getAllByText('Up next')).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Two, up next' })).toHaveTextContent('Up next');
      expect(screen.getByRole('button', { name: 'One, completed' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Three, completed' })).toBeInTheDocument();
      expect(screen.getByText('Resume').closest('button')).toHaveAttribute(
        'data-milestone-url',
        threeMilestones[1]!.url
      );
    });

    it('renders a later milestone as a focusable native button that carries the click-handler attributes', () => {
      render(<LearningPathTableOfContents milestones={threeMilestones} baseUrl={baseUrl} />);

      const laterRow = screen.getByRole('button', { name: 'Three' });
      const clicked: Array<string | null> = [];
      const containerHandler = (event: MouseEvent) => {
        const target = (event.target as Element).closest('[data-journey-start="true"]');
        clicked.push(target?.getAttribute('data-milestone-url') ?? null);
      };
      document.addEventListener('click', containerHandler);

      laterRow.focus();
      fireEvent.click(laterRow);
      document.removeEventListener('click', containerHandler);

      expect(laterRow.tagName).toBe('BUTTON');
      expect(laterRow).toHaveAttribute('type', 'button');
      expect(laterRow).toHaveFocus();
      expect(laterRow).toHaveAttribute('data-milestone-id', 'three');
      expect(clicked).toEqual([threeMilestones[2]!.url]);
    });
  });

  describe('tracks (Path Tracks RFC)', () => {
    const builderMilestones: Milestone[] = [
      { number: 1, title: 'Builder one', url: `${baseUrl}builder-one/content.json`, isActive: false },
    ];
    const sellerMilestones: Milestone[] = [
      { number: 1, title: 'Seller one', url: `${baseUrl}seller-one/content.json`, isActive: false },
      { number: 2, title: 'Seller two', url: `${baseUrl}seller-two/content.json`, isActive: false },
    ];
    const tracks: CoverPageTrack[] = [
      { trackId: 'builder', label: 'Builder', milestones: builderMilestones },
      { trackId: 'seller', label: 'Seller', milestones: sellerMilestones },
    ];

    // Regression: no `tracks` prop (the case every caller used before Path
    // Tracks existed) must render byte-for-byte what it always did — a single
    // flat list, no tab bar at all.
    it('renders no tab bar and the plain flat list when tracks is omitted', () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

      expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
      expect(screen.queryByText('Fundamentals')).not.toBeInTheDocument();
      expect(screen.getByText('Set up')).toBeInTheDocument();
      expect(screen.getByText('Explore')).toBeInTheDocument();
    });

    it('renders no tab bar when tracks is an empty array', () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={[]} />);

      expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    });

    it('renders a Fundamentals tab plus one tab per declared track', () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      expect(screen.getByRole('tablist')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Fundamentals' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Builder' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Seller' })).toBeInTheDocument();
    });

    // The tabs bar needs its own top margin because `hero`'s bottom margin
    // is deliberately 0 (so the no-tracks case above stays pixel-for-pixel
    // unchanged) and `@grafana/ui`'s TabsBar carries none of its own.
    it('gives the tabs bar its own top margin, separate from the hero card', () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      expect(screen.getByRole('tablist').className).toContain('tracksTabs');
    });

    // getManifestTracks (the shared utility every tracks consumer reads
    // through) drops a reserved-id or duplicate trackId before it ever
    // reaches this component, so the tab bar renders from an already-clean
    // `tracks` prop and never shows two tabs simultaneously marked active.
    it('marks exactly one tab active at a time, whichever tab is selected', () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      expect(screen.getAllByRole('tab', { selected: true })).toHaveLength(1);

      fireEvent.click(screen.getByRole('tab', { name: 'Builder' }));
      expect(screen.getAllByRole('tab', { selected: true })).toHaveLength(1);
      expect(screen.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');

      fireEvent.click(screen.getByRole('tab', { name: 'Seller' }));
      expect(screen.getAllByRole('tab', { selected: true })).toHaveLength(1);
      expect(screen.getByRole('tab', { name: 'Seller' })).toHaveAttribute('aria-selected', 'true');
    });

    // Regression: the active track tab used to be purely local state, never
    // reaching the panel model, so Next/Previous always resolved against
    // Fundamentals regardless of the selected tab. onActiveTrackChange is how
    // the model learns which tab is selected.
    it('reports the selected tab via onActiveTrackChange, including on mount', () => {
      setCompletedSlugs(new Set());
      const onActiveTrackChange = jest.fn();
      render(
        <LearningPathTableOfContents
          milestones={milestones}
          baseUrl={baseUrl}
          tracks={tracks}
          onActiveTrackChange={onActiveTrackChange}
        />
      );

      expect(onActiveTrackChange).toHaveBeenLastCalledWith(null, null);

      fireEvent.click(screen.getByRole('tab', { name: 'Builder' }));
      expect(onActiveTrackChange).toHaveBeenLastCalledWith('builder', builderMilestones);

      fireEvent.click(screen.getByRole('tab', { name: 'Fundamentals' }));
      expect(onActiveTrackChange).toHaveBeenLastCalledWith(null, null);
    });

    // Every navigation remounts this component (ContentRenderer keys on the
    // loaded URL). Without initialActiveTrackId, a fresh mount always starts
    // at Fundamentals and its mount-time onActiveTrackChange call would
    // overwrite the caller's stored selection with it.
    it('restores the selected tab from initialActiveTrackId instead of defaulting to Fundamentals on mount', () => {
      setCompletedSlugs(new Set());
      const onActiveTrackChange = jest.fn();
      render(
        <LearningPathTableOfContents
          milestones={milestones}
          baseUrl={baseUrl}
          tracks={tracks}
          initialActiveTrackId="builder"
          onActiveTrackChange={onActiveTrackChange}
        />
      );

      expect(screen.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('Builder one')).toBeInTheDocument();
      expect(onActiveTrackChange).toHaveBeenLastCalledWith('builder', builderMilestones);
    });

    it("falls back to Fundamentals when initialActiveTrackId names no real track (a different path's leftover selection)", () => {
      setCompletedSlugs(new Set());
      render(
        <LearningPathTableOfContents
          milestones={milestones}
          baseUrl={baseUrl}
          tracks={tracks}
          initialActiveTrackId="some-other-path-track"
        />
      );

      expect(screen.getByRole('tab', { name: 'Fundamentals' })).toHaveAttribute('aria-selected', 'true');
    });

    // content-renderer.tsx reuses this component instance across
    // navigation, with no remount key between paths — activeTabId must
    // reset when the props change, or a track selected on one path either
    // leaves no tab active on the next (its trackId doesn't exist there)
    // or silently pre-selects a same-named track the reader never clicked.
    it('resets the active tab to Fundamentals when the path changes (no remount key between paths)', () => {
      setCompletedSlugs(new Set());
      const { rerender } = render(
        <LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />
      );

      fireEvent.click(screen.getByRole('tab', { name: 'Seller' }));
      expect(screen.getByRole('tab', { name: 'Seller' })).toHaveAttribute('aria-selected', 'true');

      // A different path, reusing the SAME "Builder"/"Seller" track ids and
      // labels — the exact case where a naive reset-by-trackId-existence
      // would silently keep a track selected instead of defaulting back to
      // Fundamentals, since a track sharing the stale id exists here too.
      const otherPathBaseUrl = 'https://grafana.com/docs/learning-paths/other-demo/';
      const otherMilestones: Milestone[] = [
        { number: 1, title: 'Other set up', url: `${otherPathBaseUrl}other-set-up/content.json`, isActive: false },
      ];
      rerender(<LearningPathTableOfContents milestones={otherMilestones} baseUrl={otherPathBaseUrl} tracks={tracks} />);

      expect(screen.getByRole('tab', { name: 'Fundamentals' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'Seller' })).toHaveAttribute('aria-selected', 'false');
      expect(screen.getByText('Other set up')).toBeInTheDocument();
      expect(screen.queryByText('Seller one')).not.toBeInTheDocument();
    });

    it('shows the Fundamentals sequence by default, with Fundamentals active', () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      expect(screen.getByRole('tab', { name: 'Fundamentals' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('Set up')).toBeInTheDocument();
      expect(screen.getByText('Explore')).toBeInTheDocument();
      expect(screen.queryByText('Builder one')).not.toBeInTheDocument();
    });

    it("switches the module list, hero module count, and progress lookup to the active track's own guides", () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      fireEvent.click(screen.getByRole('tab', { name: 'Seller' }));

      expect(screen.getByRole('tab', { name: 'Seller' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('Seller one')).toBeInTheDocument();
      expect(screen.getByText('Seller two')).toBeInTheDocument();
      expect(screen.queryByText('Set up')).not.toBeInTheDocument();
      expect(getCompletedSyncMock).toHaveBeenLastCalledWith(
        baseUrl,
        sellerMilestones.map((m) => m.url)
      );
    });

    // The shared percentage calculation is synchronous and re-runs on
    // every render, so switching tabs cannot leave the CTA/click target
    // live against the PREVIOUS tab's stale completion data.
    it('shows the new tab CTA immediately on tab switch, with no stale window', () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      expect(screen.getByText('Get started')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Seller' }));

      expect(screen.getByText('Seller one')).toBeInTheDocument();
      expect(document.querySelector('[data-journey-start]')).toHaveAttribute(
        'data-milestone-url',
        sellerMilestones[0]!.url
      );
    });

    it("makes every guide in the active track a click target, with Up next on the track's first", () => {
      setCompletedSlugs(new Set());
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      fireEvent.click(screen.getByRole('tab', { name: 'Seller' }));

      expect(screen.queryByText('Locked')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Seller one, up next' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Seller two' })).toHaveAttribute(
        'data-milestone-url',
        sellerMilestones[1]!.url
      );
    });

    it('reflects the hero module count for the active tab, not the Fundamentals count', () => {
      setCompletedSlugs(new Set());
      render(
        <LearningPathTableOfContents
          milestones={milestones}
          baseUrl={baseUrl}
          tracks={tracks}
          title="Alerting enablement"
        />
      );

      expect(screen.getByText('2 modules')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Builder' }));
      expect(screen.getByText('1 module')).toBeInTheDocument();
    });

    // A track is a presentation ordering only, never a second completion
    // authority (COMPLETION-MODEL.md) — the durable, path-wide percentage
    // shown elsewhere (My Learning) can legitimately read lower than this
    // ring's own number for the same guides, since it stays keyed to
    // Fundamentals membership alone. The ring must not read as path
    // completion; its accessible label names the active sequence instead.
    it("scopes the progress ring's accessible label to the active sequence, not the path as a whole", () => {
      setCompletedSlugs(new Set(['set-up', 'seller-one']));
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} tracks={tracks} />);

      expect(screen.getByRole('img', { name: '50% through Fundamentals' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Seller' }));

      expect(screen.getByRole('img', { name: '50% through Seller' })).toBeInTheDocument();
    });
  });

  it('backfills a legacy milestoneCompletionStorage completion into interactiveCompletionStorage once', async () => {
    setCompletedSlugs(new Set(['set-up']));
    render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

    await act(async () => {
      await waitFor(() =>
        expect(interactiveCompletionStorage.set).toHaveBeenCalledWith(milestones[0]!.url, 100, expect.any(Function))
      );
      // Drains the announcement chained onto the backfill write, so it lands
      // inside `act` rather than after the test's own render has settled.
      await Promise.resolve();
    });
  });

  describe('Grafana Learn section headings', () => {
    const learnBase = 'https://grafana.com/docs/learning-hub/intro-to-data-sources';
    const section = (slug: string, title: string) => ({ url: `${learnBase}/${slug}`, title });
    const learnMilestones: Milestone[] = [
      {
        number: 1,
        title: 'Course overview',
        url: `${learnBase}/00-overview/01/`,
        isActive: false,
        section: section('00-overview', 'Fundamentals'),
      },
      {
        number: 2,
        title: 'Prerequisites',
        url: `${learnBase}/00-overview/02/`,
        isActive: false,
        section: section('00-overview', 'Fundamentals'),
      },
      {
        number: 3,
        title: 'Prometheus',
        url: `${learnBase}/01-tour/01/`,
        isActive: false,
        section: section('01-tour', 'Common data sources'),
      },
    ];

    it.each([false, true])('groups lessons under section headings with fullPage=%s', (fullPage) => {
      render(<LearningPathTableOfContents milestones={learnMilestones} baseUrl={learnBase} fullPage={fullPage} />);

      const headings = screen.getAllByRole('heading', { level: 3 });
      expect(headings.map((heading) => heading.textContent)).toEqual(['Fundamentals', 'Common data sources']);
      const overview = screen.getByText('Course overview');
      const prometheus = screen.getByText('Prometheus');
      expect(headings[0]!.compareDocumentPosition(overview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(headings[1]!.compareDocumentPosition(prometheus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(
        headings[1]!.compareDocumentPosition(screen.getByText('Prerequisites')) & Node.DOCUMENT_POSITION_PRECEDING
      ).toBeTruthy();
    });

    it('leaves a path whose milestones carry no section exactly as before', () => {
      render(<LearningPathTableOfContents milestones={milestones} baseUrl={baseUrl} />);

      expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0);
    });
  });
});

it('shows the topic above the title and updates the completion count and progress for the selected track', () => {
  setCompletedSlugs(new Set(['set-up']));
  const builderMilestones = [
    milestones[0]!,
    milestones[1]!,
    { number: 3, title: 'Build', url: `${baseUrl}build/content.json`, isActive: false },
  ];
  render(
    <LearningPathTableOfContents
      fullPage
      title="Build dashboards"
      category="visualization"
      milestones={milestones}
      baseUrl={baseUrl}
      tracks={[
        { trackId: 'builder', label: 'Builder', milestones: builderMilestones },
        { trackId: 'engineer', label: 'Engineer', milestones },
        { trackId: 'seller', label: 'Seller', milestones },
      ]}
    />
  );
  const hero = screen.getByTestId('learning-paths-cover-hero');
  const eyebrow = within(hero).getByText('Dashboards');
  const title = within(hero).getByRole('heading', { name: 'Build dashboards' });
  expect(eyebrow).toBeInTheDocument();
  expect(eyebrow.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(hero).not.toHaveTextContent('Learning path');
  expect(screen.getByText('1 of 2 completed')).toBeInTheDocument();
  const fundamentalsProgress = screen.getByRole('progressbar', { name: /through Fundamentals/ });
  expect(fundamentalsProgress).toHaveAttribute('aria-valuemax', '100');
  expect(
    Array.from(fundamentalsProgress.querySelectorAll('[data-segment-state]')).map((segment) =>
      segment.getAttribute('data-segment-state')
    )
  ).toEqual(['done', 'current']);
  expect(fundamentalsProgress.parentElement).toHaveTextContent('1 of 2 completed(50%)');
  expect(hero).not.toHaveTextContent('2 modules');
  const track = screen.getByRole('combobox', { name: 'Altitude' });
  expect(track).toHaveDisplayValue('Fundamentals (default)');
  expect(
    within(track)
      .getAllByRole('option')
      .map((option) => option.textContent)
  ).toEqual(['Fundamentals (default)', 'Builder', 'Engineer', 'Seller']);
  fireEvent.change(track, { target: { value: 'builder' } });
  expect(track).toHaveDisplayValue('Builder');
  expect(screen.getByText('1 of 3 completed')).toBeInTheDocument();
  const builderProgress = screen.getByRole('progressbar', { name: /through Builder/ });
  expect(builderProgress).toBeInTheDocument();
  expect(
    Array.from(builderProgress.querySelectorAll('[data-segment-state]')).map((segment) =>
      segment.getAttribute('data-segment-state')
    )
  ).toEqual(['done', 'current', 'upcoming']);
  expect(screen.getByRole('button', { name: 'Build' })).toHaveAttribute(
    'data-milestone-url',
    `${baseUrl}build/content.json`
  );
});

it('shows available course metadata and does not reuse the default estimate for another track', () => {
  getBadgeForPathMock.mockReturnValue({ id: 'core-badge', title: 'Core Concepts', icon: 'grafana' });
  render(
    <LearningPathTableOfContents
      fullPage
      organization
      estimatedMinutes={25}
      pathId="core-grafana-concepts-lj"
      title="Build dashboards"
      category="visualization"
      milestones={milestones}
      baseUrl={baseUrl}
      tracks={[{ trackId: 'builder', label: 'Builder', milestones }]}
    />
  );
  const topic = screen.getByRole('link', { name: 'Dashboards' });
  expect(topic).toHaveAttribute('href', '/a/grafana-pathfinder-app/browse?topic=dashboards');
  fireEvent.click(topic);
  expect(locationService.push).toHaveBeenCalledWith('/a/grafana-pathfinder-app/browse?topic=dashboards');
  const eyebrow = within(topic.parentElement!);
  expect(eyebrow.getByText('25 min')).toBeInTheDocument();
  expect(eyebrow.getByText('·')).toHaveAttribute('aria-hidden', 'true');
  expect(screen.getByText('Your organization')).toBeInTheDocument();
  expect(screen.queryByText('Earn this badge')).not.toBeInTheDocument();
  expect(screen.queryByText('Core Concepts')).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: 'Altitude' }), { target: { value: 'builder' } });
  expect(screen.queryByText('25 min')).not.toBeInTheDocument();
  expect(eyebrow.queryByText('·')).not.toBeInTheDocument();
});

it('shows the estimate above the title without a separator when the course has no topic', () => {
  render(
    <LearningPathTableOfContents
      fullPage
      title="Demo"
      estimatedMinutes={25}
      milestones={milestones}
      baseUrl={baseUrl}
    />
  );

  const estimate = screen.getByText('25 min');
  expect(estimate.compareDocumentPosition(screen.getByRole('heading', { name: 'Demo' }))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
  expect(within(estimate.parentElement!).queryByText('·')).not.toBeInTheDocument();
});

it('looks up artwork and the curated time estimate by course URL', () => {
  render(
    <LearningPathTableOfContents
      fullPage
      title="Explore metrics"
      baseUrl="https://grafana.com/docs/learning-paths/drilldown-metrics"
      milestones={milestones.map((milestone) => ({ ...milestone, estimatedMinutes: 10 }))}
      tracks={[
        {
          trackId: 'builder',
          label: 'Builder',
          milestones: milestones.map((milestone) => ({ ...milestone, estimatedMinutes: 12 })),
        },
      ]}
    />
  );
  expect(screen.getByRole('img', { name: /Metrics Drilldown displaying/ })).toBeInTheDocument();
  const hero = screen.getByTestId('learning-paths-cover-hero');
  expect(within(hero).getByText('15 min')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: 'Altitude' }), { target: { value: 'builder' } });
  expect(within(hero).queryByText('15 min')).not.toBeInTheDocument();
  expect(within(hero).getByText('24 min')).toBeInTheDocument();
});

it('keeps the overview current segment and completed total aligned with published lessons', () => {
  setCompletedSlugs(new Set());
  peekAllMock.mockReturnValue({});
  const withLockedFirst = [{ ...milestones[0]!, isLocked: true }, milestones[1]!];
  const { rerender } = render(<LearningPathTableOfContents fullPage milestones={withLockedFirst} baseUrl={baseUrl} />);
  const progress = screen.getByRole('progressbar');
  expect(screen.getByText('0 of 1 completed')).toBeInTheDocument();
  expect(progress.querySelector('[data-segment-state="current"]')).toBeInTheDocument();
  expect(screen.getByTestId('learning-paths-toc-cta')).toHaveAttribute('data-milestone-url', milestones[1]!.url);
  setCompletedSlugs(new Set(['explore']));
  rerender(<LearningPathTableOfContents fullPage milestones={withLockedFirst} baseUrl={baseUrl} />);
  expect(screen.getByText('1 of 1 completed')).toBeInTheDocument();
  expect(progress).toHaveAttribute('aria-valuenow', '100');
  expect(progress.querySelector('[data-segment-state="done"]')).toBeInTheDocument();
  expect(progress.querySelector('[data-segment-state="current"]')).not.toBeInTheDocument();
});
