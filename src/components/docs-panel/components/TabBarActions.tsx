/**
 * Tab bar actions component for docs-panel.
 * Contains My learning, the overflow menu (kiosk when enabled, feedback,
 * settings, optional Refresh (dev), Create guide, Dev tools), then, after a divider,
 * the layout controls (layout menu, full screen) and close, as in the docked Assistant.
 */

import React, { useState, useEffect } from 'react';
import { css } from '@emotion/css';
import { IconButton, Dropdown, Menu, Tooltip, Badge, useStyles2 } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { config, getAppEvents, locationService } from '@grafana/runtime';
import {
  reportAppInteraction,
  UserInteraction,
  getContentTypeForAnalytics,
  tabTypeToContentType,
} from '../../../lib/analytics';
import { PLUGIN_BASE_URL } from '../../../constants';
import { currentPlatform } from '../../../lib/platform';
import { copyTextToClipboard } from '../../../lib/clipboard';
import { testIds } from '../../../constants/testIds';
import { clearPathfinderExtensionSidebarDocked } from '../../../lib/storage/extension-sidebar';
import { closePathfinderExtensionSidebar } from '../../../lib/extension-sidebar-placement';
import { isNonContentTab } from '../utils';
import { ConfirmModal } from '../../block-editor/NotificationModals';
import { usePrivateGuideCopy } from '../hooks/usePrivateGuideCopy';
import type { LearningJourneyTab } from '../../../types/content-panel.types';
import { useIsAssistantAvailable } from '../../../integrations/assistant-integration';
import { buildSidebarGuideLink } from '../../../utils/guide-share-link';
import { LayoutButton, LayoutMenuButton, PanelFloatingIcon } from '../../layout-button';
import { CustomizeGuideModal } from './CustomizeGuideModal';
import { useFloatingPathfinderSurface } from '../../floating-pathfinder/FloatingPathfinderSurfaceContext';

const previewMenuItemClass = css({
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
});

// As in the docked Assistant's top bar, a divider sets the window's own controls apart from the panel's actions.
const getStyles = (theme: GrafanaTheme2) => ({
  separator: css({
    width: 1,
    height: 20,
    flexShrink: 0,
    backgroundColor: theme.colors.border.weak,
    // The ellipsis glyph sits inside its box, so the divider after it moves closer to look evenly spaced.
    marginLeft: theme.spacing(-0.5),
    marginRight: theme.spacing(0.25),
  }),
  // Grafana has no window-minimize glyph; lowering its centered minus makes it read as "_", as the floating panel's does.
  minimizeIcon: css({
    '& svg': {
      transform: `translateY(${theme.spacing(0.5)})`,
    },
  }),
});

function PreviewBadge() {
  return <Badge color="blue" text={t('docsPanel.beta', 'Beta')} />;
}

export interface TabBarActionsProps {
  /** CSS class name for the container */
  className?: string;
  /** Active tab; when it is a content tab, enriches feedback analytics and enables the dev-only refresh item. */
  activeTab?: LearningJourneyTab | null;
  /** Whether the dev-only menu items are rendered. */
  isDevMode?: boolean;
  /** Reload handler for the `Refresh (dev)` item. */
  onReloadActiveTab?: (tab: LearningJourneyTab) => void;
  /** Whether the current user can open the guide editor (editor/admin). */
  isEditorUser?: boolean;
  /** Opens (or focuses) the guide editor tab. */
  onOpenEditorTab?: () => void;
  /** Focuses (or opens once) the Dev Tools tab. */
  onOpenDevToolsTab?: () => void;
}

