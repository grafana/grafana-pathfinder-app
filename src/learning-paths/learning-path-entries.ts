import type { AssignmentEntry } from '../lib/assignments-client';
import {
  assignmentCompletionCounts,
  assignmentProgress,
  buildResolvedAssignment,
  findAssignedTrack,
  getPathAssignment,
} from './assignments-core';
import type { CatalogPackage } from '../types/package-catalog.types';
import type {
  LearningPath,
  PathCompletionCounts,
  PathGuide,
  ResolvedAssignment,
  UseLearningPathsReturn,
} from '../types/learning-paths.types';
import type { CatalogProgress } from './catalog-progress.hook';
import { catalogIdentity } from './catalog-learning-core';
import { catalogTopic } from '../lib/catalog-discovery';
import { pathSequences } from './path-sequences';

export interface LearningPathEntry {
  key: string;
  path: LearningPath;
  guides: PathGuide[];
  percent: number;
  completion?: PathCompletionCounts;
  topic?: string;
  assignment?: ResolvedAssignment;
  assignedGuide?: CatalogPackage;
  isGuideAssignment?: boolean;
  assignmentUnavailable?: boolean;
  catalogKey?: string;
  contentSource?: string;
}

export function selectLearningPathEntries({
  paths,
  onlinePaths,
  assignmentByTargetId,
  catalogItems,
  catalogProgress,
  getPathProgressRollup,
  getPathGuides,
  includeCompleted = false,
}: {
  paths: LearningPath[];
  onlinePaths: LearningPath[];
  assignmentByTargetId: Map<string, ResolvedAssignment>;
  catalogItems: CatalogPackage[];
  catalogProgress: Map<string, CatalogProgress>;
  getPathProgressRollup: UseLearningPathsReturn['getPathProgressRollup'];
  getPathGuides: (id: string, selectedPath?: LearningPath) => PathGuide[];
  includeCompleted?: boolean;
}): LearningPathEntry[] {
  const entries = new Map<string, LearningPathEntry>();
  const catalogPaths = new Map<string, CatalogPackage>();
  const catalogGuides = new Map<string, CatalogPackage>();
  const pathProgress = new Map<string, CatalogProgress>();
  for (const item of catalogItems) {
    const key = catalogIdentity(item);
    if (item.format === 'guide') {
      catalogGuides.set(key, item);
    } else {
      if (!catalogPaths.has(key)) {
        catalogPaths.set(key, item);
      }
      const candidate = catalogProgress.get(item.key);
      const current = pathProgress.get(key);
      if (candidate && (!current || candidate.percent > current.percent)) {
        pathProgress.set(key, candidate);
      }
    }
  }

  const knownPaths = [...paths, ...onlinePaths];
  for (const path of knownPaths) {
    const key = `${path.isPrivate ? 'organization' : 'grafana'}:${path.id}`;
    const assignment = getPathAssignment(assignmentByTargetId, path);
    const item = catalogPaths.get(key);
    const local = assignment ? undefined : getPathProgressRollup(path.id, path);
    const catalog = pathProgress.get(key);
    const rollup = catalog && (!local || catalog.percent > local.percent) ? catalog : local;
    const percent = assignment?.progress ?? rollup?.percent ?? 0;
    if (!includeCompleted && percent >= 100 && !(assignment && !assignment.satisfied)) {
      continue;
    }
    const guides = getPathGuides(path.id, path);
    const guideIds = new Set(guides.map((guide) => guide.id));
    const sequences = pathSequences(path);
    const completion = assignment
      ? assignmentCompletionCounts(assignment.progressUnavailable ? undefined : assignment.guides)
      : sequences.length > 0 && sequences.every((ids) => ids.every((id) => guideIds.has(id)))
        ? rollup?.completion
        : undefined;
    entries.set(key, {
      key,
      contentSource: path.isPrivate ? 'app-platform' : onlinePaths.includes(path) ? 'online-cdn' : 'bundled',
      path: { ...path, estimatedMinutes: path.estimatedMinutes ?? item?.estimatedMinutes },
      guides,
      percent,
      completion,
      assignment,
      topic: item ? catalogTopic(item) : undefined,
    });
  }
  for (const [key, item] of catalogPaths) {
    const rollup = pathProgress.get(key);
    if (entries.has(key) || !rollup || rollup.percent <= 0 || (!includeCompleted && rollup.percent >= 100)) {
      continue;
    }
    const members = item.memberIds ?? [];
    entries.set(key, {
      key,
      percent: rollup.percent,
      completion: rollup.completion,
      topic: catalogTopic(item),
      contentSource:
        item.source === 'organization' ? 'app-platform' : item.curatedPath ? 'bundled' : item.key.split(':')[0],
      path: item.curatedPath ?? {
        id: item.id,
        title: item.title,
        description: item.description ?? '',
        estimatedMinutes: item.estimatedMinutes,
        guides: members,
        badgeId: '',
        url: item.url,
        isPrivate: item.source === 'organization',
        manifest: item.packageInfo?.packageManifest,
      },
      guides: members.map((id) => {
        const member = catalogGuides.get(`${item.source}:${id}`);
        return {
          id,
          title: member?.title ?? id,
          description: member?.description,
          completed: (catalogProgress.get(member?.key ?? '')?.percent ?? 0) >= 100,
          isCurrent: false,
        };
      }),
    });
  }
  return [...entries.values()];
}

export function selectPathAssignmentEntries(
  assignments: readonly AssignmentEntry[],
  paths: readonly LearningPathEntry[]
): LearningPathEntry[] {
  return assignments
    .filter((assignment) => assignment.targetType === 'path')
    .map((assignment) => {
      const entry = paths.find(
        (candidate) =>
          candidate.path.id === assignment.targetId &&
          (!assignment.targetSource ||
            (assignment.targetSource === 'interactive-tutorials' ? 'online-cdn' : assignment.targetSource) ===
              (candidate.contentSource ?? (candidate.path.isPrivate ? 'app-platform' : 'bundled')))
      );
      const path = entry?.path ?? {
        id: assignment.targetId,
        title: assignment.targetId,
        description: '',
        guides: [],
        badgeId: '',
        isPrivate: assignment.targetSource === 'app-platform',
      };
      const percent = assignmentProgress(assignment.guides, 0);
      const resolved = buildResolvedAssignment(assignment, path, percent);
      const track = findAssignedTrack(path, assignment.trackId);
      const guides = entry?.guides ?? [];
      const guideIds = assignment.guides?.map((guide) => guide.guideId) ?? track?.guides;
      return {
        ...entry,
        key: JSON.stringify([
          'assignment',
          assignment.targetSource,
          assignment.targetId,
          assignment.ruleId,
          assignment.trackId,
          assignment.assignedAt,
        ]),
        catalogKey: entry?.key,
        path,
        guides: guideIds
          ? guideIds.flatMap((id) => guides.find((guide) => (guide.guideId ?? guide.id) === id) ?? [])
          : guides,
        percent,
        completion: assignmentCompletionCounts(resolved.progressUnavailable ? undefined : resolved.guides),
        assignment: resolved,
        assignmentUnavailable: !entry,
      };
    });
}
