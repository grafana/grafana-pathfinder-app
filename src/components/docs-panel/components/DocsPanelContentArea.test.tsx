jest.mock('../../../utils/openfeature', () => ({ useBooleanFlag: () => true, getFeatureFlagValue: () => false }));

import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { config } from '@grafana/runtime';
import { resetGuideVersionImpressions } from './GuideVersionNotice';
import { testIds } from '../../../constants/testIds';
import { DocsPanelContentArea, type DocsPanelContentAreaProps } from './DocsPanelContentArea';
import { setActiveTabUrl } from '../../../global-state/content-key';
import { publishGuideIndex, evictAllGuideIndexes } from '../../../global-state/active-guide-index';
import { computeGuideBlockIndex } from '../../../lib/guide-stats';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    vars ? fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(vars[name] ?? '')) : fallback,
}));

jest.mock('@grafana/data', () => ({
  ...jest.requireActual('@grafana/data'),
  usePluginContext: () => ({ meta: { jsonData: {} } }),
}));

jest.mock('../../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  getContentTypeForAnalytics: jest.fn(() => 'docs'),
  tabTypeToContentType: jest.fn(() => 'docs'),
  AnalyticsLinkType: { ExternalBrowser: 'external_browser' },
  UserInteraction: {
    GuideVersionUnsupportedShown: 'guide_version_unsupported_shown',
    DocsPanelInteraction: 'docs_panel_interaction',
    OpenExtraResource: 'open_extra_resource',
  },
}));

jest.mock('../../../docs-retrieval', () => ({
  journeyMilestonePercentages: jest.fn((_baseUrl, milestones: unknown[]) =>
    milestones.map((milestone) => ({ milestone, percent: 0 }))
  ),
  isJourneyCoverPage: (content: any) =>
    content.type === 'learning-journey' && content.metadata.learningJourney?.currentMilestone === 0,
  resolveActiveMilestoneToolbarContext: jest.requireActual('../../../docs-retrieval/active-milestone-sequence')
    .resolveActiveMilestoneToolbarContext,
  resolveActiveMilestoneSequence: jest.requireActual('../../../docs-retrieval/active-milestone-sequence')
    .resolveActiveMilestoneSequence,
}));

// Heavy leaf children are irrelevant to these tests — stub them out so the
// branch renders without their dependency trees. ContentRenderer reports the
// completion prop it was mounted with so the completion-boundary tests can read it.
const mockRenderedCompletions: unknown[] = [];
const mockRenderedSequences: unknown[] = [];
const mockRenderedCourseOverviews: boolean[] = [];
const mockRenderedCompletionFlags: boolean[] = [];
let mockContinueToNextMilestone: (() => Promise<void> | void) | undefined;
let mockCompletionPanelVisibilityChange: ((visible: boolean) => void) | undefined;
jest.mock('../../content-renderer/content-renderer', () => ({
  ContentRenderer: ({
    completion,
    fullPageOverview,
    showGeneratedTitle,
    onActiveTrackChange,
    initialActiveTrackId,
    completionSequence,
    completionPanelEnabled,
    onContinueToNextMilestone,
    onCompletionPanelVisibilityChange,
  }: {
    completion: unknown;
    fullPageOverview?: boolean;
    showGeneratedTitle?: boolean;
    completionSequence?: unknown;
    completionPanelEnabled?: boolean;
    onCompletionPanelVisibilityChange?: (visible: boolean) => void;
    onContinueToNextMilestone?: () => Promise<void> | void;
    onActiveTrackChange?: (trackId: string | null, milestones: unknown) => void;
    initialActiveTrackId?: string | null;
  }) => {
    mockRenderedCompletions.push(completion);
    mockRenderedCourseOverviews.push(Boolean(fullPageOverview));
    mockRenderedSequences.push(completionSequence);
    mockRenderedCompletionFlags.push(completionPanelEnabled ?? false);
    mockContinueToNextMilestone = onContinueToNextMilestone;
    mockCompletionPanelVisibilityChange = onCompletionPanelVisibilityChange;
    return (
      <>
        <div data-testid="guide-content" data-show-generated-title={showGeneratedTitle} />
        <div data-testid="initial-active-track-id">{initialActiveTrackId ?? ''}</div>
        <button onClick={() => onActiveTrackChange?.('builder', [])}>Select builder track</button>
      </>
    );
  },
}));
// Renders a real button wired to the received onOpenDocsPage so the
// devtools-cover-open explicitGuideId derivation (DocsPanelContentArea's own
// wrapper) can be exercised, not just rendered as a no-op.
jest.mock('../../SelectorDebugPanel', () => ({
  SelectorDebugPanel: ({
    onOpenDocsPage,
  }: {
    onOpenDocsPage: (url: string, title: string, packageInfo?: any) => void;
  }) => (
    <button
      data-testid="devtools-open-docs-page"
      onClick={() =>
        onOpenDocsPage('bundled:the-path/content.json', 'The Path', { packageManifest: { id: 'the-path' } })
      }
    >
      Open
    </button>
  ),
}));
jest.mock('../../guide-language', () => ({
  GuideLanguageSlot: ({ guideUrl }: { guideUrl?: string }) => (
    <div data-testid="guide-language-slot" data-guide-url={guideUrl} />
  ),
  TranslationNoticeSlot: ({
    guideUrl,
    translation,
  }: {
    guideUrl?: string;
    translation?: { language: string; staleBlockIds: string[] };
  }) => (
    <div
      data-testid="translation-notice-slot"
      data-guide-url={guideUrl}
      data-translation-language={translation?.language}
      data-stale-count={translation?.staleBlockIds.length}
    />
  ),
}));

