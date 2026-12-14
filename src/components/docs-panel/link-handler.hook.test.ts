import { config } from '@grafana/runtime';
import { renderHook, fireEvent, waitFor } from '@testing-library/react';
import { useLinkClickHandler } from './link-handler.hook';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { isDevModeEnabledGlobal } from '../../utils/dev-mode';
import { isLearnJourneyModeUrl } from '../../utils/learn-journey-mode';

jest.mock('../../utils/dev-mode', () => ({
  ...jest.requireActual('../../utils/dev-mode'),
  isDevModeEnabledGlobal: jest.fn(() => false),
}));

// The flag itself is covered in learn-journey-mode.test.ts; here only the routing it drives.
jest.mock('../../utils/learn-journey-mode', () => ({
  isLearnJourneyModeUrl: jest.fn(() => false),
  learnJourneyLocation: jest.fn(),
  learnMilestoneUrl: jest.fn(),
}));

// Mock analytics reporting
jest.mock('../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  enrichWithJourneyContext: jest.fn((props, _content) => props), // Pass through
  enrichWithStepContext: jest.fn((props) => props), // Pass through
  getContentTypeForAnalytics: jest.fn((url, fallback) => fallback), // Pass through fallback
  UserInteraction: {
    StartLearningJourneyClick: 'start_learning_journey_click',
    OpenExtraResource: 'open_extra_resource',
    MilestoneArrowInteractionClick: 'milestone_arrow_interaction_click',
  },
  AnalyticsContentType: {
    Docs: 'docs',
    LearningJourney: 'learning-journey',
    InteractiveGuide: 'interactive-guide',
    Editor: 'editor',
    Devtools: 'devtools',
    PackageNavLink: 'package-nav-link',
  },
  AnalyticsLinkType: {
    BundledInteractive: 'bundled_interactive',
    Tutorial: 'tutorial',
    Docs: 'docs',
    InteractiveLearning: 'interactive_learning',
    ExternalBrowser: 'external_browser',
    SideJourney: 'side_journey',
    SideJourneyExternal: 'side_journey_external',
    RelatedJourney: 'related_journey',
    RelatedJourneyExternal: 'related_journey_external',
  },
}));

// Spy only markMilestoneDone; every other docs-retrieval export (getMilestoneSlug,
// getJourneyProgress) stays real.
jest.mock('../../docs-retrieval', () => ({
  ...jest.requireActual('../../docs-retrieval'),
  markMilestoneDone: jest.fn(),
}));

