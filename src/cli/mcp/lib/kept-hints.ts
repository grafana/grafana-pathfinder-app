import * as crypto from 'node:crypto';

import { z } from 'zod';

import type { ContentJson } from '../../../types/package.types';
import { canonicalize } from '../../utils/etag';
import { walk } from './quality-hints/suite';

export const MAX_KEEP_REASON = 200;
const MAX_KEEP_ID = 100;
export const MAX_KEEPS = 200;
const MAX_LISTED_BLOCK_IDS = 10;

export const KeptHintSchema = z.object({
  code: z.string().min(1).max(MAX_KEEP_ID).describe('The hint `code`.'),
  blockId: z
    .string()
    .min(1)
    .max(MAX_KEEP_ID)
    .optional()
    .describe(
      '`blockId` as shown on the hint; required whenever the hint shows one; one keep covers every instance of that `code` inside that block (a multistep and its steps count as one block). Omit it only for a guide-wide hint that has no `blockId`.'
    ),
  reason: z.string().trim().min(1).max(MAX_KEEP_REASON).describe('Why this hint is deliberately kept.'),
});

export type KeptHint = z.infer<typeof KeptHintSchema>;

export const hintKey = (hint: { code: string; blockId?: string }): string => `${hint.code}:${hint.blockId ?? ''}`;

/** A kept decision as stored in the session, with a hash of the content it judged. */
export interface StoredKeptHint extends KeptHint {
  fingerprint: string;
}

const hash = (value: unknown): string => crypto.createHash('sha256').update(canonicalize(value)).digest('hex');

/**
 * Hash of what a keep judged: the block it names (children included), or the whole guide for a guide-wide hint,
 * which has no block to scope to. Blocks are found by the same `id ?? path` key a hint carries.
 */
export function keepFingerprint(content: ContentJson, hint: { blockId?: string }): string {
  if (!hint.blockId) {
    return hash(content);
  }
  for (const { block, path } of walk(content.blocks)) {
    if ((block.id ?? path) === hint.blockId) {
      return hash(block);
    }
  }
  return '';
}

export const withFingerprint = (content: ContentJson, kept: KeptHint): StoredKeptHint => ({
  ...kept,
  fingerprint: keepFingerprint(content, kept),
});

export const withoutFingerprint = ({ fingerprint: _fingerprint, ...kept }: StoredKeptHint): KeptHint => kept;

/** The stored keeps whose block (or, for a guide-wide keep, guide) is unchanged; the rest must be re-asserted. */
export function validKeptHints(content: ContentJson, stored: readonly StoredKeptHint[] | undefined): StoredKeptHint[] {
  return (stored ?? []).filter((kept) => {
    const current = keepFingerprint(content, kept);
    return current !== '' && kept.fingerprint === current;
  });
}

export function mergeKeptHints<T extends KeptHint>(stored: readonly T[] | undefined, passed: readonly T[]): T[] {
  const byKey = new Map<string, T>();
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

const listed = (ids: string[]) =>
  ids.length > MAX_LISTED_BLOCK_IDS
    ? `${ids.slice(0, MAX_LISTED_BLOCK_IDS).join(', ')} and ${ids.length - MAX_LISTED_BLOCK_IDS} more`
    : ids.join(', ');

/** Expands each keep entry to one decision per matching open hint; a hint that has a `blockId` is decided only by an entry naming it, so one reason covers every instance of that code inside the named block. */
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
  for (const entry of new Map(keep.map((kept) => [hintKey(kept), kept])).values()) {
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
              message: `${entry.code} is open on ${listed(blockIds)}. Pass the blockId of each one you are keeping, with its own reason.`,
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
