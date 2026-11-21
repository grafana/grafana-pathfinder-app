import { z } from 'zod';

export const MAX_KEEP_REASON = 200;

export const KeptHintSchema = z.object({
  code: z.string().min(1).describe('The hint `code`.'),
  blockId: z
    .string()
    .min(1)
    .optional()
    .describe('`blockId` as shown on the hint; required for a block hint, omit it only for a guide hint.'),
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
}

/** Expands each keep entry to one decision per matching open hint; a block hint is decided only by an entry naming its `blockId`. */
export function expandKeptHints(
  open: {
    guide: ReadonlyArray<{ code: string; blockId?: string }>;
    blocks: ReadonlyArray<{ code: string; blockId?: string }>;
  },
  keep: readonly KeptHint[]
): { decisions: KeptHint[]; ignored: IgnoredKeep[] } {
  const decisions: KeptHint[] = [];
  const ignored: IgnoredKeep[] = [];
  for (const entry of keep) {
    const matches = entry.blockId
      ? [...open.guide, ...open.blocks].filter((hint) => hint.code === entry.code && hint.blockId === entry.blockId)
      : open.guide.filter((hint) => hint.code === entry.code);
    if (matches.length === 0) {
      const needsBlockId = !entry.blockId && open.blocks.some((hint) => hint.code === entry.code);
      ignored.push({
        code: entry.code,
        ...(entry.blockId ? { blockId: entry.blockId } : {}),
        reason: needsBlockId ? 'blockId required for a block hint' : 'no open hint matches',
      });
      continue;
    }
    for (const hint of matches) {
      decisions.push({ code: entry.code, ...(hint.blockId ? { blockId: hint.blockId } : {}), reason: entry.reason });
    }
  }
  return { decisions, ignored };
}
