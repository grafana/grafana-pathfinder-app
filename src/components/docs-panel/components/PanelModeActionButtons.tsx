/**
 * Floating / Full screen action buttons rendered in the sidebar header.
 *
 * Both buttons fire panel-mode-coordination events (`pathfinder-request-pop-out`
 * and `pathfinder-request-full-screen`) handled by the matching listeners in
 * `docs-panel.tsx`. Extracted from two near-identical inline blocks so the
 * two header rows (docs-like header and journey milestone-bar header) cannot
 * drift on copy, aria-label, test id, or behavior.
 *
 * The `className` prop is supplied by each header so the buttons inherit the
 * surrounding `secondaryActionButton` style without duplicating the styling
 * here.
 */

import React from 'react';
import { Icon } from '@grafana/ui';

import { testIds } from '../../../constants/testIds';
import { PanelFloatingIcon } from '../../layout-button/glyphs';

export interface PanelModeActionButtonsProps {
  /** className applied to both buttons (typically the header's `secondaryActionButton`). */
  className: string;
}

export function PanelModeActionButtons({ className }: PanelModeActionButtonsProps) {
  return (
    <>
      <button
        className={className}
        aria-label="Floating"
        title="Open guide in a floating panel"
        data-testid={testIds.docsPanel.popOutButton}
        onClick={() => {
          document.dispatchEvent(new CustomEvent('pathfinder-request-pop-out'));
        }}
      >
        {/* The Grafana Assistant's "Floating" glyph, as on the panel's other floating controls. */}
        <PanelFloatingIcon size={14} />
        <span>Floating</span>
      </button>
      <button
        className={className}
        aria-label="Open in full screen"
        title="Open guide in full screen"
        data-testid={testIds.docsPanel.fullScreenButton}
        onClick={() => {
          document.dispatchEvent(new CustomEvent('pathfinder-request-full-screen'));
        }}
      >
        <Icon name="expand-arrows" size="sm" />
        <span>Full screen</span>
      </button>
    </>
  );
}
