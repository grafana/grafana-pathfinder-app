/**
 * Due-date math and catalogue lookup for assignments.
 * useMyAssignments.ts owns the fetch. Satisfaction is the wire boolean.
 */
import type { AssignmentEntry } from '../lib/assignments-client';
import { getManifestTracks, type ManifestTrack } from '../types/package.types';
import type { LearningPath, PathCompletionCounts, PathGuide, ResolvedAssignment } from '../types/learning-paths.types';
import { markCurrentGuide } from './mark-current-guide';

/** The only target type this destination resolves into a path card. */
export const PATH_ASSIGNMENT_TARGET = 'path';

export function getAssignmentGuideState(guides: PathGuide[], assignmentGuides?: ResolvedAssignment['guides']) {
  if (!assignmentGuides?.length) {
    return { effectiveGuides: guides, mismatchedGuides: [] as PathGuide[] };
  }
  const completedByGuideId = new Map(assignmentGuides.map((guide) => [guide.guideId, guide.completed]));
  return {
    effectiveGuides: markCurrentGuide(
      guides.map((guide) => ({ ...guide, completed: completedByGuideId.get(guide.id) ?? guide.completed }))
    ),
    mismatchedGuides: guides.filter((guide) => guide.completed && completedByGuideId.get(guide.id) === false),
  };
}

export interface ResolvedAssignments {
  items: ResolvedAssignment[];
  /** Path targetIds with no match in the catalogue passed to resolveAssignments. */
  unresolvedTargetIds: string[];
  unresolvedAssignments: AssignmentEntry[];
}

/** Kebab/snake-case id -> Title Case. */
export function formatTrackLabel(id: string): string {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** The manifest track an assignment targets, or undefined when it names none the path's manifest declares. */
export function findAssignedTrack(
  path: Pick<LearningPath, 'manifest'>,
  trackId: string | undefined
): ManifestTrack | undefined {
  if (!trackId || path.manifest?.type !== 'path') {
    return undefined;
  }
  return getManifestTracks(path.manifest).find((track) => track.trackId === trackId);
}

const DAY_MS = 86_400_000;

// One formatter per zone (an empty-string key means the viewer's own zone),
// reused across calls instead of built per lookup.
const dayFormatters = new Map<string, Intl.DateTimeFormat>();

// The calendar day `ms` falls on in `timeZone`, as an integer day number
// (UTC-midnight epoch day) so two zones' days can be subtracted directly.
function localDayNumber(ms: number, timeZone?: string): number {
  const key = timeZone ?? '';
  let formatter = dayFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(key, formatter);
  }
  const parts = formatter.formatToParts(ms);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

// Midnight UTC is how date-only dues are written; read as the calendar date
// as written, independent of zone, so `2026-09-18T00:00:00Z` stays Sept 18 everywhere.
function dueDateParts(dueAt: string): [year: number, monthIndex: number, day: number] | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.\d+)?Z$/.exec(dueAt);
  return match ? [Number(match[1]), Number(match[2]) - 1, Number(match[3])] : undefined;
}

/**
 * Calendar days from today to `dueAt`. Negative = already past. A midnight-UTC
 * `dueAt` means that calendar date in the viewer's local zone; any other
 * instant is due on the local calendar day containing it; overdue starts the
 * following local day, so due-today is never overdue. `timeZone` defaults to
 * the viewer's own zone; it exists so this math can be tested and reasoned
 * about per zone.
 */
export function daysUntilDue(dueAt: string, now: number = Date.now(), timeZone?: string): number | undefined {
  const parts = dueDateParts(dueAt);
  if (parts) {
    return Date.UTC(...parts) / DAY_MS - localDayNumber(now, timeZone);
  }
  const dueMs = Date.parse(dueAt);
  if (!Number.isFinite(dueMs)) {
    return undefined;
  }
  return localDayNumber(dueMs, timeZone) - localDayNumber(now, timeZone);
}

