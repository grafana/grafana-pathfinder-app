import { createContext, useContext } from 'react';

export interface FloatingPathfinderSurface {
  /** Minimizes the floating guide to its pill, as the floating panel's minimize does. */
  minimize: () => void;
}

/** Provided only while core shows Pathfinder floating, so the docked header knows to offer Minimize. */
export const FloatingPathfinderSurfaceContext = createContext<FloatingPathfinderSurface | undefined>(undefined);

export function useFloatingPathfinderSurface(): FloatingPathfinderSurface | undefined {
  return useContext(FloatingPathfinderSurfaceContext);
}
