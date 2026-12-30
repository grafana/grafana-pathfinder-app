import { config } from '@grafana/runtime';

import { StorageKeys } from '../storage-keys';
import { getUserScope } from '../user-scope';
import { WHATS_NEW_WINDOW_DAYS } from './feed';
import {
  dismissWhatsNewEntry,
  dismissedGuids,
  markWhatsNewSeen,
  readWhatsNewState,
  resetWhatsNewStateForTests,
} from './state';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-17T12:00:00Z');

function setUser(id: number) {
  (config as { bootData: unknown }).bootData = { user: { id, orgId: 1 } };
}

describe('What\u2019s New state', () => {
  beforeEach(() => {
    localStorage.clear();
    resetWhatsNewStateForTests();
    setUser(7);
  });

  it('stores seen and dismissed entries by guid under a per-user key', () => {
    markWhatsNewSeen(['a', 'b'], NOW);
    dismissWhatsNewEntry('a', NOW);

    const stored = JSON.parse(localStorage.getItem(StorageKeys.WHATS_NEW_STATE_PREFIX + getUserScope()) ?? '{}');
    expect(stored).toEqual({ seen: { a: NOW, b: NOW }, dismissed: { a: NOW } });
    expect(dismissedGuids(readWhatsNewState())).toEqual(new Set(['a']));
  });

  it("does not share one user's dismissals with another user", () => {
    dismissWhatsNewEntry('a', NOW);
    setUser(8);

    expect(dismissedGuids(readWhatsNewState()).size).toBe(0);
  });

  it('keeps the first time an entry was seen', () => {
    markWhatsNewSeen(['a'], NOW - DAY_MS);
    markWhatsNewSeen(['a', 'b'], NOW);

    expect(readWhatsNewState().seen).toEqual({ a: NOW - DAY_MS, b: NOW });
  });

  it('forgets records older than the publish window', () => {
    dismissWhatsNewEntry('old', NOW - (WHATS_NEW_WINDOW_DAYS + 1) * DAY_MS);
    dismissWhatsNewEntry('new', NOW);

    expect(Object.keys(readWhatsNewState().dismissed)).toEqual(['new']);
  });

  it('starts empty when the stored value is corrupt', () => {
    localStorage.setItem(StorageKeys.WHATS_NEW_STATE_PREFIX + getUserScope(), '{"seen":"nope"}');

    expect(readWhatsNewState()).toEqual({ seen: {}, dismissed: {} });
  });

  it('keeps a later dismissal for the page load when localStorage refuses it after an earlier write', () => {
    dismissWhatsNewEntry('a', NOW);
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    try {
      dismissWhatsNewEntry('b', NOW);
    } finally {
      setItem.mockRestore();
    }

    expect(dismissedGuids(readWhatsNewState())).toEqual(new Set(['a', 'b']));
    const stored = JSON.parse(localStorage.getItem(StorageKeys.WHATS_NEW_STATE_PREFIX + getUserScope())!);
    expect(Object.keys(stored.dismissed)).toEqual(['a']);
  });

  it('keeps a dismissal for the page load when localStorage refuses the write', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    try {
      dismissWhatsNewEntry('a', NOW);
      expect(dismissedGuids(readWhatsNewState())).toEqual(new Set(['a']));
    } finally {
      setItem.mockRestore();
    }
  });
});