/** Renders My learning, the overflow menu, the layout controls and close. */
export const TabBarActions: React.FC<TabBarActionsProps> = ({
  className,
  activeTab,
  isDevMode = false,
  onReloadActiveTab,
  isEditorUser = false,
  onOpenEditorTab,
  onOpenDevToolsTab,
}) => {
  const styles = useStyles2(getStyles);
  // Set while core floats the sidebar: the header then minimizes it to the pill, as the floating panel's does.
  const floatingSurface = useFloatingPathfinderSurface();
  const privateCopy = usePrivateGuideCopy(activeTab, onOpenEditorTab);
  const isAssistantAvailable = useIsAssistantAvailable();
  const user = config.bootData?.user;
  const canAccessPluginSettings = user?.isGrafanaAdmin === true || user?.orgRole === 'Admin';

  const contentTab = activeTab && !isNonContentTab(activeTab) ? activeTab : null;
  const reloadContentTab = contentTab && onReloadActiveTab ? () => onReloadActiveTab(contentTab) : null;

  const shareLink = contentTab ? buildSidebarGuideLink(contentTab) : null;
  // The docked panel floats or pops out a guide or the editor, and opens a guide in full screen.
  const canFloat = contentTab !== null || activeTab?.type === 'editor';
  const canOpenFullScreen = contentTab !== null;

  const handleCopyLinkClick = () => {
    if (!shareLink) {
      return;
    }
    copyTextToClipboard(shareLink).then((copied) => {
      if (!copied) {
        getAppEvents().publish({
          type: 'alert-error',
          payload: [t('docsPanel.linkCopyFailed', 'Could not copy the link')],
        });
        return;
      }
      reportAppInteraction(UserInteraction.DocsPanelInteraction, {
        action: 'copy_guide_link',
        source: 'header_menu_copy_link',
      });
      getAppEvents().publish({
        type: 'alert-success',
        payload: [t('docsPanel.linkCopied', 'Link copied to clipboard')],
      });
    });
  };

  const handleFeedbackClick = () => {
    const contentUrl = contentTab ? contentTab.content?.url || contentTab.baseUrl : undefined;
    reportAppInteraction(UserInteraction.GeneralPluginFeedbackButton, {
      interaction_location: 'header_menu_feedback',
      panel_type: 'docs_panel',
      ...(contentTab && {
        content_url: contentUrl || '',
        content_type: getContentTypeForAnalytics(contentUrl, tabTypeToContentType(contentTab.type)),
      }),
    });
    setTimeout(() => {
      window.open(
        'https://docs.google.com/forms/d/e/1FAIpQLSdBvntoRShjQKEOOnRn4_3AWXomKYq03IBwoEaexlwcyjFe5Q/viewform?usp=header',
        '_blank',
        'noopener,noreferrer'
      );
    }, 100);
  };

  const handleSettingsClick = () => {
    reportAppInteraction(UserInteraction.DocsPanelInteraction, {
      action: 'navigate_to_config',
      source: 'header_menu_settings',
    });
    locationService.push('/plugins/grafana-pathfinder-app?page=configuration');
  };

  const handleCloseSidebar = () => {
    reportAppInteraction(UserInteraction.DocsPanelInteraction, {
      action: 'close_sidebar',
      source: 'header_close_button',
    });
    // Close the extension sidebar
    closePathfinderExtensionSidebar();
    // Clear the persisted docked state too, so an explicit close isn't undone by
    // Grafana restoring the panel (browser_restore) on the next page load.
    clearPathfinderExtensionSidebarDocked();
  };

  const handleMyLearningClick = () => {
    reportAppInteraction(UserInteraction.DocsPanelInteraction, {
      action: 'navigate_to_my_learning',
      source: 'header_my_learning',
    });
    locationService.push(PLUGIN_BASE_URL);
  };

  const [kioskEnabled, setKioskEnabled] = useState(!!window.__pathfinderKioskConfig);

  useEffect(() => {
    const onReady = () => setKioskEnabled(true);
    document.addEventListener('pathfinder-kiosk-ready', onReady);
    return () => document.removeEventListener('pathfinder-kiosk-ready', onReady);
  }, []);

  const handleKioskClick = () => {
    document.dispatchEvent(new CustomEvent('pathfinder-open-kiosk'));
  };

  const handleEditorClick = () => {
    reportAppInteraction(UserInteraction.DocsPanelInteraction, {
      action: 'open_editor',
      source: 'header_menu_editor',
    });
    onOpenEditorTab?.();
  };

  const handleDevToolsClick = () => {
    reportAppInteraction(UserInteraction.DocsPanelInteraction, {
      action: 'open_devtools',
      source: 'header_menu_devtools',
    });
    onOpenDevToolsTab?.();
  };

  return (
    <div className={className}>
      {privateCopy.customization && (
        <CustomizeGuideModal
          key={privateCopy.customization.id}
          guide={privateCopy.customization}
          isOpen={!privateCopy.needsConfirmation}
          sourceUrl={activeTab?.content?.url || activeTab?.baseUrl || ''}
          onReview={privateCopy.reviewCopy}
          onDismiss={privateCopy.cancel}
        />
      )}
      <ConfirmModal
        isOpen={privateCopy.needsConfirmation}
        title={t('docsPanel.replaceEditorDraft', 'Replace editor draft?')}
        message={t(
          'docsPanel.replaceEditorDraftMessage',
          'Opening this copy will replace your current editor draft, including locally unsaved changes. Saved private guides will remain unchanged.'
        )}
        confirmText={t('docsPanel.replaceDraft', 'Replace draft')}
        cancelText={t('docsPanel.cancelCopy', 'Cancel')}
        onConfirm={privateCopy.confirm}
        onCancel={privateCopy.cancelConfirmation}
      />
      <IconButton
        name="book-open"
        tooltip={t('docsPanel.myLearning', 'My learning')}
        onClick={handleMyLearningClick}
        aria-label={t('docsPanel.myLearning', 'My learning')}
        data-testid={testIds.docsPanel.myLearningTab}
      />
      <Dropdown
        placement="bottom-end"
        overlay={
          <Menu>
            {shareLink && (
              <Menu.Item
                label={t('docsPanel.copyLinkToGuide', 'Copy link to guide')}
                icon="link"
                onClick={handleCopyLinkClick}
              />
            )}
            {privateCopy.available && (
              <Menu.Item
                label={t('docsPanel.editAsPrivateGuide', 'Edit as private guide')}
                icon="copy"
                disabled={privateCopy.isPreparing}
                onClick={() => void privateCopy.prepare()}
              />
            )}
            {privateCopy.available && isAssistantAvailable && (
              <Menu.Item
                label={t('docsPanel.customizeGuideTitle', 'Customize with Assistant')}
                icon="ai"
                disabled={privateCopy.isPreparing}
                onClick={() => void privateCopy.prepare(true)}
              />
            )}
            {isEditorUser && onOpenEditorTab && (
              <Menu.Item label={t('docsPanel.createGuide', 'Create guide')} icon="plus" onClick={handleEditorClick} />
            )}
            {kioskEnabled && (
              <Menu.Item
                label={t('docsPanel.kioskMode', 'Kiosk mode')}
                icon="presentation-play"
                onClick={handleKioskClick}
              />
            )}
            {isDevMode && reloadContentTab && (
              <Menu.Item label={t('docsPanel.refreshDev', 'Refresh (dev)')} icon="sync" onClick={reloadContentTab} />
            )}
            <Menu.Item
              label={t('docsPanel.giveFeedback', 'Give feedback')}
              icon="comment-alt-message"
              onClick={handleFeedbackClick}
            />
            {canAccessPluginSettings ? (
              <Menu.Item label={t('docsPanel.settings', 'Settings')} icon="cog" onClick={handleSettingsClick} />
            ) : (
              <Tooltip
                content={t('docsPanel.settingsNoPermission', "You don't have permission to access plugin settings")}
                placement="left"
              >
                <span>
                  <Menu.Item label={t('docsPanel.settings', 'Settings')} icon="cog" disabled />
                </span>
              </Tooltip>
            )}
            {isDevMode && onOpenDevToolsTab && (
              <Menu.Item label={t('docsPanel.devTools', 'Dev tools')} icon="bug" onClick={handleDevToolsClick} />
            )}
            {canAccessPluginSettings && currentPlatform() === 'cloud' && (
              <>
                <Menu.Divider />
                <Menu.Item
                  label={t('docsPanel.classicHelpMenuSettings', 'Classic Help menu settings')}
                  icon="history"
                  className={previewMenuItemClass}
                  component={PreviewBadge}
                  onClick={handleSettingsClick}
                />
              </>
            )}
          </Menu>
        }
      >
        <IconButton
          name="ellipsis-v"
          aria-label={t('docsPanel.menuAriaLabel', 'More options')}
          tooltip={t('docsPanel.menuTooltip', 'More options')}
        />
      </Dropdown>
      <div className={styles.separator} />
      <LayoutMenuButton
        mode="sidebar"
        canFloat={canFloat}
        data-testid={testIds.docsPanel.headerLayoutMenuButton}
        fallback={
          canFloat && (
            <LayoutButton
              label={t('docsPanel.floating', 'Floating')}
              icon={PanelFloatingIcon}
              onClick={() => document.dispatchEvent(new CustomEvent('pathfinder-request-pop-out'))}
              data-testid={testIds.docsPanel.headerPopOutButton}
            />
          )
        }
      />
      {canOpenFullScreen && (
        <IconButton
          name="expand-arrows"
          tooltip="Open in full screen"
          aria-label="Open in full screen"
          onClick={() => document.dispatchEvent(new CustomEvent('pathfinder-request-full-screen'))}
          data-testid={testIds.docsPanel.headerFullScreenButton}
        />
      )}
      {floatingSurface && (
        <IconButton
          name="minus"
          className={styles.minimizeIcon}
          tooltip="Minimize"
          onClick={floatingSurface.minimize}
        />
      )}
      <IconButton
        name="times"
        tooltip={t('docsPanel.closeSidebar', 'Close sidebar')}
        onClick={handleCloseSidebar}
        aria-label="Close sidebar"
        data-testid={testIds.docsPanel.closeButton}
      />
    </div>
  );
};
