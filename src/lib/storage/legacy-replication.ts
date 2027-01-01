/**
 * Copies the records in `legacy-mirror-policy.ts` between localStorage and
 * Grafana user storage: envelope format, debounced write queue, old-format
 * migration, and the startup reconciliation.
 *
 * Domain stores reach this through `user-storage.ts`, never the other way round.
 */
import type { GrafanaUserStorage, UserStorage } from '../../types/storage.types';
import { logger } from '../logging';
import { HYBRID_TIMESTAMP_SUFFIX } from '../storage-keys';
import { isLegacyMirroredKey, LEGACY_RESTORE_KEYS } from './legacy-mirror-policy';
import { createLocalStorage } from './local-storage-adapter';

/**
 * Gets the timestamp key for a given storage key (old format, used during migration)
 */
function getTimestampKey(key: string): string {
  return `${key}${HYBRID_TIMESTAMP_SUFFIX}`;
}

/**
 * Envelope wrapper for Grafana storage values.
 * Embeds the timestamp alongside the value in a single key, eliminating
 * the need for separate `__timestamp` companion keys.
 */
export interface StorageEnvelope {
  /** The serialized value (JSON string) */
  v: string;
  /** Timestamp in milliseconds */
  t: number;
}

/**
 * Wraps a value and timestamp into an envelope for Grafana storage.
 * Deletion is represented by an empty-string value with a timestamp.
 */
export function wrapEnvelope(serializedValue: string, timestamp: number): string {
  const envelope: StorageEnvelope = { v: serializedValue, t: timestamp };
  return JSON.stringify(envelope);
}

/**
 * Attempts to unwrap an envelope. Returns null if the value is not in envelope format
 * (i.e. it's old-format raw data).
 */
export function unwrapEnvelope(raw: string | null | undefined): StorageEnvelope | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'v' in parsed && 't' in parsed && typeof parsed.t === 'number') {
      return parsed as StorageEnvelope;
    }
  } catch {
    // Not JSON or not an envelope — old format
  }
  return null;
}

async function syncEnvelope(storage: GrafanaUserStorage, key: string, value: string): Promise<void> {
  if (!storage.updateItem) {
    return storage.setItem(key, value);
  }
  const incoming = unwrapEnvelope(value)!;
  await storage.updateItem(key, (current) => {
    const stored = unwrapEnvelope(current);
    if (current === value || (stored && stored.t > incoming.t)) {
      return undefined;
    }
    return value;
  });
}

/**
 * Creates a hybrid storage implementation that writes to localStorage immediately
 * and then syncs to Grafana user storage asynchronously for eventual consistency.
 *
 * This prevents data loss during page navigation/refresh while maintaining
 * the benefits of user-scoped storage in Grafana.
 *
 * Only keys accepted by `isLegacyMirroredKey` are mirrored. Startup never
 * restores any other key, so those go straight to the local adapter: no
 * timestamp, no queue entry, and no remote fallback when the write fails.
 *
 * Strategy for mirrored keys:
 * 1. Writes happen to localStorage first (synchronous, reliable)
 * 2. Then queued to Grafana storage (async, eventual consistency)
 * 3. Reads come from localStorage (fast, always available)
 * 4. On init, sync from Grafana storage to localStorage (Grafana is source of truth)
 *
 * Exported for characterization tests of the debounced write queue; production
 * callers reach this through `useUserStorage()`.
 */
