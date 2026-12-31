/**
 * Tab storage restore module
 *
 * Extracts the logic of restoring tabs from storage with security validation.
 * This module handles URL validation to prevent XSS attacks via storage injection.
 *
 * SECURITY: All URLs are validated against allowed hosts before restoration.
 * Dev mode allows localhost and GitHub raw URLs for development/testing.
 */

import type { LearningJourneyTab, LearningJourneyTabType, PersistedTabData } from '../../../types/content-panel.types';
import { isAllowedContentUrl, isLocalhostUrl, isGitHubRawUrl } from '../../../security';
import { classifyDocsUrl } from '../../../lib/docs-url-family';
import { logger } from '../../../lib/logging';
import { isLearnJourneyModeEnabled, learnJourneyLocation } from '../../../utils/learn-journey-mode';
import { DEVTOOLS_TAB_ID, EDITOR_TAB_ID, RECOMMENDATIONS_TAB_ID, BROWSE_TAB_ID } from './tab-kinds';
import { DEFAULT_GUIDE_TITLE } from '../../block-editor/editor-chrome-status';

/**
 * Tab storage interface for dependency injection
 * Matches the interface of the tabStorage object from user-storage.ts
 */
export interface TabStorage {
  getTabs<T>(): Promise<T[]>;
  setTabs<T>(tabs: T[]): Promise<void>;
  getActiveTab(): Promise<string | null>;
  setActiveTab(tabId: string): Promise<void>;
  clear(): Promise<void>;
}

/**
 * URL validator function type
 * Used for dependency injection to make the module testable
 */
export type UrlValidator = (url: string) => boolean;

/**
 * Options for tab restoration
 */
export interface TabRestoreOptions {
  /** Enable dev mode URL validation (allows localhost and GitHub raw URLs) */
  isDevMode: boolean;
}

/**
 * Create a URL validator function based on dev mode setting
 *
 * @param isDevMode - Whether dev mode is enabled
 * @returns URL validator function
 */
export function createUrlValidator(isDevMode: boolean): UrlValidator {
  return (url: string): boolean => {
    return isAllowedContentUrl(url) || (isDevMode && isLocalhostUrl(url)) || (isDevMode && isGitHubRawUrl(url));
  };
}

// Reserved singleton IDs cannot acquire content kinds through persisted data.
function getCanonicalPersistedTabType(data: PersistedTabData): LearningJourneyTabType | null {
  const type: unknown = data.type ?? 'learning-journey';

  if (type === 'browse') {
    return null;
  }
  if (type === 'recommendations') {
    return data.id === RECOMMENDATIONS_TAB_ID ? type : null;
  }
  if (type === 'devtools') {
    return data.id === DEVTOOLS_TAB_ID ? type : null;
  }
  if (type === 'editor') {
    return data.id === EDITOR_TAB_ID ? type : null;
  }

  if (
    data.id === BROWSE_TAB_ID ||
    data.id === RECOMMENDATIONS_TAB_ID ||
    data.id === DEVTOOLS_TAB_ID ||
    data.id === EDITOR_TAB_ID
  ) {
    return null;
  }

  return type === 'learning-journey' || type === 'docs' || type === 'interactive' ? type : null;
}

// A saved Learn tab keeps the type it had under the earlier flag value, so the current value decides.
function getRestoredTabType(type: LearningJourneyTabType, data: PersistedTabData): LearningJourneyTabType {
  const isReaderTab = type === 'docs' || type === 'learning-journey';
  if (!isReaderTab || data.packageInfo || !learnJourneyLocation(classifyDocsUrl(data.currentUrl || data.baseUrl))) {
    return type;
  }
  return isLearnJourneyModeEnabled() ? 'learning-journey' : 'docs';
}

/**
 * Restore tabs from storage with security validation
 *
 * SECURITY: All URLs are validated before restoration to prevent XSS via storage injection
 *
 * @param tabStorage - Storage interface for persisted tabs
 * @param options - Restore options including dev mode flag
 * @returns Promise resolving to array of restored tabs (always includes recommendations tab)
 */
