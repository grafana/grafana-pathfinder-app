import { clearKeysByPrefix, collectKeysByPrefix } from '../../../lib/storage/key-utils';
import { ONBOARDING_EXPLORING_EXPERIMENT_ID } from '../../../constants/auto-open-guide-experiment';
import { StorageKeys } from '../../../lib/storage-keys';

// Read-only compatibility with previously offered guides.
const HISTORICAL_ID = 'pathfinder-cohort-auto-open-v1';
export const historicalScope = (hostname: string, contextKey: string) =>
  [hostname, HISTORICAL_ID, contextKey].join(':');
export const guideMarker = (scope: string, guide: string) => markerPrefix(scope) + guide;
const markerPrefix = (hostname: string) => `${StorageKeys.AUTO_OPEN_GUIDE_SHOWN_PREFIX}${hostname}:`;

export function hasAutoOpenGuideShown(hostname: string, guide: string): boolean {
  try {
    const value = localStorage.getItem(guideMarker(hostname, guide));
    return value === 'true' || value === 'control';
  } catch {
    return false;
  }
}

export function readConsumedVisit(hostname: string): string | undefined {
  try {
    return sessionStorage.getItem(`${StorageKeys.AUTO_OPEN_GUIDE_VISIT_PREFIX}${hostname}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeConsumedVisit(hostname: string, visit: string | undefined): void {
  const key = `${StorageKeys.AUTO_OPEN_GUIDE_VISIT_PREFIX}${hostname}`;
  try {
    if (visit === undefined) {
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, visit);
    }
  } catch {
    // Blocked storage keeps the visit for this page load only.
  }
}

// Older readers require 'true' for both arms. Keep control out of the debug list.
export function markControlOffer(scope: string, guide: string): void {
  try {
    localStorage.setItem(`${guideMarker(scope, guide)}:arm`, 'control');
  } catch {
    // The suppression marker is already durable.
  }
}

export function listAutoOpenGuidesShown(hostname: string, contextKey: string): string[] {
  const prefix = markerPrefix(hostname);
  const scopedPrefixes = [ONBOARDING_EXPLORING_EXPERIMENT_ID, HISTORICAL_ID].map((id) => `${prefix}${id}:`);
  const guides = collectKeysByPrefix(localStorage, prefix).flatMap((key) => {
    if (localStorage.getItem(key) !== 'true' || localStorage.getItem(`${key}:arm`) === 'control') {
      return [];
    }
    const scopedPrefix = scopedPrefixes.find((candidate) => key.startsWith(candidate));
    if (!scopedPrefix) {
      return [key.slice(prefix.length)];
    }
    const currentPrefix = `${scopedPrefix}${contextKey}:`;
    return key.startsWith(currentPrefix) ? [key.slice(currentPrefix.length)] : [];
  });
  return [...new Set(guides)];
}

export function clearAutoOpenGuideMarkers(hostname: string): number {
  writeConsumedVisit(hostname, undefined);
  clearKeysByPrefix(sessionStorage, `${StorageKeys.AUTO_OPEN_GUIDE_VISIT_PREFIX}${hostname}:`);
  return clearKeysByPrefix(localStorage, markerPrefix(hostname)).length;
}