jest.mock('../../../hooks/usePathfinderPluginConfig', () => ({
  usePathfinderPluginConfig: () => ({ config: {} }),
}));

jest.mock('./LearningJourneyMilestoneToolbar', () => ({ LearningJourneyMilestoneToolbar: () => null }));
jest.mock('./PanelModeActionButtons', () => ({ PanelModeActionButtons: () => null }));

const originalResizeObserver = global.ResizeObserver;
beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterAll(() => {
  global.ResizeObserver = originalResizeObserver;
});

const { reportAppInteraction } = jest.requireMock('../../../lib/analytics');
const { journeyMilestonePercentages } = jest.requireMock('../../../docs-retrieval');

function makeProps(overrides: Partial<DocsPanelContentAreaProps> = {}): DocsPanelContentAreaProps {
  const activeTab: any = {
    id: 'tab-1',
    title: 'My guide',
    type: 'learning-journey',
    baseUrl: 'https://example.com/guide',
    currentUrl: 'https://example.com/guide',
    content: { url: 'https://example.com/guide', type: 'docs', metadata: {}, content: '' },
    isLoading: false,
    error: null,
  };

  // Proxy returns each requested style key as its own class name — every
  // `styles.foo` access yields a truthy string without hand-maintaining a map.
  const styles = new Proxy({}, { get: (_target, prop) => String(prop) }) as any;

  return {
    styles,
    journeyStyles: 'journeyStyles',
    docsStyles: 'docsStyles',
    interactiveStyles: 'interactiveStyles',
    prismStyles: 'prismStyles',
    model: {
      setActiveTab: jest.fn(),
      openEditorTab: jest.fn(),
      confirmAlignment: jest.fn(),
      dismissAlignment: jest.fn(),
      canNavigateNext: jest.fn(() => false),
      navigateToNextMilestone: jest.fn(),
      setActiveTrackId: jest.fn(),
    } as any,
    contextPanel: { Component: () => null } as any,
    isFullScreenActive: false,
    isRecommendationsTab: false,
    isEditorUser: false,
    isDevMode: false,
    isWysiwygPreview: false,
    activeTab,
    stableContent: activeTab.content,
    hasInteractiveProgress: false,
    progressKey: null,
    alignmentPendingValue: { isPending: false, startingLocation: null },
    contentRef: React.createRef<HTMLDivElement>(),
    handleResetGuide: jest.fn(),
    reloadActiveTab: jest.fn(),
    restoreScrollPosition: jest.fn(),
    ...overrides,
  };
}

describe('sidebar sticky progress eligibility', () => {
  beforeEach(() => evictAllGuideIndexes());

  it.each(['docs', 'cover'] as const)('hides sticky progress on %s content', async (kind) => {
    const props = makeProps();
    const url = `https://example.com/${kind}`;
    setActiveTabUrl(url);
    props.stableContent = {
      ...props.stableContent!,
      url,
      type: kind === 'cover' ? 'learning-journey' : 'docs',
      metadata: kind === 'cover' ? { learningJourney: { currentMilestone: 0 } } : {},
    } as any;
    if (kind === 'cover') {
      publishGuideIndex({
        contentKey: url,
        index: computeGuideBlockIndex([{ type: 'quiz' }]),
        denominatorSource: 'live-pre-inlining',
      });
    }
    render(<DocsPanelContentArea {...props} />);
    await act(async () => {});
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('keeps the guide completion percentage when the guide publishes a step count', async () => {
    const props = makeProps();
    const url = props.stableContent!.url;
    setActiveTabUrl(url);
    render(<DocsPanelContentArea {...props} />);
    await act(async () => {});
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    act(() =>
      publishGuideIndex({
        contentKey: url,
        index: computeGuideBlockIndex([{ type: 'quiz' }]),
        denominatorSource: 'live-pre-inlining',
      })
    );
    expect(await screen.findByText('0% complete')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('pathfinder-step-progress', { detail: { completedCount: 1, totalSteps: 5 } })
      );
    });
    const bar = screen.getByRole('progressbar', { name: 'Guide progress: 0% complete' });
    expect(bar).toHaveAttribute('aria-valuenow', '0');
    expect(bar.querySelector('[style*="width"]')).toHaveStyle({ width: '0%' });
  });

  it('hides guide progress for a path lesson with tracked exercises', async () => {
    const props = makeProps();
    const url = props.stableContent!.url;
    const content = {
      ...props.stableContent!,
      type: 'learning-journey' as const,
      metadata: {
        title: 'Lesson',
        learningJourney: {
          baseUrl: 'backend-guide:path',
          currentMilestone: 1,
          totalMilestones: 1,
          milestones: [{ number: 1, url, title: 'Lesson', isActive: true }],
        },
      },
    };
    publishGuideIndex({
      contentKey: url,
      index: computeGuideBlockIndex([{ type: 'quiz' }]),
      denominatorSource: 'live-pre-inlining',
    });

    render(<DocsPanelContentArea {...props} activeTab={{ ...props.activeTab!, content }} stableContent={content} />);
    await act(async () => {});

    expect(screen.queryByTestId(testIds.guideProgress.bar)).not.toBeInTheDocument();
  });
});

