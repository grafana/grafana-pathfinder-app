/**
 * Tests for TabBarActions component.
 * Tests menu rendering and sidebar close functionality.
 */

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TabBarActions } from './TabBarActions';
import { currentPlatform } from '../../../lib/platform';
import { testIds } from '../../../constants/testIds';
import { PLUGIN_BASE_URL } from '../../../constants';
import { useIsAssistantAvailable } from '../../../integrations/assistant-integration';
import { setExtensionSidebarApi } from '../../../lib/extension-sidebar-placement';
import { FloatingPathfinderSurfaceContext } from '../../floating-pathfinder/FloatingPathfinderSurfaceContext';

jest.mock('../../../integrations/assistant-integration', () => ({ useIsAssistantAvailable: jest.fn(() => false) }));

// Mock @grafana/runtime - all mock values defined inline for hoisting compatibility
jest.mock('../../../lib/platform', () => ({ currentPlatform: jest.fn(() => 'cloud') }));
jest.mock('@grafana/runtime', () => {
  const mockPublish = jest.fn();
  const mockPush = jest.fn();
  const mockConfig = {
    bootData: {
      user: {
        orgRole: 'Admin',
        isGrafanaAdmin: false,
      },
    },
  };
  return {
    config: mockConfig,
    getAppEvents: jest.fn(() => ({ publish: mockPublish })),
    locationService: { push: mockPush },
    __mockPublish: mockPublish, // Export for test access
    __mockPush: mockPush, // Export for test access
    __mockConfig: mockConfig, // Export for test access
  };
});

// Mock @grafana/i18n
jest.mock('@grafana/i18n', () => ({
  t: jest.fn((key: string, fallback: string) => fallback),
}));

// Mock analytics
jest.mock('../../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  getContentTypeForAnalytics: jest.fn((_url: string | undefined | null, fallback = 'docs') => fallback),
  tabTypeToContentType: jest.fn((type?: string) => (type === 'interactive' ? 'interactive-guide' : type || 'docs')),
  UserInteraction: {
    GeneralPluginFeedbackButton: 'general_plugin_feedback_button',
    DocsPanelInteraction: 'docs_panel_interaction',
  },
}));

// Mock extension-sidebar docked-state storage
jest.mock('../../../lib/storage/extension-sidebar', () => ({
  clearPathfinderExtensionSidebarDocked: jest.fn(),
  isExtensionSidebarOwnedByOther: jest.fn(() => false),
}));

// Get mock reference after imports
const {
  __mockPublish: mockPublish,
  __mockPush: mockPush,
  __mockConfig: mockConfig,
} = jest.requireMock('@grafana/runtime');

function makeTab(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'tab-1',
    title: 'Tab',
    baseUrl: 'https://example.com/',
    currentUrl: 'https://example.com/page',
    content: { url: 'https://example.com/page', type: 'docs', metadata: {}, content: '' },
    isLoading: false,
    error: null,
    type: 'docs',
    ...overrides,
  };
}

