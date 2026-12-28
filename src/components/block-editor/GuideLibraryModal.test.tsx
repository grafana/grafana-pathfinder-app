import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { decodeAppPlatformGuideBlocks } from '../../types/app-platform-guide-compat';
import { lintGuide } from './lint/guide-lint';
import { GuideLibraryModal, type GuideLibraryModalProps, type StoredGuide } from './GuideLibraryModal';
import { subscribeCatalogView } from '../../global-state/package-browser';
import { reportAppInteraction } from '../../lib/analytics';
import type { CustomGuideRepositoryEntry } from '../../lib/custom-guide-repository-client';

jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));

// Combobox measures its options on a canvas and observes its scroll area; jsdom implements neither.
const originalObserver = global.IntersectionObserver;
let canvasSpy: jest.SpyInstance;
beforeAll(() => {
  global.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  canvasSpy = jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ measureText: () => ({ width: 100 }) } as unknown as CanvasRenderingContext2D);
});
afterAll(() => {
  global.IntersectionObserver = originalObserver;
  canvasSpy.mockRestore();
});

function library(props: Partial<GuideLibraryModalProps>) {
  return (
    <GuideLibraryModal
      isOpen
      onClose={jest.fn()}
      guides={[]}
      isLoading={false}
      error={null}
      readGuide={jest.fn()}
      onLoadGuide={jest.fn()}
      onDeleteGuide={jest.fn()}
      onRefresh={jest.fn()}
      {...props}
    />
  );
}

const renderLibrary = (props: Partial<GuideLibraryModalProps>) => render(library(props));

/** A read the test settles by hand. */
function pendingRead() {
  let settle!: { resolve: (value: StoredGuide) => void; reject: (reason: unknown) => void };
  const promise = new Promise<StoredGuide | undefined>((resolve, reject) => (settle = { resolve, reject }));
  return { promise, settle };
}

// Grafana's Button disables through aria-disabled, which toBeDisabled() does not read.
const loadDisabled = () =>
  screen.getByRole('button', { name: /^(Load|Opening…)$/ }).getAttribute('aria-disabled') === 'true';

const stored = (name: string) => ({ metadata: { name }, spec: { id: name, title: name, blocks: [] } });
const entry = (name: string) => ({ id: name, name, title: name });

