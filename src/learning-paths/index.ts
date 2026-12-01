/**
 * Learning Paths Module
 *
 * Exports for the gamified learning system with structured paths,
 * progress tracking, and badges.
 */

// Main hook
export { useLearningPaths, useGuideCompletion } from './learning-paths.hook';
export { pathSequences } from './path-sequences';

// Discover More (external package index)
export { useDiscoverMore, toDiscoverMoreItem } from './useDiscoverMore';
export type { DiscoverMoreItem, UseDiscoverMoreReturn } from './useDiscoverMore';

// Badge utilities
export { getCourseCompletionBadges } from './course-badges';
export {
  BADGES,
  getBadgesToAward,
  getBadgeById,
  getBadgesByTriggerType,
  getBadgeForPath,
  getEarnedBadgeCount,
  getTotalBadgeCount,
  sortBadgesForDisplay,
} from './badges';

// Streak utilities
export {
  getTodayDateString,
  getYesterdayDateString,
  calculateUpdatedStreak,
  getStreakInfo,
  shouldShowStreak,
  getStreakMessage,
  STREAK_MILESTONES,
  checkStreakMilestone,
  getNextMilestone,
  getMilestoneProgress,
} from './streak-tracker';

// Path data (runtime platform selection)
export { findPathByUrl, getPathsData, matchesPathUrl } from './paths-data';
export type { PathsDataSet } from './paths-data';

// Guide-completion coordinator (badge eval + analytics + event dispatch)
export { markGuideCompleted } from './badge-coordinator';

// Self-register this engine's implementation of the Tier 1 guide-completion
// bridge so docs-retrieval can reach it without a lateral Tier 2 import.
import { registerGuideCompletionBridge } from '../lib/guide-completion-bridge';
import { awardBadge as awardBadgeImpl, markGuideCompleted as markGuideCompletedImpl } from './badge-coordinator';
import { findPathByUrl as findPathByUrlImpl } from './paths-data';

registerGuideCompletionBridge({
  markGuideCompleted: markGuideCompletedImpl,
  awardBadge: awardBadgeImpl,
  findPathByUrl: findPathByUrlImpl,
});
// Path Assignments
export { useMyAssignments } from './useMyAssignments';
export {
  daysUntilDue,
  compareDueAt,
  compareResolvedAssignments,
  formatDueDate,
  getDueStatus,
  getAssignmentGuideState,
  getPathAssignment,
} from './assignments-core';
export type { DueStatus } from './assignments-core';
export type { ResolvedAssignment } from '../types/learning-paths.types';
export { markCurrentGuide } from './mark-current-guide';

export { selectHubResume, selectHubStats } from './hub-learning';
export type { HubLearningDeps, HubResume, HubStats, HubDue } from './hub-learning';

export { usePackageCatalog } from './package-catalog.hook';

export { useCatalogProgress } from './catalog-progress.hook';
export type { CatalogProgress } from './catalog-progress.hook';

export { catalogIdentity, pathCatalogIdentities, selectContinueLearning } from './catalog-learning-core';

export { selectLearningPathEntries, selectPathAssignmentEntries } from './learning-path-entries';
export type { LearningPathEntry } from './learning-path-entries';

export { selectGuideAssignmentEntries } from './guide-assignment-entries';
