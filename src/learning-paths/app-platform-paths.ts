/**
 * App Platform Learning Paths Adapter
 *
 * Synthesizes LearningPath-shaped entries from the App Platform custom-guide
 * catalogue (pkg/provider/catalogue.go) so private paths/journeys
 * appear on the My Learning homepage at runtime, alongside the bundled
 * paths.json/paths-cloud.json scaffold.
 *
 * An adapter, not a LearningPath type extension — the smaller MVP-shaped
 * change (RFC CUSTOM-GUIDE-PACKAGES.md §11.5); the type-extension path is the
 * L3-ready alternative, deferred until nested journeys are in scope.
 *
 * Member guide IDs are used as-is for `LearningPath.guides` — these are bare
 * package IDs (e.g. `fe-alerting-01`). Completions are keyed under the same bare
 * id because `getMilestoneSlug` strips the `backend-guide:` scheme off the
 * member's launch URL before recording (learning-journey-helpers.ts), so
 * progress calculation (`completedGuides.includes(guideId)`) matches with no
 * extra glue.
 *
 * @coupling Client: fetchCustomGuideRepository in lib/custom-guide-repository-client.ts
 */
import { fetchCustomGuideRepository } from '../lib/custom-guide-repository-client';
import { getManifestMemberIds } from '../types/package.types';
import type { LearningPath, GuideMetadataEntry } from '../types/learning-paths.types';
import { toBackendGuideUrl } from '../constants/backend-guide';

export interface AppPlatformPathsResult {
  paths: LearningPath[];
  guideMetadata: Record<string, GuideMetadataEntry>;
}

const EMPTY_RESULT: AppPlatformPathsResult = { paths: [], guideMetadata: Object.create(null) };

/**
 * Fetches the namespace's custom-guide catalogue and splits it into
 * path/journey entries (shown as My Learning cards) and a guide-ID -> title/url
 * lookup covering every published guide (path members included), so
 * `resolveGuideMetadata` can resolve member titles/URLs without a second
 * round-trip.
 */
export async function fetchAppPlatformLearningPaths(namespace: string): Promise<AppPlatformPathsResult> {
  if (!namespace) {
    return EMPTY_RESULT;
  }

  const entries = await fetchCustomGuideRepository(namespace);
  const published = entries.filter((entry) => entry.status === 'published');
  if (published.length === 0) {
    return EMPTY_RESULT;
  }

  // Null-prototype: ids are CR-authored, so `constructor`/`toString`/`__proto__`
  // must not resolve through Object.prototype in the membership gate below.
  const guideMetadata: Record<string, GuideMetadataEntry> = Object.create(null);
  for (const entry of published) {
    guideMetadata[entry.id] = {
      title: entry.title || entry.id,
      estimatedMinutes: 5,
      url: toBackendGuideUrl(entry.id),
    };
  }

  const paths: LearningPath[] = published
    .filter((entry) => entry.manifest?.type === 'path' || entry.manifest?.type === 'journey')
    .map((entry) => ({
      id: entry.id,
      // Prefer the entry title; fall back to the manifest description only when
      // a title is absent, so a path with both set doesn't render its whole
      // description sentence as the card heading (and repeat it below).
      title: entry.title || entry.manifest?.description || entry.id,
      description: entry.manifest?.description || '',
      // Only members that resolved to published metadata — a draft member listed
      // in a published path's manifest must not leak into My Learning (it has no
      // guideMetadata entry, so it would render titled by its raw id and inflate
      // the denominator). Matches the resolver's published-only gate.
      guides: getManifestMemberIds(entry.manifest).filter((id) => Object.hasOwn(guideMetadata, id)),
      badgeId: '',
      isPrivate: true,
      // Carried so the My Learning launch can render members with milestone
      // chrome (packageInfo) rather than as standalone guides.
      manifest: entry.manifest as unknown as Record<string, unknown> | undefined,
    }));

  return { paths, guideMetadata };
}
