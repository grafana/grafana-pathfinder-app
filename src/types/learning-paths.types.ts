/**
 * Learning Paths and Badges Type Definitions
 *
 * Types for the gamified learning system with structured paths,
 * progress tracking, and badges.
 */

import type { AssignmentEntryWire } from './backend-api.schema';

// ============================================================================
// LEARNING PATH TYPES
// ============================================================================

/**
 * Represents a structured learning path containing multiple guides.
 * Completing all guides in a path awards the associated badge.
 */
export interface LearningPath {
  /** Unique identifier for the path */
  id: string;
  /** Display title for the path */
  title: string;
  /** Brief description of what the user will learn */
  description: string;
  /** Ordered array of guide IDs. Empty when `url` is set (guides fetched dynamically). */
  guides: string[];
  /** Badge ID awarded upon path completion */
  badgeId: string;
  /** Target platform (omit for both) */
  targetPlatform?: 'oss' | 'cloud';
  /** Estimated time to complete in minutes */
  estimatedMinutes?: number;
  /** Icon name for the path (Grafana icon) */
  icon?: string;
  /** Remote docs URL for paths backed by a learning journey. When set, guides are fetched from {url}index.json */
  url?: string;
  /** Namespace-scoped path from the org's own App Platform catalogue, not a curated Grafana one */
  isPrivate?: boolean;
  /**
   * Package manifest for App Platform paths/journeys (no `url`). Threaded into
   * the launch as packageInfo so members render with milestone chrome instead
   * of as standalone guides. Omitted for bundled/CDN paths.
   */
  manifest?: Record<string, unknown>;
}

export type PathCompletionCounts = {
  completed: number;
  total: number;
};

export interface PathProgressRollup {
  percent: number;
  complete: boolean;
  completion?: PathCompletionCounts;
}

/**
 * Guide metadata for display within a learning path
 */
export interface PathGuide {
  /** Guide ID matching bundled-interactives */
  id: string;
  /** Display title */
  title: string;
  /** Short summary shown under the title, when the source provides one */
  description?: string;
  /** Author-provided time estimate in minutes, when the source provides one */
  estimatedMinutes?: number;
  /** Whether this guide has been completed */
  completed: boolean;
  /** Whether this is the current/next guide to complete */
  isCurrent: boolean;
  /** Unavailable: the guide's package couldn't be resolved (see `Milestone.isLocked`) */
  locked?: boolean;
  /**
   * Resolved URL for this guide within the parent path, or `undefined` for
   * bundled guides (callers fall back to `bundled:{id}`). Always scoped to
   * the path that produced this `PathGuide` — required to disambiguate when
   * two paths share a guide slug.
   */
  url?: string;
  /**
   * The real manifest guide id, when the producer had one — separate from
   * `id` above, which some producers fall back to a React-key-only ordinal
   * for when no real id is available. Only ever set to a real id, never a
   * fallback: an ordinal like "3" would never match a manifest id and would
   * misclassify the next load as the cover page.
   */
  guideId?: string;
  /** Heading shown above this row; set only on the first row of a group, and only for Grafana Learn journeys. */
  sectionHeading?: string;
}

/**
 * Metadata for a single guide within a learning path (from paths.json / paths-cloud.json).
 * Bundled guides omit `url`; remote guides include one.
 */
export interface GuideMetadataEntry {
  title: string;
  estimatedMinutes: number;
  /** Remote URL for non-bundled guides. Omit for bundled guides. */
  url?: string;
}

// ============================================================================
// BADGE TYPES
// ============================================================================

/**
 * Badge trigger types determine when a badge is awarded
 */
export type BadgeTrigger =
  | { type: 'guide-completed'; guideId?: string } // Any guide or specific guide
  | { type: 'path-completed'; pathId: string } // Complete a specific path
  | { type: 'streak'; days: number }; // Maintain streak for N days

/**
 * Represents a badge that users can earn
 */
export interface Badge {
  /** Unique identifier for the badge */
  id: string;
  /** Display title for the badge */
  title: string;
  /** Description of how to earn the badge */
  description: string;
  /** Grafana icon name */
  icon: string;
  /** Emoji character displayed instead of Grafana Icon when present */
  emoji?: string;
  /** Trigger condition for earning this badge */
  trigger: BadgeTrigger;
}

/**
 * Badge with earned state for display
 */
export interface EarnedBadge extends Badge {
  /** Timestamp when earned (undefined if not earned) */
  earnedAt?: number;
  /** Whether this badge was recently earned (for animations) */
  isNew?: boolean;
  /** Whether this badge is from a previous version and no longer available */
  isLegacy?: boolean;
}

// ============================================================================
// PROGRESS TYPES
// ============================================================================

/**
 * User's learning progress stored in localStorage/Grafana storage
 */
export interface LearningProgress {
  /** Array of completed guide IDs */
  completedGuides: string[];
  /** Array of earned badge IDs with timestamps */
  earnedBadges: EarnedBadgeRecord[];
  /** Current streak in days */
  streakDays: number;
  /** Last activity date in ISO format (YYYY-MM-DD) */
  lastActivityDate: string;
  /** Badge IDs that were recently earned (for showing celebration) */
  pendingCelebrations: string[];
}

/**
 * Record of an earned badge with timestamp
 */
export interface EarnedBadgeRecord {
  /** Badge ID */
  id: string;
  /** Timestamp when earned */
  earnedAt: number;
}

/**
 * Default/initial learning progress state
 */
export const DEFAULT_LEARNING_PROGRESS: LearningProgress = {
  completedGuides: [],
  earnedBadges: [],
  streakDays: 0,
  lastActivityDate: '',
  pendingCelebrations: [],
};