describe('DocsPanelContentArea guide language slots', () => {
  it('mounts both slots for the open guide on the sidebar surface', () => {
    render(<DocsPanelContentArea {...makeProps()} />);

    expect(screen.getByTestId('guide-language-slot')).toHaveAttribute('data-guide-url', 'https://example.com/guide');
    expect(screen.getByTestId('translation-notice-slot')).toHaveAttribute(
      'data-guide-url',
      'https://example.com/guide'
    );
  });

  it('passes the translation annotation of the open guide to the notice slot', () => {
    const stableContent: any = {
      url: 'https://example.com/guide',
      type: 'docs',
      metadata: {},
      lastFetched: '',
      content: JSON.stringify({
        id: 'guide',
        title: 'Guide',
        blocks: [],
        translation: {
          language: 'ja',
          canonicalLanguage: 'en',
          canonicalTitle: 'Guide',
          staleBlockIds: ['a', 'b'],
          fallbackBlockIds: [],
        },
      }),
    };
    render(<DocsPanelContentArea {...makeProps({ stableContent })} />);

    const slot = screen.getByTestId('translation-notice-slot');
    expect(slot).toHaveAttribute('data-translation-language', 'ja');
    expect(slot).toHaveAttribute('data-stale-count', '2');
  });

  it('passes no annotation for a canonical guide', () => {
    render(<DocsPanelContentArea {...makeProps()} />);

    expect(screen.getByTestId('translation-notice-slot')).not.toHaveAttribute('data-translation-language');
  });

  it('does not mount them before content has loaded', () => {
    render(<DocsPanelContentArea {...makeProps({ stableContent: null })} />);

    expect(screen.queryByTestId('guide-language-slot')).not.toBeInTheDocument();
    expect(screen.queryByTestId('translation-notice-slot')).not.toBeInTheDocument();
  });
});

