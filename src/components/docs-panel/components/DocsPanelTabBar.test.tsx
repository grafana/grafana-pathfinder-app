jest.mock('../../../utils/openfeature', () => ({ useBooleanFlag: jest.fn(() => true) }));

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { setExtensionSidebarApi } from '../../../lib/extension-sidebar-placement';
import { fakeExtensionSidebarApi } from '../../../test-utils/fake-extension-sidebar-api';
import { setSidebarPresentation } from '../../../lib/floating-pathfinder/floatingPathfinderStore';
import { DocsPanelTabBar, type DocsPanelTabBarProps } from './DocsPanelTabBar';
import { testIds } from '../../../constants/testIds';
import { publishEditorChromeStatus, resetEditorChromeStatus } from '../../block-editor/editor-chrome-status';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, values?: Record<string, string>) => {
    if (!values) {
      return fallback;
    }
    return fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '');
  },
}));

jest.mock('@grafana/runtime', () => {
  const mockPush = jest.fn();
  return {
    config: { bootData: { user: { orgRole: 'Admin', isGrafanaAdmin: false } } },
    getAppEvents: jest.fn(() => ({ publish: jest.fn() })),
    locationService: { push: mockPush },
    __mockPush: mockPush,
  };
});

jest.mock('../../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  getContentTypeForAnalytics: jest.fn(() => 'docs'),
  UserInteraction: {
    DocsPanelInteraction: 'docs_panel_interaction',
    CatalogInteraction: 'catalog_interaction',
    GeneralPluginFeedbackButton: 'general_plugin_feedback_button',
    CloseTabClick: 'close_tab_click',
  },
}));

jest.mock('../../../lib/storage/extension-sidebar', () => ({
  clearExtensionSidebarDocked: jest.fn(),
  clearPathfinderExtensionSidebarDocked: jest.fn(),
  isExtensionSidebarOwnedByOther: jest.fn(() => false),
}));

jest.mock('../../../docs-retrieval', () => ({
  getJourneyProgress: jest.fn(() => 0),
}));

const { __mockPush: mockPush } = jest.requireMock('@grafana/runtime');

function makeProps(overrides: Partial<DocsPanelTabBarProps> = {}): DocsPanelTabBarProps {
  const recommendationsTab: any = {
    id: 'recommendations',
    type: 'recommendations',
    title: 'Recommendations',
    baseUrl: '',
    currentUrl: '',
  };
  const styles = new Proxy({}, { get: (_target, prop) => String(prop) }) as any;
  const ref = { current: null } as any;

  return {
    styles,
    tabs: [recommendationsTab],
    activeTabId: 'recommendations',
    activeTab: recommendationsTab,
    visibleTabs: [recommendationsTab],
    overflowGuideTabs: [],
    isEditorUser: false,
    isDevMode: false,
    isDropdownOpen: false,
    setIsDropdownOpen: jest.fn(),
    tabBarRef: ref,
    tabListRef: ref,
    dropdownRef: ref,
    chevronButtonRef: ref,
    dropdownOpenTimeRef: { current: 0 },
    onSetActiveTab: jest.fn(),
    onCloseTab: jest.fn(),
    reloadActiveTab: jest.fn(),
    onOpenEditorTab: jest.fn(),
    onOpenDevToolsTab: jest.fn(),
    ...overrides,
  };
}

