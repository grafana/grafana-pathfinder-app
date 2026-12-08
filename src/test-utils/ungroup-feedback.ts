type Group = { locations: Array<Record<string, unknown>> } & Record<string, unknown>;

const ungroup = (groups: unknown): unknown =>
  Array.isArray(groups)
    ? (groups as Group[]).flatMap(({ locations, ...head }) =>
        (locations.length ? locations : [{}]).map((location) => ({ ...head, ...location }))
      )
    : groups;

/** Rewrites a tool payload's grouped feedback back to one flat item per location, for tests that assert per-site behaviour. */
export function ungroupFeedback<T>(payload: T): T {
  const p = payload as Record<string, any>;
  if (p.warnings) {
    p.warnings = ungroup(p.warnings);
  }
  if (p.validation?.warnings) {
    p.validation.warnings = ungroup(p.validation.warnings);
  }
  if (p.qualityHints) {
    p.qualityHints = { guide: ungroup(p.qualityHints.guide), blocks: ungroup(p.qualityHints.blocks) };
  }
  return payload;
}
