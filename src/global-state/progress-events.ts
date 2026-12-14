/**
 * Unified progress event channel.
 *
 * Replaces four legacy events:
 *   - `interactive-step-completed`
 *   - `section-completed`
 *   - `interactive-section-completed`
 *   - `interactive-progress-saved`
 *
 * The discriminated payload makes intent explicit at the dispatch site
 * and at every listener. Lives in `global-state` (Tier 1) so both the
 * engines tier (e.g. `requirements-manager`) and the UI tier
 * (`components/interactive-tutorial`) can subscribe without violating
 * the import-graph tier ratchet.
 *
 * `ProgressReason` is a structural duplicate of
 * `requirements-manager/step-state.CompletionReason` — Tier 1 cannot
 * import from Tier 2, and the union is small + stable enough that
 * keeping them aligned is cheaper than moving the type to Tier 0.
 */

import { StorageEvents } from '../lib/event-names';

export type ProgressReason = 'none' | 'objectives' | 'observed' | 'manual' | 'skipped';

/**
 * Why a guide percentage was announced: `'change'` for a step or section write
 * the reader just made, `'load'` for a recompute of evidence already stored or
 * objectives met on their first answered check with no completion requested.
 * Absent on resets and anything else; a consumer must treat absent as not a change.
 */
export type ProgressOrigin = 'change' | 'load';

export type ProgressEventDetail =
  | {
      kind: 'step';
      stepId: string;
      sectionId?: string;
      completed: boolean;
      reason: ProgressReason;
    }
  | {
      kind: 'section';
      /** Progress key of the guide that owns the section; non-preview renderers resolve it from the ambient key (#2099). */
      contentKey: string;
      sectionId: string;
      completed: boolean;
      /** True when the section came back complete from storage, or its objectives were met on their first answered check, or it has no gate, no objectives and no step saved as `'change'`, rather than the reader completing it just now. */
      hydrated: boolean;
      percentage?: number;
    }
  | {
      kind: 'guide';
      contentKey: string;
      percentage: number;
      hasProgress: boolean;
      origin?: ProgressOrigin;
    };

export const PROGRESS_EVENT = 'pathfinder:progress' as const;

export function dispatchProgress(detail: ProgressEventDetail): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(new CustomEvent(PROGRESS_EVENT, { detail }));
}

export function subscribeProgressEvent(listener: (detail: ProgressEventDetail) => void): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  const handler = (event: Event): void => {
    listener((event as CustomEvent<ProgressEventDetail>).detail);
  };
  window.addEventListener(PROGRESS_EVENT, handler);
  return () => window.removeEventListener(PROGRESS_EVENT, handler);
}

/**
 * "Some guide's percentage may have moved" as a `useSyncExternalStore`
 * source, for a surface that reads the shared percentage out of storage
 * during render rather than subscribing per content key.
 *
 * A path rollup and a journey mean are functions of every member's persisted
 * percentage, so their hosts cannot subscribe to one content key — and the
 * inputs they used to be functions of (milestone position, the completed-guide
 * list) no longer decide the number. Without this they would keep painting
 * whatever the last unrelated render computed, which is the same
 * two-numbers-for-one-guide the model exists to prevent, in the stale
 * direction.
 *
 * Deliberately a bare revision rather than a payload: the readers recompute
 * from storage, so all they need is "read again".
 */
let guideProgressRevision = 0;
const revisionListeners = new Set<() => void>();

export function subscribeGuideProgressRevision(listener: () => void): () => void {
  revisionListeners.add(listener);
  return () => {
    revisionListeners.delete(listener);
  };
}

export function getGuideProgressRevision(): number {
  return guideProgressRevision;
}

/** Asks revision readers to read storage again, without claiming any guide's percentage. */
export function announceGuideProgressChanged(): void {
  bumpGuideProgressRevision();
}

function bumpGuideProgressRevision(): void {
  guideProgressRevision += 1;
  revisionListeners.forEach((listener) => listener());
}

if (typeof window !== 'undefined') {
  // Both halves of "the number changed": a percentage write announces itself
  // as `kind: 'guide'`, and every reset path dispatches the cleared event.
  subscribeProgressEvent((detail) => {
    if (detail.kind === 'guide') {
      bumpGuideProgressRevision();
    }
  });
  window.addEventListener(StorageEvents.InteractiveProgressCleared, bumpGuideProgressRevision);
}
