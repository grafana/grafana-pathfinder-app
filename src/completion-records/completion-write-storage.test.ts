const user = { id: 7, orgId: 3 };

jest.mock('@grafana/runtime', () => ({
  config: {
    bootData: {
      get user() {
        return user;
      },
    },
  },
}));

import type { CompletionWriteBody } from './completion-write-client';
import {
  createCompletionWriteStorage,
  createQueueStorage,
  currentCompletionQueueOwnerKey,
  type QueuedWrite,
} from './completion-write-storage';

function item(id: string): QueuedWrite {
  return {
    id,
    body: {
      guideSource: 'bundled',
      guideId: id,
      guideTitle: id,
      guideCategory: 'interactive',
      completionPercent: 100,
      source: 'objectives',
      completedAt: '2026-07-20T00:00:00.000Z',
      platform: 'cloud',
    },
    attempts: 0,
    createdAt: 1,
    nextAttemptAt: 1,
  };
}

beforeEach(() => {
  localStorage.clear();
  user.id = 7;
  user.orgId = 3;
});

describe('completion write owner', () => {
  it('partitions by the current user and org', () => {
    expect(currentCompletionQueueOwnerKey()).toBe('user-7:org-3');
    user.id = 0;
    expect(currentCompletionQueueOwnerKey()).toBeNull();
  });

  it('does not expose one owner queue to another owner', () => {
    const userA = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const userB = createCompletionWriteStorage('user-8:org-3', 'tab-b');
    userA.put(item('a'));

    expect(userA.list().map((entry) => entry.id)).toEqual(['a']);
    expect(userB.list()).toEqual([]);
  });
});

describe('completion write cross-tab storage', () => {
  it('keeps independently written events instead of replacing a shared snapshot', () => {
    const tabA = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const tabB = createCompletionWriteStorage('user-7:org-3', 'tab-b');
    tabA.put(item('a'));
    tabB.put(item('b'));

    expect(
      tabA
        .list()
        .map((entry) => entry.id)
        .sort()
    ).toEqual(['a', 'b']);
  });

  it('retains an in-memory retry when localStorage rejects a write', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const write = item('volatile');
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });

    store.put(write);

    expect(store.list()).toEqual([write]);
  });

  it('reports durability from localStorage only, not the volatile overlay', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const write = item('volatile');
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    store.put(write);
    expect(store.isDurable(write.id)).toBe(false);

    store.put(write);
    expect(store.isDurable(write.id)).toBe(true);
    expect(store.isDurable('missing')).toBe(false);
  });

  it('overlays a failed-persist update over its stale persisted twin', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const original = item('evt'); // attempts: 0, persisted successfully
    store.put(original);
    expect(store.list()).toEqual([original]);

    // Advance retry state, but the persisting setItem fails → volatile fallback.
    const updated: QueuedWrite = { ...original, attempts: 1, nextAttemptAt: 5000 };
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    store.put(updated);

    // list() must return the NEWER volatile copy, never revert to the old
    // persisted one (which would reset backoff to attempts: 0).
    expect(store.list()).toEqual([updated]);
  });

  it('allows one owner-scoped lease holder and recovers after expiry', () => {
    const tabA = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const tabB = createCompletionWriteStorage('user-7:org-3', 'tab-b');

    expect(tabA.acquireLease(0).acquired).toBe(true);
    expect(tabB.acquireLease(1)).toEqual({ acquired: false, retryAfterMs: 29_999 });
    expect(tabB.acquireLease(30_001).acquired).toBe(true);
  });

  it('renews the holder lease and extends its expiry', () => {
    const tabA = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const tabB = createCompletionWriteStorage('user-7:org-3', 'tab-b');

    expect(tabA.acquireLease(0).acquired).toBe(true);
    expect(tabA.renewLease(25_000)).toBe(true);
    expect(tabB.acquireLease(35_000)).toEqual({ acquired: false, retryAfterMs: 20_000 });
  });

  it('refuses to renew a lease another tab has taken over', () => {
    const tabA = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const tabB = createCompletionWriteStorage('user-7:org-3', 'tab-b');

    tabA.acquireLease(0);
    expect(tabB.acquireLease(30_001).acquired).toBe(true);
    expect(tabA.renewLease(30_002)).toBe(false);
  });

  it('refuses to renew a lease that has vanished, so a swept owner prefix stops the drain', () => {
    const tabA = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    expect(tabA.acquireLease(0).acquired).toBe(true);

    // What another tab's clear() (a progress reset) does to the owner prefix.
    createCompletionWriteStorage('user-7:org-3', 'tab-b').clear();

    expect(tabA.renewLease(1)).toBe(false);
  });

  it('still renews when this tab never managed to persist a lease', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    // Acquisition failed open with nothing written; renewal must not read the
    // absent key as a takeover and strand the queue.
    expect(store.acquireLease(0).acquired).toBe(true);

    expect(store.renewLease(1)).toBe(true);
  });

  it('does not let an old holder release a newer lease', () => {
    const tabA = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const tabB = createCompletionWriteStorage('user-7:org-3', 'tab-b');

    tabA.acquireLease(0);
    tabB.acquireLease(30_001);
    tabA.releaseLease();

    expect(tabA.acquireLease(30_002).acquired).toBe(false);
  });

  it('fails open (acquires) when localStorage throws during lease acquisition', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    jest.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
      throw new Error('storage blocked');
    });
    expect(store.acquireLease(0)).toEqual({ acquired: true, retryAfterMs: 0 });
  });
});

