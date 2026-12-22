import type { PackageOpenInfo } from './content-panel.types';
import type { LearningPath } from './learning-paths.types';
import type { GuideTargeting } from './package.types';

export interface CatalogPackage {
  key: string;
  id: string;
  title: string;
  description?: string;
  format: 'guide' | 'path';
  source: 'grafana' | 'organization' | 'private-cdn';
  category?: string;
  targeting?: GuideTargeting;
  url: string;
  estimatedMinutes?: number;
  activityCount?: number;
  memberIds?: string[];
  /** Members confirmed published by the organization catalog. */
  publishedMemberIds?: string[];
  packageInfo?: PackageOpenInfo;
  curatedPath?: LearningPath;
}

export interface EligibleCatalogEntry {
  id: string;
  title: string;
  contentUrl: string;
  manifestUrl: string;
  repository: string;
  manifest: Record<string, unknown>;
}

export interface CatalogFilters {
  query: string;
  format: 'all' | 'guide' | 'path';
  source: 'all' | 'grafana' | 'organization';
  category: string;
}

/** A private guide as the block editor library lists it: drafts included, addressed by resource name. */
export interface LibraryGuide extends CatalogPackage {
  /** `metadata.name`, which can differ from `id` and is what load and delete act on. */
  resourceName: string;
  status: 'draft' | 'published';
  topic: string;
  creationTimestamp?: string;
}

export interface LibraryFilters extends Pick<CatalogFilters, 'query' | 'format'> {
  /** Empty for every topic: any other value, 'all' included, can be a category an author typed. */
  topic: string;
  status: 'all' | LibraryGuide['status'];
}

export interface CatalogViewState extends CatalogFilters {
  mode: 'explore' | 'all';
  expandedKeys: string[];
  scrollTop: number;
  visibleCount: number;
  focusKey: string | null;
}

export const CATALOG_BATCH_SIZE = 24;

export const EMPTY_CATALOG_VIEW: CatalogViewState = {
  mode: 'explore',
  query: '',
  format: 'all',
  source: 'all',
  category: 'all',
  expandedKeys: [],
  scrollTop: 0,
  visibleCount: CATALOG_BATCH_SIZE,
  focusKey: null,
};