describe('GuideLibraryModal', () => {
  it('cancels a load in flight when the library is dismissed, so later edits survive', async () => {
    const read = pendingRead();
    const onLoadGuide = jest.fn();
    renderLibrary({ guides: [entry('g')], readGuide: jest.fn(() => read.promise), onLoadGuide });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await act(async () => read.settle.resolve(stored('g')));

    expect(onLoadGuide).not.toHaveBeenCalled();
  });

  it('drops the error of a load that fails after the library was dismissed', async () => {
    const read = pendingRead();
    renderLibrary({ guides: [entry('g')], readGuide: jest.fn(() => read.promise) });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await act(async () => read.settle.reject(new Error('read failed')));

    expect(screen.queryByText('read failed')).not.toBeInTheDocument();
  });

  it('re-enables Load at once after a dismissal, even while the cancelled read hangs', () => {
    renderLibrary({ guides: [entry('g')], readGuide: jest.fn(() => pendingRead().promise) });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(loadDisabled()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(loadDisabled()).toBe(false);
  });

  it('keeps a newer load running when a cancelled one settles', async () => {
    const first = pendingRead();
    const second = pendingRead();
    const readGuide = jest.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onLoadGuide = jest.fn();
    renderLibrary({ guides: [entry('g')], readGuide, onLoadGuide });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await act(async () => first.settle.resolve(stored('g')));

    expect(loadDisabled()).toBe(true);
    expect(onLoadGuide).not.toHaveBeenCalled();
    await act(async () => second.settle.resolve(stored('g')));
    expect(onLoadGuide).toHaveBeenCalledTimes(1);
  });

  it('lists catalogue entries by title and resource name, without a block count', () => {
    renderLibrary({
      guides: [{ id: 'team-guide', name: 'team-guide-v2', title: 'Team guide', status: 'published' }],
    });

    expect(screen.getByText('Team guide')).toBeInTheDocument();
    expect(screen.getByText('team-guide-v2')).toBeInTheDocument();
    expect(within(screen.getByRole('list')).getByText('Published')).toBeInTheDocument();
    expect(screen.queryByText(/blocks/)).not.toBeInTheDocument();
  });

  it('shows only the error, not the empty-library prompt, when the catalogue is unavailable', () => {
    renderLibrary({ error: 'The guide library is unavailable (obo-unavailable).' });

    expect(screen.getByText('The guide library is unavailable (obo-unavailable).')).toBeInTheDocument();
    expect(screen.queryByText('No guides in library.')).not.toBeInTheDocument();
  });

  it('reads the selected guide by resource name when loaded', async () => {
    const blocks = [{ type: 'markdown', content: 'Hello' }];
    const readGuide = jest.fn().mockResolvedValue({
      metadata: { name: 'team-guide-v2' },
      spec: { id: 'team-guide', title: 'Team guide', blocks },
    });
    const onLoadGuide = jest.fn();
    renderLibrary({
      guides: [{ id: 'team-guide', name: 'team-guide-v2', title: 'Team guide' }],
      readGuide,
      onLoadGuide,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    await waitFor(() => expect(onLoadGuide).toHaveBeenCalled());
    expect(readGuide).toHaveBeenCalledWith('team-guide-v2');
    expect(onLoadGuide).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'team-guide', title: 'Team guide', blocks }),
      'team-guide-v2',
      await readGuide.mock.results[0]!.value
    );
  });

  it('opens an unfinished multistep draft for editing while runtime readers reject it', async () => {
    const blocks = [{ type: 'multistep', content: 'In progress', steps: [] }];
    const onLoadGuide = jest.fn();
    renderLibrary({
      guides: [{ id: 'draft', name: 'draft', title: 'Draft' }],
      readGuide: jest.fn().mockResolvedValue({
        metadata: { name: 'draft' },
        spec: { id: 'draft', title: 'Draft', blocks },
      }),
      onLoadGuide,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    await waitFor(() =>
      expect(onLoadGuide).toHaveBeenCalledWith(expect.objectContaining({ blocks }), 'draft', expect.anything())
    );
    expect(lintGuide(onLoadGuide.mock.calls[0][0]).forPath(['blocks', 0, 'steps'])).toEqual(
      expect.arrayContaining([expect.objectContaining({ severity: 'error' })])
    );
    expect(decodeAppPlatformGuideBlocks(blocks).ok).toBe(false);
  });

  it('reports a stored guide with missing blocks when loaded', async () => {
    renderLibrary({
      guides: [{ id: 'broken', name: 'broken', title: 'Broken guide' }],
      readGuide: jest
        .fn()
        .mockResolvedValue({ metadata: { name: 'broken' }, spec: { id: 'broken', title: 'Broken guide' } }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    expect(await screen.findByText('Cannot load guide: missing or invalid blocks array')).toBeInTheDocument();
  });

  it('reports a guide deleted since the catalogue was listed', async () => {
    const onLoadGuide = jest.fn();
    renderLibrary({
      guides: [{ id: 'gone', name: 'gone', title: 'Gone guide' }],
      readGuide: jest.fn().mockResolvedValue(undefined),
      onLoadGuide,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    expect(await screen.findByText('Cannot load guide: "gone" was not found on the server')).toBeInTheDocument();
    expect(onLoadGuide).not.toHaveBeenCalled();
  });

  it('shows a failed read instead of loading', async () => {
    renderLibrary({
      guides: [{ id: 'team-guide', name: 'team-guide', title: 'Team guide' }],
      readGuide: jest
        .fn()
        .mockRejectedValue(new Error('Could not read the saved guide "team-guide": denied (HTTP 403)')),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    expect(
      await screen.findByText('Could not read the saved guide "team-guide": denied (HTTP 403)')
    ).toBeInTheDocument();
  });
});

describe('GuideLibraryModal search and filters', () => {
  const guides: CustomGuideRepositoryEntry[] = [
    {
      id: 'onboarding',
      name: 'onboarding',
      title: 'Team onboarding',
      status: 'published',
      manifest: { type: 'path', description: 'First week checklist', category: 'getting-started' },
    },
    {
      id: 'latency',
      name: 'latency',
      title: 'Latency panels',
      status: 'draft',
      manifest: { type: 'guide', category: 'dashboards' },
    },
  ];
  const many = (count: number) => Array.from({ length: count }, (_, i) => entry(`guide-${String(i).padStart(3, '0')}`));

  const titles = () => screen.queryAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
  const searchBox = () => screen.getByRole('textbox', { name: 'Search guides and learning paths' });
  const search = (value: string) => fireEvent.change(searchBox(), { target: { value } });
  const typeInto = async (name: string, text: string) => {
    const filter = screen.getByRole('combobox', { name });
    // The modal moves focus into itself after a frame, and that blur would close the menu.
    await waitFor(() => expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement));
    fireEvent.change(filter, { target: { value: text } });
    await act(async () => {});
    expect(filter).toHaveAttribute('aria-expanded', 'true');
    return filter;
  };
  const choose = async (name: string, label: string, value: string) => {
    const filter = await typeInto(name, label);
    expect(filter).toHaveAttribute('aria-activedescendant', `combobox-option-${value}`);
    fireEvent.keyDown(filter, { key: 'Enter' });
    return filter;
  };

  it('finds a draft by its description or category as the author types', () => {
    renderLibrary({ guides });

    search('checklist');
    expect(titles()).toEqual(['Team onboarding']);
    search('dashboards');
    expect(titles()).toEqual(['Latency panels']);
    expect(screen.getByRole('status')).toHaveTextContent(/^1 result$/);
  });

  it('filters by status, format, and topic', async () => {
    renderLibrary({ guides });

    fireEvent.click(screen.getByRole('radio', { name: 'Draft' }));
    expect(titles()).toEqual(['Latency panels']);
    fireEvent.click(screen.getByRole('radio', { name: 'Published' }));
    expect(titles()).toEqual(['Team onboarding']);
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));

    await choose('Format', 'Learning paths', 'path');
    expect(titles()).toEqual(['Team onboarding']);
    await choose('Format', 'All formats', 'all');
    await choose('Topic', 'Dashboards', 'Dashboards');
    expect(titles()).toEqual(['Latency panels']);
  });

  it.each([
    ['Format', 'Learning paths', 'path', 'guides', 'guide', 'Guides'],
    ['Topic', 'Getting started', 'Getting started', 'dash', 'Dashboards', 'Dashboards'],
  ])('replaces a chosen %s with the match being typed', async (name, first, firstValue, typed, value, label) => {
    renderLibrary({ guides });
    await choose(name, first, firstValue);
    expect(titles()).toEqual(['Team onboarding']);

    const filter = await choose(name, typed, value);
    expect(titles()).toEqual(['Latency panels']);
    expect(filter).toHaveValue(label);
  });

  it.each([
    ['Format', 'Learning paths', 'path'],
    ['Topic', 'Getting started', 'Getting started'],
  ])('keeps the chosen %s when nothing matches the typed text', async (name, label, value) => {
    renderLibrary({ guides });
    await choose(name, label, value);

    const filter = await typeInto(name, 'zzz');
    fireEvent.keyDown(filter, { key: 'Enter' });
    fireEvent.blur(filter);
    await act(async () => {});

    expect(titles()).toEqual(['Team onboarding']);
    expect(filter).toHaveValue(label);
  });

  it('finds a guide by the topic name its card shows', () => {
    renderLibrary({ guides: [{ ...entry('billing'), manifest: { category: 'k6' } }, ...guides] });
    search('performance testing');
    expect(titles()).toEqual(['billing']);
  });

  it('labels an author-defined topic in sentence case', async () => {
    renderLibrary({ guides: [{ ...entry('billing'), manifest: { category: 'payments-team' } }, ...guides] });

    await choose('Topic', 'payments team', 'Payments team');
    expect(titles()).toEqual(['billing']);
    expect(screen.getByRole('combobox', { name: 'Topic' })).toHaveValue('Payments team');
  });

  it('offers a way back when nothing matches', () => {
    renderLibrary({ guides });

    search('kubernetes');
    expect(titles()).toEqual([]);
    expect(screen.getByText('No guides match these filters')).toBeInTheDocument();
    expect(screen.queryByText('No guides in library.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(titles()).toEqual(['Latency panels', 'Team onboarding']);
    expect(searchBox()).toHaveValue('');
  });

  it('loads results in batches, and starts again from the first batch when the search changes', () => {
    renderLibrary({ guides: many(60) });
    expect(titles()).toHaveLength(24);
    expect(screen.getByText('Showing 24 of 60 results')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(titles()).toHaveLength(48);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(titles()).toHaveLength(60);
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();

    search('guide');
    expect(titles()).toHaveLength(24);
  });

  it('returns to the top of the list when a filter changes, where the best matches are', () => {
    renderLibrary({ guides: many(60) });
    const list = screen.getByRole('list').parentElement!;
    list.scrollTop = 900;

    search('guide');

    expect(list.scrollTop).toBe(0);
  });

  it('keeps the search and the place in the list while a refresh runs', () => {
    const { rerender } = renderLibrary({ guides });
    search('latency');
    const scroller = () => screen.getByRole('list').parentElement!;
    const before = scroller();
    before.scrollTop = 300;
    expect(screen.queryByTestId('Spinner')).not.toBeInTheDocument();

    rerender(library({ guides, isLoading: true }));
    expect(screen.getByTestId('Spinner')).toBeInTheDocument();

    rerender(library({ guides: [...guides], isLoading: false }));
    expect(scroller()).toBe(before);
    expect(before.scrollTop).toBe(300);
    expect(searchBox()).toHaveValue('latency');
    expect(titles()).toEqual(['Latency panels']);
  });

  it('shows every guide again when the topic being filtered loses its last guide', async () => {
    const { rerender } = renderLibrary({ guides });
    await choose('Topic', 'Dashboards', 'Dashboards');

    rerender(library({ guides: guides.slice(0, 1) }));

    expect(titles()).toEqual(['Team onboarding']);
    expect(screen.getByRole('combobox', { name: 'Topic' })).toHaveValue('All topics');

    rerender(library({ guides }));
    expect(titles()).toEqual(['Latency panels', 'Team onboarding']);
  });

  it('starts again from the top when a refresh removes the topic being filtered', async () => {
    const logs = many(30).map((guide) => ({ ...guide, manifest: { category: 'logs' } }));
    const { rerender } = renderLibrary({ guides: [...logs, ...guides] });
    await choose('Topic', 'Logs', 'Logs');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(titles()).toHaveLength(30);
    const list = screen.getByRole('list').parentElement!;
    list.scrollTop = 600;

    rerender(library({ guides: many(60) }));
    expect(titles()).toHaveLength(24);
    expect(list.scrollTop).toBe(0);
  });

  it('opens unfiltered each time, so a guide saved since is not hidden by an old search', () => {
    const { rerender } = renderLibrary({ guides });
    search('latency');

    rerender(library({ guides, isOpen: false }));
    rerender(library({ guides, isOpen: true }));

    expect(searchBox()).toHaveValue('');
    expect(titles()).toHaveLength(2);
  });

  it('loads and deletes the resource on the card, even when two share a guide id and title', async () => {
    const readGuide = jest.fn().mockResolvedValue(stored('copy'));
    const onDeleteGuide = jest.fn().mockResolvedValue(undefined);
    renderLibrary({
      guides: [
        { id: 'same', name: 'original', title: 'Same' },
        { id: 'same', name: 'copy', title: 'Same' },
      ],
      readGuide,
      onDeleteGuide,
    });
    const card = within(screen.getByText('copy').closest('li')!);

    fireEvent.click(card.getByRole('button', { name: 'Delete Same (copy)' }));
    expect(screen.getByText('Are you sure you want to delete "Same" (copy)?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onDeleteGuide).toHaveBeenCalledWith('copy'));
    fireEvent.click(card.getByRole('button', { name: 'Load' }));

    await waitFor(() => expect(readGuide).toHaveBeenCalledWith('copy'));
  });

  it('marks the guide being deleted as busy until the delete settles', async () => {
    let finish = () => {};
    renderLibrary({ guides, onDeleteGuide: () => new Promise<void>((resolve) => (finish = resolve)) });
    const deleteButton = () => screen.getByRole('button', { name: 'Delete Latency panels (latency)' });

    fireEvent.click(deleteButton());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(deleteButton()).toHaveAttribute('aria-disabled', 'true');
    expect(within(deleteButton()).getByTestId('spinner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Team onboarding (onboarding)' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );

    await act(async () => finish());
    expect(deleteButton()).toHaveAttribute('aria-disabled', 'false');
  });

  it('blocks loads and deletes while the list refreshes, when a card may describe a guide that was since replaced', () => {
    const readGuide = jest.fn(() => pendingRead().promise);
    const { rerender } = renderLibrary({ guides: [entry('g')], readGuide, isLoading: true });
    const deleteButton = () => screen.getByRole('button', { name: 'Delete g (g)' });
    fireEvent.click(deleteButton());
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(screen.queryByText('Delete guide?')).not.toBeInTheDocument();
    expect(readGuide).not.toHaveBeenCalled();

    rerender(library({ guides: [entry('g')], readGuide }));
    expect(deleteButton()).toHaveAttribute('aria-disabled', 'false');
    expect(loadDisabled()).toBe(false);
  });

  it('asks nothing about deleting while a guide loads, since the load closes the library', () => {
    renderLibrary({ guides: [entry('g')], readGuide: () => pendingRead().promise });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete g (g)' }));
    expect(screen.queryByText('Delete guide?')).not.toBeInTheDocument();
  });

  it('keeps focus on Load while the guide opens, so a failed load returns the author to its card', () => {
    renderLibrary({ guides: [entry('g')], readGuide: () => pendingRead().promise });
    const load = screen.getByRole<HTMLButtonElement>('button', { name: 'Load' });
    load.focus();
    fireEvent.click(load);
    expect(screen.getByRole('button', { name: 'Opening…' })).toHaveFocus();
    expect(loadDisabled()).toBe(true);
    // Browsers drop focus from a natively disabled button; jsdom does not.
    expect(load.disabled).toBe(false);
  });

  it.each(['Format', 'Topic'])('keeps what is being typed into %s when a refresh lands', async (name) => {
    const { rerender } = renderLibrary({ guides, isLoading: true });
    const filter = await typeInto(name, 'a');

    rerender(library({ guides: [...guides, { ...entry('billing'), manifest: { category: 'payments' } }] }));
    await act(async () => {});
    expect(screen.getByRole('combobox', { name })).toBe(filter);
    expect(filter).toHaveValue('a');
  });

  it.each([
    ['loki', 'Logs', 'logs'],
    ['_logs', 'Logs', 'logs'],
    ['metric', 'Metrics', 'metrics'],
    ['other', 'Other topics', 'uncategorized'],
    ['other_topics', 'Other topics', 'uncategorized'],
    ['__', 'Other topics', 'uncategorized'],
  ])('files the category %s under a single %s topic', async (category, label, sibling) => {
    const labelled = [category, sibling].map((name) => ({ ...entry(name), manifest: { category: name } }));
    renderLibrary({ guides: [...labelled, ...guides] });

    const filter = await typeInto('Topic', label);
    // The arrow key would move on if a second option had the same label.
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    expect(filter).toHaveAttribute('aria-activedescendant', `combobox-option-${label}`);
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    expect(filter).toHaveAttribute('aria-activedescendant', `combobox-option-${label}`);
    fireEvent.keyDown(filter, { key: 'Enter' });
    expect(titles().sort()).toEqual([category, sibling].sort());
  });

  it('tells a topic called "all" from no topic filter', async () => {
    renderLibrary({ guides: [{ ...entry('billing'), manifest: { category: 'all' } }, ...guides] });
    expect(titles()).toHaveLength(3);

    await choose('Topic', 'All', 'All');
    expect(titles()).toEqual(['billing']);
  });

  it("leaves Explore's saved view and analytics alone", async () => {
    const exploreChanged = jest.fn();
    const unsubscribe = subscribeCatalogView(exploreChanged);
    renderLibrary({ guides, readGuide: jest.fn().mockResolvedValue(stored('latency')) });

    search('latency');
    fireEvent.blur(searchBox());
    await choose('Topic', 'Dashboards', 'Dashboards');
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await act(async () => {});

    expect(reportAppInteraction).not.toHaveBeenCalled();
    expect(exploreChanged).not.toHaveBeenCalled();
    unsubscribe();
  });
});
