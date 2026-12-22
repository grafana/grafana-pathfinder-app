import { getAppEvents } from '@grafana/runtime';
import { BusEventBase, BusEventWithPayload } from '@grafana/data';
import { reportAppInteraction, UserInteraction } from '../lib/analytics';
import { clearExtensionSidebarDocked } from '../lib/storage/extension-sidebar';
import { getPathfinderSurface, reportPathfinderSurface, reportPathfinderSurfaceClosed } from '../lib/telemetry/surface';
import pluginJson from '../plugin.json';
import { panelModeManager, type PanelMode } from './panel-mode';
import { autoLaunchChannel } from './auto-launch';

interface OpenExtensionSidebarPayload {
  pluginId: string;
  componentTitle: string;
  props?: Record<string, unknown>;
}

export class OpenExtensionSidebarEvent extends BusEventWithPayload<OpenExtensionSidebarPayload> {
  static type = 'open-extension-sidebar';
}

export class CloseExtensionSidebarEvent extends BusEventBase {
  static type = 'close-extension-sidebar';
}

/**
 * Action types for sidebar open analytics
 */
export type OpenAction = 'open' | 'auto_open' | 'restore';

interface PendingOpenInfo {
  source: string;
  action: OpenAction;
  spotlightPath?: string;
}

// Mode alone is not enough: the sidebar can be open while another mode is stored,
// and then its mount has reported `sidebar` as the active surface.
function closeSource(mode: PanelMode): string {
  if (mode === 'sidebar' || getPathfinderSurface() !== mode) {
    return 'sidebar_toggle';
  }
  return mode === 'floating' ? 'floating_handoff' : 'fullscreen_handoff';
}

/**
 * Global state manager for the Pathfinder plugin's sidebar management.
 * Manages sidebar mounting and unmounting.
 */
class GlobalSidebarState {
  // Despite the name, this means "some Pathfinder surface is mounted" — set by
  // the sidebar, the floating panel, AND the full-screen page. As of #1450 every
  // one of those surfaces registers `useAutoOpenListener`, so a `true` value now
  // also implies "the auto-open listener is ready," which is what the dispatch
  // sites (link interception, HomePanel) actually gate on.
  private _isSidebarMounted = false;
  private _pendingOpenInfo: PendingOpenInfo | null = null;

  public getIsSidebarMounted(): boolean {
    return this._isSidebarMounted;
  }

  public setIsSidebarMounted(isSidebarMounted: boolean): void {
    this._isSidebarMounted = isSidebarMounted;
  }

  /**
   * Sets the source for the next sidebar open event.
   * This is consumed by the sidebar mount analytics and cleared after use.
   *
   * @param source - The source identifier for analytics
   * @param action - The action type: 'open' (user-initiated), 'auto_open' (programmatic), or 'restore' (browser cache)
   * @param spotlightPath - The primary path of the spotlight whose pop-out opened the sidebar
   */
  public setPendingOpenSource(source: string, action: OpenAction = 'open', spotlightPath?: string): void {
    this._pendingOpenInfo = spotlightPath === undefined ? { source, action } : { source, action, spotlightPath };
  }

  public clearPendingOpenSource(source: string): void {
    if (this._pendingOpenInfo?.source === source) {
      this._pendingOpenInfo = null;
    }
  }

  /**
   * Gets and clears the pending open info.
   * Returns the source and action if set, otherwise returns defaults.
   */
  public consumePendingOpenSource(): PendingOpenInfo {
    const info = this._pendingOpenInfo || { source: 'sidebar_toggle', action: 'open' };
    this._pendingOpenInfo = null;
    return info;
  }

  // Sidebar management
  public openSidebar(componentTitle: string, props?: Record<string, unknown>): void {
    const mode = panelModeManager.getMode();
    // In floating mode, the panel is already mounted and listening for
    // auto-launch requests. No sidebar open needed.
    // In full-screen mode, the dedicated full-screen page owns the active
    // session; opening the sidebar would mount a *second*
    // CombinedLearningJourneyPanel that races on tabStorage. The user can
    // still open the sidebar via Grafana's nav (we can't intercept that),
    // and the docs-panel renders FullScreenModeNotice in that case.
    if (mode === 'floating' || mode === 'fullscreen') {
      return;
    }

    this.setIsSidebarMounted(true);
    reportPathfinderSurface('sidebar');

    getAppEvents().publish(
      new OpenExtensionSidebarEvent({
        pluginId: pluginJson.id,
        componentTitle,
        props,
      })
    );

    // Note: Analytics are now fired in the ContextSidebar mount effect
    // to properly track the source via consumePendingOpenSource()
  }

  /**
   * Opens the Pathfinder sidebar and launches a specific bundled guide by ID.
   *
   * @param guideId - The bundled guide ID (e.g. 'prometheus-grafana-101')
   */
  public openWithGuide(guideId: string): void {
    this.setPendingOpenSource('mcp_launch', 'auto_open');

    let dispatched = false;
    const dispatch = () => {
      if (dispatched) {
        return;
      }
      dispatched = true;
      // Clean up both listeners
      window.removeEventListener('pathfinder-sidebar-mounted', dispatch);
      document.removeEventListener('pathfinder-panel-mounted', dispatch);
      // Small delay so docs-panel's useEffect listener is registered after mount
      setTimeout(() => {
        // If the surface unmounted during the delay, skip the emit — the channel
        // latches, so a stale value would replay on a later manual open.
        if (!this.getIsSidebarMounted()) {
          return;
        }
        autoLaunchChannel.emit({
          url: `bundled:${guideId}`,
          title: guideId,
          type: 'docs-page',
          source: 'mcp_launch',
        });
      }, 300);
    };

    if (this.getIsSidebarMounted()) {
      dispatch();
    } else {
      const isFloating = panelModeManager.getMode() === 'floating';
      if (isFloating) {
        // In floating mode, only the panel-mounted event is relevant —
        // openSidebar is a no-op so pathfinder-sidebar-mounted won't fire.
        document.addEventListener('pathfinder-panel-mounted', dispatch, { once: true });
      } else {
        window.addEventListener('pathfinder-sidebar-mounted', dispatch, { once: true });
        document.addEventListener('pathfinder-panel-mounted', dispatch, { once: true });
        this.openSidebar('Interactive learning');
      }
    }
  }

  public requestCloseSidebar(): void {
    getAppEvents().publish(new CloseExtensionSidebarEvent());
    clearExtensionSidebarDocked();
  }

  // Only clears the mounted flag while the sidebar is still the active mode: during a
  // sidebar -> floating/fullscreen handoff the incoming surface may already have set it.
  public closeSidebar(): void {
    const mode = panelModeManager.getMode();
    if (mode === 'sidebar') {
      this.setIsSidebarMounted(false);
    }
    reportAppInteraction(UserInteraction.DocsPanelInteraction, {
      action: 'close',
      source: closeSource(mode),
    });
    reportPathfinderSurfaceClosed('sidebar');
  }
}

export const sidebarState = new GlobalSidebarState();