describe('TabBarActions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(currentPlatform).mockReturnValue('cloud');
  });

  describe('rendering', () => {
    it('renders menu button with correct aria-label', () => {
      render(<TabBarActions />);

      const menuButton = screen.getByRole('button', { name: 'More options' });
      expect(menuButton).toBeInTheDocument();
    });

    it('renders close button with correct test ID', () => {
      render(<TabBarActions />);

      const closeButton = screen.getByTestId(testIds.docsPanel.closeButton);
      expect(closeButton).toBeInTheDocument();
    });

    it('renders My learning button with correct test ID', () => {
      render(<TabBarActions />);

      const myLearningButton = screen.getByTestId(testIds.docsPanel.myLearningTab);
      expect(myLearningButton).toBeInTheDocument();
    });

    it('applies className prop to container', () => {
      const { container } = render(<TabBarActions className="custom-actions-class" />);

      const wrapper = container.firstChild as HTMLElement;
      expect(wrapper).toHaveClass('custom-actions-class');
    });
  });

  describe('close sidebar functionality', () => {
    it('publishes close-extension-sidebar event when close button is clicked', () => {
      render(<TabBarActions />);

      const closeButton = screen.getByTestId(testIds.docsPanel.closeButton);
      fireEvent.click(closeButton);

      // Names Pathfinder, so a core with two docked plugins closes only this one.
      expect(mockPublish).toHaveBeenCalledWith({
        type: 'close-extension-sidebar',
        payload: { pluginId: 'grafana-pathfinder-app' },
      });
    });

    it('reports analytics when close button is clicked', () => {
      const { reportAppInteraction, UserInteraction } = require('../../../lib/analytics');

      render(<TabBarActions />);

      const closeButton = screen.getByTestId(testIds.docsPanel.closeButton);
      fireEvent.click(closeButton);

      expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.DocsPanelInteraction, {
        action: 'close_sidebar',
        source: 'header_close_button',
      });
    });

    it('clears the persisted docked state so the panel is not restored on the next load', () => {
      const { clearPathfinderExtensionSidebarDocked } = jest.requireMock('../../../lib/storage/extension-sidebar');

      render(<TabBarActions />);

      fireEvent.click(screen.getByTestId(testIds.docsPanel.closeButton));

      expect(clearPathfinderExtensionSidebarDocked).toHaveBeenCalled();
    });
  });

  describe('while core floats the sidebar', () => {
    it('offers Minimize, which minimizes the floating surface to its pill', () => {
      const minimize = jest.fn();
      render(
        <FloatingPathfinderSurfaceContext.Provider value={{ minimize }}>
          <TabBarActions />
        </FloatingPathfinderSurfaceContext.Provider>
      );

      fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
      expect(minimize).toHaveBeenCalledTimes(1);
    });

    it('offers no Minimize while docked', () => {
      render(<TabBarActions />);
      expect(screen.queryByRole('button', { name: 'Minimize' })).not.toBeInTheDocument();
    });
  });

  describe('My learning button', () => {
    it('navigates to the My Learning page', () => {
      render(<TabBarActions />);

      fireEvent.click(screen.getByTestId(testIds.docsPanel.myLearningTab));

      expect(mockPush).toHaveBeenCalledWith(PLUGIN_BASE_URL);
    });
  });

  describe('layout controls', () => {
    const captureRequests = () => {
      const requests: string[] = [];
      const record = (event: Event) => requests.push(event.type);
      document.addEventListener('pathfinder-request-pop-out', record);
      document.addEventListener('pathfinder-request-full-screen', record);
      return {
        requests,
        stop: () => {
          document.removeEventListener('pathfinder-request-pop-out', record);
          document.removeEventListener('pathfinder-request-full-screen', record);
        },
      };
    };

    it('floats a guide and opens it in full screen from after the divider', () => {
      const capture = captureRequests();
      render(<TabBarActions activeTab={makeTab()} />);

      const buttons = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
      expect(buttons).toEqual(['My learning', 'More options', 'Floating', 'Open in full screen', 'Close sidebar']);

      fireEvent.click(screen.getByRole('button', { name: 'Floating' }));
      fireEvent.click(screen.getByRole('button', { name: 'Open in full screen' }));
      capture.stop();

      expect(capture.requests).toEqual(['pathfinder-request-pop-out', 'pathfinder-request-full-screen']);
    });

    it('floats the editor, which has no full screen view', () => {
      render(<TabBarActions activeTab={makeTab({ id: 'editor', type: 'editor' })} />);

      expect(screen.getByRole('button', { name: 'Floating' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open in full screen' })).not.toBeInTheDocument();
    });

    it('offers neither on the Recommendations tab, which has no guide to move', () => {
      render(<TabBarActions activeTab={makeTab({ id: 'recommendations', type: 'recommendations' })} />);

      expect(screen.queryByRole('button', { name: 'Floating' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open in full screen' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Close sidebar' })).toBeInTheDocument();
    });

    describe('with core placements', () => {
      const setPlacement = jest.fn();
      beforeEach(() => {
        setExtensionSidebarApi({
          getPlacement: () => 'right',
          setPlacement,
          subscribeToPlacement: () => () => {},
        });
      });
      afterEach(() => {
        setExtensionSidebarApi(undefined);
        setPlacement.mockReset();
      });

      it('opens the layout menu in place of the Floating button', async () => {
        render(<TabBarActions activeTab={makeTab()} />);

        expect(screen.queryByRole('button', { name: 'Floating' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId(testIds.docsPanel.headerLayoutMenuButton));

        const items = await screen.findAllByRole('menuitemradio');
        expect(items.map((item) => item.textContent)).toEqual(['Left', 'Right', 'Bottom', 'Floating']);
        expect(screen.getByRole('menuitemradio', { name: 'Right' })).toHaveAttribute('aria-checked', 'true');

        fireEvent.click(screen.getByRole('menuitemradio', { name: 'Left' }));
        expect(setPlacement).toHaveBeenCalledWith('left');
      });

      it('still moves the sidebar on the Recommendations tab, which has nothing to float', async () => {
        render(<TabBarActions activeTab={makeTab({ id: 'recommendations', type: 'recommendations' })} />);

        fireEvent.click(screen.getByTestId(testIds.docsPanel.headerLayoutMenuButton));

        const items = await screen.findAllByRole('menuitemradio');
        expect(items.map((item) => item.textContent)).toEqual(['Left', 'Right', 'Bottom']);
      });
    });
  });

  describe('Copy link to guide', () => {
    const writeText = jest.fn();
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    const guideTab = () =>
      makeTab({ type: 'interactive', baseUrl: 'bundled:welcome-to-grafana', currentUrl: 'bundled:welcome-to-grafana' });

    beforeEach(() => {
      writeText.mockReset().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText } });
    });

    it('is the first menu item for a selected guide tab', () => {
      render(<TabBarActions activeTab={guideTab()} />);
      openMenu();
      expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('Copy link to guide');
    });

    it.each(['recommendations', 'devtools', 'editor'])('is hidden on the %s tab', (type) => {
      render(<TabBarActions activeTab={makeTab({ type })} />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: 'Copy link to guide' })).not.toBeInTheDocument();
    });

    it('is hidden when no tab is active or the URL cannot be shared', () => {
      const { unmount } = render(<TabBarActions />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: 'Copy link to guide' })).not.toBeInTheDocument();
      unmount();
      render(
        <TabBarActions activeTab={makeTab({ baseUrl: 'http://localhost:1/x', currentUrl: 'http://localhost:1/x' })} />
      );
      openMenu();
      expect(screen.queryByRole('menuitem', { name: 'Copy link to guide' })).not.toBeInTheDocument();
    });

    it('copies a sidebar-mode link and confirms with a notice', async () => {
      render(<TabBarActions activeTab={guideTab()} />);
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to guide' }));
      await waitFor(() =>
        expect(mockPublish).toHaveBeenCalledWith({ type: 'alert-success', payload: ['Link copied to clipboard'] })
      );
      const copied = new URL(writeText.mock.calls[0][0]);
      expect(copied.pathname).toBe(PLUGIN_BASE_URL);
      expect(copied.searchParams.get('doc')).toBe('bundled:welcome-to-grafana');
      expect(copied.searchParams.get('panelMode')).toBe('sidebar');
      expect(copied.searchParams.get('source')).toBe('shared_link');
    });

    it('shows an error notice when the clipboard write fails', async () => {
      writeText.mockRejectedValue(new Error('denied'));
      render(<TabBarActions activeTab={guideTab()} />);
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to guide' }));
      await waitFor(() =>
        expect(mockPublish).toHaveBeenCalledWith({ type: 'alert-error', payload: ['Could not copy the link'] })
      );
    });
  });

  describe('Settings menu item permissions', () => {
    it.each([
      ['Admin', false, true],
      ['Viewer', true, true],
      ['Editor', false, false],
      ['Viewer', false, false],
    ])('shows public preview opt-out for %s, Grafana admin %s: %s', (orgRole, isGrafanaAdmin, visible) => {
      mockConfig.bootData.user = { orgRole, isGrafanaAdmin };
      render(<TabBarActions />);
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      const item = screen.queryByRole('menuitem', { name: 'Classic Help menu settings Beta' });
      if (visible) {
        expect(item).toBeInTheDocument();
        fireEvent.click(item!);
        expect(mockPush).toHaveBeenCalledWith('/plugins/grafana-pathfinder-app?page=configuration');
      } else {
        expect(item).not.toBeInTheDocument();
      }
    });
    beforeEach(() => {
      // Reset mock config to Admin for each test
      mockConfig.bootData.user = { orgRole: 'Admin', isGrafanaAdmin: false };
    });

    it('enables Settings menu item for Admin users', () => {
      mockConfig.bootData.user = { orgRole: 'Admin', isGrafanaAdmin: false };
      render(<TabBarActions />);

      const menuButton = screen.getByRole('button', { name: 'More options' });
      fireEvent.click(menuButton);

      const settingsItem = screen.getByRole('menuitem', { name: 'Settings' });
      expect(settingsItem).toBeEnabled();
    });

    it('enables Settings menu item for Grafana Admin users', () => {
      mockConfig.bootData.user = { orgRole: 'Viewer', isGrafanaAdmin: true };
      render(<TabBarActions />);

      const menuButton = screen.getByRole('button', { name: 'More options' });
      fireEvent.click(menuButton);

      const settingsItem = screen.getByRole('menuitem', { name: 'Settings' });
      expect(settingsItem).toBeEnabled();
    });

    it('disables Settings menu item for Editor users', () => {
      mockConfig.bootData.user = { orgRole: 'Editor', isGrafanaAdmin: false };
      render(<TabBarActions />);

      const menuButton = screen.getByRole('button', { name: 'More options' });
      fireEvent.click(menuButton);

      const settingsItem = screen.getByRole('menuitem', { name: 'Settings' });
      expect(settingsItem).toBeDisabled();
    });

    it('disables Settings menu item for Viewer users', () => {
      mockConfig.bootData.user = { orgRole: 'Viewer', isGrafanaAdmin: false };
      render(<TabBarActions />);

      const menuButton = screen.getByRole('button', { name: 'More options' });
      fireEvent.click(menuButton);

      const settingsItem = screen.getByRole('menuitem', { name: 'Settings' });
      expect(settingsItem).toBeDisabled();
    });

    it('navigates to settings when enabled item is clicked', () => {
      mockConfig.bootData.user = { orgRole: 'Admin', isGrafanaAdmin: false };
      render(<TabBarActions />);

      const menuButton = screen.getByRole('button', { name: 'More options' });
      fireEvent.click(menuButton);

      const settingsItem = screen.getByRole('menuitem', { name: 'Settings' });
      fireEvent.click(settingsItem);

      expect(mockPush).toHaveBeenCalledWith('/plugins/grafana-pathfinder-app?page=configuration');
    });
  });

  describe('Refresh (dev) menu item', () => {
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More options' }));

    it('is not rendered when isDevMode is false', () => {
      render(<TabBarActions activeTab={makeTab()} isDevMode={false} onReloadActiveTab={jest.fn()} />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: /refresh \(dev\)/i })).not.toBeInTheDocument();
    });

    it('is not rendered when there is no active content tab', () => {
      render(<TabBarActions activeTab={null} isDevMode onReloadActiveTab={jest.fn()} />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: /refresh \(dev\)/i })).not.toBeInTheDocument();
    });

    it('is not rendered for the recommendations home tab', () => {
      render(
        <TabBarActions
          activeTab={makeTab({ id: 'recommendations', type: 'recommendations' })}
          isDevMode
          onReloadActiveTab={jest.fn()}
        />
      );
      openMenu();
      expect(screen.queryByRole('menuitem', { name: /refresh \(dev\)/i })).not.toBeInTheDocument();
    });

    it('is rendered in dev mode for a content tab and reloads it when clicked', () => {
      const onReloadActiveTab = jest.fn();
      const tab = makeTab();
      render(<TabBarActions activeTab={tab} isDevMode onReloadActiveTab={onReloadActiveTab} />);
      openMenu();
      const item = screen.getByRole('menuitem', { name: /refresh \(dev\)/i });
      fireEvent.click(item);
      expect(onReloadActiveTab).toHaveBeenCalledWith(tab);
    });
  });

  describe('kiosk mode menu item', () => {
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More options' }));

    afterEach(() => {
      delete (window as any).__pathfinderKioskConfig;
    });

    it('is not rendered when kiosk is disabled', () => {
      render(<TabBarActions />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: /kiosk mode/i })).not.toBeInTheDocument();
    });

    it('is rendered in the overflow menu when kiosk is enabled and opens kiosk on click', () => {
      (window as any).__pathfinderKioskConfig = { rulesUrl: '' };
      const dispatchSpy = jest.spyOn(document, 'dispatchEvent');

      render(<TabBarActions />);
      openMenu();

      const item = screen.getByRole('menuitem', { name: /kiosk mode/i });
      expect(item).toBeInTheDocument();
      expect(screen.queryByTestId(testIds.kioskMode.button)).not.toBeInTheDocument();

      fireEvent.click(item);
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'pathfinder-open-kiosk' }));

      dispatchSpy.mockRestore();
    });
  });

  describe('guide editor menu item', () => {
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More options' }));

    it('is not rendered when the user cannot edit', () => {
      render(<TabBarActions isEditorUser={false} onOpenEditorTab={jest.fn()} />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: /create guide/i })).not.toBeInTheDocument();
    });

    it('is rendered for editor users and opens the editor on click', () => {
      const onOpenEditorTab = jest.fn();
      const { reportAppInteraction } = require('../../../lib/analytics');
      render(<TabBarActions isEditorUser onOpenEditorTab={onOpenEditorTab} />);
      openMenu();

      const item = screen.getByRole('menuitem', { name: /create guide/i });
      fireEvent.click(item);

      expect(onOpenEditorTab).toHaveBeenCalledTimes(1);
      expect(reportAppInteraction).toHaveBeenCalledWith(
        'docs_panel_interaction',
        expect.objectContaining({ action: 'open_editor', source: 'header_menu_editor' })
      );
    });
  });

  describe('dev tools menu item', () => {
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More options' }));

    it('is not rendered outside dev mode', () => {
      render(<TabBarActions isDevMode={false} onOpenDevToolsTab={jest.fn()} />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: /dev tools/i })).not.toBeInTheDocument();
    });

    it('focuses the dev tools tab on click', () => {
      const onOpenDevToolsTab = jest.fn();
      const { reportAppInteraction } = require('../../../lib/analytics');
      render(<TabBarActions isDevMode onOpenDevToolsTab={onOpenDevToolsTab} />);
      openMenu();

      fireEvent.click(screen.getByRole('menuitem', { name: /dev tools/i }));
      expect(onOpenDevToolsTab).toHaveBeenCalledTimes(1);
      expect(reportAppInteraction).toHaveBeenCalledWith(
        'docs_panel_interaction',
        expect.objectContaining({ action: 'open_devtools', source: 'header_menu_devtools' })
      );
    });
  });

  describe('feedback analytics', () => {
    it('enriches the payload with content context for a content tab', () => {
      const { reportAppInteraction } = require('../../../lib/analytics');
      render(<TabBarActions activeTab={makeTab({ type: 'interactive' })} />);

      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Give feedback' }));

      expect(reportAppInteraction).toHaveBeenCalledWith(
        'general_plugin_feedback_button',
        expect.objectContaining({
          interaction_location: 'header_menu_feedback',
          panel_type: 'docs_panel',
          content_url: 'https://example.com/page',
          content_type: 'interactive-guide',
        })
      );
    });

    it('stays generic when there is no active content tab', () => {
      const { reportAppInteraction } = require('../../../lib/analytics');
      render(<TabBarActions activeTab={null} />);

      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Give feedback' }));

      const payload = reportAppInteraction.mock.calls[0][1];
      expect(payload).toEqual({
        interaction_location: 'header_menu_feedback',
        panel_type: 'docs_panel',
      });
    });
  });
});

