import { z } from 'zod';

export const MAX_KEEP_REASON = 200;

export const KeptHintSchema = z.object({
  code: z.string().min(1).describe('The hint `code`.'),
  blockId: z
    .string()
    .min(1)
    .optional()
    .describe(
      '`blockId` as shown on the hint; required whenever the hint shows one, so each keep covers one site. Omit it only for a guide-wide hint that has no `blockId`.'
    ),
  reason: z.string().trim().min(1).max(MAX_KEEP_REASON).describe('Why this hint is deliberately kept.'),
});

export type KeptHint = z.infer<typeof KeptHintSchema>;

export const hintKey = (hint: { code: string; blockId?: string }): string => `${hint.code}:${hint.blockId ?? ''}`;

export function mergeKeptHints(stored: readonly KeptHint[] | undefined, passed: readonly KeptHint[]): KeptHint[] {
  const byKey = new Map<string, KeptHint>();
  for (const kept of [...(stored ?? []), ...passed]) {
    byKey.set(hintKey(kept), kept);
  }
  return [...byKey.values()];
}

export interface IgnoredKeep {
  code: string;
  blockId?: string;
  reason: 'no open hint matches' | 'blockId required for a block hint';
  /** For `blockId required`: what to pass instead. */
  message?: string;
}

/** Expands each keep entry to one decision per matching open hint; a hint that has a `blockId` is decided only by an entry naming it, so one reason never covers several sites. */
export function expandKeptHints(
  open: {
    guide: ReadonlyArray<{ code: string; blockId?: string }>;
    blocks: ReadonlyArray<{ code: string; blockId?: string }>;
  },
  keep: readonly KeptHint[]
): { decisions: KeptHint[]; ignored: IgnoredKeep[] } {
  const decisions: KeptHint[] = [];
  const ignored: IgnoredKeep[] = [];
  const allOpen = [...open.guide, ...open.blocks];
  for (const entry of keep) {
    const sameCode = allOpen.filter((hint) => hint.code === entry.code);
    const matches = entry.blockId
      ? sameCode.filter((hint) => hint.blockId === entry.blockId)
      : sameCode.filter((hint) => !hint.blockId);
    if (matches.length === 0) {
      const blockIds = [...new Set(sameCode.flatMap((hint) => (hint.blockId ? [hint.blockId] : [])))];
      const needsBlockId = !entry.blockId && blockIds.length > 0;
      ignored.push({
        code: entry.code,
        ...(entry.blockId ? { blockId: entry.blockId } : {}),
        reason: needsBlockId ? 'blockId required for a block hint' : 'no open hint matches',
        ...(needsBlockId
          ? {
              message: `${entry.code} is open on ${blockIds.join(', ')}. Pass the blockId of each one you are keeping, with its own reason.`,
            }
          : {}),
      });
      continue;
    }
    for (const hint of matches) {
      decisions.push({ code: entry.code, ...(hint.blockId ? { blockId: hint.blockId } : {}), reason: entry.reason });
    }
  }
  return { decisions, ignored };
}
