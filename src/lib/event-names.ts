export const StorageEvents = {
  LearningProgressUpdated: 'learning-progress-updated',
  GuideResponseChanged: 'guide-response-changed',
  InteractiveProgressCleared: 'interactive-progress-cleared',
} as const;

export type StorageEventName = (typeof StorageEvents)[keyof typeof StorageEvents];

// Dispatched by global-state/panel-mode's panelModeManager.setMode with
// detail { mode, previous }; consumed by every Pathfinder surface.
export const PANEL_MODE_CHANGE_EVENT = 'pathfinder-panel-mode-change';
export const COMPANION_GUIDE_CHANGE_EVENT = 'pathfinder-companion-guide-change';

// Dispatched by launch paths after panelModeManager.setPendingGuide: a
// same-mode transient launch fires no PANEL_MODE_CHANGE_EVENT, so an
// already-mounted floating panel must be signalled to consume directly.
export const REQUEST_FLOATING_GUIDE_EVENT = 'pathfinder-request-floating-guide';

// Dispatched by HomePanel's openFullScreen after panelModeManager.setPendingGuide,
// for the same reason REQUEST_FLOATING_GUIDE_EVENT exists: @grafana/scenes
// caches the full-screen SceneAppPage by pathname only (it ignores the ?doc=
// query string), so the full-screen surface's mount effect — which consumes
// the pending guide — only ever fires once per session. Every launch after
// the first would otherwise navigate to an already-initialized surface with
// nobody listening. Consumed by FullScreenPanel's existing already-mounted
// consume listener (shared with `pathfinder-request-full-screen`).
export const REQUEST_FULLSCREEN_GUIDE_EVENT = 'pathfinder-request-fullscreen-guide';

// Dispatched by global-state/panel-mode.ts's requestSidebarHandoffAndWait
// when the user clicks "Do it" on a step whose action needs the live Grafana
// UI while in full-screen mode — full screen has no live Grafana UI behind it
// for that action to act on. Fires at click time, not proactively when a
// milestone loads: surface is a property of what the user is about to do.
// Consumed by FullScreenPanel, which reuses its existing handleExitToSidebar.
export const REQUEST_SIDEBAR_HANDOFF_EVENT = 'pathfinder-request-sidebar-handoff';

// Signals that window.__pathfinderPluginConfig has a new value; carries no
// payload, because any script sharing the document can dispatch it. Owned by
// publishPathfinderPluginConfig in hooks/usePathfinderPluginConfig.ts.
export const PATHFINDER_CONFIG_UPDATED_EVENT = 'pathfinder-config-updated';

// Ask the docs panel to open a URL in a new tab. Dispatched by the global
// link interceptor, HomePanel's beside-Grafana launch path, and grot guides;
// handled by useAutoOpenListener. Detail: { url, title, source?, launchKey? }
// — the optional launchKey redeems a prepared launch from guideLaunchStore;
// the payload itself never rides this forgeable event.
export const AUTO_OPEN_DOCS_EVENT = 'pathfinder-auto-open-docs';

// Dispatched by GlobalInteractionBlocker when a section or multistep run ends, so work that waited for the run
// (moving the guide out from under a drawer) can go ahead. Not dispatched while a run waits for the reader.
export const AUTOMATED_RUN_ENDED_EVENT = 'pathfinder-automated-run-ended';

export const OPEN_CATALOG_BROWSER_EVENT = 'pathfinder-open-catalog-browser';

// Dispatched by integrations/coda's TerminalProvider on every connection-status
// change, with detail { status }. `is-terminal-active` and `coda-exit-zero:`
// read live module state, so they can see a connection — but nothing tells them
// to look again when one arrives, and provisioning a VM takes about a minute.
// Consumed by requirements-manager/step-checker.hook.ts.
export const TERMINAL_STATUS_CHANGED_EVENT = 'pathfinder-terminal-status-changed';

/** A guide highlight was hidden, shown again or moved to another element, without being added or removed. */
export const HIGHLIGHT_CHANGED_EVENT = 'pathfinder-highlight-changed';

export const FloatingPanelEvents = {
  Dodge: 'pathfinder-floating-dodge',
  Compact: 'pathfinder-floating-compact',
  RestorePosition: 'pathfinder-floating-restore-position',
  RestoreFull: 'pathfinder-floating-restore-full',
  ManualMove: 'pathfinder-floating-manual-move',
} as const;

export type FloatingPanelEventName = (typeof FloatingPanelEvents)[keyof typeof FloatingPanelEvents];

export interface FloatingPanelMoveDetail {
  x: number;
  y: number;
}