describe('DocsPanelContentArea', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRenderedCompletions.length = 0;
    mockRenderedSequences.length = 0;
    mockRenderedCompletionFlags.length = 0;
    mockContinueToNextMilestone = undefined;
    mockCompletionPanelVisibilityChange = undefined;
  });
  it('uses the shared actions menu to reset a standalone guide', () => {
    const base = makeProps();
    const handleResetGuide = jest.fn();
    render(
      <DocsPanelContentArea
        {...makeProps({
          activeTab: { ...base.activeTab, type: 'interactive' } as any,
          hasInteractiveProgress: true,
          progressKey: 'bundled:e2e-test',
          handleResetGuide,
        })}
      />
    );

    expect(screen.getByRole('heading', { name: 'My guide' })).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.docsPanel.nextMilestoneButton)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(testIds.docsPanel.milestoneMoreActionsButton));
    const reset = screen.getByTestId(testIds.docsPanel.resetGuideButton);
    expect(reset).toHaveAccessibleName('Reset guide');
    fireEvent.click(reset);
    expect(handleResetGuide).toHaveBeenCalledWith('bundled:e2e-test', expect.objectContaining({ id: 'tab-1' }));
  });

  it.each([0, 1])('applies cover rendering options at milestone %s', (currentMilestone) => {
    const base = makeProps();
    const url = base.activeTab!.baseUrl;
    const content = {
      ...base.stableContent!,
      url,
      type: 'learning-journey' as const,
      metadata: {
        title: 'Course',
        learningJourney: {
          baseUrl: url,
          currentMilestone,
          totalMilestones: 1,
          milestones: [{ number: 1, title: 'First lesson', url: `${url}/first`, isActive: currentMilestone === 1 }],
        },
      },
    };

    render(<DocsPanelContentArea {...base} activeTab={{ ...base.activeTab!, content }} stableContent={content} />);
    expect(mockRenderedCourseOverviews.at(-1)).toBe(currentMilestone === 0);
    expect(screen.getByTestId('guide-content')).toHaveAttribute(
      'data-show-generated-title',
      String(currentMilestone === 0)
    );
  });

  describe('Return to my learning footer button', () => {
    it.each(['docs', 'cover', 'preview', 'in-progress'] as const)(
      'keeps quiet home navigation on %s content with the completion panel enabled',
      (kind) => {
        const props = makeProps({
          isWysiwygPreview: kind === 'preview',
          hasInteractiveProgress: kind === 'in-progress',
        });
        if (kind === 'cover') {
          props.stableContent = {
            ...props.stableContent!,
            type: 'learning-journey',
            metadata: { learningJourney: { currentMilestone: 0 } },
          } as any;
        }
        render(<DocsPanelContentArea {...props} />);

        fireEvent.click(screen.getByRole('button', { name: 'Return to my learning' }));

        expect(props.model.setActiveTab).toHaveBeenCalledWith('recommendations');
        expect(reportAppInteraction).toHaveBeenCalledWith('docs_panel_interaction', {
          action: 'navigate_to_recommendations',
          source: 'content_footer',
        });
      }
    );

    it('leaves home navigation to the completed panel and restores the footer after reset', () => {
      render(<DocsPanelContentArea {...makeProps()} />);
      act(() => mockCompletionPanelVisibilityChange?.(true));
      expect(screen.queryByRole('button', { name: 'Return to my learning' })).not.toBeInTheDocument();

      act(() => mockCompletionPanelVisibilityChange?.(false));
      expect(screen.getByRole('button', { name: 'Return to my learning' })).toBeInTheDocument();
    });

    it('does not hide a newly opened guide behind the previous guide completion state', () => {
      const props = makeProps();
      const { rerender } = render(<DocsPanelContentArea {...props} />);
      act(() => mockCompletionPanelVisibilityChange?.(true));
      rerender(
        <DocsPanelContentArea {...props} stableContent={{ ...props.stableContent!, url: 'https://example.com/next' }} />
      );
      expect(screen.getByRole('button', { name: 'Return to my learning' })).toBeInTheDocument();
    });

    it('switches to the recommendations tab in place instead of navigating away', () => {
      const props = makeProps();
      render(<DocsPanelContentArea {...props} />);

      fireEvent.click(screen.getByRole('button', { name: 'Return to my learning' }));

      expect(props.model.setActiveTab).toHaveBeenCalledWith('recommendations');
    });

    it('reports the return-to-recommendations interaction', () => {
      render(<DocsPanelContentArea {...makeProps()} />);

      fireEvent.click(screen.getByRole('button', { name: 'Return to my learning' }));

      expect(reportAppInteraction).toHaveBeenCalledWith('docs_panel_interaction', {
        action: 'navigate_to_recommendations',
        source: 'content_footer',
      });
    });
  });

  describe('completion boundary', () => {
    it('records an ordinary remote interactive guide from its manifest', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          type: 'docs',
          baseUrl: 'https://example.com/remote-guide',
          currentUrl: 'https://example.com/remote-guide/content.json',
        } as any,
        stableContent: {
          url: 'https://example.com/remote-guide/content.json',
          type: 'docs',
          content: '',
          metadata: { packageManifest: { id: 'remote-guide', repository: 'app-platform' } },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      // The sidebar hands its view-level identity to ContentRenderer, which owns the shared,
      // surface-neutral emitter; the bundled-vs-remote / milestone decision is owned and tested there.
      expect(mockRenderedCompletions.at(-1)).toEqual({
        kind: 'tracked',
        input: {
          baseUrl: 'https://example.com/remote-guide',
          contentUrl: 'https://example.com/remote-guide/content.json',
          currentUrl: 'https://example.com/remote-guide/content.json',
          contentType: 'docs',
          metadata: { packageManifest: { id: 'remote-guide', repository: 'app-platform' } },
          guideTitle: 'My guide',
        },
      });
    });

    it('forwards learning-journey identity (base, current milestone, manifest) to the shared emitter', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          baseUrl: 'bundled:select-platform',
          currentUrl: 'https://example.com/select-platform/content.json',
        } as any,
        stableContent: {
          url: 'bundled:select-platform',
          type: 'learning-journey',
          content: '',
          metadata: {
            packageManifest: { id: 'linux-journey', repository: 'app-platform' },
            learningJourney: { totalMilestones: 3 },
          },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(mockRenderedCompletions.at(-1)).toEqual({
        kind: 'tracked',
        input: {
          baseUrl: 'bundled:select-platform',
          contentUrl: 'bundled:select-platform',
          currentUrl: 'https://example.com/select-platform/content.json',
          contentType: 'learning-journey',
          metadata: {
            packageManifest: { id: 'linux-journey', repository: 'app-platform' },
            learningJourney: { totalMilestones: 3 },
          },
          guideTitle: 'My guide',
        },
      });
    });
  });

  describe('active track tab restore across cover-page remounts', () => {
    // Role-style trackIds (`builder`, `seller`) are commonly reused across
    // unrelated paths, and every navigation remounts the cover's
    // LearningPathTableOfContents with no path identity of its own — so a
    // stored activeTrackId must only be restored when it was recorded for
    // THIS path's cover, never a different one that happens to declare a
    // same-named track.
    it("records the selecting cover page's own manifest id alongside the trackId", () => {
      const base = makeProps();
      const props = makeProps({
        stableContent: {
          url: base.activeTab!.baseUrl,
          type: 'learning-journey',
          content: '',
          metadata: { packageManifest: { id: 'path-a' }, learningJourney: { totalMilestones: 2 } },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'Select builder track' }));

      expect(props.model.setActiveTrackId).toHaveBeenCalledWith(props.activeTab!.id, 'builder', [], 'path-a');
    });

    it('restores initialActiveTrackId when the stored selection matches the current cover manifest id', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          activeTrackId: 'builder',
          activeTrackPathId: 'path-a',
        } as any,
        stableContent: {
          url: base.activeTab!.baseUrl,
          type: 'learning-journey',
          content: '',
          metadata: { packageManifest: { id: 'path-a' }, learningJourney: { totalMilestones: 2 } },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.getByTestId('initial-active-track-id')).toHaveTextContent('builder');
    });

    it('withholds initialActiveTrackId when the stored selection was recorded for a different path', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          activeTrackId: 'builder',
          activeTrackPathId: 'path-a',
        } as any,
        stableContent: {
          url: base.activeTab!.baseUrl,
          type: 'learning-journey',
          content: '',
          // Path B, which happens to declare a same-named "builder" track.
          metadata: { packageManifest: { id: 'path-b' }, learningJourney: { totalMilestones: 2 } },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.getByTestId('initial-active-track-id')).toHaveTextContent('');
    });

    // learningJourney.baseUrl is a resolved fetch URL, not a stable path
    // identity — a raw/PR-tester cover URL and the resolver's canonical URL
    // for the same manifest id are legitimately different strings, and
    // returning via Previous fetches the canonical one. The restore must
    // survive that.
    it('restores initialActiveTrackId when the manifest id matches even though learningJourney.baseUrl differs (raw vs canonical cover URL)', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          activeTrackId: 'builder',
          activeTrackPathId: 'path-a',
        } as any,
        stableContent: {
          url: base.activeTab!.baseUrl,
          type: 'learning-journey',
          content: '',
          metadata: {
            packageManifest: { id: 'path-a' },
            // Same path, but reached this time via its canonical resolved
            // URL rather than the raw URL the original cover load used.
            learningJourney: { baseUrl: 'https://cdn.example.com/canonical/path-a/', totalMilestones: 2 },
          },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.getByTestId('initial-active-track-id')).toHaveTextContent('builder');
    });
  });

  describe('loading-state milestone bar', () => {
    const milestones = [
      { number: 1, title: 'First lesson', url: 'backend-guide:first', isActive: false },
      { number: 2, title: 'Second lesson', url: 'backend-guide:second', isActive: true },
    ];
    const lj = { baseUrl: 'backend-guide:path', totalMilestones: 2, currentMilestone: 2, milestones };

    function loadingLessonProps(currentMilestone = lj.currentMilestone) {
      const base = makeProps();
      return makeProps({
        activeTab: {
          ...base.activeTab,
          type: 'learning-journey',
          isLoading: true,
          content: {
            url: base.activeTab!.baseUrl,
            type: 'learning-journey',
            content: '',
            metadata: { learningJourney: { ...lj, currentMilestone } },
          },
        } as any,
      });
    }

    it('shows the current lesson in the segmented bar without counting it as complete', () => {
      render(<DocsPanelContentArea {...loadingLessonProps()} />);

      expect(journeyMilestonePercentages).toHaveBeenCalledWith(lj.baseUrl, lj.milestones);
      const bar = screen.getByRole('progressbar', { name: 'Learning path' });
      expect(bar).toHaveAttribute('aria-valuenow', '0');
      expect(bar.querySelector('[data-segment-state="current"]')).toBeInTheDocument();
    });

    it('keeps lesson navigation out of the loading course cover', () => {
      render(<DocsPanelContentArea {...loadingLessonProps(0)} />);

      expect(screen.queryByRole('button', { name: 'Previous milestone' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Next milestone' })).not.toBeInTheDocument();
      expect(screen.queryByRole('progressbar', { name: 'Learning path' })).not.toBeInTheDocument();
    });

    it('follows new evidence without an unrelated prop change forcing the re-render', () => {
      let firstLessonPercent = 0;
      journeyMilestonePercentages.withImplementation(
        () => [
          { milestone: milestones[0], percent: firstLessonPercent },
          { milestone: milestones[1], percent: 0 },
        ],
        () => {
          render(<DocsPanelContentArea {...loadingLessonProps()} />);
          const bar = screen.getByRole('progressbar', { name: 'Learning path' });
          expect(bar).toHaveAttribute('aria-valuenow', '0');

          firstLessonPercent = 100;
          act(() => {
            window.dispatchEvent(
              new CustomEvent('pathfinder:progress', {
                detail: { kind: 'guide', contentKey: milestones[0]!.url, percentage: 100, hasProgress: true },
              })
            );
          });

          expect(bar).toHaveAttribute('aria-valuenow', '1');
          expect(bar.querySelector('[data-segment-state="done"]')).toBeInTheDocument();
        }
      );
    });
  });

  // A track-only guide (present in a manifest `tracks[].guides` entry, not
  // in the path's base `milestones`) carries no `learningJourney` at all
  // (COMPLETION-MODEL.md decision 10). Both the legacy meta row and the
  // loading-state bar used to gate on that field alone, so a track-only
  // guide got the meta row AND (once LearningJourneyMilestoneToolbar's own
  // fix landed) the real toolbar at the same time, and no bar while
  // loading. Both gates now share `resolveActiveMilestoneToolbarContext`
  // with the toolbar so exactly one ever shows.
  describe('track-only and dual-membership guide chrome', () => {
    const trackMilestones = [
      { number: 1, title: 't1', url: 'https://example.com/track/t1', isActive: true },
      { number: 2, title: 't2', url: 'https://example.com/track/t2', isActive: false },
    ];

    it('suppresses the legacy meta row for a track-only guide (the toolbar takes over instead)', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          type: 'learning-journey',
          isLoading: false,
          activeTrackId: 'builder',
          activeTrackMilestones: trackMilestones,
          currentUrl: 'https://example.com/track/t1',
          content: {
            url: 'https://example.com/track/t1',
            type: 'learning-journey',
            content: '',
            metadata: { trackMemberBaseUrl: 'https://example.com/path' },
          },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.queryByText('Interactive journey')).not.toBeInTheDocument();
      expect(screen.queryByText(/\d+ milestones$/)).not.toBeInTheDocument();
    });

    it('shows the guide toolbar when a guide has neither learningJourney nor track membership', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          type: 'learning-journey',
          isLoading: false,
          content: { url: base.activeTab!.baseUrl, type: 'learning-journey', content: '', metadata: {} },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.getByRole('heading', { name: 'My guide' })).toBeInTheDocument();
      expect(screen.getByTestId(testIds.docsPanel.milestoneMoreActionsButton)).toBeInTheDocument();
      expect(screen.queryByText('Interactive journey')).not.toBeInTheDocument();
    });

    it('shows the loading bar scoped to the track for a track-only guide', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          type: 'learning-journey',
          isLoading: true,
          activeTrackId: 'builder',
          activeTrackMilestones: trackMilestones,
          currentUrl: 'https://example.com/track/t1',
          content: {
            url: 'https://example.com/track/t1',
            type: 'learning-journey',
            content: '',
            metadata: { trackMemberBaseUrl: 'https://example.com/path' },
          },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.getByText('0 of 2 completed')).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Learning path' })).toHaveAttribute(
        'aria-valuetext',
        '0 of 2 completed'
      );
      expect(journeyMilestonePercentages).toHaveBeenCalledWith(
        'https://example.com/path',
        expect.arrayContaining([expect.objectContaining({ number: 1 })])
      );
    });

    it('does not show the loading bar when a guide has neither learningJourney nor track membership', () => {
      const base = makeProps();
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          type: 'learning-journey',
          isLoading: true,
          content: { url: base.activeTab!.baseUrl, type: 'learning-journey', content: '', metadata: {} },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('scopes the loading bar to the active track for a dual-membership guide, not the base sequence', () => {
      const base = makeProps();
      const lj = {
        baseUrl: 'https://example.com/path-canonical',
        totalMilestones: 5,
        currentMilestone: 1,
        milestones: [],
      };
      const props = makeProps({
        activeTab: {
          ...base.activeTab,
          type: 'learning-journey',
          isLoading: true,
          activeTrackId: 'builder',
          activeTrackMilestones: [
            { number: 1, title: 'b1', url: 'https://other.example.com/x', isActive: false },
            { number: 2, title: 'b2', url: 'https://example.com/guide-m1', isActive: true },
          ],
          currentUrl: 'https://example.com/guide-m1',
          content: {
            url: 'https://example.com/guide-m1',
            type: 'learning-journey',
            content: '',
            metadata: { learningJourney: lj },
          },
        } as any,
      });

      render(<DocsPanelContentArea {...props} />);

      expect(screen.getByText('0 of 2 completed')).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Learning path' })).toHaveAttribute('aria-valuemax', '2');
    });
  });

  describe('Dev Tools render gate', () => {
    const devToolsTab = {
      id: 'devtools',
      type: 'devtools' as const,
      title: 'Dev Tools',
      baseUrl: '',
      currentUrl: '',
      content: null,
      isLoading: false,
      error: null,
    };

    it('renders Dev Tools when the tab type and dev-mode gate both allow it', () => {
      render(<DocsPanelContentArea {...makeProps({ activeTab: devToolsTab, stableContent: null, isDevMode: true })} />);

      expect(screen.getByTestId('devtools-tab-content')).toBeInTheDocument();
    });

    // PrTester/UrlTester's devtools cover-open wrapper derives
    // explicitGuideId from packageInfo.packageManifest.id so a raw PR URL
    // differing from the resolver's published one is never misread as
    // track membership. Pins that derivation at its actual call site, not
    // just inside fetchPackageContent's own unit tests.
    it("passes the package manifest's own id as explicitGuideId when opening a devtools cover", () => {
      const openDocsPage = jest.fn();
      render(
        <DocsPanelContentArea
          {...makeProps({
            activeTab: devToolsTab,
            stableContent: null,
            isDevMode: true,
            model: { openDocsPage } as any,
          })}
        />
      );

      fireEvent.click(screen.getByTestId('devtools-open-docs-page'));

      expect(openDocsPage).toHaveBeenCalledWith(
        'bundled:the-path/content.json',
        'The Path',
        expect.objectContaining({ explicitGuideId: 'the-path' })
      );
    });

    it('does not dispatch to Dev Tools from the reserved ID alone', () => {
      render(
        <DocsPanelContentArea
          {...makeProps({
            activeTab: { ...devToolsTab, type: 'docs' },
            stableContent: null,
            isDevMode: true,
          })}
        />
      );

      expect(screen.queryByTestId('devtools-tab-content')).not.toBeInTheDocument();
    });
  });

  describe('Unauthorized gated chrome', () => {
    // Pruning removes these tabs from state, but the render pass that observes
    // the revoked gate must land somewhere coherent rather than falling into the
    // content branches, which assume a tab with a URL to fetch.
    const home = { Component: () => <div data-testid="home-content" /> } as any;

    it('renders home for a Dev Tools tab when dev mode is off', () => {
      render(
        <DocsPanelContentArea
          {...makeProps({
            activeTab: {
              id: 'devtools',
              type: 'devtools',
              title: 'Dev Tools',
              baseUrl: '',
              currentUrl: '',
              content: null,
              isLoading: false,
              error: null,
            } as any,
            stableContent: null,
            isDevMode: false,
            contextPanel: home,
          })}
        />
      );

      expect(screen.getByTestId('home-content')).toBeInTheDocument();
      expect(screen.queryByTestId('devtools-tab-content')).not.toBeInTheDocument();
    });

    it('renders home for an editor tab when the user is not an editor', () => {
      render(
        <DocsPanelContentArea
          {...makeProps({
            activeTab: {
              id: 'editor',
              type: 'editor',
              title: 'New Guide',
              baseUrl: '',
              currentUrl: '',
              content: null,
              isLoading: false,
              error: null,
            } as any,
            stableContent: null,
            isEditorUser: false,
            contextPanel: home,
          })}
        />
      );

      expect(screen.getByTestId('home-content')).toBeInTheDocument();
      expect(screen.queryByTestId('editor-tab-content')).not.toBeInTheDocument();
    });
  });
});

