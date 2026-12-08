/**
 * Context engine type definitions
 * Types for the context-aware recommendation system
 *
 * Re-exported from src/context-engine/context.types.ts for centralized access
 */

import type { PackageOpenInfo } from './content-panel.types';
import type { RecommendCompletionsWire } from './recommender-completions.schema';

export interface DataSource {
  id: number;
  uid: string;
  name: string;
  type: string;
  url?: string;
  isDefault?: boolean;
  access?: string;
}

export interface Plugin {
  id: string;
  name: string;
  type: string;
  info: {
    description: string;
    version: string;
  };
  enabled: boolean;
  pinned: boolean;
}

export interface DashboardSearchResult {
  id: number;
  uid: string;
  orgId: number;
  title: string;
  uri: string;
  url: string;
  slug: string;
  type: string;
  tags: string[];
  isStarred: boolean;
  sortMeta: number;
  isDeleted: boolean;
}

export interface DashboardInfo {
  id?: number;
  title?: string;
  uid?: string;
  tags?: string[];
  folderId?: number;
  folderTitle?: string;
}

/** Resolved metadata for a package navigation link (recommends/suggests). */
export interface ResolvedNavLink {
  packageId: string;
  title: string;
  contentUrl: string;
  manifest?: Record<string, unknown>;
  /** Resolved source repository, carried so a nav-opened package keys its
   *  durable completion on the true source rather than the manifest default. */
  repository?: string;
}

export interface RecommendationRelevance {
  version: 1;
  tier: number;
  taskSignals: number;
  urlSpecificity: number;
  environmentSignals: number;
}

export interface Recommendation {
  relevance?: RecommendationRelevance;
  matchedCriteria?: string[];
  missingCriteria?: string[];
  placement?: 'suggestion' | 'experiment';
  editorialFeatured?: boolean;
  groupTitle?: string;
  // Primary path of the spotlight that featured this item; analytics only, never displayed.
  spotlightPath?: string;
  title: string;
  url: string;
  type?: 'learning-journey' | 'docs-page' | 'interactive' | 'package';
  matchAccuracy?: number; // Scale of 0 to 1, where 1 = 100% accurate match
  milestones?: any[]; // Import from docs-fetcher if needed
  totalSteps?: number;
  isLoadingSteps?: boolean;
  stepsExpanded?: boolean;
  summary?: string;
  summaryExpanded?: boolean;
  completionPercentage?: number;

  /** CDN URL for the package's content.json (package-backed recommendations only) */
  contentUrl?: string;
  /** CDN URL for the package's manifest.json (package-backed recommendations only) */
  manifestUrl?: string;
  /** Repository that provided the package resolution (package-backed only) */
  repository?: string;
  /** Package manifest metadata from v1 response (package-backed only) */
  manifest?: Record<string, unknown>;

  /** Pre-resolved manifest.recommends nav links (package-backed only) */
  resolvedRecommends?: ResolvedNavLink[];
  /** Pre-resolved manifest.suggests nav links (package-backed only) */
  resolvedSuggests?: ResolvedNavLink[];

  /** Raw package IDs from manifest.recommends, deferred until summary expand */
  pendingRecommendIds?: string[];
  /** Raw package IDs from manifest.suggests, deferred until summary expand */
  pendingSuggestIds?: string[];
  /** Raw milestone package IDs from manifest.milestones, deferred until summary expand */
  pendingMilestoneIds?: string[];
  /** Path slug for milestone website URL building, stored alongside pendingMilestoneIds */
  pendingPathSlug?: string;
  /** True while nav links or milestones are being lazily resolved */
  isResolvingDeferred?: boolean;

  [key: string]: any;
}

export interface ContextData {
  currentPath: string;
  currentUrl: string;
  pathSegments: string[];
  dataSources: DataSource[];
  dashboardInfo: DashboardInfo | null;
  recommendations: Recommendation[];
  featuredRecommendations: Recommendation[];
  tags: string[];
  isLoading: boolean;
  recommendationsError: string | null;
  recommendationsErrorType: 'unavailable' | 'rate-limit' | 'other' | null;
  usingFallbackRecommendations: boolean;
  visualizationType: string | null;
  grafanaVersion: string;
  theme: string;
  timestamp: string;
  searchParams: Record<string, string>;
  platform: string; // 'oss' or 'cloud'
}

export interface ContextPayload {
  path: string;
  datasources: string[];
  tags: string[];
  user_id: string;
  user_email: string;
  user_role: string;
  platform: string;
  source?: string; // Cloud instance source
  language?: string; // User's preferred language/locale
  completions?: RecommendCompletionsWire;
}

export interface RecommenderResponse {
  recommendations: Recommendation[];
  featured?: Recommendation[];
}

export interface BundledInteractive {
  id: string;
  title: string;
  summary: string;
  filename: string;
  exportName: string;
  requiresEditor?: boolean;
  url: string | string[]; // Can be single URL or array of URLs
  targetPlatform?: 'oss' | 'cloud'; // Optional: filter by platform (defaults to both if not specified)
}

export interface BundledInteractivesIndex {
  interactives: BundledInteractive[];
}

// Hook types (re-exported from hooks.types.ts for convenience)
export interface UseContextPanelOptions {
  onOpenLearningJourney?: (url: string, title: string) => void;
  onOpenDocsPage?: (url: string, title: string, packageInfo?: PackageOpenInfo) => void;
}

export interface UseContextPanelReturn {
  contextData: ContextData;
  isLoadingRecommendations: boolean;
  hasFetchedRecommendations: boolean;

  // Actions
  refreshContext: () => void;
  refreshRecommendations: () => void;
  openLearningJourney: (url: string, title: string) => void;
  openDocsPage: (url: string, title: string, packageInfo?: PackageOpenInfo) => void;
  toggleSummaryExpansion: (recommendationUrl: string) => void;
  navigateToPath: (path: string) => void;
}
