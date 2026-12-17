import { z } from 'zod';

import { StorageKeys } from '../storage-keys';
import { getUserScope } from '../user-scope';
import { windowStart } from './feed';

export interface WhatsNewState {
  seen: Record<string, number>;
  dismissed: Record<string, number>;
}

const StateSchema = z.object({
  seen: z.record(z.string(), z.number()),
  dismissed: z.record(z.string(), z.number()),
});

const sessionFallback = new Map<string, WhatsNewState>();

function storageKey(): string {
  return StorageKeys.WHATS_NEW_STATE_PREFIX + getUserScope();
}

function emptyState(): WhatsNewState {
  return { seen: {}, dismissed: {} };
}

export function readWhatsNewState(): WhatsNewState {
  const key = storageKey();
  try {
    const stored = localStorage.getItem(key);
    if (stored) {
      const parsed = StateSchema.safeParse(JSON.parse(stored));
      if (parsed.success) {
        return parsed.data;
      }
    }
  } catch {
    // Fall through to the in-memory copy.
  }
  return sessionFallback.get(key) ?? emptyState();
}

/** A guid is recorded no earlier than its entry's publish date, so a record older than the window can no longer matter. */
function prune(record: Record<string, number>, cutoff: number): Record<string, number> {
  return Object.fromEntries(Object.entries(record).filter(([, at]) => at >= cutoff));
}

function writeWhatsNewState(state: WhatsNewState, now: number): void {
  const key = storageKey();
  const cutoff = windowStart(now);
  const pruned = { seen: prune(state.seen, cutoff), dismissed: prune(state.dismissed, cutoff) };
  sessionFallback.set(key, pruned);
  try {
    localStorage.setItem(key, JSON.stringify(pruned));
  } catch {
    // Kept for this page load only.
  }
}

export function markWhatsNewSeen(guids: readonly string[], now: number = Date.now()): void {
  const state = readWhatsNewState();
  const unseen = guids.filter((guid) => !Object.hasOwn(state.seen, guid));
  if (unseen.length === 0) {
    return;
  }
  writeWhatsNewState(
    { ...state, seen: { ...state.seen, ...Object.fromEntries(unseen.map((guid) => [guid, now])) } },
    now
  );
}

export function dismissWhatsNewEntry(guid: string, now: number = Date.now()): void {
  const state = readWhatsNewState();
  writeWhatsNewState({ ...state, dismissed: { ...state.dismissed, [guid]: now } }, now);
}

export function dismissedGuids(state: WhatsNewState): Set<string> {
  return new Set(Object.keys(state.dismissed));
}

export function resetWhatsNewStateForTests(): void {
  sessionFallback.clear();
}