describe('DocsPanelContentArea — guide version notice', () => {
  // Assign onto the real config rather than mocking '@grafana/runtime': this
  // suite reaches the module transitively and a partial mock would blank the
  // rest of it.
  const originalVersion = config.buildInfo?.version;

  beforeEach(() => {
    config.buildInfo.version = '13.1.0';
    resetGuideVersionImpressions();
    jest.clearAllMocks();
  });

  afterAll(() => {
    config.buildInfo.version = originalVersion;
  });

  it('renders no notice for a guide with no manifest', () => {
    render(<DocsPanelContentArea {...makeProps()} />);

    expect(screen.queryByTestId(testIds.guideVersionNotice.container)).not.toBeInTheDocument();
  });

  it('renders the notice when the content manifest declares a floor above the running Grafana', () => {
    const props = makeProps();
    props.stableContent!.metadata.packageManifest = { minGrafanaVersion: '13.2.0' };

    render(<DocsPanelContentArea {...props} />);

    expect(screen.getByTestId(testIds.guideVersionNotice.container)).toBeInTheDocument();
  });
});

describe('guide warning impression lifecycle', () => {
  beforeEach(() => {
    config.buildInfo.version = '13.1.0';
    resetGuideVersionImpressions();
    jest.clearAllMocks();
  });

  it('deduplicates milestone navigation, reload and progress reset for the same guide', () => {
    const props = makeProps();
    props.stableContent!.metadata.packageManifest = { minGrafanaVersion: '13.2.0' };
    const view = render(<DocsPanelContentArea {...props} />);
    view.rerender(
      <DocsPanelContentArea
        {...props}
        activeTab={{ ...props.activeTab!, currentUrl: 'https://example.com/guide/step-2' }}
      />
    );
    view.rerender(<DocsPanelContentArea {...props} activeTab={{ ...props.activeTab!, isLoading: true }} />);
    view.rerender(<DocsPanelContentArea {...props} hasInteractiveProgress={false} />);
    expect(
      reportAppInteraction.mock.calls.filter(([event]: [string]) => event === 'guide_version_unsupported_shown')
    ).toHaveLength(1);
  });

  it('does not count a loaded guide while recommendations are active', () => {
    const props = makeProps();
    props.stableContent!.metadata.packageManifest = { minGrafanaVersion: '13.2.0' };
    const view = render(<DocsPanelContentArea {...props} isRecommendationsTab />);
    expect(reportAppInteraction).not.toHaveBeenCalled();
    view.rerender(<DocsPanelContentArea {...props} />);
    expect(reportAppInteraction).toHaveBeenCalledWith(
      'guide_version_unsupported_shown',
      expect.objectContaining({ guide_url: props.activeTab!.baseUrl })
    );
  });
});

