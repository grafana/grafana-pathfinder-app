import { z } from 'zod';
import { isAllowedContentUrl } from '../security';
import { packageIdSchema } from '../types/package.schema';
import { RuntimeManifestJsonObjectSchema } from './runtime-manifest';
import { GuideStatsSummarySchema } from '../types/guide-stats.schema';
import { getManifestMemberIds, getManifestTracks, type RepositoryJson } from '../types/package.types';
import type {
  CatalogFilters,
  CatalogPackage,
  EligibleCatalogEntry,
  LibraryFilters,
  LibraryGuide,
} from '../types/package-catalog.types';
import type { LearningPath, GuideMetadataEntry } from '../types/learning-paths.types';
import type { CustomGuideRepositoryEntry } from './custom-guide-repository-client';
import type { PrivateGuideEntry } from './private-guide-client';
import { buildPackageFileUrl, type PackageRecommendationsResponse } from './package-recommendations-client';
import { GUIDE_STATS_VERSION } from './guide-stats/summary';
import { catalogTopic } from './catalog-discovery';

const EXCLUDED_BUNDLED_IDS = new Set(['e2e-framework-test', 'json-guide-demo']);

function displayText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function positiveMinutes(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function activityCount(stats: unknown): number | undefined {
  const parsed = GuideStatsSummarySchema.safeParse(stats);
  return parsed.success && parsed.data.version === GUIDE_STATS_VERSION ? parsed.data.completableBlockCount : undefined;
}

const ORGANIZATION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/;

const isPublicId = (id: string) => packageIdSchema.safeParse(id).success;

function members(manifest?: Record<string, unknown>, isValidId = isPublicId): string[] | undefined {
  if (!Array.isArray(manifest?.milestones)) {
    return undefined;
  }
  const ids = manifest.milestones.filter((id): id is string => typeof id === 'string' && isValidId(id));
  return ids.length === manifest.milestones.length ? ids : undefined;
}

export function bundledCatalog(
  repository: RepositoryJson,
  guideMetadata: Record<string, GuideMetadataEntry>
): CatalogPackage[] {
  return Object.entries(repository)
    .filter(([id, entry]) => !EXCLUDED_BUNDLED_IDS.has(id) && entry.category !== 'testing')
    .map(([id, entry]) => ({
      key: `bundled:${id}`,
      id,
      title: displayText(entry.title) || id,
      description: entry.description,
      format: entry.type === 'guide' ? 'guide' : 'path',
      source: 'grafana',
      category: entry.category,
      targeting: entry.targeting,
      url: `bundled:${id}/content.json`,
      estimatedMinutes: positiveMinutes(entry.estimatedMinutes) ?? positiveMinutes(guideMetadata[id]?.estimatedMinutes),
      activityCount: activityCount(entry.stats),
      memberIds: members(entry),
      packageInfo: {
        packageId: id,
        packageManifest: { ...entry, id, repository: 'bundled' },
        repository: 'bundled',
      },
    }));
}

export function onlineCatalog(response: PackageRecommendationsResponse): CatalogPackage[] {
  return response.packages.flatMap((entry) => {
    if (!packageIdSchema.safeParse(entry.id).success) {
      return [];
    }
    const url = buildPackageFileUrl(response.baseUrl, entry.path, 'content.json');
    if (!isAllowedContentUrl(url)) {
      return [];
    }
    const parsed = RuntimeManifestJsonObjectSchema.safeParse(entry.manifest);
    const manifest = parsed.success ? parsed.data : undefined;
    if (EXCLUDED_BUNDLED_IDS.has(entry.id) || manifest?.category === 'testing') {
      return [];
    }
    const type = manifest?.type ?? entry.type ?? 'guide';
    if (type !== 'guide' && type !== 'path' && type !== 'journey') {
      return [];
    }
    return [
      {
        key: `online-cdn:${entry.id}`,
        id: entry.id,
        title: displayText(entry.title) || entry.id,
        description: displayText(entry.description) ?? manifest?.description,
        format: type === 'guide' ? ('guide' as const) : ('path' as const),
        source: 'grafana' as const,
        category: manifest?.category,
        targeting: entry.targeting ? { match: { ...entry.targeting.match } } : manifest?.targeting,
        url,
        estimatedMinutes: positiveMinutes(manifest?.estimatedMinutes),
        activityCount: activityCount(manifest?.stats),
        memberIds: members(manifest),
        packageInfo: manifest
          ? {
              packageId: entry.id,
              packageManifest: { ...manifest, id: entry.id },
              repository: 'online-cdn',
            }
          : undefined,
      },
    ];
  });
}

const eligibleCatalogEntrySchema = z.object({
  id: packageIdSchema,
  title: z.string().min(1),
  contentUrl: z.string().refine(isAllowedContentUrl),
  manifestUrl: z.string().refine(isAllowedContentUrl),
  repository: z.string().min(1),
  manifest: RuntimeManifestJsonObjectSchema.refine(
    (manifest) =>
      getManifestTracks(manifest).length === (manifest.tracks?.length ?? 0) &&
      [...(manifest.milestones ?? []), ...(manifest.tracks ?? []).flatMap((track) => track.guides)].every(isPublicId)
  ),
}) satisfies z.ZodType<EligibleCatalogEntry>;

export function eligibleCatalog(entries: unknown[]): CatalogPackage[] {
  return entries.flatMap((candidate) => {
    const parsed = eligibleCatalogEntrySchema.safeParse(candidate);
    if (!parsed.success) {
      return [];
    }
    const entry = parsed.data;
    const manifest = entry.manifest;
    if (EXCLUDED_BUNDLED_IDS.has(entry.id) || manifest.category === 'testing') {
      return [];
    }
    return [
      {
        key: `${entry.repository}:${entry.id}`,
        id: entry.id,
        title: entry.title,
        description: manifest.description,
        format: manifest.type === 'guide' ? ('guide' as const) : ('path' as const),
        source: 'grafana' as const,
        category: manifest.category,
        url: entry.contentUrl,
        estimatedMinutes: positiveMinutes(manifest.estimatedMinutes),
        activityCount: activityCount(manifest.stats),
        memberIds: members(manifest),
        packageInfo: {
          packageId: entry.id,
          packageManifest: { ...manifest, id: entry.id },
          repository: entry.repository,
        },
      },
    ];
  });
}

export function eligibleDiscoveryCatalog(
  bundled: CatalogPackage[],
  online: CatalogPackage[],
  curated: CatalogPackage[]
): CatalogPackage[] {
  const onlineIds = new Set(online.map((item) => item.id));
  const byId = new Map<string, CatalogPackage>();
  for (const item of [...online, ...curated]) {
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  const isEligible = (id: string, ancestors: Set<string> = new Set()): boolean => {
    const item = byId.get(id);
    if (!item || ancestors.has(id) || (!onlineIds.has(id) && !item.memberIds?.length)) {
      return false;
    }
    ancestors.add(id);
    const eligible = hasEligibleMembers(item, ancestors);
    ancestors.delete(id);
    return eligible;
  };
  const hasEligibleMembers = (item: CatalogPackage, ancestors: Set<string> = new Set()) =>
    [...(item.memberIds ?? []), ...getManifestMemberIds(item.packageInfo?.packageManifest)].every((id) =>
      isEligible(id, ancestors)
    );
  return mergeCatalog(
    bundled.filter((item) => isEligible(item.id) && hasEligibleMembers(item)),
    online.filter((item) => isEligible(item.id)),
    curated.filter((item) => isEligible(item.id) && hasEligibleMembers(item))
  );
}

export function organizationCatalog(entries: CustomGuideRepositoryEntry[]): CatalogPackage[] {
  const published = entries.filter(
    (entry) => entry.status === 'published' && typeof entry.id === 'string' && ORGANIZATION_ID.test(entry.id)
  );
  const publishedIds = new Set(published.map((entry) => entry.id));
  return published.map((entry) => {
    const manifest = { ...entry.manifest, id: entry.id, repository: 'app-platform' };
    const isPath = manifest.type === 'path' || manifest.type === 'journey';
    return {
      key: `app-platform:${entry.id}`,
      id: entry.id,
      title: displayText(entry.title) || entry.id,
      description: displayText(entry.manifest?.description),
      format: isPath ? 'path' : 'guide',
      source: 'organization',
      category: displayText(entry.manifest?.category),
      url: `backend-guide:${entry.id}`,
      memberIds: members(manifest, (id) => ORGANIZATION_ID.test(id)),
      ...(isPath && { publishedMemberIds: getManifestMemberIds(manifest).filter((id) => publishedIds.has(id)) }),
      packageInfo: { packageId: entry.id, packageManifest: manifest, repository: 'app-platform' },
    };
  });
}

// Applied here, not in `catalogTopic`: Explore searches and links by these ids.
const SAME_LABEL_TOPICS = new Map([
  ['loki', 'logs'],
  ['metric', 'metrics'],
  ['other', 'uncategorized'],
]);

/** Unlike `organizationCatalog`, keeps every stored guide: an author has to reach a draft or a bad id to fix it. */
export function libraryCatalog(entries: CustomGuideRepositoryEntry[]): LibraryGuide[] {
  return entries.map((entry) => {
    const id = entry.id || entry.name;
    const title = displayText(entry.title) || entry.name;
    const category = displayText(entry.manifest?.category);
    const type = entry.manifest?.type;
    const topic = catalogTopic({ id, title, category });
    return {
      key: `app-platform:${entry.name}`,
      id,
      title,
      description: displayText(entry.manifest?.description),
      format: type === 'path' || type === 'journey' ? 'path' : 'guide',
      source: 'organization',
      category,
      url: `backend-guide:${id}`,
      resourceName: entry.name,
      status: entry.status === 'published' ? 'published' : 'draft',
      topic: SAME_LABEL_TOPICS.get(topic) ?? topic,
      creationTimestamp: entry.creationTimestamp,
    };
  });
}

export function privateGuideCatalog(entries: PrivateGuideEntry[]): CatalogPackage[] {
  return entries.map((entry) => ({
    key: `private-cdn:${entry.id}`,
    id: entry.id,
    title: entry.title,
    format: 'guide',
    source: 'private-cdn',
    url: `private-cdn:${entry.id}`,
  }));
}

export function curatedCatalog(paths: LearningPath[]): CatalogPackage[] {
  return paths
    .filter((path) => !path.isPrivate)
    .map((path) => ({
      key: `curated:${path.id}`,
      id: path.id,
      title: path.title,
      description: path.description,
      format: 'path',
      source: 'grafana',
      url: path.url || '',
      estimatedMinutes: positiveMinutes(path.estimatedMinutes),
      memberIds: path.url ? undefined : path.guides,
      curatedPath: path,
    }));
}

export function mergeCatalog(...sources: CatalogPackage[][]): CatalogPackage[] {
  const seen = new Set<string>();
  return sources.flat().filter((item) => {
    const identity = `${item.source}:${item.id}`;
    if (seen.has(identity)) {
      return false;
    }
    seen.add(identity);
    return true;
  });
}

export function withoutPathMembers(items: CatalogPackage[]): CatalogPackage[] {
  const members = new Set(
    items.flatMap((item) =>
      item.format === 'path'
        ? [...(item.memberIds ?? []), ...getManifestMemberIds(item.packageInfo?.packageManifest)].map(
            (id) => `${item.source}:${id}`
          )
        : []
    )
  );
  return items.filter((item) => item.format === 'path' || !members.has(`${item.source}:${item.id}`));
}

export function filterCatalog<T extends CatalogPackage>(
  items: T[],
  filters: CatalogFilters,
  extraText: (item: T) => string[] = () => []
): T[] {
  const query = filters.query.trim().toLocaleLowerCase();
  const tokens = query.split(/\s+/).filter(Boolean);
  const rank = (item: CatalogPackage) => {
    const title = item.title.toLocaleLowerCase();
    return title === query ? 0 : tokens.every((token) => title.includes(token)) ? 1 : 2;
  };
  return items
    .filter((item) => {
      const haystack = [item.title, item.description, item.category, ...extraText(item)]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase();
      return (
        (filters.format === 'all' || item.format === filters.format) &&
        (filters.source === 'all' ||
          item.source === filters.source ||
          (filters.source === 'organization' && item.source === 'private-cdn')) &&
        (filters.category === 'all' || (item.category || 'uncategorized') === filters.category) &&
        tokens.every((token) => haystack.includes(token))
      );
    })
    .sort((a, b) => (query ? rank(a) - rank(b) : 0) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key));
}

export function filterLibrary(
  guides: LibraryGuide[],
  { query, format, topic, status }: LibraryFilters
): LibraryGuide[] {
  const candidates = guides.filter(
    (guide) => (status === 'all' || guide.status === status) && (!topic || guide.topic === topic)
  );
  return filterCatalog(candidates, { query, format, source: 'all', category: 'all' }, (guide) => [
    guide.topic === 'uncategorized' ? '' : guide.topic,
    guide.resourceName,
  ]);
}
