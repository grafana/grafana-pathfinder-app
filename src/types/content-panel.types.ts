/**
 * Content panel and tab-related type definitions
 * Centralized types for tab management and panel state
 */

import { SceneObject, SceneObjectState } from '@grafana/scenes';
import { RawContent, LearningJourneyMetadata, Milestone } from './content.types';
import { PathfinderPluginConfig } from '../constants';

/**
 * Resolved milestone context for path-type packages.
 * Stored on the tab so milestone arrow navigation can rebuild
 * learningJourney metadata after fetching each milestone's content.
 */
export interface PathContext {
  learningJourney: LearningJourneyMetadata;
}

/**
 * Captured at decision time so the implied-0th-step prompt is stable across
 * subsequent location changes. Set on the tab when the alignment evaluator
 * decides a prompt is needed; cleared on confirm, dismiss, or reaching the start page.
 *
 * The renderer shows `<AlignmentPrompt>` as a banner above `<ContentRenderer>`
 * so the user can see the guide they're about to start. While present, the
 * renderer wraps content in `AlignmentPendingContext.Provider` (Tier 1) which
 * gates `useStepChecker.isEligibleForChecking` — preventing step 1 from
 * racing the redirect decision and showing a redundant "Fix this".
 *
 * @see src/recovery/alignment-evaluator.ts
 * @see src/global-state/alignment-pending-context.ts
 */
export interface PendingAlignment {
  startingLocation: string;
  currentPath: string;
  launchSource: string;
  /** ms epoch — used to compute prompt latency in telemetry */
  decidedAt: number;
}

/**
 * Learning Path or Documentation Tab
 * Represents an open tab in the docs panel
 */
export type LearningJourneyTabType =
  'recommendations' | 'browse' | 'learning-journey' | 'docs' | 'devtools' | 'interactive' | 'editor';

export interface LearningJourneyTab {
  id: string;
  type: LearningJourneyTabType;
  title: string;
  baseUrl: string;
  currentUrl: string;
  content: RawContent | null;
  isLoading: boolean;
  error: string | null;
  packageInfo?: PackageOpenInfo;
  /** Cached milestone data from initial path package load, used to persist
   *  learningJourney metadata across milestone arrow navigation. */
  pathContext?: PathContext;
  /** Set when the implied-0th-step alignment check decides a prompt is needed. */
  pendingAlignment?: PendingAlignment;
  /**
   * The Path Tracks tab currently selected on this tab's cover page, when any
   * — `null`/undefined means the always-present Foundations sequence. Set by
   * `LearningPathTableOfContents` via `onActiveTrackChange` so the milestone
   * toolbar's and legacy bottom-nav's Next/Previous (`canNavigateNext` /
   * `navigateToNextMilestone` in docs-panel.tsx) resolve against the
   * selected track's own guides instead of always falling through to
   * Foundations.
   */
  activeTrackId?: string | null;
  /**
   * The selected track's own resolved guides, captured alongside
   * `activeTrackId` at selection time — `content.metadata.learningJourney.tracks`
   * is only ever populated for the cover page load itself (see that field's
   * own doc comment), so once the reader leaves the cover for a real
   * milestone there is no other way for `resolveActiveMilestoneSequence` to
   * stay track-aware. `undefined`/`null` alongside a set `activeTrackId`
   * falls back to the Foundations sequence, same as no track selected.
   */
  activeTrackMilestones?: Milestone[] | null;
  /**
   * The cover page's own `packageManifest.id` at the moment `activeTrackId`
   * was recorded — lets a consumer confirm a restored `activeTrackId` was
   * recorded for THIS path, not a different one reusing the same role-style
   * trackId (`builder`, `seller`). Deliberately the manifest id, not a
   * resolved URL: a raw/PR-tester cover URL and the resolver's canonical URL
   * for the same path are legitimately different strings, so a URL-based
   * check would fail on a cover reached via Previous.
   */
  activeTrackPathId?: string | null;
}

/**
 * Persisted tab data for storage
 * Used to restore tabs across sessions
 */
export interface PersistedTabData {
  id: string;
  title: string;
  baseUrl: string;
  currentUrl?: string; // The specific milestone/page URL user was viewing (optional for backward compatibility)
  /** Optional for records written before tab kind became a required runtime invariant. */
  type?: LearningJourneyTabType;
  packageInfo?: PackageOpenInfo;
  /** Persisted so the selected Path Tracks tab survives a surface switch; `activeTrackMilestones` is re-resolved on restore and by the cover page. */
  activeTrackId?: string | null;
  activeTrackPathId?: string | null;
}

export interface PackageOpenInfo {
  /** Resolved owning path locator, bound to the manifest identity and source across tab restore. */
  resolvedPath?: { id: string; repository?: string; baseUrl: string };
  packageId?: string;
  packageManifest?: Record<string, unknown>;
  /** Recommendation-level repository (sibling of manifest in the V1 wire shape;
   *  V1PackageManifest carries no repository of its own). Threaded to the durable
   *  completion key so real V1 / online-cdn guides persist under their true source. */
  repository?: string;
  /** Pre-resolved milestones from context panel to avoid redundant resolution in fetchPackageContent */
  resolvedMilestones?: Milestone[];
  /** Launching surface, for context-panel sections that are not the recommender.
   *  Narrowed with `coerceLaunchSource` at the launch boundary (Tier 0 cannot import it). */
  launchSource?: string;
  /** Path Tracks tab the cover page opens on. */
  trackId?: string;
  /** That track's resolved guides, for a member opened without its cover, so Next/Previous stay on the track. Not persisted. */
  trackMilestones?: Milestone[];
}

export interface ContextPanelState extends SceneObjectState {
  onOpenLearningJourney?: (url: string, title: string) => void;
  onOpenDocsPage?: (url: string, title: string, packageInfo?: PackageOpenInfo) => void;
  onOpenEditor?: () => void;
  recommendationsReady?: boolean;
}

/**
 * Combined panel state for the docs panel scene object
 */
export interface CombinedPanelState extends SceneObjectState {
  tabs: LearningJourneyTab[];
  activeTabId: string;
  contextPanel: SceneObject<ContextPanelState>;
  pluginConfig: PathfinderPluginConfig;
}
