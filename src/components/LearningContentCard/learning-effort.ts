import { t } from '@grafana/i18n';
import { GuideStatsSummarySchema } from '../../types/guide-stats.schema';
import { GUIDE_STATS_VERSION } from '../../lib/guide-stats/summary';
import { getManifestMilestoneIds, getManifestTracks } from '../../types/package.types';
import type { CatalogPackage } from '../../types/package-catalog.types';

export function learningEffort(
  manifest: Record<string, unknown> | undefined,
  kind: 'guide' | 'path' | 'docs',
  availableModuleCount?: number
): string {
  const stats = GuideStatsSummarySchema.safeParse(manifest?.stats);
  const minutes = manifest?.estimatedMinutes;
  return [
    kind === 'path' && availableModuleCount !== undefined
      ? moduleCountText(availableModuleCount)
      : kind === 'guide' &&
          stats.success &&
          stats.data.version === GUIDE_STATS_VERSION &&
          stats.data.completableBlockCount > 0
        ? t('learningCard.activities', '{{count}} activities', { count: stats.data.completableBlockCount })
        : undefined,
    typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0
      ? t('learningCard.time', 'About {{minutes}} min', { minutes })
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

type PathModuleManifest = { milestones?: unknown; tracks?: unknown };

function manifestModuleIds(manifest?: PathModuleManifest, trackId?: string): string[] | undefined {
  const tracks = getManifestTracks(manifest);
  const defaultIds = getManifestMilestoneIds(manifest);
  return (
    tracks.find((track) => track.trackId === trackId)?.guides ??
    (defaultIds.length ? defaultIds : tracks[0]?.guides) ??
    (Array.isArray(manifest?.milestones) ? defaultIds : undefined)
  );
}

export function availablePathModuleCount(
  manifest: PathModuleManifest | undefined,
  availableIds: readonly string[],
  trackId?: string
): number {
  const sequence = manifestModuleIds(manifest, trackId);
  return sequence ? sequence.filter((id) => availableIds.includes(id)).length : availableIds.length;
}

export function catalogModuleCountText(item: CatalogPackage, catalog: readonly CatalogPackage[]): string | undefined {
  if (item.format !== 'path') {
    return undefined;
  }
  const { curatedPath, packageInfo, publishedMemberIds } = item;
  const manifest = packageInfo?.packageManifest ?? curatedPath?.manifest;
  const trackId = packageInfo?.trackId;
  const availableIds =
    publishedMemberIds ??
    (curatedPath && (curatedPath.isPrivate || !curatedPath.url || curatedPath.guides.length)
      ? curatedPath.guides
      : undefined);
  if (availableIds) {
    return moduleCountText(availablePathModuleCount(manifest, availableIds, trackId));
  }
  const sequence = manifestModuleIds(manifest, trackId) ?? item.memberIds;
  if (sequence?.every((id) => catalog.some((entry) => entry.source === item.source && entry.id === id))) {
    return moduleCountText(sequence.length);
  }
  return undefined;
}

export function moduleCountText(count: number): string {
  return count === 1
    ? t('learningCard.oneModule', '1 module')
    : t('learningCard.modules', '{{count}} modules', { count });
}
