import { StorageKeys } from '../storage-keys';
import { clearKeysByPrefix } from './key-utils';

const markerPrefix = (hostname: string) => `${StorageKeys.SPOTLIGHT_POP_OUT_SEEN_PREFIX}${hostname}:`;

export function readSpotlightPopOutSeen(hostname: string, id: string): number {
  try {
    const version = Number(localStorage.getItem(`${markerPrefix(hostname)}${id}`));
    return Number.isInteger(version) && version > 0 ? version : 0;
  } catch {
    return 0;
  }
}

export function markSpotlightPopOutSeen(hostname: string, id: string, version: number): void {
  try {
    localStorage.setItem(`${markerPrefix(hostname)}${id}`, String(version));
  } catch {
    // Blocked storage pops out again on the next page load.
  }
}

export function clearSpotlightPopOutMarkers(hostname: string): number {
  return clearKeysByPrefix(localStorage, markerPrefix(hostname)).length;
}