describe('Edit as private guide menu', () => {
  const content = {
    url: 'https://grafana.com/guide/content.json',
    type: 'interactive',
    metadata: { title: 'Guide' },
    content: '{}',
    isNativeJson: true,
  };

  it.each([
    ['Admin', false, true],
    ['Editor', false, false],
    ['Viewer', false, false],
    ['Viewer', true, true],
  ])('checks role %s and server admin %s', (orgRole, isGrafanaAdmin, visible) => {
    jest.mocked(useIsAssistantAvailable).mockReturnValue(true);
    mockConfig.bootData.user = { orgRole, isGrafanaAdmin };
    render(<TabBarActions activeTab={makeTab({ content })} onOpenEditorTab={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(Boolean(screen.queryByText('Edit as private guide'))).toBe(visible);
    expect(Boolean(screen.queryByText('Customize with Assistant'))).toBe(visible);
  });

  it('hides customization when Assistant is unavailable', () => {
    jest.mocked(useIsAssistantAvailable).mockReturnValue(false);
    mockConfig.bootData.user = { orgRole: 'Admin', isGrafanaAdmin: false };
    render(<TabBarActions activeTab={makeTab({ content })} onOpenEditorTab={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.queryByText('Customize with Assistant')).not.toBeInTheDocument();
    expect(screen.getByText('Edit as private guide')).toBeInTheDocument();
  });

  it('does not offer copying a path even when its active content is JSON', () => {
    jest.mocked(useIsAssistantAvailable).mockReturnValue(true);
    mockConfig.bootData.user = { orgRole: 'Admin', isGrafanaAdmin: false };
    render(
      <TabBarActions
        activeTab={makeTab({ content, packageInfo: { packageManifest: { type: 'path' } } })}
        onOpenEditorTab={jest.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.queryByText('Edit as private guide')).not.toBeInTheDocument();
    expect(screen.queryByText('Customize with Assistant')).not.toBeInTheDocument();
  });
});

it('keeps Settings but hides the classic Help menu action for OSS admins', () => {
  jest.mocked(currentPlatform).mockReturnValue('oss');
  mockConfig.bootData.user = { orgRole: 'Admin', isGrafanaAdmin: false };
  render(<TabBarActions />);
  fireEvent.click(screen.getByRole('button', { name: 'More options' }));
  expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Classic Help menu settings Beta' })).not.toBeInTheDocument();
});
