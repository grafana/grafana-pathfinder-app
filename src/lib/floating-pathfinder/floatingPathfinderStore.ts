import { useSyncExternalStore } from 'react';
import { usePathfinderPoppedOut } from './popOut/popOutStore';

/** How core presents Pathfinder's sidebar: docked beside the page, or floating over it. */
export type SidebarPresentation = 'docked' | 'floating';

interface FloatingPathfinderState {
  /** Mirrors core's `extensionSidebarPresentation` prop; docked on a core that never passes it. */
  presentation: SidebarPresentation;
  /**
   * Core floats only because a pop-out floated the docked sidebar to free the page; until core docks it again
   * Pathfinder is not a floating surface, including the moment between the pop-out closing and core docking.
   */
  floatedForPopOut: boolean;
}

let state: FloatingPathfinderState = { presentation: 'docked', floatedForPopOut: false };
const listeners = new Set<() => void>();

function setState(next: Partial<FloatingPathfinderState>): void {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFloatingPathfinderState(): FloatingPathfinderState {
  return state;
}

/** Mirror core's `extensionSidebarPresentation` prop. Docked ends a pop-out's floating. */
export function setSidebarPresentation(presentation: SidebarPresentation): void {
  if (state.presentation !== presentation || (presentation === 'docked' && state.floatedForPopOut)) {
    setState({
      presentation,
      floatedForPopOut: presentation === 'docked' ? false : state.floatedForPopOut,
    });
  }
}

/** A pop-out floats the docked sidebar; see `floatedForPopOut`. */
export function markFloatedForPopOut(): void {
  setState({ floatedForPopOut: true });
}

/**
 * The user floats the sidebar while it is popped out: core's floating is theirs now, so closing the pop-out keeps it
 * rather than docking it back.
 */
export function keepFloatingAfterPopOut(): void {
  setState({ floatedForPopOut: false });
}

export function useSidebarPresentation(): SidebarPresentation {
  return useSyncExternalStore(subscribe, () => state.presentation);
}

function useFloatedForPopOut(): boolean {
  return useSyncExternalStore(subscribe, () => state.floatedForPopOut);
}

/** Whether core shows Pathfinder floating right now, outside React. Same rule as `usePathfinderFloating`. */
export function isPathfinderFloating(poppedOut: boolean): boolean {
  return state.presentation === 'floating' && !poppedOut && !state.floatedForPopOut;
}

/**
 * Whether core shows Pathfinder floating. Popped out into a window of its own, Pathfinder fills that window as the
 * docked sidebar does, and a sidebar floated only for the pop-out stays docked.
 */
export function usePathfinderFloating(): boolean {
  const poppedOut = usePathfinderPoppedOut();
  const floatedForPopOut = useFloatedForPopOut();
  return useSidebarPresentation() === 'floating' && !poppedOut && !floatedForPopOut;
}