describe('DocsPanelTabBar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.requireMock('../../../utils/openfeature').useBooleanFlag.mockReturnValue(true);
    localStorage.clear();
    resetEditorChromeStatus();
  });

  it('opens Browse from permanent navigation without using a guide tab slot', () => {
    const props = makeProps();
    render(<DocsPanelTabBar {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
    expect(props.onSetActiveTab).toHaveBeenCalledWith('browse');
    expect(jest.requireMock('../../../lib/analytics').reportAppInteraction).toHaveBeenCalledWith(
      'catalog_interaction',
      { action: 'tab_click', interaction_location: 'package_browser' }
    );
    expect(props.onCloseTab).not.toHaveBeenCalled();
  });

  it('keeps Recommendations selected and hides Browse when disabled', () => {
    jest.requireMock('../../../utils/openfeature').useBooleanFlag.mockReturnValue(false);
    render(<DocsPanelTabBar {...makeProps()} />);
    expect(screen.queryByRole('button', { name: 'Browse' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recommendations' })).toHaveAttribute('aria-pressed', 'true');
  });

  describe("core's drag handle", () => {
    const HANDLE = '[data-extension-floating-drag-handle]';
    afterEach(() => {
      setExtensionSidebarApi(undefined);
      setSidebarPresentation('docked');
    });

    it('is absent on an older core', () => {
      const { container } = render(<DocsPanelTabBar {...makeProps()} />);
      expect(container.querySelector(HANDLE)).toBeNull();
    });

    it('is an empty area of the bar of its own, so no tab or button is inside it', () => {
      setExtensionSidebarApi(fakeExtensionSidebarApi().api);
      const { container } = render(<DocsPanelTabBar {...makeProps()} />);

      const handle = container.querySelector(HANDLE);
      expect(handle?.parentElement).toBe(screen.getByTestId(testIds.docsPanel.tabBar));
      expect(handle?.childElementCount).toBe(0);
      for (const button of screen.getAllByRole('button')) {
        expect(button.closest(HANDLE)).toBeNull();
      }
    });

    it('leaves header buttons their clicks, which core would otherwise capture to the handle', () => {
      setExtensionSidebarApi(fakeExtensionSidebarApi().api);
      render(<DocsPanelTabBar {...makeProps()} />);
      // As core's drag does: capture the pointer to the handle under the press, if any.
      const captured: Element[] = [];
      const capture = (event: Event) => {
        const handle = (event.target as Element).closest(HANDLE);
        if (handle) {
          captured.push(handle);
        }
      };
      document.addEventListener('pointerdown', capture, true);

      const myLearning = screen.getByRole('button', { name: 'My learning' });
      fireEvent.pointerDown(myLearning);
      fireEvent.click(myLearning);
      document.removeEventListener('pointerdown', capture, true);

      expect(captured).toEqual([]);
      expect(jest.requireMock('@grafana/runtime').locationService.push).toHaveBeenCalled();
    });

    it('is a keyboard control while floating, which core moves with the arrow keys', () => {
      setExtensionSidebarApi(fakeExtensionSidebarApi().api);
      setSidebarPresentation('floating');
      render(<DocsPanelTabBar {...makeProps()} />);

      expect(screen.getByRole('button', { name: 'Move guide' })).toHaveAttribute('data-extension-floating-drag-handle');
    });
  });

  it('navigates to the My Learning page when the "My learning" button is clicked', () => {
    const props = makeProps();
    render(<DocsPanelTabBar {...props} />);

    fireEvent.click(screen.getByTestId(testIds.docsPanel.myLearningTab));

    expect(mockPush).toHaveBeenCalled();
    expect(props.onSetActiveTab).not.toHaveBeenCalled();
  });

  describe('editor tab status badge', () => {
    const editorTab: any = {
      id: 'editor',
      type: 'editor',
      title: 'My Guide',
      baseUrl: '',
      currentUrl: '',
      isLoading: false,
    };

    function renderWithEditor() {
      const recommendationsTab: any = {
        id: 'recommendations',
        type: 'recommendations',
        title: 'Recommendations',
        baseUrl: '',
        currentUrl: '',
      };
      render(
        <DocsPanelTabBar
          {...makeProps({
            visibleTabs: [recommendationsTab, editorTab],
            activeTabId: 'editor',
            activeTab: editorTab,
          })}
        />
      );
    }

    it('keeps the Draft badge and italicizes the title when a draft has diverged', () => {
      publishEditorChromeStatus({ publishedStatus: 'draft', hasUnsyncedChanges: true });
      renderWithEditor();

      expect(screen.getByText('Draft')).toBeInTheDocument();
      expect(screen.queryByText('Draft (modified)')).not.toBeInTheDocument();
      expect(screen.getByText('My Guide').className).toContain('editorTabTitleModified');
    });

    it('derives status from persisted state before the editor has mounted', () => {
      const guide = { id: 'g', title: 'My Guide', blocks: [{ type: 'markdown', content: 'hi' }] };
      localStorage.setItem('pathfinder-block-editor-state', JSON.stringify({ guide }));
      localStorage.setItem(
        'pathfinder-block-editor-backend-tracking',
        JSON.stringify({
          resourceName: 'g',
          backendStatus: 'published',
          lastPublishedJson: JSON.stringify(guide),
        })
      );

      renderWithEditor();

      expect(screen.getByText('Published')).toBeInTheDocument();
      expect(screen.getByText('My Guide').className).not.toContain('editorTabTitleModified');
    });
  });

  describe('overflow chevron', () => {
    const overflowTab: any = { id: 'overflow-1', title: 'overflow-1', baseUrl: '', currentUrl: '' };

    it('renders the count before the chevron and points it down when the dropdown is closed', () => {
      render(<DocsPanelTabBar {...makeProps({ overflowGuideTabs: [overflowTab], isDropdownOpen: false })} />);
      const button = screen.getByTestId(testIds.docsPanel.tabOverflowButton);
      expect(button.firstElementChild?.textContent).toBe('+1');
      expect(screen.getByTestId('angle-down')).toBeInTheDocument();
    });

    it('points the chevron up when the dropdown is open', () => {
      render(<DocsPanelTabBar {...makeProps({ overflowGuideTabs: [overflowTab], isDropdownOpen: true })} />);
      expect(screen.getByTestId('angle-up')).toBeInTheDocument();
      expect(screen.queryByTestId('angle-down')).not.toBeInTheDocument();
    });
  });
});
