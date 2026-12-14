import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import type { RawContent } from '../../types/content.types';

const lastScrollByReader = new Map<string, { milestone: string; top: number; fragment?: string }>();
const scrollKeys = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']);
const scrollIntentTimeoutMs = 750;

export function getMilestoneScrollKey(content: RawContent | null | undefined): string | undefined {
  const journey = content?.metadata.learningJourney;
  const course = journey?.baseUrl || content?.metadata.trackMemberBaseUrl;
  return content && course ? JSON.stringify([course, content.url, journey?.currentMilestone]) : undefined;
}

export function useMilestoneScroll(
  contentRef: RefObject<HTMLElement | null>,
  reader: string | undefined,
  milestone: string | undefined,
  fragment?: string,
  scrollToFragment?: (fragment: string, content: HTMLElement) => void,
  contentReady = true
) {
  const pendingRestore = useRef<{
    clampedTop: number;
    restore: () => void;
  } | null>(null);
  const scrollIntentUntil = useRef(0);

  useLayoutEffect(() => {
    const content = contentRef.current;
    const scroller = content?.closest<HTMLElement>('[data-milestone-scroll-container]');
    if (!content || !scroller || !reader || !milestone) {
      return;
    }

    const previous = lastScrollByReader.get(reader);
    const saved = previous?.milestone === milestone ? previous : undefined;
    const position = { milestone, top: saved?.top ?? 0, fragment: saved?.fragment };

    const previousOverflowAnchor = scroller.style.overflowAnchor;
    let anchorFrame: number | undefined;
    const restoreOverflowAnchor = () => {
      if (anchorFrame !== undefined) {
        cancelAnimationFrame(anchorFrame);
        anchorFrame = undefined;
        scroller.style.overflowAnchor = previousOverflowAnchor;
      }
    };
    const restoreTop = () => {
      if (position.top > 0) {
        restoreOverflowAnchor();
        // Keep the browser from shifting the restored position while the reader lays out.
        scroller.style.overflowAnchor = 'none';
        anchorFrame = requestAnimationFrame(() => {
          anchorFrame = requestAnimationFrame(restoreOverflowAnchor);
        });
      }
      scroller.scrollTop = position.top;
      const actualTop = scroller.scrollTop;
      // A shorter layout can clamp the offset even after its content is ready.
      pendingRestore.current =
        Math.abs(actualTop - position.top) < 1 ? null : { clampedTop: actualTop, restore: restoreTop };
    };

    restoreTop();
    lastScrollByReader.set(reader, position);

    const resizeObserver =
      pendingRestore.current && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!pendingRestore.current || lastScrollByReader.get(reader) !== position) {
              resizeObserver?.disconnect();
              return;
            }
            const maxTop = scroller.scrollHeight - scroller.clientHeight;
            if (maxTop + 1 >= position.top && performance.now() >= scrollIntentUntil.current) {
              restoreTop();
              if (!pendingRestore.current) {
                resizeObserver?.disconnect();
              }
            }
          })
        : undefined;
    resizeObserver?.observe(content);
    if (scroller !== content) {
      resizeObserver?.observe(scroller);
    }

    const save = () => {
      const panelState = scroller.parentElement?.dataset.panelState;
      if (lastScrollByReader.get(reader) !== position || (panelState && panelState !== 'full')) {
        return;
      }
      const pending = pendingRestore.current;
      const { scrollTop } = scroller;
      // Layout and automatic anchoring can move a clamped scrollbar without user input.
      if (pending && (pending.clampedTop === scrollTop || performance.now() >= scrollIntentUntil.current)) {
        pending.clampedTop = scrollTop;
        return;
      }
      pendingRestore.current = null;
      resizeObserver?.disconnect();
      position.top = scrollTop;
    };
    const noteScrollIntent = () => {
      if (pendingRestore.current) {
        scrollIntentUntil.current = performance.now() + scrollIntentTimeoutMs;
      }
    };
    const noteScrollKey = (event: KeyboardEvent) => {
      if (scrollKeys.has(event.key)) {
        noteScrollIntent();
      }
    };
    const noteScrollbarPress = (event: PointerEvent) => {
      if (event.target === scroller) {
        noteScrollIntent();
      }
    };
    const listeners = new AbortController();
    const options = { passive: true, signal: listeners.signal };
    scroller.addEventListener('scroll', save, options);
    scroller.addEventListener('wheel', noteScrollIntent, options);
    scroller.addEventListener('touchmove', noteScrollIntent, options);
    scroller.addEventListener('keydown', noteScrollKey, options);
    scroller.addEventListener('pointerdown', noteScrollbarPress, options);

    return () => {
      restoreOverflowAnchor();
      pendingRestore.current = null;
      scrollIntentUntil.current = 0;
      resizeObserver?.disconnect();
      listeners.abort();
    };
  }, [contentRef, reader, milestone]);

  const restorePendingPosition = useCallback(() => {
    if (performance.now() >= scrollIntentUntil.current) {
      pendingRestore.current?.restore();
    }
  }, []);

  useLayoutEffect(() => {
    if (contentReady) {
      restorePendingPosition();
    }
  }, [contentReady, contentRef, reader, milestone, restorePendingPosition]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !fragment || !scrollToFragment) {
      return;
    }
    const previous = reader && milestone ? lastScrollByReader.get(reader) : undefined;
    const position = previous?.milestone === milestone ? previous : undefined;
    if (position?.fragment === fragment) {
      return;
    }

    const timer = setTimeout(() => {
      if (position && reader) {
        if (lastScrollByReader.get(reader) !== position) {
          return;
        }
        position.fragment = fragment;
        scrollIntentUntil.current = performance.now() + scrollIntentTimeoutMs;
      }
      scrollToFragment(fragment, content);
    }, 100);

    return () => clearTimeout(timer);
  }, [contentRef, reader, milestone, fragment, scrollToFragment]);

  return restorePendingPosition;
}