export async function restoreTabsFromStorage(
  tabStorage: TabStorage,
  options: TabRestoreOptions
): Promise<LearningJourneyTab[]> {
  try {
    const parsedData = await tabStorage.getTabs<PersistedTabData>();

    const recommendationsTab: LearningJourneyTab = {
      id: RECOMMENDATIONS_TAB_ID,
      type: 'recommendations',
      title: 'Recommendations', // Will be translated in renderer
      baseUrl: '',
      currentUrl: '',
      content: null,
      isLoading: false,
      error: null,
    };

    if (!parsedData || parsedData.length === 0) {
      // Return recommendations home if no stored data
      return [recommendationsTab];
    }

    const tabs: LearningJourneyTab[] = [recommendationsTab];

    const validateUrl = createUrlValidator(options.isDevMode);

    parsedData.forEach((data: PersistedTabData) => {
      const type = getCanonicalPersistedTabType(data);
      if (!type) {
        logger.warn('Rejected tab with invalid persisted identity/type pairing', {
          id: data.id,
          type: data.type,
        });
        return;
      }

      // Recommendations is created canonically above and is never restored
      // from storage, avoiding duplicate home tabs.
      if (type === 'recommendations') {
        return;
      }

      // IDs are the panel's identity key: duplicates would collide on React
      // keys, and close-by-ID would remove more than one tab. Tampered or
      // legacy storage is the only way to get here, since saves map from state.
      if (tabs.some((t) => t.id === data.id)) {
        logger.warn('Rejected duplicate tab ID from storage', { id: data.id, type });
        return;
      }

      // Handle devtools tab specially - it has no URLs to validate
      if (type === 'devtools') {
        tabs.push({
          id: DEVTOOLS_TAB_ID,
          title: 'Dev Tools',
          baseUrl: '',
          currentUrl: '',
          content: null,
          isLoading: false,
          error: null,
          type: 'devtools',
        });
        return;
      }

      // Handle editor tab specially - it has no URLs to validate
      if (type === 'editor') {
        tabs.push({
          id: EDITOR_TAB_ID,
          title: data.title || DEFAULT_GUIDE_TITLE,
          baseUrl: '',
          currentUrl: '',
          content: null,
          isLoading: false,
          error: null,
          type: 'editor',
        });
        return;
      }

      // SECURITY: Validate URLs before restoring from storage
      // This prevents XSS attacks via storage injection
      const isValidBase = validateUrl(data.baseUrl);
      const isValidCurrent = !data.currentUrl || validateUrl(data.currentUrl);

      if (!isValidBase || !isValidCurrent) {
        logger.warn('Rejected potentially unsafe URL from storage', {
          baseUrl: data.baseUrl,
          currentUrl: data.currentUrl,
          isValidBase,
          isValidCurrent,
        });
        return; // Skip this tab
      }

      tabs.push({
        id: data.id,
        title: data.title,
        baseUrl: data.baseUrl,
        currentUrl: data.currentUrl || data.baseUrl,
        content: null, // Will be loaded when tab becomes active
        isLoading: false,
        error: null,
        type: getRestoredTabType(type, data),
        packageInfo: data.packageInfo,
        // Storage is untrusted; the cover page only honors a track that exists in the manifest.
        ...(typeof data.activeTrackId === 'string' && {
          activeTrackId: data.activeTrackId,
          activeTrackPathId: typeof data.activeTrackPathId === 'string' ? data.activeTrackPathId : undefined,
        }),
      });
    });

    return tabs;
  } catch (error) {
    logger.error('Failed to restore tabs from storage', { error });
    return [
      {
        id: RECOMMENDATIONS_TAB_ID,
        type: 'recommendations',
        title: 'Recommendations',
        baseUrl: '',
        currentUrl: '',
        content: null,
        isLoading: false,
        error: null,
      },
    ];
  }
}

/**
 * Loaded content and its resolved type must stay paired when storage contains an earlier snapshot.
 * Loading, errors, and alignment remain surface-local and must not survive restoration.
 */
export function mergeRestoredTabsWithExisting(
  restoredTabs: LearningJourneyTab[],
  existingTabs: LearningJourneyTab[]
): LearningJourneyTab[] {
  if (existingTabs.length === 0) {
    return restoredTabs;
  }

  const existingById = new Map(existingTabs.map((tab) => [tab.id, tab]));

  return restoredTabs.map((restored) => {
    const existing = existingById.get(restored.id);
    if (!existing || existing.currentUrl !== restored.currentUrl || existing.content == null) {
      return restored;
    }

    return {
      ...restored,
      content: existing.content,
      type: existing.type,
      pathContext: existing.pathContext,
      isLoading: false,
      error: null,
    };
  });
}

/**
 * Restore active tab ID from storage
 *
 * @param tabStorage - Storage interface for persisted tabs
 * @param tabs - Array of restored tabs to validate against
 * @returns Promise resolving to active tab ID (defaults to recommendations if not found)
 */
export async function restoreActiveTabFromStorage(tabStorage: TabStorage, tabs: LearningJourneyTab[]): Promise<string> {
  try {
    const activeTabId = await tabStorage.getActiveTab();

    if (activeTabId) {
      const tabExists = tabs.some((t) => t.id === activeTabId);

      // Restore the stored tab if it exists.
      // closeTab ensures recommendations is saved when the strip is empty.
      return tabExists ? activeTabId : RECOMMENDATIONS_TAB_ID;
    }
  } catch (error) {
    logger.error('Failed to restore active tab from storage', { error });
  }

  return RECOMMENDATIONS_TAB_ID;
}