describe('completion write reset token', () => {
  function rejectResetToken() {
    const setItem = Storage.prototype.setItem;
    return jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.endsWith(':reset')) {
        throw new Error('quota exceeded');
      }
      return setItem.call(this, key, value);
    });
  }

  it('withdraws what every tab holds once any tab resets', () => {
    const a = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const b = createCompletionWriteStorage('user-7:org-3', 'tab-b');
    const saved = item('saved');
    a.put(saved);

    b.clear();
    expect(a.isWithdrawn(saved)).toBe(true);
    expect(a.put(saved)).toBe(false);
    expect(a.list()).toEqual([]);

    const fresh = { ...item('fresh'), gen: a.generation() };
    expect(fresh.gen).toBeDefined();
    expect(a.put(fresh)).toBe(true);
    expect(b.list()).toEqual([fresh]);
  });

  it('withdraws an item stamped before a reset even when that reset cannot save its token', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    store.clear();
    const stamped = { ...item('stamped'), gen: store.generation() };
    store.put(stamped);

    const spy = rejectResetToken();
    try {
      store.clear();
    } finally {
      spy.mockRestore();
    }
    expect(store.isWithdrawn(stamped)).toBe(true);
  });

  it('cannot withdraw an item from before the first reset when that reset cannot save its token', () => {
    const a = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const b = createCompletionWriteStorage('user-7:org-3', 'tab-b');
    const early = item('early');
    a.put(early);

    const spy = rejectResetToken();
    try {
      b.clear();
    } finally {
      spy.mockRestore();
    }
    expect(a.isWithdrawn(early)).toBe(false);
  });

  it('drops only its own withdrawn copy when a peer saved a fresh item under the same id', () => {
    const a = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    const b = createCompletionWriteStorage('user-7:org-3', 'tab-b');
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    a.put(item('shared'));

    b.clear();
    const fresh = { ...item('shared'), attempts: 3, gen: b.generation() };
    b.put(fresh);
    expect(a.list()).toEqual([fresh]);
  });

  it('writes no token and withdraws nothing for a queue without withdraw-on-reset', () => {
    const store = createQueueStorage<CompletionWriteBody>('test-plain-queue:', 'user-7:org-3', 'tab-a');
    const peer = createQueueStorage<CompletionWriteBody>('test-plain-queue:', 'user-7:org-3', 'tab-b');
    const kept = item('kept');

    peer.clear();
    expect(localStorage.getItem('test-plain-queue:user-7:org-3:reset')).toBeNull();
    expect(store.generation()).toBeUndefined();
    expect(store.isWithdrawn(kept)).toBe(false);
    expect(store.put(kept)).toBe(true);
  });
});

describe('completion write storage with localStorage unavailable', () => {
  it('still drops an item from the volatile overlay when removeItem throws', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    store.put(item('volatile'));
    expect(store.list().map((entry) => entry.id)).toEqual(['volatile']);

    jest.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => {
      throw new Error('storage blocked');
    });

    expect(() => store.remove('volatile')).not.toThrow();
    expect(store.list()).toEqual([]);
  });

  it('still empties the volatile overlay when the prefix sweep throws', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    store.put(item('volatile'));

    const key = jest.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new Error('storage blocked');
    });

    expect(() => store.clear()).not.toThrow();
    key.mockRestore();
    expect(store.list()).toEqual([]);
  });

  it('drops the lease-persisted flag when releaseLease cannot read storage', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    expect(store.acquireLease(0).acquired).toBe(true);

    jest.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
      throw new Error('storage blocked');
    });
    expect(() => store.releaseLease()).not.toThrow();

    // leasePersisted is cleared even though the read threw, so a lease that has
    // since vanished no longer reads as takeover-or-clear and renewal proceeds.
    localStorage.clear();
    expect(store.renewLease(1)).toBe(true);
  });
});

describe('completion write corruption recovery (CF-02)', () => {
  function itemKeyFor(id: string): string {
    const key = Object.keys(localStorage).find((k) => k.endsWith(`:item:${id}`));
    if (!key) {
      throw new Error(`no storage key for item ${id}`);
    }
    return key;
  }

  it('quarantines an entry whose stored key suffix disagrees with its body id', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    store.put(item('A'));
    const keyA = itemKeyFor('A');

    // Corrupt: the value stored under key ...item:A now carries body id 'B'.
    localStorage.setItem(keyA, JSON.stringify({ ...item('B') }));

    // list() must reject the mismatched entry (it would otherwise be immortal:
    // sent under id 'B' but removed under key 'A') and delete it under its key.
    expect(store.list()).toEqual([]);
    expect(localStorage.getItem(keyA)).toBeNull();
  });
});

describe('completion write cross-tab subscribe (storage-event filtering)', () => {
  it('fires only for this owner’s item keys and stops after unsubscribe', () => {
    const store = createCompletionWriteStorage('user-7:org-3', 'tab-a');
    store.put(item('a'));
    const itemKey = Object.keys(localStorage).find((k) => k.endsWith(':item:a'))!;
    const leaseKey = itemKey.replace(/item:a$/, 'lease');

    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);

    window.dispatchEvent(new StorageEvent('storage', { key: itemKey }));
    expect(listener).toHaveBeenCalledTimes(1);

    // Lease key, an unrelated key, and a null key must NOT trigger a drain.
    window.dispatchEvent(new StorageEvent('storage', { key: leaseKey }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    window.dispatchEvent(new StorageEvent('storage', { key: itemKey }));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