describe('useLinkClickHandler', () => {
  // Mock theme object (minimal required properties)
  const mockTheme = {
    colors: { background: { primary: '#000000' } },
  } as any;

  // Mock model with all required functions
  const mockModel = {
    loadTab: jest.fn().mockResolvedValue(undefined),
    openLearningJourney: jest.fn(),
    openDocsPage: jest.fn(),
    getActiveTab: jest.fn(),
    navigateToNextMilestone: jest.fn(),
    navigateToPreviousMilestone: jest.fn(),
    canNavigateNext: jest.fn(() => true),
    canNavigatePrevious: jest.fn(() => true),
  };

  // Create a div to hold our content and links
  let contentDiv: HTMLDivElement;
  let contentRef: React.RefObject<HTMLDivElement | null>;

  beforeEach(() => {
    // Reset all mocks
    jest.clearAllMocks();

    // Create fresh content div for each test
    contentDiv = document.createElement('div');
    contentRef = { current: contentDiv };

    // Mock active tab data
    mockModel.getActiveTab.mockReturnValue({
      id: 'tab1',
      title: 'Test Journey',
      baseUrl: 'https://grafana.com/docs/test-journey',
      content: {
        url: 'https://grafana.com/docs/test-journey/milestone1',
        metadata: {
          learningJourney: {
            totalMilestones: 5,
          },
        },
      },
      isLoading: false,
      error: null,
    });
  });

  it('keeps guide links in the active PR snapshot and test session', () => {
    const enabled = jest.mocked(isDevModeEnabledGlobal).mockReturnValue(true);
    try {
      const root = `https://raw.githubusercontent.com/fork/repo/${'a'.repeat(40)}`;
      const activeTab = mockModel.getActiveTab();
      activeTab.content.url = `${root}/first/content.json#pf-pr-kiosk123`;
      renderHook(() => useLinkClickHandler({ contentRef, activeTab, theme: mockTheme, model: mockModel }));
      const anchor = document.createElement('a');
      anchor.href = 'https://interactive-learning.grafana.net/packages/second/content.json';
      anchor.textContent = 'Next guide';
      contentDiv.appendChild(anchor);
      fireEvent.click(anchor);
      expect(mockModel.openDocsPage).toHaveBeenCalledWith(`${root}/second/content.json#pf-pr-kiosk123`, 'Next guide', {
        source: 'content_link',
      });
    } finally {
      enabled.mockReturnValue(false);
    }
  });

  describe('Journey Start Button', () => {
    it('should handle journey start button clicks', () => {
      // Render the hook
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      // Create and add journey start button
      const startButton = document.createElement('button');
      startButton.setAttribute('data-journey-start', 'true');
      startButton.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone1');
      contentDiv.appendChild(startButton);

      // Simulate click
      fireEvent.click(startButton);

      // Verify the unified dispatcher was used (so packaged journeys
      // route through the docs loader internally). No data-milestone-id on
      // this button, so explicitGuideId is undefined — still forwarded, not
      // omitted, so a stale value from JS an earlier call never leaks through.
      expect(mockModel.loadTab).toHaveBeenCalledWith('tab1', 'https://grafana.com/docs/test-journey/milestone1', {
        explicitGuideId: undefined,
      });
    });

    // Regression: GuideList's rows and the cover-page CTA both tag
    // their click target with the manifest guide id it resolved from, so
    // fetchPackageContent can classify the next load by direct lookup
    // instead of comparing resolved URLs.
    it("threads the clicked element's data-milestone-id through to loadTab", () => {
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const startButton = document.createElement('button');
      startButton.setAttribute('data-journey-start', 'true');
      startButton.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone1');
      startButton.setAttribute('data-milestone-id', 'builder-track-guide-2');
      contentDiv.appendChild(startButton);

      fireEvent.click(startButton);

      expect(mockModel.loadTab).toHaveBeenCalledWith('tab1', 'https://grafana.com/docs/test-journey/milestone1', {
        explicitGuideId: 'builder-track-guide-2',
      });
    });

    // Regression test: the cover-page CTA and GuideList's clickable current
    // row (both added this PR) route through this same handler with no
    // guard of their own — a rapid double-click could re-enter loadTab before
    // isLoading's React state update was ever visible.
    it('ignores a second click while the first loadTab call is still in flight', async () => {
      let resolveLoadTab!: () => void;
      mockModel.loadTab.mockReturnValue(
        new Promise<void>((resolve) => {
          resolveLoadTab = resolve;
        })
      );

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const startButton = document.createElement('button');
      startButton.setAttribute('data-journey-start', 'true');
      startButton.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone1');
      contentDiv.appendChild(startButton);

      fireEvent.click(startButton);
      fireEvent.click(startButton);
      expect(mockModel.loadTab).toHaveBeenCalledTimes(1);

      resolveLoadTab();
      await Promise.resolve();

      // Once settled, a further click is allowed through again.
      fireEvent.click(startButton);
      expect(mockModel.loadTab).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['Up next', 'navigateToNextMilestone'],
      ['Preview the stack', 'navigateToPreviousMilestone'],
    ] as const)(
      'loads only the clicked milestone when a journey row labelled "%s" sits in the content area',
      (label, sideNavigation) => {
        renderHook(() =>
          useLinkClickHandler({
            contentRef,
            activeTab: mockModel.getActiveTab(),
            theme: mockTheme,
            model: mockModel,
          })
        );

        const contentArea = document.createElement('div');
        contentArea.className = 'journey-content';
        const row = document.createElement('button');
        row.setAttribute('data-journey-start', 'true');
        row.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone3');
        row.textContent = label;
        contentArea.appendChild(row);
        contentDiv.appendChild(contentArea);

        fireEvent.click(row);

        expect(mockModel.loadTab).toHaveBeenCalledWith(
          'tab1',
          'https://grafana.com/docs/test-journey/milestone3',
          expect.anything()
        );
        expect(mockModel[sideNavigation]).not.toHaveBeenCalled();
      }
    );
  });

  describe('Grafana Documentation Links', () => {
    it('should handle Grafana docs links', () => {
      // Render the hook
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      // Create and add docs link
      const docsLink = document.createElement('a');
      docsLink.href = 'https://grafana.com/docs/grafana/latest/whatever';
      docsLink.textContent = 'Grafana Docs';
      contentDiv.appendChild(docsLink);

      // Simulate click
      fireEvent.click(docsLink);

      // Verify expected behavior — link clicks must tag source as
      // `content_link` so the implied-0th-step alignment evaluator runs
      // (links open new tabs from rendered guide content; they don't
      // guarantee the user's current location matches the new guide's
      // startingLocation).
      expect(mockModel.openDocsPage).toHaveBeenCalledWith(
        'https://grafana.com/docs/grafana/latest/whatever',
        'Grafana Docs',
        { source: 'content_link' }
      );
    });

    describe('Grafana Learn links', () => {
      const learnStep =
        'https://grafana.com/docs/learning-hub/intro-to-data-sources/01-data-source-tour/07-prometheus/';

      function clickLearnLink() {
        renderHook(() =>
          useLinkClickHandler({
            contentRef,
            activeTab: mockModel.getActiveTab(),
            theme: mockTheme,
            model: mockModel,
          })
        );
        const link = document.createElement('a');
        link.href = learnStep;
        link.textContent = 'Prometheus';
        contentDiv.appendChild(link);
        fireEvent.click(link);
      }

      afterEach(() => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(false);
      });

      it('opens a Learn step as a learning journey while the flag is on', () => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(true);

        clickLearnLink();

        expect(mockModel.openLearningJourney).toHaveBeenCalledWith(learnStep, 'Prometheus', { source: 'content_link' });
        expect(mockModel.openDocsPage).not.toHaveBeenCalled();
      });

      it('loads a relative step in the active journey', () => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(true);
        const tab = mockModel.getActiveTab();
        tab.content.url = 'https://grafana.com/docs/learning-hub/intro-to-data-sources/01-data-source-tour/06-intro/';
        tab.content.metadata.learningJourney = {
          baseUrl: 'https://grafana.com/docs/learning-hub/intro-to-data-sources/',
          currentMilestone: 1,
          totalMilestones: 2,
          milestones: [{ number: 2, url: learnStep }],
        };
        renderHook(() => useLinkClickHandler({ contentRef, activeTab: tab, theme: mockTheme, model: mockModel }));
        const link = document.createElement('a');
        link.setAttribute('href', '../07-prometheus/?source=guide#details');
        contentDiv.appendChild(link);

        fireEvent.click(link);

        expect(mockModel.loadTab).toHaveBeenCalledWith('tab1', `${learnStep}?source=guide#details`, {
          explicitGuideId: undefined,
        });
        expect(mockModel.openLearningJourney).not.toHaveBeenCalled();
        expect(mockModel.openDocsPage).not.toHaveBeenCalled();
        expect(reportAppInteraction).toHaveBeenCalledWith(
          UserInteraction.OpenExtraResource,
          expect.objectContaining({ interaction_location: 'same_journey_step_link' })
        );
      });

      it('opens a same-journey step absent from the resolved milestones in a new tab', () => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(true);
        const tab = mockModel.getActiveTab();
        tab.content.metadata.learningJourney = {
          baseUrl: 'https://grafana.com/docs/learning-hub/intro-to-data-sources/',
          currentMilestone: 1,
          totalMilestones: 1,
          milestones: [{ number: 1, url: learnStep }],
        };
        renderHook(() => useLinkClickHandler({ contentRef, activeTab: tab, theme: mockTheme, model: mockModel }));
        const missingStep =
          'https://grafana.com/docs/learning-hub/intro-to-data-sources/01-data-source-tour/99-not-in-tree/';
        const link = document.createElement('a');
        link.href = missingStep;
        link.textContent = 'Missing step';
        contentDiv.appendChild(link);

        fireEvent.click(link);

        expect(mockModel.loadTab).not.toHaveBeenCalled();
        expect(mockModel.openLearningJourney).toHaveBeenCalledWith(missingStep, 'Missing step', {
          source: 'content_link',
        });
      });

      it('opens a different Learn journey in a new tab', () => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(true);
        mockModel.getActiveTab().content.metadata.learningJourney.baseUrl =
          'https://grafana.com/docs/learning-hub/another-journey/';
        clickLearnLink();
        expect(mockModel.openLearningJourney).toHaveBeenCalledWith(learnStep, 'Prometheus', { source: 'content_link' });
        expect(mockModel.loadTab).not.toHaveBeenCalled();
        expect(reportAppInteraction).toHaveBeenCalledWith(
          UserInteraction.OpenExtraResource,
          expect.objectContaining({ interaction_location: 'content_link' })
        );
        expect(reportAppInteraction).not.toHaveBeenCalledWith(
          UserInteraction.OpenExtraResource,
          expect.objectContaining({ interaction_location: 'same_journey_step_link' })
        );
      });

      it('consumes a click on another journey step from an active journey and opens it as a new journey tab', () => {
        jest.mocked(isLearnJourneyModeUrl).mockImplementation((classification) => classification.family === 'learn');
        const tab = mockModel.getActiveTab();
        tab.content.url = learnStep;
        tab.content.metadata.learningJourney.baseUrl = 'https://grafana.com/docs/learning-hub/intro-to-data-sources/';
        renderHook(() => useLinkClickHandler({ contentRef, activeTab: tab, theme: mockTheme, model: mockModel }));
        const otherJourneyStep = 'https://grafana.com/docs/learning-hub/basic-alerting/01-intro/02-how-alerting-works/';
        const link = document.createElement('a');
        link.href = otherJourneyStep;
        link.textContent = 'How alerting works';
        contentDiv.appendChild(link);

        const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });

        expect(link.dispatchEvent(click)).toBe(false);
        expect(mockModel.openLearningJourney).toHaveBeenCalledWith(otherJourneyStep, 'How alerting works', {
          source: 'content_link',
        });
        expect(mockModel.loadTab).not.toHaveBeenCalled();
        expect(mockModel.openDocsPage).not.toHaveBeenCalled();
      });

      it('does not route an untrusted lookalike into the active journey', () => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(true);
        const tab = mockModel.getActiveTab();
        tab.content.metadata.learningJourney.baseUrl = 'https://grafana.com/docs/learning-hub/intro-to-data-sources/';
        renderHook(() => useLinkClickHandler({ contentRef, activeTab: tab, theme: mockTheme, model: mockModel }));
        const link = document.createElement('a');
        link.href = learnStep.replace('grafana.com', 'grafana.com.evil.example');
        contentDiv.appendChild(link);
        fireEvent.click(link);
        expect(mockModel.loadTab).not.toHaveBeenCalled();
        expect(mockModel.openLearningJourney).not.toHaveBeenCalled();
        expect(mockModel.openDocsPage).not.toHaveBeenCalled();
      });

      it.each([
        ['https://grafana.com/docs/learning-paths/get-started/', 'journey'],
        ['https://interactive-learning.grafana.net/tutorial/content.json', 'docs'],
        ['https://grafana.com/tutorials/get-started/', 'docs'],
        ['https://grafana.com/docs/grafana/latest/', 'docs'],
      ])('preserves routing for %s while a Learn journey is active', (url, route) => {
        jest.mocked(isLearnJourneyModeUrl).mockImplementation((classification) => classification.family === 'learn');
        const tab = mockModel.getActiveTab();
        tab.content.metadata.learningJourney.baseUrl = 'https://grafana.com/docs/learning-hub/intro-to-data-sources/';
        renderHook(() => useLinkClickHandler({ contentRef, activeTab: tab, theme: mockTheme, model: mockModel }));
        const link = document.createElement('a');
        link.href = url;
        link.textContent = 'Link';
        contentDiv.appendChild(link);
        fireEvent.click(link);
        expect(route === 'journey' ? mockModel.openLearningJourney : mockModel.openDocsPage).toHaveBeenCalledWith(
          url,
          'Link',
          { source: 'content_link' }
        );
        expect(mockModel.loadTab).not.toHaveBeenCalled();
      });

      it('leaves a same-journey target=_blank link to the browser', () => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(true);
        const tab = mockModel.getActiveTab();
        tab.content.metadata.learningJourney.baseUrl = 'https://grafana.com/docs/learning-hub/intro-to-data-sources/';
        renderHook(() => useLinkClickHandler({ contentRef, activeTab: tab, theme: mockTheme, model: mockModel }));
        const link = document.createElement('a');
        link.href = learnStep;
        link.target = '_blank';
        contentDiv.appendChild(link);
        const click = new MouseEvent('click', { bubbles: true, cancelable: true });
        expect(link.dispatchEvent(click)).toBe(true);
        expect(mockModel.loadTab).not.toHaveBeenCalled();
        expect(mockModel.openLearningJourney).not.toHaveBeenCalled();
      });

      it.each([
        'http://[invalid',
        'javascript:void(0)',
        'https://grafana.com.evil.example/docs/learning-hub/intro-to-data-sources/01-data-source-tour/07-prometheus/',
      ])('does not navigate the active journey for an invalid or untrusted URL: %s', (url) => {
        jest.mocked(isLearnJourneyModeUrl).mockReturnValue(true);
        const tab = mockModel.getActiveTab();
        tab.content.metadata.learningJourney.baseUrl = 'https://grafana.com/docs/learning-hub/intro-to-data-sources/';
        renderHook(() => useLinkClickHandler({ contentRef, activeTab: tab, theme: mockTheme, model: mockModel }));
        const link = document.createElement('a');
        link.setAttribute('href', url);
        contentDiv.appendChild(link);
        fireEvent.click(link);
        expect(mockModel.loadTab).not.toHaveBeenCalled();
        expect(mockModel.openLearningJourney).not.toHaveBeenCalled();
        expect(mockModel.openDocsPage).not.toHaveBeenCalled();
      });

      it('keeps opening a Learn step as a docs page while the flag is off', () => {
        clickLearnLink();

        expect(mockModel.openDocsPage).toHaveBeenCalledWith(learnStep, 'Prometheus', { source: 'content_link' });
        expect(mockModel.openLearningJourney).not.toHaveBeenCalled();
      });
    });

    it('should handle relative docs links', () => {
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const relativeLink = document.createElement('a');
      relativeLink.href = '../relative/path';
      relativeLink.textContent = 'Relative Link';
      contentDiv.appendChild(relativeLink);

      fireEvent.click(relativeLink);

      // Should resolve against current page URL
      expect(mockModel.openDocsPage).toHaveBeenCalledWith(expect.stringContaining('/relative/path'), 'Relative Link', {
        source: 'content_link',
      });
    });

    it('leaves new-tab links to the browser without opening or progressing the guide in-panel', () => {
      const { markMilestoneDone } = jest.requireMock('../../docs-retrieval');
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const externalLink = document.createElement('a');
      externalLink.href = 'https://grafana.com/docs/grafana/latest/';
      externalLink.target = '_blank';
      externalLink.rel = 'noopener noreferrer';
      externalLink.textContent = 'Prerequisite documentation';
      contentDiv.appendChild(externalLink);

      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      expect(externalLink.dispatchEvent(click)).toBe(true);
      expect(mockModel.openDocsPage).not.toHaveBeenCalled();
      expect(mockModel.openLearningJourney).not.toHaveBeenCalled();
      expect(mockModel.loadTab).not.toHaveBeenCalled();
      expect(markMilestoneDone).not.toHaveBeenCalled();
    });
  });

  describe('Navigation Buttons', () => {
    it('should handle next/previous milestone navigation', () => {
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      // Create and add navigation buttons
      const nextButton = document.createElement('button');
      nextButton.setAttribute('data-journey-nav', 'next');
      nextButton.textContent = 'Next';

      const prevButton = document.createElement('button');
      prevButton.setAttribute('data-journey-nav', 'prev');
      prevButton.textContent = 'Previous';

      contentDiv.appendChild(nextButton);
      contentDiv.appendChild(prevButton);

      // Test next navigation
      fireEvent.click(nextButton);
      expect(mockModel.navigateToNextMilestone).toHaveBeenCalled();

      // Test previous navigation
      fireEvent.click(prevButton);
      expect(mockModel.navigateToPreviousMilestone).toHaveBeenCalled();
    });

    // Decision 6 (docs/design/COMPLETION-MODEL.md): navigation earns no
    // completion credit, on a step-free milestone or otherwise. Only
    // evidence or the Mark complete button may call `markMilestoneDone`.
    it('does NOT complete a step-free milestone on bottom-nav Next', () => {
      const { markMilestoneDone } = jest.requireMock('../../docs-retrieval');
      mockModel.getActiveTab.mockReturnValue({
        id: 'tab1',
        title: 'Alerting',
        baseUrl: 'backend-guide:fe-alerting-path',
        currentUrl: 'backend-guide:fe-alerting-01',
        content: {
          url: 'backend-guide:fe-alerting-01',
          type: 'learning-journey',
          metadata: {
            learningJourney: {
              baseUrl: 'backend-guide:fe-alerting-path',
              totalMilestones: 3,
              milestones: [
                { number: 1, title: 'm1', url: 'backend-guide:fe-alerting-01', isActive: false },
                { number: 2, title: 'm2', url: 'backend-guide:fe-alerting-02', isActive: false },
                { number: 3, title: 'm3', url: '', isActive: false, isLocked: true },
              ],
            },
          },
        },
        isLoading: false,
        error: null,
      });

      renderHook(() =>
        useLinkClickHandler({ contentRef, activeTab: mockModel.getActiveTab(), theme: mockTheme, model: mockModel })
      );

      // No `[data-step-id]` in contentDiv — a prose-only milestone.
      const nextButton = document.createElement('button');
      nextButton.setAttribute('data-journey-nav', 'next');
      contentDiv.appendChild(nextButton);
      fireEvent.click(nextButton);

      expect(markMilestoneDone).not.toHaveBeenCalled();
    });

    // -------------------------------------------------------------------------
    // Milestone-arrow analytics: destination semantic
    // -------------------------------------------------------------------------
    //
    // Mirrors the toolbar handler. The bottom-navigation buttons embedded in
    // the rendered journey content fire `milestone_arrow_interaction_click`
    // with the milestone the user is heading TO, not the origin.
    it('logs the destination milestone (current + 1) on bottom-nav forward click', () => {
      // Need to read the mock from the analytics module via the jest registry
      // because the import at the top resolved to the mock implementation.
      const { reportAppInteraction } = jest.requireMock('../../lib/analytics');

      mockModel.getActiveTab.mockReturnValue({
        id: 'tab1',
        title: 'Test Journey',
        baseUrl: 'https://grafana.com/docs/test-journey',
        currentUrl: 'https://grafana.com/docs/test-journey/m2',
        type: 'learning-journey',
        content: {
          type: 'learning-journey',
          url: 'https://grafana.com/docs/test-journey/m2',
          metadata: {
            learningJourney: {
              currentMilestone: 2,
              totalMilestones: 6,
              milestones: [],
            },
          },
        },
        isLoading: false,
        error: null,
      });

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const nextButton = document.createElement('button');
      nextButton.setAttribute('data-journey-nav', 'next');
      contentDiv.appendChild(nextButton);

      fireEvent.click(nextButton);

      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.MilestoneArrowInteractionClick,
        expect.objectContaining({
          current_milestone: 3,
          total_milestones: 6,
          direction: 'forward',
          interaction_location: 'bottom_navigation',
        })
      );
    });

    it('logs the destination milestone (current - 1) on bottom-nav backward click', () => {
      const { reportAppInteraction } = jest.requireMock('../../lib/analytics');

      mockModel.getActiveTab.mockReturnValue({
        id: 'tab1',
        title: 'Test Journey',
        baseUrl: 'https://grafana.com/docs/test-journey',
        currentUrl: 'https://grafana.com/docs/test-journey/m3',
        type: 'learning-journey',
        content: {
          type: 'learning-journey',
          url: 'https://grafana.com/docs/test-journey/m3',
          metadata: {
            learningJourney: {
              currentMilestone: 3,
              totalMilestones: 6,
              milestones: [],
            },
          },
        },
        isLoading: false,
        error: null,
      });

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const prevButton = document.createElement('button');
      prevButton.setAttribute('data-journey-nav', 'prev');
      contentDiv.appendChild(prevButton);

      fireEvent.click(prevButton);

      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.MilestoneArrowInteractionClick,
        expect.objectContaining({
          current_milestone: 2,
          total_milestones: 6,
          direction: 'backward',
          interaction_location: 'bottom_navigation',
        })
      );
    });
  });

  // The bottom nav renders at fetch time, before a tab's active Path Track
  // is known, so both buttons always render — this layout effect decides
  // their real disabled state against the same track-aware
  // canNavigateNext()/canNavigatePrevious() the click handler already uses.
  describe('Bottom-nav button disabled sync', () => {
    function appendBottomNavButtons() {
      const prevButton = document.createElement('button');
      prevButton.className = 'journey-nav-prev';
      const nextButton = document.createElement('button');
      nextButton.className = 'journey-nav-next';
      contentDiv.appendChild(prevButton);
      contentDiv.appendChild(nextButton);
      return { prevButton, nextButton };
    }

    it('disables the Next button on mount when canNavigateNext() returns false', () => {
      const { nextButton } = appendBottomNavButtons();
      mockModel.canNavigateNext.mockReturnValue(false);

      renderHook(() =>
        useLinkClickHandler({ contentRef, activeTab: mockModel.getActiveTab(), theme: mockTheme, model: mockModel })
      );

      expect(nextButton.disabled).toBe(true);
      expect(nextButton.hidden).toBe(false);
    });

    it('enables the Next button on mount when canNavigateNext() returns true', () => {
      const { nextButton } = appendBottomNavButtons();
      mockModel.canNavigateNext.mockReturnValue(true);

      renderHook(() =>
        useLinkClickHandler({ contentRef, activeTab: mockModel.getActiveTab(), theme: mockTheme, model: mockModel })
      );

      expect(nextButton.disabled).toBe(false);
      expect(nextButton.hidden).toBe(false);
    });

    it('disables the Previous button on mount when canNavigatePrevious() returns false', () => {
      const { prevButton } = appendBottomNavButtons();
      mockModel.canNavigatePrevious.mockReturnValue(false);

      renderHook(() =>
        useLinkClickHandler({ contentRef, activeTab: mockModel.getActiveTab(), theme: mockTheme, model: mockModel })
      );

      expect(prevButton.disabled).toBe(true);
      expect(prevButton.hidden).toBe(false);
    });

    // A track that continues past where Foundations ends must still show
    // Next enabled; one that ends before Foundations does must disable it — for the
    // same underlying guide.
    it('re-syncs Next disabled state when the active track changes without the guide itself changing', () => {
      const { nextButton } = appendBottomNavButtons();
      mockModel.canNavigateNext.mockReturnValue(false);

      const { rerender } = renderHook(
        ({ activeTab }) => useLinkClickHandler({ contentRef, activeTab, theme: mockTheme, model: mockModel }),
        { initialProps: { activeTab: mockModel.getActiveTab() } }
      );
      expect(nextButton.disabled).toBe(true);
      expect(nextButton.hidden).toBe(false);

      mockModel.canNavigateNext.mockReturnValue(true);
      rerender({ activeTab: { ...mockModel.getActiveTab(), activeTrackId: 'builder', activeTrackMilestones: [] } });

      expect(nextButton.disabled).toBe(false);
      expect(nextButton.hidden).toBe(false);
    });

    // ContentProcessor's snippet-ref inlining can swap in a freshly reparsed
    // DOM tree without activeTab.content itself changing, so the DOM swap
    // itself — not a prop/rerender — must be what re-triggers the sync.
    it('re-syncs Next disabled state after a DOM swap that leaves activeTab.content unchanged', async () => {
      const { nextButton: originalNextButton } = appendBottomNavButtons();
      mockModel.canNavigateNext.mockReturnValue(false);

      renderHook(() =>
        useLinkClickHandler({ contentRef, activeTab: mockModel.getActiveTab(), theme: mockTheme, model: mockModel })
      );
      expect(originalNextButton.disabled).toBe(true);
      expect(originalNextButton.hidden).toBe(false);

      // Simulate the remount: a brand-new element, defaulting to visible and enabled,
      // replaces the original with no React rerender involved at all.
      const freshNextButton = document.createElement('button');
      freshNextButton.className = 'journey-nav-next';
      originalNextButton.replaceWith(freshNextButton);

      await waitFor(() => {
        expect(freshNextButton.disabled).toBe(true);
        expect(freshNextButton.hidden).toBe(false);
      });
    });
  });

  describe('Interactive Learning Links', () => {
    let windowOpen: jest.SpyInstance;

    beforeEach(() => {
      windowOpen = jest.spyOn(window, 'open').mockImplementation();
    });

    afterEach(() => {
      windowOpen.mockRestore();
    });

    it('should open interactive learning URLs in app tabs', () => {
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const interactiveLink = document.createElement('a');
      interactiveLink.href = 'https://interactive-learning.grafana.net/tutorial/content.json';
      interactiveLink.textContent = 'interactive guide';
      contentDiv.appendChild(interactiveLink);

      fireEvent.click(interactiveLink);

      // Should open in app
      expect(mockModel.openDocsPage).toHaveBeenCalledWith(
        'https://interactive-learning.grafana.net/tutorial/content.json',
        'interactive guide',
        { source: 'content_link' }
      );
      expect(windowOpen).not.toHaveBeenCalled();
    });

    it('should open disallowed URLs in new browser tab', () => {
      jest.useFakeTimers();

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const disallowedLink = document.createElement('a');
      disallowedLink.href = 'https://not-allowed.com/ExtraContent/README.md';
      disallowedLink.textContent = 'Disallowed Link';
      contentDiv.appendChild(disallowedLink);

      fireEvent.click(disallowedLink);

      // Advance timers to execute the setTimeout delay
      jest.advanceTimersByTime(100);

      // Should open in browser, not in app
      expect(windowOpen).toHaveBeenCalledWith(
        'https://not-allowed.com/ExtraContent/README.md',
        '_blank',
        'noopener,noreferrer'
      );
      expect(mockModel.openDocsPage).not.toHaveBeenCalled();
      expect(mockModel.openLearningJourney).not.toHaveBeenCalled();

      jest.useRealTimers();
    });

    it('should open interactive-learning.grafana-dev.net URLs in app', () => {
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const devLink = document.createElement('a');
      devLink.href = 'https://interactive-learning.grafana-dev.net/tutorial/';
      devLink.textContent = 'Dev Tutorial';
      contentDiv.appendChild(devLink);

      fireEvent.click(devLink);

      expect(mockModel.openDocsPage).toHaveBeenCalledWith(
        'https://interactive-learning.grafana-dev.net/tutorial/',
        'Dev Tutorial',
        { source: 'content_link' }
      );
      expect(windowOpen).not.toHaveBeenCalled();
    });
  });

  describe('External Links', () => {
    it('should open external links in new tab', () => {
      jest.useFakeTimers();
      // Mock window.open
      const windowOpen = jest.spyOn(window, 'open').mockImplementation();

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const externalLink = document.createElement('a');
      externalLink.href = 'https://example.com';
      externalLink.textContent = 'External Link';
      contentDiv.appendChild(externalLink);

      fireEvent.click(externalLink);

      // Advance timers to execute the setTimeout delay
      jest.advanceTimersByTime(100);

      expect(windowOpen).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');

      windowOpen.mockRestore();
      jest.useRealTimers();
    });
  });

  describe('Side Journey Links', () => {
    it('should handle side journey links to allowed domains in app', () => {
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const sideJourneyLink = document.createElement('a');
      sideJourneyLink.setAttribute('data-side-journey-link', 'true');
      sideJourneyLink.href = '/docs/side-journey';
      sideJourneyLink.textContent = 'Side Journey';
      contentDiv.appendChild(sideJourneyLink);

      fireEvent.click(sideJourneyLink);

      expect(mockModel.openDocsPage).toHaveBeenCalledWith('https://grafana.com/docs/side-journey', 'Side Journey', {
        source: 'content_link',
      });
    });

    it('should open external side journey links in browser tab', () => {
      jest.useFakeTimers();
      const windowOpen = jest.spyOn(window, 'open').mockImplementation();

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const sideJourneyLink = document.createElement('a');
      sideJourneyLink.setAttribute('data-side-journey-link', 'true');
      sideJourneyLink.href = 'https://external-docs.example.com/guide';
      sideJourneyLink.textContent = 'External Guide';
      contentDiv.appendChild(sideJourneyLink);

      fireEvent.click(sideJourneyLink);

      // Advance timers to execute the setTimeout delay
      jest.advanceTimersByTime(100);

      // Should open in browser, not in app
      expect(windowOpen).toHaveBeenCalledWith(
        'https://external-docs.example.com/guide',
        '_blank',
        'noopener,noreferrer'
      );
      expect(mockModel.openDocsPage).not.toHaveBeenCalled();
      expect(mockModel.openLearningJourney).not.toHaveBeenCalled();

      windowOpen.mockRestore();
      jest.useRealTimers();
    });
  });

  describe('Related Journey Links', () => {
    it('should handle related journey links to allowed domains in app', () => {
      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const relatedJourneyLink = document.createElement('a');
      relatedJourneyLink.setAttribute('data-related-journey-link', 'true');
      relatedJourneyLink.href = '/docs/grafana/latest/related-journey';
      relatedJourneyLink.textContent = 'Related Journey';
      contentDiv.appendChild(relatedJourneyLink);

      fireEvent.click(relatedJourneyLink);

      expect(mockModel.openLearningJourney).toHaveBeenCalledWith(
        'https://grafana.com/docs/grafana/latest/related-journey',
        'Related Journey',
        { source: 'content_link' }
      );
    });

    it('should open external related journey links in browser tab', () => {
      jest.useFakeTimers();
      const windowOpen = jest.spyOn(window, 'open').mockImplementation();

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const relatedJourneyLink = document.createElement('a');
      relatedJourneyLink.setAttribute('data-related-journey-link', 'true');
      relatedJourneyLink.href = 'https://external-learning.example.com/course';
      relatedJourneyLink.textContent = 'External Course';
      contentDiv.appendChild(relatedJourneyLink);

      fireEvent.click(relatedJourneyLink);

      // Advance timers to execute the setTimeout delay
      jest.advanceTimersByTime(100);

      // Should open in browser, not in app
      expect(windowOpen).toHaveBeenCalledWith(
        'https://external-learning.example.com/course',
        '_blank',
        'noopener,noreferrer'
      );
      expect(mockModel.openLearningJourney).not.toHaveBeenCalled();
      expect(mockModel.openDocsPage).not.toHaveBeenCalled();

      windowOpen.mockRestore();
      jest.useRealTimers();
    });
  });

  describe('Analytics Reporting', () => {
    it('should report journey start interactions', () => {
      const { reportAppInteraction } = require('../../lib/analytics');

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const startButton = document.createElement('button');
      startButton.setAttribute('data-journey-start', 'true');
      startButton.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone1');
      contentDiv.appendChild(startButton);

      fireEvent.click(startButton);

      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.StartLearningJourneyClick,
        expect.objectContaining({
          content_title: 'Test Journey',
          content_url: 'https://grafana.com/docs/test-journey',
          total_milestones: 5,
          interaction_location: 'ready_to_begin_button',
        })
      );
    });

    it('reports the caller-supplied interaction_location when a data-journey-start element carries data-interaction-location', () => {
      // The cover-page CTA and current-module row both reuse this attribute
      // contract but tag themselves distinctly, so a fresh start, a resume,
      // and a direct row click stay separable from the legacy button's label.
      const { reportAppInteraction } = require('../../lib/analytics');

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const resumeButton = document.createElement('button');
      resumeButton.setAttribute('data-journey-start', 'true');
      resumeButton.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone1');
      resumeButton.setAttribute('data-interaction-location', 'resume_cta');
      contentDiv.appendChild(resumeButton);

      fireEvent.click(resumeButton);

      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.StartLearningJourneyClick,
        expect.objectContaining({ interaction_location: 'resume_cta' })
      );
    });

    it.each(['up_next', 'completed', 'ahead'])(
      'reports row_state %s on a module row click, so continuing, revisiting and jumping ahead stay separable',
      (rowState) => {
        const { reportAppInteraction } = require('../../lib/analytics');

        renderHook(() =>
          useLinkClickHandler({
            contentRef,
            activeTab: mockModel.getActiveTab(),
            theme: mockTheme,
            model: mockModel,
          })
        );

        const row = document.createElement('div');
        row.setAttribute('data-journey-start', 'true');
        row.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone3');
        row.setAttribute('data-interaction-location', 'module_row_click');
        row.setAttribute('data-row-state', rowState);
        contentDiv.appendChild(row);

        fireEvent.click(row);

        expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.StartLearningJourneyClick, {
          content_title: 'Test Journey',
          content_url: 'https://grafana.com/docs/test-journey',
          interaction_location: 'module_row_click',
          total_milestones: 5,
          row_state: rowState,
        });
      }
    );

    it.each([
      ['an unrecognized row state', 'module_row_click', 'attacker_supplied_value'],
      ['a row state on a non-row trigger', 'resume_cta', 'ahead'],
    ])('omits row_state for %s', (_label, location, rowState) => {
      const { reportAppInteraction } = require('../../lib/analytics');

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const element = document.createElement('div');
      element.setAttribute('data-journey-start', 'true');
      element.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone3');
      element.setAttribute('data-interaction-location', location);
      element.setAttribute('data-row-state', rowState);
      contentDiv.appendChild(element);

      fireEvent.click(element);

      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.StartLearningJourneyClick,
        expect.not.objectContaining({ row_state: expect.anything() })
      );
      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.StartLearningJourneyClick,
        expect.objectContaining({ interaction_location: location })
      );
    });

    it('falls back to the default interaction_location for an unrecognized value, since the element can come from remote content', () => {
      const { reportAppInteraction } = require('../../lib/analytics');

      renderHook(() =>
        useLinkClickHandler({
          contentRef,
          activeTab: mockModel.getActiveTab(),
          theme: mockTheme,
          model: mockModel,
        })
      );

      const spoofedButton = document.createElement('button');
      spoofedButton.setAttribute('data-journey-start', 'true');
      spoofedButton.setAttribute('data-milestone-url', 'https://grafana.com/docs/test-journey/milestone1');
      spoofedButton.setAttribute('data-interaction-location', 'attacker_supplied_value');
      contentDiv.appendChild(spoofedButton);

      fireEvent.click(spoofedButton);

      expect(reportAppInteraction).toHaveBeenCalledWith(
        UserInteraction.StartLearningJourneyClick,
        expect.objectContaining({ interaction_location: 'ready_to_begin_button' })
      );
    });
  });
});