export function createHybridStorage(grafanaStorage: GrafanaUserStorage): UserStorage {
  const localStorage = createLocalStorage();

  // Queue for async writes to Grafana storage.
  // Each entry is an envelope-formatted string ready to be written.
  const writeQueue: Array<{ key: string; value: string }> = [];
  let isProcessingQueue = false;

  // Debounce timer for queue processing
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Process queued writes to Grafana storage with deduplication.
  // Only the latest value per key is sent (earlier writes for the same key are dropped).
  const processQueue = async () => {
    if (isProcessingQueue || writeQueue.length === 0) {
      return;
    }

    isProcessingQueue = true;

    // Deduplicate: collapse entries so only the latest value per key is sent
    const deduped = new Map<string, string>();
    while (writeQueue.length > 0) {
      const item = writeQueue.shift()!;
      deduped.set(item.key, item.value);
    }

    for (const [key, value] of deduped) {
      try {
        await syncEnvelope(grafanaStorage, key, value);
      } catch (error) {
        logger.warn(`Failed to sync to Grafana storage: ${key}`, { error });
      }
    }

    isProcessingQueue = false;

    // Re-check: items may have been added during the await calls above.
    // If the debounce timer fired while we were processing, it bailed early
    // due to the isProcessingQueue guard, leaving those items stranded.
    // Process them now.
    if (writeQueue.length > 0) {
      processQueue().catch((error) => {
        logger.warn('Error processing Grafana storage queue', { error });
      });
    }
  };

  // Schedule queue processing with debounce (500ms) so rapid writes
  // batch into a single queue drain instead of firing individually.
  const scheduleQueueProcessing = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      processQueue().catch((error) => {
        logger.warn('Error processing Grafana storage queue', { error });
      });
    }, 500);
  };

  return {
    async getItem<T>(key: string): Promise<T | null> {
      // Read from localStorage for immediate access
      return localStorage.getItem<T>(key);
    },

    async setItem<T>(key: string, value: T): Promise<void> {
      if (!isLegacyMirroredKey(key)) {
        return localStorage.setItem(key, value);
      }

      try {
        const serialized = JSON.stringify(value);
        const timestamp = Date.now();

        // 1. Write to localStorage first (synchronous, survives page refresh)
        await localStorage.setItem(key, value);
        // Store timestamp in localStorage for conflict resolution
        await localStorage.setItem(getTimestampKey(key), timestamp);

        // 2. Queue a single envelope write to Grafana storage (halves API calls)
        writeQueue.push({ key, value: wrapEnvelope(serialized, timestamp) });

        // Process queue in background with debounce
        scheduleQueueProcessing();
      } catch (error) {
        // If localStorage fails, at least try Grafana storage
        logger.warn(`Failed to write to localStorage: ${key}, trying Grafana storage`, { error });
        try {
          const serialized = JSON.stringify(value);
          const timestamp = Date.now();
          await syncEnvelope(grafanaStorage, key, wrapEnvelope(serialized, timestamp));
        } catch (grafanaError) {
          logger.error(`Failed to write to both storages: ${key}`, { grafanaError });
          throw grafanaError;
        }
      }
    },

    async removeItem(key: string): Promise<void> {
      if (!isLegacyMirroredKey(key)) {
        return localStorage.removeItem(key);
      }

      const timestamp = Date.now();

      // Remove from localStorage first
      await localStorage.removeItem(key);
      // Store deletion timestamp so we can resolve conflicts properly
      await localStorage.setItem(getTimestampKey(key), timestamp);

      // Queue a single envelope write for deletion (empty value with timestamp)
      writeQueue.push({ key, value: wrapEnvelope('', timestamp) });
      scheduleQueueProcessing();
    },

    async clear(): Promise<void> {
      // Clear localStorage
      await localStorage.clear();

      // Note: Grafana storage doesn't support bulk clear
      logger.warn('Clear operation not fully supported for Grafana user storage');
    },
  };
}

/**
 * Module-level guard: ensures syncFromGrafanaStorage runs at most once per page lifecycle.
 * Multiple `useUserStorage()` mounts (React Strict Mode, component remounts) would
 * otherwise trigger 3-6 syncs per page load, each generating 10-20 API calls.
 */
let hasSynced = false;

/** Test-only reset of the once-per-page sync guard. */
export function __resetReplicationForTests(): void {
  hasSynced = false;
}

/**
 * Reads a key from Grafana storage and returns its value and timestamp,
 * handling both the new envelope format and the old separate-timestamp format.
 *
 * During migration: if the old format is detected (separate `__timestamp` key),
 * the data is re-written in envelope format and the orphaned timestamp key is deleted
 * from both Grafana storage and localStorage.
 */
async function readGrafanaKeyWithMigration(
  grafanaStorage: GrafanaUserStorage,
  key: string
): Promise<{ value: string | null; timestamp: number; migrated: boolean }> {
  const rawValue = await grafanaStorage.getItem(key);

  // Try to unwrap as new envelope format first
  const envelope = unwrapEnvelope(rawValue);
  if (envelope) {
    return {
      value: envelope.v && envelope.v !== '' ? envelope.v : null,
      timestamp: envelope.t,
      migrated: false,
    };
  }

  // Not envelope format — check for old separate-timestamp format
  const oldTimestampStr = await grafanaStorage.getItem(getTimestampKey(key));
  const oldTimestamp = oldTimestampStr ? parseInt(oldTimestampStr, 10) : 0;
  const hasData = rawValue && rawValue !== '';

  if (oldTimestamp > 0 || hasData) {
    // Old format detected — migrate to envelope format
    const migratedValue = hasData ? rawValue : '';
    const migratedTimestamp = oldTimestamp || Date.now();

    try {
      // Re-write in envelope format (single key)
      await syncEnvelope(grafanaStorage, key, wrapEnvelope(migratedValue, migratedTimestamp));
      // Clear orphaned __timestamp key from Grafana storage (API has no removeItem, so set to empty)
      await grafanaStorage.setItem(getTimestampKey(key), '');
    } catch (error) {
      logger.warn(`Failed to migrate key to envelope format: ${key}`, { error });
    }

    // NOTE: Do NOT clean up localStorage __timestamp key here.
    // syncFromGrafanaStorage still needs it for conflict resolution, and it must
    // persist for future page loads. Only Grafana storage migrates to envelope format;
    // localStorage continues using the separate timestamp key pattern.

    return {
      value: hasData ? rawValue : null,
      timestamp: migratedTimestamp,
      migrated: true,
    };
  }

  // No data at all
  return { value: null, timestamp: 0, migrated: false };
}

