import { StorageKeys } from '../storage-keys';

/** Restore order at startup, and the only keys written to Grafana user storage. */
export const LEGACY_RESTORE_KEYS = [
  StorageKeys.JOURNEY_COMPLETION,
  StorageKeys.TABS,
  StorageKeys.ACTIVE_TAB,
  StorageKeys.LEARNING_PROGRESS,
  StorageKeys.GUIDE_RESPONSES,
] as const;

const MIRRORED_KEYS: ReadonlySet<string> = new Set(LEGACY_RESTORE_KEYS);

/** Exact match: an unknown key stays local, so a new record never starts syncing by accident. */
export function isLegacyMirroredKey(key: string): boolean {
  return MIRRORED_KEYS.has(key);
}