describe('kiosk return links', () => {
  it.each([
    [
      '/?pathfinderKiosk=1&kioskRulesUrl=https%3A%2F%2Finteractive-learning.grafana.net%2Fguides%2Fkiosk%2Fdem%2Frules.json',
      {},
    ],
    ['/?pathfinderKiosk=1', { ctrlKey: true }],
    ['https://external.example/?pathfinderKiosk=1', {}],
  ])('does not resolve or open a kiosk return link as guide content: %s', (href, options) => {
    const content = document.createElement('div');
    const anchor = document.createElement('a');
    anchor.href = href as string;
    const child = document.createElement('span');
    child.textContent = 'Return to DEM';
    anchor.appendChild(child);
    content.appendChild(anchor);
    const model = {
      loadTab: jest.fn(),
      openLearningJourney: jest.fn(),
      openDocsPage: jest.fn(),
      getActiveTab: () => null,
      navigateToNextMilestone: jest.fn(),
      navigateToPreviousMilestone: jest.fn(),
      canNavigateNext: () => false,
      canNavigatePrevious: () => false,
    };
    renderHook(() =>
      useLinkClickHandler({ contentRef: { current: content }, activeTab: null, theme: {} as any, model })
    );
    fireEvent.click(child, options);
    expect(model.openLearningJourney).not.toHaveBeenCalled();
    expect(model.openDocsPage).not.toHaveBeenCalled();
    expect(model.loadTab).not.toHaveBeenCalled();
  });
});

it('normalizes rendered kiosk hrefs for native new-tab actions before any click', () => {
  config.appSubUrl = '/grafana';
  const content = document.createElement('div');
  const anchor = document.createElement('a');
  anchor.href = '/?pathfinderKiosk=1';
  content.appendChild(anchor);
  const model = {
    loadTab: jest.fn(),
    openLearningJourney: jest.fn(),
    getActiveTab: () => null,
    navigateToNextMilestone: jest.fn(),
    navigateToPreviousMilestone: jest.fn(),
    canNavigateNext: () => false,
    canNavigatePrevious: () => false,
  };
  try {
    renderHook(() =>
      useLinkClickHandler({ contentRef: { current: content }, activeTab: null, theme: {} as any, model })
    );
    expect(anchor.pathname).toBe('/grafana/');
    expect(anchor.search).toBe('?pathfinderKiosk=1');
  } finally {
    config.appSubUrl = '';
  }
});