export function formatDueDate(dueAt: string): string {
  const parts = dueDateParts(dueAt);
  const date = parts ? new Date(...parts) : new Date(dueAt);
  if (Number.isNaN(date.getTime())) {
    return dueAt;
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export type DueStatus = { days: number; tone: 'overdue' | 'today' | 'later' };

/** Days until due and display tone, or undefined when there is no parseable due date. */
export function getDueStatus(
  assignment: Pick<ResolvedAssignment, 'dueAt' | 'overdue'>,
  now: number = Date.now()
): DueStatus | undefined {
  if (!assignment.dueAt) {
    return undefined;
  }
  const days = daysUntilDue(assignment.dueAt, now);
  if (days === undefined) {
    return undefined;
  }
  return { days, tone: assignment.overdue || days < 0 ? 'overdue' : days === 0 ? 'today' : 'later' };
}

// `dueAt` timestamps aren't guaranteed to share an offset or fractional-second
// precision, so lexical comparison can misorder them (e.g. `+02:00` vs `Z`).
// Compare the parsed instants instead; an unparseable value sorts after every
// parseable one, and two unparseable values fall back to `localeCompare` as a
// tiebreak rather than reporting them equal.
export function compareDueAt(a: string, b: string): number {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid) {
    return aMs - bMs;
  }
  if (aValid) {
    return -1;
  }
  if (bValid) {
    return 1;
  }
  return a.localeCompare(b);
}

export function isOverdue(dueAt: string | undefined, satisfied: boolean, now: number, timeZone?: string): boolean {
  if (!dueAt || satisfied) {
    return false;
  }
  const days = daysUntilDue(dueAt, now, timeZone);
  return days !== undefined && days < 0;
}

/**
 * Progress against the assignment's own target guides (completion records),
 * not the whole path's local progress — local progress can include guides
 * outside the assignment's track, or drift from what's actually on record.
 * Missing evidence is unknown, never inferred from local progress.
 */
export function assignmentCompletionCounts(guides: AssignmentEntry['guides']): PathCompletionCounts | undefined {
  return guides?.length
    ? { completed: guides.filter((guide) => guide.completed).length, total: guides.length }
    : undefined;
}

export function assignmentProgress(guides: AssignmentEntry['guides'], _localProgress: number): number {
  const counts = assignmentCompletionCounts(guides);
  return counts ? Math.round((100 * counts.completed) / counts.total) : 0;
}

/** Builds one row from a raw assignment plus its resolved path and progress, shared by every catalogue source. */
export function buildResolvedAssignment(
  assignment: AssignmentEntry,
  path: Pick<LearningPath, 'title' | 'manifest' | 'isPrivate'>,
  progress: number,
  now: number = Date.now(),
  timeZone?: string
): ResolvedAssignment {
  const satisfied = assignment.satisfied;
  const track = findAssignedTrack(path, assignment.trackId);
  return {
    targetId: assignment.targetId,
    targetSource: assignment.targetSource || (path.isPrivate ? 'app-platform' : 'bundled'),
    title: path.title,
    trackId: track?.trackId,
    trackLabel: track?.label,
    assignedBy: assignment.assignedBy ? formatTrackLabel(assignment.assignedBy) : undefined,
    assignedAt: assignment.assignedAt,
    dueAt: assignment.dueAt,
    overdue: isOverdue(assignment.dueAt, satisfied, now, timeZone),
    satisfied,
    guides: assignment.guides,
    progress,
    progressUnavailable: !assignment.guides?.length,
  };
}

// Unsatisfied first, then overdue, then soonest due date, then no-due-date.
export function compareResolvedAssignments(a: ResolvedAssignment, b: ResolvedAssignment): number {
  if (a.satisfied !== b.satisfied) {
    return a.satisfied ? 1 : -1;
  }
  if (a.overdue !== b.overdue) {
    return a.overdue ? -1 : 1;
  }
  if (a.dueAt && b.dueAt) {
    return compareDueAt(a.dueAt, b.dueAt);
  }
  if (a.dueAt) {
    return -1;
  }
  if (b.dueAt) {
    return 1;
  }
  return 0;
}

/**
 * Path targets only. Unmatched path targetIds land in `unresolvedTargetIds`;
 * other target types are omitted. One record stays one row.
 */
export function resolveAssignments(
  assignments: AssignmentEntry[],
  paths: readonly LearningPath[],
  getPathProgress: (pathId: string) => number,
  now: number = Date.now(),
  timeZone?: string
): ResolvedAssignments {
  const unresolvedTargetIds: string[] = [];
  const unresolvedAssignments: AssignmentEntry[] = [];

  const pathAssignments = assignments.filter((assignment) => assignment.targetType === PATH_ASSIGNMENT_TARGET);
  const resolved = pathAssignments
    .map((assignment): ResolvedAssignment | null => {
      const candidates = paths.filter((path) => path.id === assignment.targetId);
      const path = assignment.targetSource
        ? candidates.find((path) => assignment.targetSource === (path.isPrivate ? 'app-platform' : 'bundled'))
        : (candidates.find((path) => !path.isPrivate) ?? candidates[0]);
      if (!path) {
        unresolvedTargetIds.push(assignment.targetId);
        unresolvedAssignments.push(assignment);
        return null;
      }
      return buildResolvedAssignment(
        assignment,
        path,
        assignmentProgress(assignment.guides, getPathProgress(path.id)),
        now,
        timeZone
      );
    })
    .filter((entry): entry is ResolvedAssignment => entry !== null);

  const items = resolved.sort(compareResolvedAssignments);

  return { items, unresolvedTargetIds, unresolvedAssignments };
}

export function assignmentPathKey(targetId: string, targetSource?: string): string {
  return `${targetSource === 'app-platform' ? 'organization' : 'grafana'}:${targetId}`;
}

export function getPathAssignment(
  assignments: ReadonlyMap<string, ResolvedAssignment>,
  path: Pick<LearningPath, 'id' | 'isPrivate'>
): ResolvedAssignment | undefined {
  const key = assignmentPathKey(path.id, path.isPrivate ? 'app-platform' : 'bundled');
  const assignment = assignments.get(key) ?? assignments.get(path.id);
  if (assignment?.targetSource && assignmentPathKey(assignment.targetId, assignment.targetSource) !== key) {
    return undefined;
  }
  return assignment;
}
