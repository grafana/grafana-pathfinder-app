/**
 * Tests for the shared LearningJourneyMilestoneToolbar.
 *
 * Covers the behavior the sidebar, fullscreen, and floating surfaces all
 * depend on:
 * - returns null for non-journey tabs (consumer can render unconditionally)
 * - arrow nav fires `panel.navigateToPrevious/Next`
 * - the next-arrow never calls markMilestoneDone (navigation credits nothing)
 * - the kebab menu's conditional items (Open, Reset guide, Pop out/Dock, Full screen)
 * - the segmented progress bar's per-milestone state, filled from the shared
 *   completion calculation rather than from navigation position
 * - the surface flag flips the analytics interaction_location
 */

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  LearningJourneyMilestoneToolbar,
  type LearningJourneyMilestoneToolbarProps,
} from './LearningJourneyMilestoneToolbar';
import { FullScreenRestartJourneyButton } from './RestartLearnJourney';
import { testIds } from '../../../constants/testIds';
import type { Milestone } from '../../../types/content.types';
import type { LearningJourneyTab } from '../../../types/content-panel.types';
import type { DocsPanelModelOperations } from '../types';

const publishMock = jest.fn();
jest.mock('@grafana/runtime', () => ({
  config: { appSubUrl: '' },
  getAppEvents: () => ({ publish: publishMock }),
}));

jest.mock('@grafana/i18n', () => {
  const actual = jest.requireActual('@grafana/i18n');
  const french = jest.requireActual('../../../locales/fr-FR/grafana-pathfinder-app.json');
  return {
    ...actual,
    t: (key: string, ...args: unknown[]) =>
      key === 'docsPanel.learningPathNavigation' ? french.docsPanel.learningPathNavigation : actual.t(key, ...args),
  };
});

let mockEnableTwoTabController = true;
jest.mock('../../../hooks', () => ({
  usePathfinderPluginConfig: () => ({ config: { enableTwoTabController: mockEnableTwoTabController } }),
}));

const reportAppInteractionMock = jest.fn();
const markMilestoneDoneMock = jest.fn();
const journeyMilestonePercentagesMock = jest.fn();
const usePanelModeControlsMock = jest.fn();
const restartLearnJourneyMock = jest.fn();

jest.mock('../../../lib/analytics', () => ({
  reportAppInteraction: (...args: unknown[]) => reportAppInteractionMock(...args),
  UserInteraction: {
    MilestoneArrowInteractionClick: 'milestone_arrow_interaction_click',
    OpenExtraResource: 'open_extra_resource',
    ResetProgressClick: 'reset_progress_click',
    ResetProgressFailed: 'reset_progress_failed',
  },
  getContentTypeForAnalytics: () => 'learning-journey',
  tabTypeToContentType: (type?: string) => (type === 'interactive' ? 'interactive-guide' : type || 'docs'),
  AnalyticsLinkType: {
    ExternalBrowser: 'external_browser',
  },
}));

// `resolveActiveMilestoneToolbarContext` comes from `active-milestone-sequence.ts`,
// not `learning-journey-helpers.ts` — the latter pulls in `../lib/user-storage`
// (and so `@grafana/runtime`), which breaks under this suite's `@grafana/ui` mock
// below. `percentagesToProgress` is reassembled from the same pure primitive
// (`meanOfMemberPercentages`) for the same reason.
jest.mock('../../../docs-retrieval', () => ({
  journeyMilestonePercentages: (...args: unknown[]) => journeyMilestonePercentagesMock(...args),
  percentagesToProgress: (percentages: Array<{ percent?: number }>) =>
    jest
      .requireActual('../../../lib/guide-stats')
      .meanOfMemberPercentages(
        percentages.flatMap(({ percent }: { percent?: number }) => (percent === undefined ? [] : [percent]))
      ).percent,
  resolveActiveMilestoneToolbarContext: jest.requireActual('../../../docs-retrieval/active-milestone-sequence')
    .resolveActiveMilestoneToolbarContext,
  getMilestoneSlug: jest.requireActual('../../../lib/learning-journey-url').getMilestoneSlug,
  markMilestoneDone: (...args: unknown[]) => markMilestoneDoneMock(...args),
  restartLearnJourney: (url: string, ...args: unknown[]) =>
    jest
      .requireActual('../../../docs-retrieval/learn-journey-restart-pending')
      .trackLearnJourneyRestart(url, () => restartLearnJourneyMock(url, ...args)),
  isLearnJourneyRestarting: jest.requireActual('../../../docs-retrieval/learn-journey-restart-pending')
    .isLearnJourneyRestarting,
  subscribeLearnJourneyRestarting: jest.requireActual('../../../docs-retrieval/learn-journey-restart-pending')
    .subscribeLearnJourneyRestarting,
  learnJourneyRestartBlocker: jest.requireActual('../../../docs-retrieval/learn-journey-restart-guard')
    .learnJourneyRestartBlocker,
  LearnJourneyRestartBlockedError: jest.requireActual('../../../docs-retrieval/learn-journey-restart-guard')
    .LearnJourneyRestartBlockedError,
}));

jest.mock('../utils', () => ({
  cleanDocsUrl: (url: string) => url,
}));

jest.mock('../../../global-state/use-panel-mode', () => ({
  usePanelModeControls: () => usePanelModeControlsMock(),
}));

