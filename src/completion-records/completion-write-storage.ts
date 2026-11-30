import { collectKeysByPrefix, clearKeysByPrefix } from '../lib/storage/key-utils';
import { StorageKeys } from '../lib/storage-keys';

import type { CompletionWriteBody } from './completion-write-client';
import { LEASE_TTL_MS } from './completion-write-timing';

export { LEASE_TTL_MS } from './completion-write-timing';
export { currentCompletionQueueOwnerKey } from '../lib/owner-key';

export interface QueuedItem<Body> {
  id: string;
  body: Body;
  attempts: number;
  createdAt: number;
  nextAttemptAt: number;
  /** The owner's reset token when the item was enqueued; absent before the first reset. */
  gen?: string;
}

export type QueuedWrite = QueuedItem<CompletionWriteBody>;

export interface LeaseResult {
  acquired: boolean;
  retryAfterMs: number;
}

export interface QueueStorage<Body> {
  /** `onUnstamped` sees each persisted row with no token that `list()` withdraws after a reset. */
  list(onUnstamped?: (item: QueuedItem<Body>) => void): Array<QueuedItem<Body>>;
  /** `true` when the item reached localStorage, `false` on the volatile fallback that a reload loses. */
  put(item: QueuedItem<Body>): boolean;
  /** `true` when localStorage holds this id. `list()` cannot answer this: it includes volatile items. */
  isDurable(id: string): boolean;
  remove(id: string): void;
  /** Sweep the owner's keys. With withdraw-on-reset, then write a fresh reset token. */
  clear(): void;
  /** The reset token to stamp on a new item; `undefined` without withdraw-on-reset. */
  generation(): string | undefined;
  /** `true` when a reset in any tab has withdrawn this item since it was enqueued. */
  isWithdrawn(item: QueuedItem<Body>): boolean;
  acquireLease(now: number): LeaseResult;
  renewLease(now: number): boolean;
  releaseLease(): void;
  subscribe(listener: () => void): () => void;
}

export type CompletionWriteStorage = QueueStorage<CompletionWriteBody>;

interface StoredLease {
  tabId: string;
  expiresAt: number;
}

export interface QueueStorageOptions {
  /**
   * A reset in one tab withdraws the items every other tab still holds, so no
   * tab re-persists or sends them. Off by default: the achievement queue keeps
   * resending an in-flight event across a peer's discard.
   */
  withdrawOnReset?: boolean;
}

export function createCompletionWriteStorage(ownerKey: string, tabId = randomId()): CompletionWriteStorage {
  return createQueueStorage<CompletionWriteBody>(StorageKeys.COMPLETION_WRITE_QUEUE_PREFIX, ownerKey, tabId, {
    withdrawOnReset: true,
  });
}

