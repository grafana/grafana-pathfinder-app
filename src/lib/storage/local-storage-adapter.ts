import type { UserStorage } from '../../types/storage.types';
import { logger } from '../logging';
import { warnQuotaExceededOnce } from './quota-warning';

/**
 * Creates a storage implementation using browser localStorage
 *
 * This is the fallback for when Grafana user storage is unavailable.
 *
 * Exported for characterization tests of the storage plumbing; production
 * callers should use `createUserStorage()` or `useUserStorage()`.
 */
export function createLocalStorage(): UserStorage {
  return {
    async getItem<T>(key: string): Promise<T | null> {
      try {
        const value = localStorage.getItem(key);
        if (value === null) {
          return null;
        }
        try {
          return JSON.parse(value) as T;
        } catch {
          // Not JSON, return as-is
          return value as unknown as T;
        }
      } catch (error) {
        logger.warn(`Failed to get item from localStorage: ${key}`, { error });
        return null;
      }
    },

    async setItem<T>(key: string, value: T): Promise<void> {
      try {
        const serialized = JSON.stringify(value);
        localStorage.setItem(key, serialized);
      } catch (error) {
        // SECURITY: Handle QuotaExceededError
        if (error instanceof Error && error.name === 'QuotaExceededError') {
          logger.warn('localStorage quota exceeded', { error });
          warnQuotaExceededOnce();
          throw error;
        }
        logger.error(`Failed to set item in localStorage: ${key}`, { error });
        throw error;
      }
    },

    async removeItem(key: string): Promise<void> {
      try {
        localStorage.removeItem(key);
      } catch (error) {
        logger.warn(`Failed to remove item from localStorage: ${key}`, { error });
      }
    },

    async clear(): Promise<void> {
      try {
        // Only clear keys that belong to this plugin
        const keys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith('grafana-pathfinder-app-')) {
            keys.push(key);
          }
        }
        keys.forEach((key) => localStorage.removeItem(key));
      } catch (error) {
        logger.warn('Failed to clear localStorage', { error });
      }
    },
  };
}