// ============================================================================
// COMPONENT PROP TYPES
// ============================================================================

/** Assignment progress comes from server completion evidence; absent evidence is marked unavailable. */
export interface ResolvedAssignment {
  targetId: string;
  targetSource?: string;
  title: string;
  /** The manifest track this assignment targets; unset for a Foundations assignment or a track the manifest does not declare. */
  trackId?: string;
  trackLabel?: string;
  assignedBy?: string;
  assignedAt?: string;
  dueAt?: string;
  /** True when `dueAt` is in the past and the obligation isn't satisfied. */
  overdue: boolean;
  /** Wire `satisfied` from GET /assignments/my. */
  satisfied: boolean;
  guides?: AssignmentEntryWire['guides'];
  progress: number;
  progressUnavailable?: boolean;
}

/**
 * Props for the LearningPathCard component
 */
export interface LearningPathCardProps {
  /** The learning path to display */
  path: LearningPath;
  /** Guides with completion status */
  guides: PathGuide[];
  /** Completion percentage (0-100) */
  progress: number;
  completion?: PathCompletionCounts;
  /** Whether this path is fully completed */
  isCompleted: boolean;
  /** Callback when user clicks to continue/start the path */
  onContinue: (guideId: string, pathId: string) => void;
  /** Callback when user clicks to reset the path (optional) */
  onReset?: (pathId: string) => void;
  /**
   * Callback to reset local completion for specific guides before continuing
   * an assignment whose own guide list disagrees with local storage
   * (optional — only meaningful when `assignment` is present).
   */
  onResetGuides?: (pathId: string, guides: ReadonlyArray<Pick<PathGuide, 'id' | 'url'>>) => Promise<void>;
  /** A launch from THIS card is being prepared (fetch + classify) */
  isLaunching?: boolean;
  /** Any launch is in flight — continue is disabled so clicks aren't silently dropped */
  launchDisabled?: boolean;
  /** Outstanding assignment for this path, if any. */
  assignment?: ResolvedAssignment;
}

/**
 * Props for the ProgressRing component
 */
export interface ProgressRingProps {
  /** Progress percentage (0-100) */
  progress: number;
  /** Size in pixels */
  size?: number;
  /** Stroke width in pixels */
  strokeWidth?: number;
  /** Whether the path is completed */
  isCompleted?: boolean;
  /** Whether to show percentage text */
  showPercentage?: boolean;
  /**
   * Accessible label scoping what this ring's percentage measures. The ring
   * itself is a bare number with no visible caption, so on a surface that can
   * show more than one sequence's progress (e.g. the cover page's Path
   * Tracks tabs — COMPLETION-MODEL.md's track-is-presentation-only decision)
   * an unscoped ring risks reading as overall path completion when it is
   * really "progress through the active sequence." Omit it where only one
   * sequence can ever be shown.
   */
  ariaLabel?: string;
}

/**
 * Props for the BadgeUnlockedToast component
 */
export interface BadgeUnlockedToastProps {
  /** The badge that was unlocked */
  badge: Badge;
  /** Callback when toast is dismissed */
  onDismiss: () => void;
  /** Number of additional badges waiting in queue (optional) */
  queueCount?: number;
}

// ============================================================================
// HOOK RETURN TYPES
// ============================================================================

/**
 * Return type for the useLearningPaths hook
 */
export interface UseLearningPathsReturn {
  /** Available learning paths (filtered by platform) */
  paths: LearningPath[];
  /** All available badges */
  allBadges: Badge[];
  /** Badges with earned state */
  badgesWithStatus: EarnedBadge[];
  /** Current learning progress */
  progress: LearningProgress;
  /** Get guides for a specific path with completion status */
  getPathGuides: (pathId: string, selectedPath?: LearningPath) => PathGuide[];
  /** Get completion percentage for a path */
  getPathProgress: (pathId: string, selectedPath?: LearningPath) => number;
  /** Progress and completion counts for the same path sequence */
  getPathProgressRollup: (pathId: string, selectedPath?: LearningPath) => PathProgressRollup;
  /** Check if a path is completed */
  isPathCompleted: (pathId: string, selectedPath?: LearningPath) => boolean;
  /**
   * Resolve the per-guide URL for a (guideId, pathId) pair.
   * Returns undefined when no URL is known (e.g. bundled guide, or dynamic
   * data has not loaded yet) so callers can fall back appropriately.
   */
  getGuideUrlForPath: (guideId: string, pathId: string, selectedPath?: LearningPath) => string | undefined;
  /** Mark a guide as completed (triggers badge checks) */
  markGuideCompleted: (guideId: string) => Promise<void>;
  /** Reset a path's progress (clears guides, interactive steps, keeps badges) */
  resetPath: (pathId: string) => Promise<void>;
  /** Clears local completion for the given guides only; never touches the path's cover-level record. */
  resetPathGuides: (
    pathId: string,
    guides: ReadonlyArray<Pick<PathGuide, 'id' | 'url'>>,
    selectedPath?: LearningPath | null
  ) => Promise<void>;
  /** Dismiss a pending celebration */
  dismissCelebration: (badgeId: string) => Promise<void>;
  /** Current streak display info */
  streakInfo: StreakInfo;
  /** Loading state */
  isLoading: boolean;
  /** Whether dynamic guide data is still being fetched for URL-based paths */
  isDynamicLoading: boolean;
}

/**
 * Streak information for display
 */
export interface StreakInfo {
  /** Current streak in days */
  days: number;
  /** Whether user has been active today */
  isActiveToday: boolean;
  /** Whether the streak is at risk (no activity yesterday) */
  isAtRisk: boolean;
}
