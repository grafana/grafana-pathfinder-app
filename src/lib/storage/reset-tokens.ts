import { logger } from '../logging';

/**
 * A reset stamps a new token for each key it clears. A writer notes the token
 * before it reads what its value is based on, and drops the write if the token
 * has moved since. This is what stops another tab from putting back progress
 * that was cleared while its write was pending.
 *
 * Tokens live in localStorage, never in the hybrid user storage: peer tabs have
 * to see one as soon as it is written.
 */
interface StoredTokens {
  /** Stamped when the whole record is cleared. */
  all?: string;
  keys?: Record<string, string>;
}

const MAX_KEYS = 250;

export interface ResetTokens {
  /** The stored tokens as written, for noticing any reset at all. */
  snapshot(): string | null;
  /** The token that applies to one key. Changes whenever that key is cleared. */
  tokenFor(key: string): string;
  stamp(keys: readonly string[] | 'all'): void;
}

export function createResetTokens(storageKey: string): ResetTokens {
  const snapshot = (): string | null => {
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  };

  const read = (): StoredTokens => {
    try {
      const stored = JSON.parse(snapshot() ?? '{}') as unknown;
      return stored && typeof stored === 'object' ? (stored as StoredTokens) : {};
    } catch {
      return {};
    }
  };

  return {
    snapshot,
    tokenFor(key) {
      const { all = '', keys = {} } = read();
      return `${all}:${keys[key] ?? ''}`;
    },
    stamp(keys) {
      const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      let next: StoredTokens = { all: token };
      if (keys !== 'all') {
        const { all, keys: stored = {} } = read();
        const kept = Object.entries(stored).filter(([key]) => !keys.includes(key));
        const entries = [...kept, ...keys.map((key) => [key, token] as const)];
        next = { ...(all && { all }), keys: Object.fromEntries(entries.slice(-MAX_KEYS)) };
      }
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch (error) {
        logger.warn('Failed to mark a progress reset', { error });
      }
    },
  };
}