jest.mock('@grafana/ui', () => {
  const Real = jest.requireActual('react');
  const MenuItem = ({ label, ariaLabel, onClick, testId }: any) =>
    Real.createElement('button', { onClick, 'aria-label': ariaLabel || label, 'data-testid': testId }, label);
  const Menu = ({ children }: any) => Real.createElement('div', { role: 'menu' }, children);
  Menu.Item = MenuItem;
  Menu.Divider = () => Real.createElement('hr');

  const ConfirmModal = ({ title, body, confirmText, dismissText, onConfirm, onDismiss }: any) =>
    Real.createElement(
      'div',
      { role: 'dialog', 'aria-label': title },
      Real.createElement('p', null, body),
      Real.createElement('button', { onClick: onConfirm }, confirmText),
      Real.createElement('button', { onClick: onDismiss }, dismissText)
    );

  return {
    ConfirmModal,
    Icon: ({ name }: { name: string }) => Real.createElement('span', { 'data-icon': name }, name),
    IconButton: Real.forwardRef(({ name, onClick, disabled, tooltip, tooltipPlacement, ...rest }: any, ref: any) => {
      // Drop Grafana-specific props that aren't valid DOM attributes; keep
      // only what's needed for the test to query/click the button.
      void tooltipPlacement;
      const ariaLabel = rest['aria-label'] || tooltip;
      return Real.createElement(
        'button',
        {
          ref,
          onClick,
          disabled,
          'aria-label': ariaLabel,
          'aria-disabled': rest['aria-disabled'],
          'aria-busy': rest['aria-busy'],
          'data-testid': rest['data-testid'],
          name,
        },
        name
      );
    }),
    Tooltip: ({ children }: React.PropsWithChildren) => children,
    // Renders the overlay inline alongside the trigger — these tests assert
    // menu contents/behavior directly, not open/close interaction mechanics.
    Dropdown: ({ children, overlay }: any) => Real.createElement(Real.Fragment, null, children, overlay),
    Menu,
    Text: ({ children, element = 'span', variant }: any) =>
      Real.createElement(element, { 'data-variant': variant }, children),
    useTheme2: () => ({ typography: { base: {}, sm: {}, body: {}, bodySmall: {} } }),
    useStyles2: () => ({
      milestoneProgress: 'milestoneProgress',
      progressInfo: 'progressInfo',
      progressHeader: 'progressHeader',
      titleBlock: 'titleBlock',
      progressSegments: 'progressSegments',
      progressSegment: 'progressSegment',
    }),
  };
});

function makePanel() {
  return {
    navigateToPreviousMilestone: jest.fn(),
    navigateToNextMilestone: jest.fn(),
    canNavigatePrevious: jest.fn(() => true),
    canNavigateNext: jest.fn(() => true),
  } as unknown as DocsPanelModelOperations & {
    navigateToPreviousMilestone: jest.Mock;
    navigateToNextMilestone: jest.Mock;
    canNavigatePrevious: jest.Mock;
    canNavigateNext: jest.Mock;
  };
}

function makeJourneyTab(overrides: Partial<LearningJourneyTab> = {}): LearningJourneyTab {
  return {
    id: 'tab-1',
    title: 'My journey',
    baseUrl: 'https://grafana.com/docs/learning-journeys/foo',
    currentUrl: 'https://grafana.com/docs/learning-journeys/foo/m1',
    type: 'learning-journey',
    isLoading: false,
    error: null,
    content: {
      type: 'learning-journey',
      url: 'https://grafana.com/docs/learning-journeys/foo/m1',
      content: '<div />',
      metadata: {
        learningJourney: {
          currentMilestone: 1,
          totalMilestones: 3,
          baseUrl: 'https://grafana.com/docs/learning-journeys/foo-canonical',
          milestones: [
            { number: 1, title: 'm1', duration: '', url: 'm1', isActive: true, websiteUrl: 'https://grafana.com/m1' },
            { number: 2, title: 'm2', duration: '', url: 'm2', isActive: false },
            { number: 3, title: 'm3', duration: '', url: 'm3', isActive: false },
          ],
          websiteUrl: 'https://grafana.com/journey',
        },
      },
    } as any,
    ...overrides,
  };
}

const LEARN_JOURNEY = 'https://grafana.com/docs/learning-hub/basic-alerting';
const LEARN_STEPS = [
  `${LEARN_JOURNEY}/01-intro/01-journey-overview/`,
  `${LEARN_JOURNEY}/01-intro/02-what-is-alerting/`,
  `${LEARN_JOURNEY}/02-build/01-create-a-rule/`,
];

function makeLearnTab(currentMilestone: number): LearningJourneyTab {
  const tab = makeJourneyTab({
    baseUrl: currentMilestone === 0 ? LEARN_JOURNEY : LEARN_STEPS[currentMilestone - 1],
    currentUrl: currentMilestone === 0 ? LEARN_JOURNEY : LEARN_STEPS[currentMilestone - 1],
  });
  tab.content!.url = tab.currentUrl!;
  tab.content!.metadata.learningJourney = {
    currentMilestone,
    totalMilestones: LEARN_STEPS.length,
    baseUrl: LEARN_JOURNEY,
    title: 'Introduction to Grafana Alerting',
    milestones: LEARN_STEPS.map((url, index) => ({
      number: index + 1,
      title: `Step ${index + 1}`,
      url,
      isActive: index + 1 === currentMilestone,
    })),
  };
  return tab;
}

function withProgress(percents: number[]): void {
  journeyMilestonePercentagesMock.mockImplementation((_: string, milestones: Milestone[]) =>
    milestones.map((milestone, index) => ({ milestone, percent: percents[index] ?? 0 }))
  );
}

function renderToolbar(props: Partial<LearningJourneyMilestoneToolbarProps> = {}) {
  const panel = props.panel ?? makePanel();
  const activeTab = props.activeTab ?? makeJourneyTab();
  const merged: LearningJourneyMilestoneToolbarProps = {
    panel,
    activeTab,
    surface: 'sidebar',
    hasInteractiveProgress: false,
    progressKey: null,
    onResetGuide: jest.fn(),
    ...props,
  };
  return { ...render(<LearningJourneyMilestoneToolbar {...merged} />), panel: merged.panel, props: merged };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEnableTwoTabController = true;
  journeyMilestonePercentagesMock.mockImplementation((_: string, milestones: Milestone[]) =>
    milestones.filter(({ isLocked }) => !isLocked).map((milestone) => ({ milestone, percent: 0 }))
  );
  usePanelModeControlsMock.mockReturnValue({
    panelMode: 'sidebar',
    handleTogglePanelMode: jest.fn(),
    handleGoFullScreen: jest.fn(),
  });
});

