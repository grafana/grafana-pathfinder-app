import React, { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '@emotion/css';
import { getPortalContainer, useStyles2 } from '@grafana/ui';
import type { FloatingPanelGeometry } from '../../constants/floating-panel';
import { usePathfinderFloating } from '../../lib/floating-pathfinder/floatingPathfinderStore';
import { listenForCoreCollapse } from '../../lib/floating-pathfinder/listenForCoreCollapse';
import { useStepProgressFromEvents } from '../../hooks';
import { FloatingPanelEvents } from '../../lib/event-names';
import { MinimizedPill } from '../floating-panel/MinimizedPill';
import { useDodgeSession } from '../floating-panel/useDodgeSession';
import { useHighlightDodge } from '../floating-panel/useHighlightDodge';
import { getFloatingPathfinderStyles } from './FloatingPathfinder.styles';
import { FloatingPathfinderSurfaceContext } from './FloatingPathfinderSurfaceContext';

const NO_OFFSET = { x: 0, y: 0 };

/**
 * Pathfinder's sidebar while core floats it. Core positions, drags and sizes the container; this draws the surface
 * and keeps what the floating panel does today:
 * - Minimize, from the header or core's collapse drag, shows the floating panel's pill instead. The guide stays
 *   mounted, hidden, so the interactive engine keeps tracking it.
 * - The guide moves out of a highlight's way, as a transform of this surface only (core owns the container's
 *   position), and moves back when the highlight goes.
 *
 * Docked or popped out it adds no box at all. The children are the same element either way, so switching never
 * remounts the guide.
 */
export function FloatingPathfinderSurface({ children }: { children: ReactNode }) {
  const styles = useStyles2(getFloatingPathfinderStyles);
  const floating = usePathfinderFloating();
  const surfaceRef = useRef<HTMLDivElement>(null);

  const offsetRef = useRef(NO_OFFSET);
  const [offset, setOffset] = useState(NO_OFFSET);
  const applyOffset = useCallback((next: { x: number; y: number }) => {
    offsetRef.current = next;
    setOffset(next);
  }, []);
  // The dodge asks for a page position; this surface reaches it from where core put it.
  const setPosition = useCallback(
    (x: number, y: number) => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      const restX = rect.left - offsetRef.current.x;
      const restY = rect.top - offsetRef.current.y;
      applyOffset({ x: Math.round(x - restX), y: Math.round(y - restY) });
    },
    [applyOffset]
  );

  const { view, isDodging, minimize, restoreFromPill } = useDodgeSession(setPosition);
  const minimized = floating && view === 'minimized';

  // Registered after the dodge session's own listener: the dodge ending puts the surface back where core keeps it,
  // even after the user dragged the container while it dodged.
  useEffect(() => {
    const backToRest = () => applyOffset(NO_OFFSET);
    document.addEventListener(FloatingPanelEvents.RestorePosition, backToRest);
    return () => document.removeEventListener(FloatingPanelEvents.RestorePosition, backToRest);
  }, [applyOffset]);

  // Docking mid-dodge leaves nothing to move back; the next float starts where core puts it.
  useEffect(() => {
    if (!floating) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resets a dodge left over from the floating surface
      applyOffset(NO_OFFSET);
    }
  }, [floating, applyOffset]);

  // Read live: core moves the container, so a snapshot would go stale.
  const geometry = useMemo<FloatingPanelGeometry>(
    () => ({
      get x() {
        return surfaceRef.current?.getBoundingClientRect().left ?? 0;
      },
      get y() {
        return surfaceRef.current?.getBoundingClientRect().top ?? 0;
      },
      get width() {
        return surfaceRef.current?.getBoundingClientRect().width ?? 0;
      },
      get height() {
        return surfaceRef.current?.getBoundingClientRect().height ?? 0;
      },
    }),
    []
  );
  useHighlightDodge(geometry, !floating || view === 'minimized', true);

  useEffect(() => {
    if (!floating || view === 'minimized') {
      return;
    }
    return listenForCoreCollapse(minimize);
  }, [floating, view, minimize]);

  const stepProgress = useStepProgressFromEvents(floating);
  const surface = useMemo(() => (floating ? { minimize } : undefined), [floating, minimize]);
  const moved = offset.x !== 0 || offset.y !== 0;

  return (
    <FloatingPathfinderSurfaceContext.Provider value={surface}>
      {minimized &&
        // The pill is fixed to the page; core's container is transformed, which would carry it along.
        createPortal(
          <MinimizedPill
            hasActiveGuide={stepProgress !== undefined}
            stepProgress={stepProgress}
            onRestore={restoreFromPill}
          />,
          getPortalContainer()
        )}
      <div
        ref={surfaceRef}
        className={cx(
          floating ? styles.surface : styles.root,
          floating && view === 'compact' && styles.surfaceCompact,
          floating && isDodging && styles.surfaceDodging,
          minimized && styles.surfaceMinimized
        )}
        style={floating && moved ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined}
        data-pathfinder-content={floating ? 'true' : undefined}
        data-panel-state={floating ? view : undefined}
      >
        {children}
      </div>
    </FloatingPathfinderSurfaceContext.Provider>
  );
}