/**
 * Syncs data from Grafana user storage to localStorage on initialization.
 * Uses timestamp comparison to keep the most recent data (last-write-wins).
 *
 * Automatically migrates old-format data (separate `__timestamp` keys) to the
 * new envelope format and cleans up orphaned keys.
 *
 * Deletion Handling:
 * - Deletions are represented by a timestamp without data (value is empty/null)
 * - If a deletion timestamp is newer than existing data, the deletion is applied
 * - This ensures deletions propagate correctly across devices/sessions
 *
 * Exported for characterization tests of the once-per-lifecycle sync and
 * timestamp conflict resolution; production code calls this from `useUserStorage()`.
 */
export async function syncFromGrafanaStorage(grafanaStorage: GrafanaUserStorage): Promise<void> {
  // Guard: only sync once per page lifecycle
  if (hasSynced) {
    return;
  }
  hasSynced = true;

  try {
    for (const key of LEGACY_RESTORE_KEYS) {
      try {
        // Read from Grafana storage (with automatic migration of old format)
        const grafana = await readGrafanaKeyWithMigration(grafanaStorage, key);

        // Read from localStorage
        const localValue = window.localStorage.getItem(key);
        const localTimestampRaw = window.localStorage.getItem(getTimestampKey(key));
        const localTimestamp = localTimestampRaw ? parseInt(localTimestampRaw, 10) : 0;

        const hasGrafanaData = grafana.value !== null;
        const hasLocalData = localValue !== null && localValue !== '';
        const hasGrafanaTimestamp = grafana.timestamp > 0;
        const hasLocalTimestamp = localTimestamp > 0;

        // Conflict resolution based on timestamps
        if (hasGrafanaTimestamp && hasLocalTimestamp) {
          if (grafana.timestamp > localTimestamp) {
            // Grafana is newer
            if (hasGrafanaData) {
              window.localStorage.setItem(key, grafana.value!);
            } else {
              window.localStorage.removeItem(key);
            }
            window.localStorage.setItem(getTimestampKey(key), grafana.timestamp.toString());
          } else if (localTimestamp > grafana.timestamp) {
            // localStorage is newer — sync back to Grafana in envelope format
            const serialized = hasLocalData ? localValue! : '';
            await syncEnvelope(grafanaStorage, key, wrapEnvelope(serialized, localTimestamp));
          }
          // If timestamps are equal, they're in sync
        } else if (hasGrafanaTimestamp && !hasLocalData) {
          if (hasGrafanaData) {
            window.localStorage.setItem(key, grafana.value!);
            window.localStorage.setItem(getTimestampKey(key), grafana.timestamp.toString());
          }
        } else if (hasGrafanaTimestamp && hasLocalData) {
          // Grafana has timestamp but localStorage has un-timestamped data
          // PRESERVE localStorage data — assign timestamp and sync to Grafana
          const nowTimestamp = Date.now();
          window.localStorage.setItem(getTimestampKey(key), nowTimestamp.toString());
          await syncEnvelope(grafanaStorage, key, wrapEnvelope(localValue!, nowTimestamp));
        } else if (hasLocalTimestamp) {
          // Only localStorage has timestamp — sync to Grafana in envelope format
          const serialized = hasLocalData ? localValue! : '';
          await syncEnvelope(grafanaStorage, key, wrapEnvelope(serialized, localTimestamp));
        } else if (hasLocalData) {
          // localStorage has data but no timestamp — assign one and sync
          const nowTimestamp = Date.now();
          window.localStorage.setItem(getTimestampKey(key), nowTimestamp.toString());
          await syncEnvelope(grafanaStorage, key, wrapEnvelope(localValue!, nowTimestamp));
        }
        // If neither has data, nothing to sync
      } catch (error) {
        logger.warn(`Failed to sync key from Grafana storage: ${key}`, { error });
      }
    }

    // NOTE: We do NOT clean up localStorage __timestamp keys here.
    // They're still used by the hybrid storage for conflict resolution on future page loads.
    // The Grafana storage side has been migrated to envelope format, but localStorage
    // continues using the separate timestamp key pattern.
  } catch (error) {
    logger.warn('Failed to sync from Grafana storage', { error });
  }
}