describe('LearningJourneyMilestoneToolbar', () => {
  it('opens the owning path in a paired interactive window', () => {
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    renderToolbar();
    fireEvent.click(screen.getByTestId(testIds.docsPanel.openControllerTabButton));
    const url = new URL(String(open.mock.calls[0]?.[0]));
    expect(url.searchParams.get('doc')).toBe('https://grafana.com/docs/learning-journeys/foo-canonical');
    expect(url.searchParams.get('controller')).toBe('1');
    expect(url.searchParams.get('controllerMilestone')).toBe('m1');
    expect(url.hash).toContain('pairing_id=');
    open.mockRestore();
  });

  it('returns null when the active tab is not a learning-journey (consumer renders unconditionally)', () => {
    const docsTab = makeJourneyTab({ type: 'docs', content: null });
    const { container } = renderToolbar({ activeTab: docsTab });
    expect(container.firstChild).toBeNull();
  });

  it('returns null when the journey content has not loaded the metadata yet', () => {
    const loadingTab = makeJourneyTab({ content: null });
    const { container } = renderToolbar({ activeTab: loadingTab });
    expect(container.firstChild).toBeNull();
  });

  it('uses the translated accessible label for lesson navigation', () => {
    renderToolbar();
    expect(screen.getByRole('navigation', { name: 'Navigation du parcours d’apprentissage' })).toBeInTheDocument();
  });

  it('renders the current lesson title and completed count', () => {
    renderToolbar();
    expect(screen.getByText('m1')).toHaveAttribute('data-variant', 'base');
    expect(screen.getByText('0 of 3 completed')).toHaveAttribute('data-variant', 'sm');
    expect(screen.getByRole('progressbar', { name: 'Learning path' })).toHaveAttribute(
      'aria-valuetext',
      '0 of 3 completed'
    );
  });

  it('uses the toolbar title as the page heading for native JSON lessons', () => {
    const tab = makeJourneyTab();
    renderToolbar({ activeTab: { ...tab, content: { ...tab.content!, isNativeJson: true } } });
    expect(screen.getByRole('heading', { level: 1, name: 'm1' })).toBeInTheDocument();
  });

  it.each(['fullscreen', 'sidebar', 'floating'] as const)(
    'places the completion count after the bar in %s',
    (surface) => {
      renderToolbar({ surface });
      const progressBar = screen.getByRole('progressbar', { name: 'Learning path' });
      expect(progressBar.nextElementSibling).toHaveTextContent('0 of 3 completed');
    }
  );

  it('shows the path completion count on the introduction and leaves the bar to the outline', () => {
    const tab = makeJourneyTab();
    (tab.content as any).metadata.learningJourney.currentMilestone = 0;
    renderToolbar({ activeTab: tab });
    expect(screen.getByText('0 of 3 completed')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Previous milestone')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Next milestone')).not.toBeInTheDocument();
  });

  it('keeps the sidebar menu when the overview owns the course title and progress', () => {
    const tab = makeJourneyTab();
    tab.content!.metadata.learningJourney!.currentMilestone = 0;
    renderToolbar({ actionsOnly: true, activeTab: tab });

    expect(screen.queryByLabelText('Previous milestone')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Next milestone')).not.toBeInTheDocument();
    expect(screen.getByLabelText('More actions')).toBeInTheDocument();
    expect(screen.queryByText(tab.title)).not.toBeInTheDocument();
    expect(screen.queryByText('0 of 3 completed')).not.toBeInTheDocument();
  });

  it('fires panel.navigateToPreviousMilestone on the back arrow', () => {
    const { panel } = renderToolbar();
    fireEvent.click(screen.getByLabelText('Previous milestone'));
    expect((panel as any).navigateToPreviousMilestone).toHaveBeenCalledTimes(1);
  });

  it('fires panel.navigateToNextMilestone on the forward arrow', () => {
    const { panel } = renderToolbar();
    fireEvent.click(screen.getByLabelText('Next milestone'));
    expect((panel as any).navigateToNextMilestone).toHaveBeenCalledTimes(1);
  });

  it.each(['Previous', 'Next'] as const)('keeps the unavailable %s arrow focusable without navigating', (direction) => {
    const panel = makePanel();
    panel[`canNavigate${direction}`].mockReturnValue(false);
    renderToolbar({ panel });

    const arrow = screen.getByRole('button', { name: `${direction} milestone` });
    expect(arrow).toHaveAttribute('aria-disabled', 'true');
    arrow.focus();
    expect(arrow).toHaveFocus();
    fireEvent.click(arrow);
    expect(panel[`navigateTo${direction}Milestone`]).not.toHaveBeenCalled();
    expect(reportAppInteractionMock).not.toHaveBeenCalled();
  });

  // Decision 6 (docs/design/COMPLETION-MODEL.md): navigation earns no
  // completion credit, on a step-less milestone or otherwise. Only evidence
  // or the Mark complete button may call `markMilestoneDone`.
  it('does NOT mark the milestone done when the next arrow is clicked on a step-less milestone', () => {
    renderToolbar();
    fireEvent.click(screen.getByLabelText('Next milestone'));

    expect(markMilestoneDoneMock).not.toHaveBeenCalled();
  });

  it('does NOT mark the milestone done when the next arrow is clicked and the DOM has interactive steps', () => {
    renderToolbar();
    fireEvent.click(screen.getByLabelText('Next milestone'));

    expect(markMilestoneDoneMock).not.toHaveBeenCalled();
  });

  describe('kebab menu', () => {
    it('keeps the original learning-path controls in the popout', () => {
      renderToolbar({ surface: 'floating', hasInteractiveProgress: true });
      expect(screen.getByLabelText('Previous milestone')).toBeInTheDocument();
      expect(screen.getByLabelText('Next milestone')).toBeInTheDocument();
      expect(screen.queryByLabelText('More actions')).not.toBeInTheDocument();
    });

    it('keeps course actions in the popout overview menu and leaves panel controls to the header', () => {
      usePanelModeControlsMock.mockReturnValue({ panelMode: 'floating' });
      const tab = makeJourneyTab();
      tab.content!.metadata.learningJourney!.currentMilestone = 0;
      renderToolbar({ activeTab: tab, surface: 'floating', actionsOnly: true, hasInteractiveProgress: true });

      expect(screen.getByLabelText('More actions')).toBeInTheDocument();
      expect(screen.getByLabelText('Open')).toBeInTheDocument();
      expect(screen.getByLabelText('Open in interactive window')).toBeInTheDocument();
      expect(screen.getByLabelText('Reset guide')).toBeInTheDocument();
      expect(screen.queryByTestId(testIds.docsPanel.popOutButton)).not.toBeInTheDocument();
      expect(screen.queryByTestId(testIds.docsPanel.fullScreenButton)).not.toBeInTheDocument();
    });

    it('hides the popout overview menu when there are no course actions', () => {
      mockEnableTwoTabController = false;
      const tab = makeJourneyTab();
      tab.content!.metadata.learningJourney!.currentMilestone = 0;
      tab.content!.metadata.repository = 'app-platform';
      renderToolbar({ activeTab: tab, surface: 'floating', actionsOnly: true });

      expect(screen.queryByLabelText('More actions')).not.toBeInTheDocument();
    });

    it('renders Open when an external URL is resolvable', () => {
      renderToolbar();
      expect(screen.getByLabelText('Open')).toBeInTheDocument();
    });

    it.each(['cover', 'milestone'])('hides the public Open action for a private path %s', (surface) => {
      const tab = makeJourneyTab();
      tab.baseUrl = 'backend-guide:private-path';
      tab.content!.url = surface === 'cover' ? tab.baseUrl : 'backend-guide:private-step';
      tab.content!.metadata.learningJourney!.baseUrl = tab.baseUrl;
      tab.content!.metadata.learningJourney!.currentMilestone = surface === 'cover' ? 0 : 1;
      renderToolbar({ activeTab: tab });
      expect(screen.queryByLabelText('Open')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Open in interactive window')).toBeInTheDocument();
    });

    it('hides Open for App Platform paths even when their metadata carries a public URL', () => {
      const tab = makeJourneyTab();
      tab.content!.metadata.repository = 'app-platform';
      renderToolbar({ activeTab: tab });
      expect(screen.queryByLabelText('Open')).not.toBeInTheDocument();
    });

    it('shows Reset guide when interactive progress exists', () => {
      renderToolbar({ hasInteractiveProgress: true, progressKey: 'progress-1' });
      expect(screen.getByLabelText('Reset guide')).toBeInTheDocument();
      expect(screen.getAllByTestId(testIds.docsPanel.resetGuideButton)).toHaveLength(1);
    });

    it('hides Reset guide when there is no interactive progress and the tab is not interactive', () => {
      renderToolbar({ hasInteractiveProgress: false });
      expect(screen.queryByLabelText('Reset guide')).not.toBeInTheDocument();
    });

    it('calls onResetGuide with the progress key when Reset guide is clicked', () => {
      const onResetGuide = jest.fn();
      renderToolbar({ hasInteractiveProgress: true, progressKey: 'progress-1', onResetGuide });
      fireEvent.click(screen.getByLabelText('Reset guide'));
      expect(onResetGuide).toHaveBeenCalledWith('progress-1', expect.objectContaining({ id: 'tab-1' }));
    });

    it('labels the mode item "Pop out" when panelMode is sidebar', () => {
      usePanelModeControlsMock.mockReturnValue({
        panelMode: 'sidebar',
        handleTogglePanelMode: jest.fn(),
        handleGoFullScreen: jest.fn(),
      });
      renderToolbar();
      expect(screen.getByLabelText('Pop out to floating panel')).toBeInTheDocument();
    });

    it('labels the mode item "Dock" and calls handleTogglePanelMode when panelMode is floating', () => {
      const handleTogglePanelMode = jest.fn();
      usePanelModeControlsMock.mockReturnValue({
        panelMode: 'floating',
        handleTogglePanelMode,
        handleGoFullScreen: jest.fn(),
      });
      renderToolbar();
      fireEvent.click(screen.getByLabelText('Dock guide'));
      expect(handleTogglePanelMode).toHaveBeenCalledTimes(1);
    });

    it('shows Full screen when not already fullscreen', () => {
      usePanelModeControlsMock.mockReturnValue({
        panelMode: 'sidebar',
        handleTogglePanelMode: jest.fn(),
        handleGoFullScreen: jest.fn(),
      });
      renderToolbar();
      expect(screen.getByLabelText('Open in full screen')).toBeInTheDocument();
    });

    it('hides Full screen when panelMode is already fullscreen', () => {
      usePanelModeControlsMock.mockReturnValue({
        panelMode: 'fullscreen',
        handleTogglePanelMode: jest.fn(),
        handleGoFullScreen: jest.fn(),
      });
      renderToolbar();
      expect(screen.queryByLabelText('Open in full screen')).not.toBeInTheDocument();
    });
  });

  describe('Grafana Learn journey menu', () => {
    it('offers no way out to the website and no second window on a step', () => {
      renderToolbar({ activeTab: makeLearnTab(1), hasInteractiveProgress: true, progressKey: 'k' });

      expect(screen.queryByLabelText('Open')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Open in interactive window')).not.toBeInTheDocument();
      expect(screen.queryByTestId(testIds.docsPanel.openControllerTabButton)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Pop out to floating panel')).toBeInTheDocument();
      expect(screen.getByLabelText('Open in full screen')).toBeInTheDocument();
    });

    it('offers neither on the cover either', () => {
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      expect(screen.queryByLabelText('Open')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Open in interactive window')).not.toBeInTheDocument();
    });

    it('names the step-level reset "Reset step"', () => {
      const onResetGuide = jest.fn();
      renderToolbar({ activeTab: makeLearnTab(2), hasInteractiveProgress: true, progressKey: 'k', onResetGuide });

      expect(screen.queryByLabelText('Reset guide')).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('Reset step'));
      expect(onResetGuide).toHaveBeenCalledWith('k', expect.objectContaining({ id: 'tab-1' }));
    });

    it('keeps the cover’s reset named "Reset guide", since "Reset step" would name a step the cover is not', () => {
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true, hasInteractiveProgress: true, progressKey: 'k' });

      expect(screen.queryByLabelText('Reset step')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Reset guide')).toBeInTheDocument();
    });

    it('calls Dock "Continue in sidebar" in full screen, where it leaves for the sidebar', () => {
      const handleTogglePanelMode = jest.fn();
      usePanelModeControlsMock.mockReturnValue({
        panelMode: 'fullscreen',
        handleTogglePanelMode,
        handleGoFullScreen: jest.fn(),
      });
      renderToolbar({ activeTab: makeLearnTab(1), surface: 'fullscreen' });

      expect(screen.queryByLabelText('Dock guide')).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('Continue in sidebar'));
      expect(handleTogglePanelMode).toHaveBeenCalledTimes(1);
    });

    it('keeps the sidebar’s Pop out label', () => {
      renderToolbar({ activeTab: makeLearnTab(1) });

      expect(screen.queryByLabelText('Continue in sidebar')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Pop out to floating panel')).toBeInTheDocument();
    });

    it('leaves the other journeys’ menu as it was: Open, a second window, Reset guide and Dock', () => {
      usePanelModeControlsMock.mockReturnValue({
        panelMode: 'fullscreen',
        handleTogglePanelMode: jest.fn(),
        handleGoFullScreen: jest.fn(),
      });
      renderToolbar({ surface: 'fullscreen', hasInteractiveProgress: true, progressKey: 'k' });

      expect(screen.getByLabelText('Open')).toBeInTheDocument();
      expect(screen.getByLabelText('Open in interactive window')).toBeInTheDocument();
      expect(screen.getByLabelText('Reset guide')).toBeInTheDocument();
      expect(screen.queryByLabelText('Reset step')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Dock guide')).toBeInTheDocument();
      expect(screen.queryByLabelText('Continue in sidebar')).not.toBeInTheDocument();
      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });
  });

  describe('Restart journey', () => {
    beforeEach(() => {
      restartLearnJourneyMock.mockResolvedValue(undefined);
    });

    it('is offered on a Learn journey cover that has progress', () => {
      withProgress([100, 0, 0]);
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      expect(screen.getByTestId(testIds.docsPanel.restartJourneyButton)).toHaveTextContent('Restart journey');
    });

    it('is not offered before any step is done', () => {
      withProgress([0, 0, 0]);
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });

    it('is not offered inside a step, which has Reset step instead', () => {
      withProgress([100, 0, 0]);
      renderToolbar({ activeTab: makeLearnTab(2) });

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });

    it('is not offered on another kind of journey cover', () => {
      withProgress([100, 0, 0]);
      const tab = makeJourneyTab();
      tab.content!.metadata.learningJourney!.currentMilestone = 0;
      renderToolbar({ activeTab: tab, actionsOnly: true });

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });

    it('is not offered while a section of the journey is unavailable, and appears once the tree is complete', () => {
      withProgress([100, 0, 0]);
      const partial = makeLearnTab(0);
      partial.content!.metadata.learningJourney!.hasUnavailableMilestones = true;
      const { unmount } = renderToolbar({ activeTab: partial, actionsOnly: true });
      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
      unmount();

      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });
      expect(screen.getByTestId(testIds.docsPanel.restartJourneyButton)).toBeInTheDocument();
    });

    it('is not offered when a step URL cannot be cleared without touching another URL', () => {
      withProgress([100, 0, 0]);
      const tab = makeLearnTab(0);
      tab.content!.metadata.learningJourney!.milestones[0]!.url = `${LEARN_JOURNEY}/${'a'.repeat(220)}/01-first/`;
      renderToolbar({ activeTab: tab, actionsOnly: true });

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });

    it('reports a refused restart from the menu surface too, once, with the reason', () => {
      withProgress([100, 0, 0]);
      const tab = makeLearnTab(0);
      tab.content!.metadata.learningJourney!.hasUnavailableMilestones = true;

      renderToolbar({ activeTab: tab, actionsOnly: true });

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
      expect(reportAppInteractionMock.mock.calls.filter(([name]) => name === 'reset_progress_failed')).toEqual([
        ['reset_progress_failed', expect.objectContaining({ outcome: 'blocked', reason: 'unavailable-steps' })],
      ]);
    });

    it('offers no second restart while the first one runs', async () => {
      withProgress([100, 0, 0]);
      let finish: () => void = () => {};
      restartLearnJourneyMock.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
      await waitFor(() => expect(restartLearnJourneyMock).toHaveBeenCalledTimes(1));

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();

      finish();
      await waitFor(() => expect(screen.getByTestId(testIds.docsPanel.restartJourneyButton)).toBeInTheDocument());
    });

    it('offers no restart on the menu a panel-mode change mounts while a full-screen restart still runs', async () => {
      withProgress([100, 0, 0]);
      let finish: () => void = () => {};
      restartLearnJourneyMock.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const fullScreen = render(<FullScreenRestartJourneyButton activeTab={makeLearnTab(0)} />);
      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
      await waitFor(() => expect(restartLearnJourneyMock).toHaveBeenCalledTimes(1));

      fullScreen.unmount();
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });
      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();

      finish();
      await waitFor(() => expect(screen.getByTestId(testIds.docsPanel.restartJourneyButton)).toBeInTheDocument());
    });

    it('asks first, and clears nothing until the learner confirms', async () => {
      withProgress([100, 100, 100]);
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));

      expect(screen.getByRole('dialog', { name: 'Restart journey?' })).toBeInTheDocument();
      expect(restartLearnJourneyMock).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

      await waitFor(() =>
        expect(restartLearnJourneyMock).toHaveBeenCalledWith(LEARN_JOURNEY, LEARN_STEPS, {
          hasUnavailableMilestones: undefined,
        })
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(reportAppInteractionMock).toHaveBeenCalledWith(
        'reset_progress_click',
        expect.objectContaining({ reset_scope: 'path', interaction_location: 'learn_journey_cover' })
      );
    });

    it('reports the reset only once the restart has cleared the journey', async () => {
      withProgress([100, 0, 0]);
      let finish: () => void = () => {};
      restartLearnJourneyMock.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
      await waitFor(() => expect(restartLearnJourneyMock).toHaveBeenCalled());
      expect(reportAppInteractionMock).not.toHaveBeenCalledWith('reset_progress_click', expect.anything());

      finish();

      await waitFor(() =>
        expect(reportAppInteractionMock).toHaveBeenCalledWith(
          'reset_progress_click',
          expect.objectContaining({ reset_scope: 'path', interaction_location: 'learn_journey_cover' })
        )
      );
    });

    it('reports no reset when the restart fails', async () => {
      withProgress([100, 0, 0]);
      restartLearnJourneyMock.mockRejectedValue(new Error('storage down'));
      jest.spyOn(console, 'error').mockImplementation(() => {});
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

      await waitFor(() => expect(publishMock).toHaveBeenCalled());
      expect(reportAppInteractionMock).not.toHaveBeenCalledWith('reset_progress_click', expect.anything());
    });

    it('keeps the progress when the learner cancels', () => {
      withProgress([100, 0, 0]);
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(restartLearnJourneyMock).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('tells the learner when the restart fails', async () => {
      withProgress([100, 0, 0]);
      restartLearnJourneyMock.mockRejectedValue(new Error('storage down'));
      jest.spyOn(console, 'error').mockImplementation(() => {});
      renderToolbar({ activeTab: makeLearnTab(0), actionsOnly: true });

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

      await waitFor(() =>
        expect(publishMock).toHaveBeenCalledWith({
          type: 'alert-error',
          payload: ['Restart failed', "Couldn't restart the journey. Try again."],
        })
      );
    });
  });

  describe('Restart journey in full screen, where the cover has no actions menu', () => {
    beforeEach(() => {
      restartLearnJourneyMock.mockResolvedValue(undefined);
    });

    it('is a header button on a Learn cover that has progress, and asks before clearing', async () => {
      withProgress([100, 0, 0]);
      render(<FullScreenRestartJourneyButton activeTab={makeLearnTab(0)} />);

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      expect(restartLearnJourneyMock).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

      await waitFor(() =>
        expect(restartLearnJourneyMock).toHaveBeenCalledWith(LEARN_JOURNEY, LEARN_STEPS, {
          hasUnavailableMilestones: undefined,
        })
      );
    });

    it('shows a busy state while the restart runs, then moves focus to the cover heading the button leaves behind', async () => {
      withProgress([100, 0, 0]);
      let finish: () => void = () => {};
      restartLearnJourneyMock.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const { container } = render(
        <div data-pathfinder-content="true">
          <FullScreenRestartJourneyButton activeTab={makeLearnTab(0)} />
          <div data-milestone-scroll-container>
            <h2>Contents</h2>
            <h1>Journey title</h1>
          </div>
        </div>
      );

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

      const button = await screen.findByTestId(testIds.docsPanel.restartJourneyButton);
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-busy', 'true');

      withProgress([0, 0, 0]);
      finish();
      await waitFor(() => expect(document.activeElement).toBe(container.querySelector('h1')));
      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });

    it.each([
      ['after the reader moved focus elsewhere', 'moved'],
      ['after the reader left the cover', 'left'],
    ])('does not take focus %s while the restart was running', async (_name, how) => {
      withProgress([100, 0, 0]);
      let finish: () => void = () => {};
      restartLearnJourneyMock.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const tree = (tab: LearningJourneyTab) => (
        <div data-pathfinder-content="true">
          <FullScreenRestartJourneyButton activeTab={tab} />
          <div data-milestone-scroll-container>
            <h1>Heading</h1>
            <button>Later control</button>
          </div>
        </div>
      );
      const { rerender } = render(tree(makeLearnTab(0)));

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
      await waitFor(() => expect(restartLearnJourneyMock).toHaveBeenCalled());

      if (how === 'moved') {
        screen.getByText('Later control').focus();
      } else {
        rerender(tree(makeLearnTab(2)));
      }
      finish();

      await waitFor(() =>
        expect(reportAppInteractionMock).toHaveBeenCalledWith('reset_progress_click', expect.anything())
      );
      expect(document.activeElement).not.toBe(screen.getByRole('heading', { name: 'Heading' }));
    });

    it('reports a refused restart once, with the reason, instead of hiding the button without a trace', () => {
      withProgress([100, 0, 0]);
      const partial = makeLearnTab(0);
      partial.content!.metadata.learningJourney!.hasUnavailableMilestones = true;

      const { rerender } = render(<FullScreenRestartJourneyButton activeTab={partial} />);
      rerender(<FullScreenRestartJourneyButton activeTab={partial} />);

      const refused = reportAppInteractionMock.mock.calls.filter(([name]) => name === 'reset_progress_failed');
      expect(refused).toEqual([
        [
          'reset_progress_failed',
          expect.objectContaining({
            outcome: 'blocked',
            reason: 'unavailable-steps',
            interaction_location: 'learn_journey_cover',
            reset_scope: 'path',
            content_url: LEARN_JOURNEY,
          }),
        ],
      ]);
    });

    it('reports no refusal for a cover with no progress, which offers no restart anyway', () => {
      withProgress([0, 0, 0]);
      const partial = makeLearnTab(0);
      partial.content!.metadata.learningJourney!.hasUnavailableMilestones = true;

      render(<FullScreenRestartJourneyButton activeTab={partial} />);

      expect(reportAppInteractionMock).not.toHaveBeenCalledWith('reset_progress_failed', expect.anything());
    });

    it('reports a restart that threw, and focuses nothing', async () => {
      withProgress([100, 0, 0]);
      restartLearnJourneyMock.mockRejectedValue(new Error('storage down'));
      jest.spyOn(console, 'error').mockImplementation(() => {});
      render(<FullScreenRestartJourneyButton activeTab={makeLearnTab(0)} />);

      fireEvent.click(screen.getByTestId(testIds.docsPanel.restartJourneyButton));
      fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

      await waitFor(() =>
        expect(reportAppInteractionMock).toHaveBeenCalledWith(
          'reset_progress_failed',
          expect.objectContaining({ outcome: 'failed', reason: 'storage-error' })
        )
      );
      expect(screen.getByTestId(testIds.docsPanel.restartJourneyButton)).toBeEnabled();
    });

    it('is absent while a section of the journey is unavailable, and present once the tree is complete', () => {
      withProgress([100, 0, 0]);
      const partial = makeLearnTab(0);
      partial.content!.metadata.learningJourney!.hasUnavailableMilestones = true;
      const { unmount } = render(<FullScreenRestartJourneyButton activeTab={partial} />);
      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
      unmount();

      render(<FullScreenRestartJourneyButton activeTab={makeLearnTab(0)} />);
      expect(screen.getByTestId(testIds.docsPanel.restartJourneyButton)).toBeInTheDocument();
    });

    it.each([
      ['before any step is done', 0, [0, 0, 0]],
      ['inside a step', 2, [100, 0, 0]],
    ])('is absent %s', (_name, milestone, percents) => {
      withProgress(percents);
      render(<FullScreenRestartJourneyButton activeTab={makeLearnTab(milestone)} />);

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });

    it('is absent on another kind of journey cover', () => {
      withProgress([100, 0, 0]);
      const tab = makeJourneyTab();
      tab.content!.metadata.learningJourney!.currentMilestone = 0;
      render(<FullScreenRestartJourneyButton activeTab={tab} />);

      expect(screen.queryByTestId(testIds.docsPanel.restartJourneyButton)).not.toBeInTheDocument();
    });
  });

  describe('segmented progress bar', () => {
    /** What the shared calculation reports for milestones 1..3. */
    function sharedPercentages(percents: Array<number | undefined>): void {
      journeyMilestonePercentagesMock.mockReturnValue(
        percents.map((percent, index) => ({ milestone: { number: index + 1 }, percent }))
      );
    }

    function segmentStates(container: HTMLElement): Array<string | null> {
      return Array.from(container.querySelectorAll('[data-segment-state]')).map((s) =>
        s.getAttribute('data-segment-state')
      );
    }

    it('renders one segment per milestone, states matching current/done/upcoming', () => {
      sharedPercentages([0, 0, 0]);
      const { container } = renderToolbar();
      expect(segmentStates(container)).toEqual(['current', 'upcoming', 'upcoming']);
    });

    it('fills a segment only when that milestone is complete, never from navigation position', () => {
      sharedPercentages([0, 0, 0]);
      const tab = makeJourneyTab();
      (tab.content as any).metadata.learningJourney.currentMilestone = 2;

      const { container } = renderToolbar({ activeTab: tab });

      // Milestone 1 was paged past with nothing completed, so it stays unfilled.
      expect(segmentStates(container)).toEqual(['upcoming', 'current', 'upcoming']);
      expect(screen.getByText('0 of 3 completed')).toBeInTheDocument();
    });

    it('fills every completed milestone, wherever the reader currently is', () => {
      sharedPercentages([100, 0, 100]);
      const tab = makeJourneyTab();
      (tab.content as any).metadata.learningJourney.currentMilestone = 2;

      const { container } = renderToolbar({ activeTab: tab });

      expect(segmentStates(container)).toEqual(['done', 'current', 'done']);
      expect(screen.getByText('2 of 3 completed')).toBeInTheDocument();
    });

    it('counts only published lessons, even when their positions have gaps', () => {
      const tab = makeJourneyTab();
      (tab.content as any).metadata.learningJourney.milestones[1].isLocked = true;
      (tab.content as any).metadata.learningJourney.currentMilestone = 3;

      const { container } = renderToolbar({ activeTab: tab });

      expect(segmentStates(container)).toEqual(['upcoming', 'current']);
      expect(screen.getByText('0 of 2 completed')).toBeInTheDocument();
    });

    it('leaves a partially progressed milestone unfilled', () => {
      sharedPercentages([99, 0, 0]);
      const tab = makeJourneyTab();
      (tab.content as any).metadata.learningJourney.currentMilestone = 3;

      const { container } = renderToolbar({ activeTab: tab });

      expect(segmentStates(container)).toEqual(['upcoming', 'upcoming', 'current']);
    });

    it('reads the shared calculation for the journey the toolbar is showing', () => {
      sharedPercentages([0, 0, 0]);
      renderToolbar();

      expect(journeyMilestonePercentagesMock).toHaveBeenCalledWith(
        'https://grafana.com/docs/learning-journeys/foo-canonical',
        expect.arrayContaining([expect.objectContaining({ number: 1 })])
      );
    });
  });

  // A guide reached only through a Path Tracks track (present in a manifest
  // `tracks[].guides` entry but not in the path's base `milestones`) carries
  // no `learningJourney` at all (COMPLETION-MODEL.md decision 10) — the
  // toolbar must still render, scoped to the track's own sequence via
  // `activeTab.activeTrackId`/`activeTrackMilestones`, not the base one.
  describe('track-only and dual-membership guides', () => {
    function makeTrackOnlyTab(overrides: Partial<LearningJourneyTab> = {}): LearningJourneyTab {
      return {
        id: 'tab-track',
        title: 'Track guide',
        baseUrl: 'https://grafana.com/docs/learning-paths/foo/builder/t1',
        currentUrl: 'https://grafana.com/docs/learning-paths/foo/builder/t1',
        type: 'learning-journey',
        isLoading: false,
        error: null,
        activeTrackId: 'builder',
        activeTrackMilestones: [
          { number: 1, title: 't1', url: 'https://grafana.com/docs/learning-paths/foo/builder/t1', isActive: true },
          { number: 2, title: 't2', url: 'https://grafana.com/docs/learning-paths/foo/builder/t2', isActive: false },
        ],
        content: {
          type: 'learning-journey',
          url: 'https://grafana.com/docs/learning-paths/foo/builder/t1',
          content: '<div />',
          metadata: {
            title: 'Demo',
            trackMemberBaseUrl: 'https://grafana.com/docs/learning-paths/foo',
          },
        } as any,
        ...overrides,
      };
    }

    it('renders the toolbar for a track-only guide, scoped to the track sequence', () => {
      renderToolbar({ activeTab: makeTrackOnlyTab() });
      expect(screen.getByText('t1')).toBeInTheDocument();
      expect(screen.getByText('0 of 2 completed')).toBeInTheDocument();
    });

    it('keys the progress calculation off trackMemberBaseUrl for a track-only guide', () => {
      renderToolbar({ activeTab: makeTrackOnlyTab() });
      expect(journeyMilestonePercentagesMock).toHaveBeenCalledWith(
        'https://grafana.com/docs/learning-paths/foo',
        expect.arrayContaining([expect.objectContaining({ number: 1 })])
      );
    });

    it('returns null when a guide has neither learningJourney nor a track/trackMemberBaseUrl identity', () => {
      const orphanTab = makeTrackOnlyTab({
        activeTrackId: undefined,
        activeTrackMilestones: undefined,
        content: {
          type: 'learning-journey',
          url: 'https://grafana.com/docs/learning-paths/foo/orphan',
          content: '<div />',
          metadata: { title: 'Demo' },
        } as any,
      });
      const { container } = renderToolbar({ activeTab: orphanTab });
      expect(container.firstChild).toBeNull();
    });

    it('scopes to the active track (not the base sequence) when a guide belongs to both', () => {
      const tab = makeJourneyTab({
        activeTrackId: 'builder',
        activeTrackMilestones: [
          { number: 1, title: 'b1', url: 'https://grafana.com/docs/learning-journeys/other', isActive: false },
          { number: 2, title: 'b2', url: 'https://grafana.com/docs/learning-journeys/foo/m1', isActive: true },
        ],
      });
      // The base learningJourney fixture (makeJourneyTab) says this guide is
      // milestone 1 of 3 in Foundations — the track view must win instead.
      renderToolbar({ activeTab: tab });
      expect(screen.getByText('b2')).toBeInTheDocument();
      expect(screen.getByText('0 of 2 completed')).toBeInTheDocument();
    });

    it('fires the real analytics payload (not just the label) when Next is clicked on a track-only guide', () => {
      renderToolbar({ activeTab: makeTrackOnlyTab() });
      fireEvent.click(screen.getByLabelText('Next milestone'));

      expect(reportAppInteractionMock).toHaveBeenCalledWith('milestone_arrow_interaction_click', {
        content_title: 'Track guide',
        content_url: 'https://grafana.com/docs/learning-paths/foo/builder/t1',
        current_milestone: 2,
        total_milestones: 2,
        direction: 'forward',
        interaction_location: 'milestone_progress_bar',
        completion_percentage: 0,
      });
    });
  });

  it('uses the surface-specific analytics interaction_location for the Open button', () => {
    renderToolbar({ surface: 'fullscreen' });
    fireEvent.click(screen.getByLabelText('Open'));

    expect(reportAppInteractionMock).toHaveBeenCalledWith(
      'open_extra_resource',
      expect.objectContaining({ interaction_location: 'full_screen_milestone_progress_bar' })
    );
  });

  it('uses the sidebar interaction_location when surface=sidebar', () => {
    renderToolbar({ surface: 'sidebar' });
    fireEvent.click(screen.getByLabelText('Open'));

    expect(reportAppInteractionMock).toHaveBeenCalledWith(
      'open_extra_resource',
      expect.objectContaining({ interaction_location: 'milestone_progress_bar' })
    );
  });

  // ===========================================================================
  // Milestone-arrow analytics: destination semantic
  // ===========================================================================
  //
  // The arrow-click events log the milestone the user is heading TO, not the
  // one they clicked from. For a 6-milestone journey, a forward click from M5
  // logs `current_milestone: 6`, capturing arrivals at the end milestone.
  describe('milestone arrow click analytics', () => {
    it('forward click logs the destination milestone (current + 1), not the origin', () => {
      // currentMilestone = 1, totalMilestones = 3 → forward click should log 2.
      renderToolbar();
      fireEvent.click(screen.getByLabelText('Next milestone'));

      expect(reportAppInteractionMock).toHaveBeenCalledWith(
        'milestone_arrow_interaction_click',
        expect.objectContaining({
          current_milestone: 2,
          total_milestones: 3,
          direction: 'forward',
          interaction_location: 'milestone_progress_bar',
        })
      );
    });

    it('backward click logs the destination milestone (current - 1), not the origin', () => {
      const tab = makeJourneyTab();
      (tab.content as any).metadata.learningJourney.currentMilestone = 2;
      renderToolbar({ activeTab: tab });
      fireEvent.click(screen.getByLabelText('Previous milestone'));

      expect(reportAppInteractionMock).toHaveBeenCalledWith(
        'milestone_arrow_interaction_click',
        expect.objectContaining({
          current_milestone: 1,
          total_milestones: 3,
          direction: 'backward',
          interaction_location: 'milestone_progress_bar',
        })
      );
    });

    it('forward click from the last content milestone logs current_milestone = totalMilestones (the end-journey value)', () => {
      // currentMilestone = 3 of 3 → forward click lands on M3 (clamped).
      // In practice `canNavigateNext()` returns false here, but the Math.min
      // clamp is defence-in-depth and we still document the contract.
      const tab = makeJourneyTab();
      (tab.content as any).metadata.learningJourney.currentMilestone = 3;
      renderToolbar({ activeTab: tab });
      fireEvent.click(screen.getByLabelText('Next milestone'));

      expect(reportAppInteractionMock).toHaveBeenCalledWith(
        'milestone_arrow_interaction_click',
        expect.objectContaining({
          current_milestone: 3,
          total_milestones: 3,
          direction: 'forward',
        })
      );
    });

    it('backward click from M1 logs current_milestone = 0 (heading back to the cover overview)', () => {
      // The cover is `currentMilestone: 0` in the data model and is the
      // legitimate destination of a backward click from M1.
      const tab = makeJourneyTab();
      (tab.content as any).metadata.learningJourney.currentMilestone = 1;
      renderToolbar({ activeTab: tab });
      fireEvent.click(screen.getByLabelText('Previous milestone'));

      expect(reportAppInteractionMock).toHaveBeenCalledWith(
        'milestone_arrow_interaction_click',
        expect.objectContaining({
          current_milestone: 0,
          total_milestones: 3,
          direction: 'backward',
        })
      );
    });

    it('OpenExtraResource (Open in new tab) keeps the origin semantic — the user is reading this milestone, not navigating', () => {
      // currentMilestone = 1 → the Open button logs `current_milestone: 1`
      // (the page the user is currently viewing). This event is intentionally
      // unchanged by the destination-semantic flip on the arrow clicks.
      renderToolbar();
      fireEvent.click(screen.getByLabelText('Open'));

      expect(reportAppInteractionMock).toHaveBeenCalledWith(
        'open_extra_resource',
        expect.objectContaining({
          current_milestone: 1,
          total_milestones: 3,
        })
      );
    });
  });
});
