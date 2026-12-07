import React, { useState, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@grafana/i18n';
import { IconButton, useStyles2, getPortalContainer } from '@grafana/ui';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { copyTextToClipboard } from '../../lib/clipboard';
import { buildPathfinderShareUrl } from '../../utils/pathfinder-search-params';
import { startModalWatch, stopModalWatch } from '../../interactive-engine';
import { LayoutButton, LayoutMenuButton, PanelsTopLeftIcon } from '../layout-button';
import { getFloatingPanelStyles } from './floating-panel.styles';
import { useDragResize } from './useDragResize';
import { useDodgeSession } from './useDodgeSession';
import { useHighlightDodge } from './useHighlightDodge';
import { MinimizedPill } from './MinimizedPill';

export interface FloatingPanelProps {
  /** Title of the currently active guide/tab */
  title: string;
  /** Whether an interactive guide is active (for pill pulse) */
  hasActiveGuide: boolean;
  /** Step progress for the pill and compact panel */
  stepProgress?: string;
  /** URL of the currently active guide (for workshop link) */
  guideUrl?: string;
  /**
   * Tab type for the active guide. When 'learning-journey', the share URL
   * appends `&type=learning-journey` so a recipient hitting the link cold
   * gets the milestone toolbar (otherwise findDocPage may misclassify
   * package URLs as 'interactive').
   */
  guideType?: 'learning-journey' | 'docs';
  /** Called when user clicks dock-to-sidebar button */
  onSwitchToSidebar: () => void;
  /** Called when user clicks open-in-full-screen button. Hidden when omitted. */
  onSwitchToFullScreen?: () => void;
  /** Called when user closes the floating panel entirely */
  onClose: () => void;
  /** Content to render inside the panel */
  children: React.ReactNode;
}

/**
 * The floating panel container — a draggable, resizable overlay that
 * renders guide content outside the Grafana extension sidebar.
 *
 * Supports three states:
 * - full: shows header + content + footer
 * - compact: shows header + minimal content (for highlight dodge)
 * - minimized: collapses to a small pill
 */
export function FloatingPanel({
  title,
  hasActiveGuide,
  guideUrl,
  guideType,
  stepProgress,
  onSwitchToSidebar,
  onSwitchToFullScreen,
  onClose,
  children,
}: FloatingPanelProps) {
  const styles = useStyles2(getFloatingPanelStyles);
  const { geometry, setPosition, drag, resize } = useDragResize();
  const { view, isDodging, contentRef, minimize, restoreFromPill } = useDodgeSession(setPosition, guideUrl);

  useHighlightDodge(geometry, view === 'minimized', true);

  useEffect(() => {
    startModalWatch();
    return () => stopModalWatch();
  }, []);

  const handleSwitchToSidebar = useCallback(() => {
    onSwitchToSidebar();
  }, [onSwitchToSidebar]);

  const [linkCopy, setLinkCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const handleCopyWorkshopLink = useCallback(() => {
    if (!guideUrl) {
      return;
    }
    const shareUrl = buildPathfinderShareUrl({ doc: guideUrl, panelMode: 'floating', guideType });
    copyTextToClipboard(shareUrl).then((copied) => {
      setLinkCopy(copied ? 'copied' : 'failed');
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setLinkCopy('idle'), 2000);
      if (copied) {
        reportAppInteraction(UserInteraction.FloatingPanelCopyLink, {
          guide_url: guideUrl,
        });
      }
    });
  }, [guideUrl, guideType]);

  // Keyboard: Escape minimizes — only when the panel itself or document.body
  // has focus. Skip if another component already handled the event (modals,
  // dropdowns, select menus) or if focus is inside an unrelated overlay.
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || view === 'minimized' || e.defaultPrevented) {
        return;
      }
      const target = e.target as Element | null;
      const isInsidePanel = target && panelRef.current?.contains(target);
      const isBodyOrDocument = target === document.body || target === document.documentElement;
      if (isInsidePanel || isBodyOrDocument) {
        minimize();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [view, minimize]);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  const isMinimized = view === 'minimized';
  const showGuideLabel = hasActiveGuide && guideType !== 'learning-journey';

  const panelContent = (
    <>
      {isMinimized && (
        <MinimizedPill hasActiveGuide={hasActiveGuide} stepProgress={stepProgress} onRestore={restoreFromPill} />
      )}
      <div
        ref={panelRef}
        className={`${styles.panel} ${isDodging ? styles.panelDodging : ''}`}
        style={{
          left: geometry.x,
          top: geometry.y,
          width: geometry.width,
          height: view === 'compact' ? 'auto' : geometry.height,
          maxHeight: `min(${geometry.height}px, calc(100dvh - ${geometry.y}px))`,
          maxWidth: `calc(100vw - ${geometry.x}px)`,
          // Keep mounted but hidden when minimized so ContentRenderer
          // and the interactive engine continue tracking progress
          display: isMinimized ? 'none' : undefined,
        }}
        data-pathfinder-content="true"
        data-panel-state={view}
        role="dialog"
        aria-label="Interactive learning floating panel"
      >
        <div
          className={styles.header}
          onPointerDown={drag.onPointerDown}
          onPointerMove={drag.onPointerMove}
          onPointerUp={drag.onPointerUp}
        >
          <span className={styles.headerTitle} title={showGuideLabel ? undefined : title}>
            {showGuideLabel ? t('learningCard.guide', 'Guide') : title}
          </span>
          {view === 'compact' && stepProgress && <span className={styles.stepCounter}>{stepProgress}</span>}
          <div className={styles.headerActions}>
            {guideUrl && (
              <IconButton
                name={linkCopy === 'copied' ? 'check' : linkCopy === 'failed' ? 'exclamation-triangle' : 'link'}
                tooltip={
                  linkCopy === 'copied'
                    ? 'Copied!'
                    : linkCopy === 'failed'
                      ? 'Could not copy the link'
                      : 'Copy workshop link'
                }
                onClick={handleCopyWorkshopLink}
                aria-label="Copy workshop link"
              />
            )}
            {/* As in the floating Assistant, the window's own controls follow a divider after the guide's actions. */}
            {guideUrl && <div className={styles.separator} />}
            <LayoutMenuButton
              mode="floating"
              canFloat
              onDock={handleSwitchToSidebar}
              fallback={
                <LayoutButton label="Dock to sidebar" icon={PanelsTopLeftIcon} onClick={handleSwitchToSidebar} />
              }
            />
            {onSwitchToFullScreen && (
              <IconButton
                name="expand-arrows"
                tooltip="Open in full screen"
                onClick={onSwitchToFullScreen}
                aria-label="Open in full screen"
              />
            )}
            <IconButton
              name="minus"
              className={styles.minimizeIcon}
              tooltip="Minimize"
              onClick={minimize}
              aria-label="Minimize panel"
            />
            <IconButton name="times" tooltip="Close" onClick={onClose} aria-label="Close panel" />
          </div>
        </div>

        <div ref={contentRef} className={styles.content} data-milestone-scroll-container>
          {children}
        </div>

        {!isMinimized && (
          <div
            data-testid="floating-panel-resize"
            className={styles.resizeHandle}
            onPointerDown={resize.onPointerDown}
            onPointerMove={resize.onPointerMove}
            onPointerUp={resize.onPointerUp}
          />
        )}
      </div>
    </>
  );

  return createPortal(panelContent, getPortalContainer());
}