export function createQueueStorage<Body>(
  keyPrefix: string,
  ownerKey: string,
  tabId = randomId(),
  { withdrawOnReset = false }: QueueStorageOptions = {}
): QueueStorage<Body> {
  const ownerPrefix = `${keyPrefix}${ownerKey}:`;
  const itemPrefix = `${ownerPrefix}item:`;
  const leaseKey = `${ownerPrefix}lease`;
  const resetKey = `${ownerPrefix}reset`;
  const volatileItems = new Map<string, QueuedItem<Body>>();
  // True only while this tab has a lease it actually persisted, so renewLease
  // can tell a vanished lease from one that was never written.
  let leasePersisted = false;

  function generation(): string | undefined {
    if (!withdrawOnReset) {
      return undefined;
    }
    try {
      return localStorage.getItem(resetKey) ?? undefined;
    } catch {
      return undefined;
    }
  }

  // A failed token write leaves no token, so an item stamped by an earlier reset still reads as withdrawn.
  // Accepted limit: once any reset has written a token, an unstamped row from a tab still on the previous
  // build reads as withdrawn, so that completion may need redoing; `list()` reports only those rows so the
  // guide stays recordable. Treating unstamped rows as live would let a full-storage peer resurrect withdrawn rows.
  function isWithdrawnUnder(item: QueuedItem<Body>, token: string | undefined): boolean {
    return withdrawOnReset && item.gen !== token;
  }

  function isWithdrawn(item: QueuedItem<Body>): boolean {
    return isWithdrawnUnder(item, generation());
  }

  function list(onUnstamped?: (item: QueuedItem<Body>) => void): Array<QueuedItem<Body>> {
    // Load the persisted copies first, then overlay volatile entries so a newer
    // in-memory item (e.g. one whose backoff `put` failed and fell back to
    // volatile) wins over its stale persisted twin — never the reverse. Seeding
    // from volatile and letting localStorage overwrite would revert a fresher
    // retry state (attempts/nextAttemptAt) to the old persisted one.
    const result = new Map<string, QueuedItem<Body>>();
    const token = generation();
    try {
      for (const key of collectKeysByPrefix(localStorage, itemPrefix)) {
        const item = parseQueuedItem<Body>(localStorage.getItem(key));
        if (!item) {
          continue;
        }
        // The record is addressed by its storage key, but sends and removals use
        // the body id. A mismatch (corruption / partial write) would make the
        // entry immortal — sent under the body id while removals target the key.
        // Quarantine it: delete under its ACTUAL key and skip.
        const expectedId = key.slice(itemPrefix.length);
        if (item.id !== expectedId) {
          try {
            localStorage.removeItem(key);
          } catch {
            // Best-effort quarantine; skip regardless.
          }
          continue;
        }
        if (isWithdrawnUnder(item, token)) {
          try {
            localStorage.removeItem(key);
          } catch {}
          if (item.gen === undefined) {
            onUnstamped?.(item);
          }
          continue;
        }
        result.set(item.id, item);
      }
    } catch {
      // Fall through — the volatile overlay below is still applied.
    }
    for (const [id, item] of volatileItems) {
      // Drop only this tab's withdrawn copy: a peer may have saved a fresh item under the same id.
      if (isWithdrawnUnder(item, token)) {
        volatileItems.delete(id);
        continue;
      }
      result.set(id, item);
    }
    return Array.from(result.values());
  }

  function put(item: QueuedItem<Body>): boolean {
    if (isWithdrawn(item)) {
      return false;
    }
    try {
      localStorage.setItem(`${itemPrefix}${item.id}`, JSON.stringify(item));
      volatileItems.delete(item.id);
      return true;
    } catch {
      volatileItems.set(item.id, { ...item });
      return false;
    }
  }

  function isDurable(id: string): boolean {
    try {
      return parseQueuedItem<Body>(localStorage.getItem(`${itemPrefix}${id}`))?.id === id;
    } catch {
      return false;
    }
  }

  function remove(id: string): void {
    volatileItems.delete(id);
    try {
      localStorage.removeItem(`${itemPrefix}${id}`);
    } catch {}
  }

  function clear(): void {
    volatileItems.clear();
    try {
      clearKeysByPrefix(localStorage, ownerPrefix);
    } catch {}
    if (withdrawOnReset) {
      try {
        localStorage.setItem(resetKey, randomId());
      } catch {}
    }
  }

  function acquireLease(now: number): LeaseResult {
    try {
      const existing = parseLease(localStorage.getItem(leaseKey));
      if (existing && existing.tabId !== tabId && existing.expiresAt > now) {
        return { acquired: false, retryAfterMs: existing.expiresAt - now };
      }
      const candidate: StoredLease = { tabId, expiresAt: now + LEASE_TTL_MS };
      localStorage.setItem(leaseKey, JSON.stringify(candidate));
      const stored = parseLease(localStorage.getItem(leaseKey));
      leasePersisted = stored?.tabId === tabId;
      return {
        acquired: stored?.tabId === tabId,
        retryAfterMs: stored?.tabId === tabId ? 0 : Math.max(100, (stored?.expiresAt ?? now + 100) - now),
      };
    } catch {
      leasePersisted = false;
      return { acquired: true, retryAfterMs: 0 };
    }
  }

  function renewLease(now: number): boolean {
    try {
      const existing = parseLease(localStorage.getItem(leaseKey));
      // A lease this tab persisted and that has since vanished means
      // takeover-or-clear — another tab took it, or a progress reset swept the
      // owner prefix. Either way the drain must stop rather than re-establish a
      // lease over records the owner may have just discarded.
      if (existing ? existing.tabId !== tabId : leasePersisted) {
        return false;
      }
      const candidate: StoredLease = { tabId, expiresAt: now + LEASE_TTL_MS };
      localStorage.setItem(leaseKey, JSON.stringify(candidate));
      const renewed = parseLease(localStorage.getItem(leaseKey))?.tabId === tabId;
      leasePersisted = renewed;
      return renewed;
    } catch {
      return true;
    }
  }

  function releaseLease(): void {
    leasePersisted = false;
    try {
      if (parseLease(localStorage.getItem(leaseKey))?.tabId === tabId) {
        localStorage.removeItem(leaseKey);
      }
    } catch {}
  }

  function subscribe(listener: () => void): () => void {
    if (typeof window === 'undefined') {
      return () => undefined;
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key?.startsWith(itemPrefix)) {
        listener();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }

  return {
    list,
    put,
    isDurable,
    remove,
    clear,
    generation,
    isWithdrawn,
    acquireLease,
    renewLease,
    releaseLease,
    subscribe,
  };
}

export function createCompletionEventId(): string {
  return randomId();
}

function randomId(): string {
  try {
    const values = new Uint32Array(4);
    globalThis.crypto.getRandomValues(values);
    return Array.from(values, (value) => value.toString(16).padStart(8, '0')).join('');
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

function parseQueuedItem<Body>(raw: string | null): QueuedItem<Body> | null {
  if (!raw) {
    return null;
  }
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof value.id !== 'string' ||
      typeof value.body !== 'object' ||
      value.body === null ||
      typeof value.attempts !== 'number' ||
      typeof value.createdAt !== 'number' ||
      typeof value.nextAttemptAt !== 'number'
    ) {
      return null;
    }
    return value as unknown as QueuedItem<Body>;
  } catch {
    return null;
  }
}

function parseLease(raw: string | null): StoredLease | null {
  if (!raw) {
    return null;
  }
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value.tabId !== 'string' || typeof value.expiresAt !== 'number') {
      return null;
    }
    return value as unknown as StoredLease;
  } catch {
    return null;
  }
}
