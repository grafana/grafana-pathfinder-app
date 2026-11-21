import { z } from 'zod';

export const MAX_KEEP_REASON = 200;

export const KeptHintSchema = z.object({
  code: z.string().min(1).describe('The hint `code`.'),
  blockId: z.string().min(1).optional().describe('The hint `blockId`; omit for a guide hint.'),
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