describe('DocsPanelContentArea completion navigation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  const milestones = [
    { number: 1, title: 'First track guide', url: 'https://example.com/track/first', isActive: true },
    { number: 2, title: 'Next track guide', url: 'https://example.com/track/next', isActive: false },
  ];

  function renderTrack(canNavigate = true, trackOnly = false) {
    const guide: any = {
      url: milestones[0]!.url,
      type: 'learning-journey',
      content: '',
      lastFetched: '',
      metadata: {
        trackMemberBaseUrl: 'app-platform:private-path',
        learningJourney: {
          baseUrl: 'app-platform:private-path',
          currentMilestone: 3,
          totalMilestones: 3,
          milestones: [{ number: 3, title: 'Base guide', url: milestones[0]!.url, isActive: true }],
        },
      },
    };
    if (trackOnly) {
      delete guide.metadata.learningJourney;
    }
    const tab: any = {
      id: 'tab-1',
      title: 'Track guide',
      type: 'learning-journey',
      baseUrl: guide.url,
      currentUrl: guide.url,
      content: guide,
      isLoading: false,
      activeTrackId: 'builder',
      activeTrackMilestones: milestones,
    };
    const model = makeProps().model;
    (model.canNavigateNext as jest.Mock).mockReturnValue(canNavigate);
    const navigation = Promise.resolve();
    (model.navigateToNextMilestone as jest.Mock).mockReturnValue(navigation);
    render(<DocsPanelContentArea {...makeProps({ activeTab: tab, stableContent: guide, model })} />);
    return { model, navigation };
  }

  it('uses the active track rather than the base path and retains its private path identity', () => {
    renderTrack();
    expect(mockRenderedSequences.at(-1)).toEqual({
      currentMilestone: 1,
      milestones,
      baseUrl: 'app-platform:private-path',
    });
  });

  it('retains the owning path context for a track-only guide with no learning journey metadata', () => {
    renderTrack(true, true);
    expect(mockRenderedSequences.at(-1)).toEqual({
      currentMilestone: 1,
      milestones,
      baseUrl: 'app-platform:private-path',
    });
  });

  it('always enables the completion panel in the reader', () => {
    renderTrack();
    expect(mockRenderedCompletionFlags.at(-1)).toBe(true);
    expect(mockRenderedSequences.at(-1)).toBeDefined();
  });

  it('retains navigation promises and requests real load failures', () => {
    const { model, navigation } = renderTrack();
    expect(mockContinueToNextMilestone?.()).toBe(navigation);
    expect(model.navigateToNextMilestone).toHaveBeenCalledTimes(1);
    expect(jest.mocked(model.navigateToNextMilestone).mock.calls[0]).toEqual([{ rejectOnError: true }]);
  });

  it('does not offer continuation when the model cannot navigate', () => {
    const { model } = renderTrack(false);
    expect(mockContinueToNextMilestone).toBeUndefined();
    expect(model.navigateToNextMilestone).not.toHaveBeenCalled();
  });
});

it('omits the duplicate reader footer when the completion panel owns navigation', () => {
  render(<DocsPanelContentArea {...makeProps()} />);
  act(() => mockCompletionPanelVisibilityChange?.(true));
  expect(screen.queryByRole('button', { name: 'Return to my learning' })).not.toBeInTheDocument();
});
