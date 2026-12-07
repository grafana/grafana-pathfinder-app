import React, { useSyncExternalStore } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, type IconName } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Dropdown, Menu, useStyles2 } from '@grafana/ui';
import type { PanelMode } from '../../global-state/panel-mode';
import {
  type CorePlacement,
  type DockPlacement,
  getDockPlacement,
  subscribeToDockPlacement,
} from '../../lib/extension-sidebar-placement';
import { canPopOutPathfinder, usePathfinderPoppedOut } from '../../lib/floating-pathfinder/popOut/popOutStore';
import { useLayoutMenuAvailable } from '../../lib/floating-pathfinder/useLayoutMenuAvailable';
import { useSidebarPresentation } from '../../lib/floating-pathfinder/floatingPathfinderStore';
import { PanelsTopLeftIcon } from './glyphs';
import { LayoutButton } from './LayoutButton';
import { dockGuide, floatGuide, popOutGuide } from './layout-actions';
import { floatingMenuItemIcon } from './menuItemGlyph';

export interface LayoutMenuButtonProps {
  /** The surface showing the menu: the sidebar (docked, floating in core or popped out), full screen, or Pathfinder's
   * own floating panel. */
  mode: PanelMode;
  /** A guide or the editor is open, so Pathfinder's own floating panel can take it (cores that cannot float). */
  canFloat: boolean;
  /** The surface's own dock, when it has one; otherwise the surface is asked to dock. */
  onDock?: () => void;
  /** Today's control, shown instead where core can neither place nor float the sidebar. */
  fallback?: React.ReactNode;
  'data-testid'?: string;
}

interface DockOption {
  value: DockPlacement;
  label: string;
  icon: IconName;
  /** Shows the icon turned a quarter clockwise. */
  turned?: boolean;
}

// Core's Chat-button menu labels and icons, so both menus read the same.
function getDockOptions(): DockOption[] {
  return [
    { value: 'left', label: t('docsPanel.layoutLeft', 'Left'), icon: 'web-section-alt' },
    { value: 'right', label: t('docsPanel.layoutRight', 'Right'), icon: 'web-section' },
    // Grafana has no icon with the panel at the bottom; the right one, turned, puts it there.
    { value: 'bottom', label: t('docsPanel.layoutBottom', 'Bottom'), icon: 'web-section', turned: true },
  ];
}

type CurrentLayout = DockPlacement | 'floating' | 'popout' | undefined;

/** The layout the menu checks: where core shows the sidebar, its pop-out window, or Pathfinder's floating panel. */
function currentLayout(mode: PanelMode, placement: CorePlacement | undefined, poppedOut: boolean): CurrentLayout {
  if (mode === 'floating') {
    return 'floating';
  }
  if (mode !== 'sidebar') {
    return undefined;
  }
  return poppedOut ? 'popout' : placement;
}

/**
 * The "Change layout" button and its menu, with the Grafana Assistant's layouts: dock on the left, right or bottom
 * edge, float over the page, or pop out into a window of its own. Where core can float the sidebar, Floating and Pop
 * out go through core as the Assistant's do. The current layout is checked.
 */
export function LayoutMenuButton({ mode, canFloat, onDock, fallback, 'data-testid': testId }: LayoutMenuButtonProps) {
  const styles = useStyles2(getStyles);
  const placement = useSyncExternalStore(subscribeToDockPlacement, getDockPlacement);
  const poppedOut = usePathfinderPoppedOut();
  const canPlace = placement !== undefined;
  const coreFloats = useLayoutMenuAvailable();
  const presentation = useSidebarPresentation();

  if (!canPlace && !coreFloats) {
    return <>{fallback ?? null}</>;
  }

  // Without placements, core's presentation prop still says whether it floats.
  const current = currentLayout(mode, placement ?? (presentation === 'floating' ? 'floating' : undefined), poppedOut);
  // Core floats the whole sidebar; Pathfinder's own floating panel takes a guide or the editor only.
  const showFloating = coreFloats || canFloat || mode === 'floating';
  const showPopOut = coreFloats && mode === 'sidebar' && (poppedOut || canPopOutPathfinder());

  const menu = (
    <Menu ariaLabel={t('docsPanel.layoutMenu', 'Guide layout')}>
      {canPlace &&
        getDockOptions().map((option) => {
          const checked = current === option.value;
          return (
            <Menu.Item
              key={option.value}
              label={option.label}
              ariaLabel={option.label}
              icon={option.icon}
              role="menuitemradio"
              ariaChecked={checked}
              className={cx(option.turned && styles.iconTurned, checked && styles.selected)}
              onClick={() => dockGuide(option.value, onDock)}
            />
          );
        })}
      {!canPlace && (
        <Menu.Item
          label={t('docsPanel.dock', 'Dock')}
          ariaLabel={t('docsPanel.dock', 'Dock')}
          icon="web-section"
          role="menuitemradio"
          ariaChecked={mode === 'sidebar' && current === undefined}
          onClick={() => dockGuide(undefined, onDock)}
        />
      )}
      {showFloating && (
        <Menu.Item
          label={t('docsPanel.floating', 'Floating')}
          ariaLabel={t('docsPanel.floating', 'Floating')}
          role="menuitemradio"
          ariaChecked={current === 'floating'}
          className={cx(floatingMenuItemIcon, current === 'floating' && styles.selected)}
          onClick={floatGuide}
        />
      )}
      {showPopOut && (
        <Menu.Item
          label={t('docsPanel.popOut', 'Pop out')}
          ariaLabel={t('docsPanel.popOut', 'Pop out')}
          icon="external-link-alt"
          role="menuitemradio"
          ariaChecked={current === 'popout'}
          className={cx(current === 'popout' && styles.selected)}
          onClick={() => void popOutGuide()}
        />
      )}
    </Menu>
  );

  return (
    <Dropdown overlay={menu} placement="bottom-end">
      <LayoutButton
        label={t('docsPanel.changeLayout', 'Change layout')}
        icon={PanelsTopLeftIcon}
        data-testid={testId}
      />
    </Dropdown>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  // As core's menu marks the current layout.
  selected: css({
    background: theme.colors.action.selected,
    '@media (forced-colors: active)': {
      outline: '1px solid Highlight',
    },
  }),
  // The item's leading icon: `Menu.Item` lays it out first in its row.
  iconTurned: css({
    '& > div > svg:first-child': {
      transform: 'rotate(90deg)',
    },
  }),
});
