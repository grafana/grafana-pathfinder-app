import React, { useState, useEffect, useLayoutEffect } from 'react';
import {
  type SidebarPresentation,
  setSidebarPresentation,
  usePathfinderFloating,
} from '../../lib/floating-pathfinder/floatingPathfinderStore';
import { FloatingPathfinderLoadingBar } from '../floating-pathfinder/FloatingPathfinderLoading';
import { PathfinderSkeleton } from '../PathfinderSkeleton';
import { FloatingPathfinderSurface } from '../floating-pathfinder/FloatingPathfinderSurface';
import { PathfinderPopOutHost } from '../floating-pathfinder/PopOut';
import { usePathfinderPluginConfig } from '../../hooks';
import type { ResolvedPathfinderConfig } from '../../constants';
import { CombinedLearningJourneyPanel } from 'components/docs-panel/docs-panel';
import { PathfinderFeatureProvider } from '../OpenFeatureProvider';
import { panelModeManager, type PanelMode } from '../../global-state/panel-mode';
import { PANEL_MODE_CHANGE_EVENT } from '../../lib/event-names';
import { isPlayPublicCatalogHost } from '../../lib/play-public-catalog';

/**
 * The docked sidebar's content. Where core floats it or Pathfinder pops it out, the same tree renders there: the
 * pop-out host and the floating surface only move or wrap it, so switching never remounts the guide.
 */
export default function MemoizedContextPanel({ presentation = 'docked' }: { presentation?: SidebarPresentation }) {
  // Anything but core's `floating` (including an older core that sends nothing) is the docked sidebar.
  useLayoutEffect(() => {
    setSidebarPresentation(presentation);
  }, [presentation]);

  const [mode, setMode] = useState<PanelMode>(() => panelModeManager.getMode());

  // Re-render when panel mode changes (e.g. floating panel falls back to sidebar)
  useEffect(() => {
    const handleModeChange = (e: CustomEvent<{ mode: PanelMode }>) => {
      setMode(e.detail.mode);
    };
    document.addEventListener(PANEL_MODE_CHANGE_EVENT, handleModeChange as EventListener);
    return () => {
      document.removeEventListener(PANEL_MODE_CHANGE_EVENT, handleModeChange as EventListener);
    };
  }, []);

  // If the sidebar mounts while floating mode is active (user clicked
  // the help icon, or Grafana restored docked state), switch to sidebar
  // mode. The user opened the sidebar so they want it — don't fight it.
  useEffect(() => {
    if (mode === 'floating') {
      panelModeManager.setMode('sidebar');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- switching to sidebar happens only on mount
  }, []); // Only on mount

  if (mode === 'floating') {
    // Render nothing while the mode switch propagates
    return null;
  }

  return (
    <PathfinderPopOutHost>
      <FloatingPathfinderSurface>
        <SidebarContent />
      </FloatingPathfinderSurface>
    </PathfinderPopOutHost>
  );
}

function SidebarContent() {
  const { config, isResolved, hasError } = usePathfinderPluginConfig();
  const floating = usePathfinderFloating();
  if (!isResolved && !hasError && !isPlayPublicCatalogHost()) {
    // Floating, the loaded surface is already there; it keeps the skeleton the window loaded with.
    return floating ? <FloatingPathfinderLoadingBar /> : <PathfinderSkeleton reason="settings" />;
  }
  return <ResolvedSidebarContent config={config} />;
}

function ResolvedSidebarContent({ config }: { config: ResolvedPathfinderConfig }) {
  const [panel] = useState(() => new CombinedLearningJourneyPanel(config));

  return (
    <PathfinderFeatureProvider>
      <panel.Component model={panel} />
    </PathfinderFeatureProvider>
  );
}
