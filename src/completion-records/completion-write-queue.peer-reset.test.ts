/**
 * A progress reset in one tab withdraws every queued completion write for the
 * owner, including the copies other tabs still hold in memory. These cases
 * drive two real storage adapters over one localStorage.
 */
import type { CompletionWriteBody, WriteOutcome } from './completion-write-client';
import { attemptWriteId, createWriteQueue } from './completion-write-queue';
import { createCompletionWriteStorage, createQueueStorage } from './completion-write-storage';
import { StorageKeys } from '../lib/storage-keys';
import { completionEmittedStorage } from '../lib/user-storage';

const OWNER = 'user-7:org-3';
const ATTEMPT = 'a'.repeat(32);
const COMPLETED_AT = '2026-07-20T00:00:00.000Z';

function completionBody(completionPercent: number, attemptId?: string): CompletionWriteBody {
  return {
    guideSource: 'bundled',
    guideId: 'guide',
    guideTitle: 'Guide',
    guideCategory: 'interactive',
    completionPercent,
    source: 'objectives',
    completedAt: COMPLETED_AT,
    platform: 'cloud',
    ...(attemptId === undefined ? {} : { attemptId }),
  };
}

function openTab(name: string) {
  const sent: string[] = [];
  const responses: Array<(outcome: WriteOutcome) => void> = [];
  const storage = createCompletionWriteStorage(OWNER, name);
  const queue = createWriteQueue({
    now: () => Date.parse(COMPLETED_AT),
    storage,
    partialDebounceMs: 0,
    random: () => 0.5,
    send: (_body, key) => {
      sent.push(key);
      return new Promise<WriteOutcome>((resolve) => responses.push(resolve));
    },
  });
  const respond = (kind: 'created' | 'transient') => responses.shift()!({ kind });
  const respondToAll = () => responses.splice(0).forEach((resolve) => resolve({ kind: 'created' }));
  return { storage, queue, sent, respond, respondToAll };
}

function savedIds(): string[] {
  return createCompletionWriteStorage(OWNER, 'reader')
    .list()
    .map((item) => item.id)
    .sort();
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('a peer tab reset is not undone by a late transient response', async () => {
  const a = openTab('a');
  const b = openTab('b');
  expect(a.queue.enqueue(completionBody(100), { id: 'old-key' })).toBe(true);
  const pass = a.queue.processDue();
  expect(a.sent).toEqual(['old-key']);

  b.queue.clear();
  expect(b.queue.enqueue({ ...completionBody(100), completedAt: '2026-07-20T00:00:01.000Z' }, { id: 'new-key' })).toBe(
    true
  );
  a.respond('transient');
  await pass;

  expect(savedIds()).toEqual(['new-key']);
});

it('a peer tab reset is not undone by a record that tab held only in memory', async () => {
  const a = openTab('a');
  const b = openTab('b');
  const setItem = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key.includes(':item:')) {
      throw new DOMException('quota', 'QuotaExceededError');
    }
    return setItem.call(this, key, value);
  });
  expect(a.queue.enqueue(completionBody(100), { id: 'unsaved-key' })).toBe(false);

  b.queue.clear();
  const pass = a.queue.processDue();

  expect(a.sent).toEqual([]);
  await pass;
  expect(a.storage.list()).toEqual([]);
});

it('a peer tab reset is not undone by a lower-progress enqueue of the same attempt', async () => {
  const a = openTab('a');
  const b = openTab('b');
  const fullId = attemptWriteId(ATTEMPT, 100);
  const halfId = attemptWriteId(ATTEMPT, 50);
  expect(a.queue.enqueue(completionBody(100, ATTEMPT), { id: fullId })).toBe(true);

  b.queue.clear();
  a.queue.enqueue(completionBody(50, ATTEMPT), { id: halfId });

  expect(savedIds()).not.toContain(fullId);
  const pass = a.queue.processDue();
  expect(a.sent).not.toContain(fullId);
  a.respondToAll();
  await pass;
});

it('an unstamped completion written after a reset leaves its guide recordable again', async () => {
  const b = openTab('b');
  b.queue.clear();
  const previousBuild = createQueueStorage<CompletionWriteBody>(
    StorageKeys.COMPLETION_WRITE_QUEUE_PREFIX,
    OWNER,
    'old'
  );
  const at = Date.parse(COMPLETED_AT);
  previousBuild.put({ id: 'unstamped-key', body: completionBody(100), attempts: 0, createdAt: at, nextAttemptAt: at });
  await completionEmittedStorage.markEmitted('guide:bundled:guide');

  await openTab('a').queue.processDue();

  expect(savedIds()).toEqual([]);
  expect(completionEmittedStorage.isEmitted('guide:bundled:guide')).toBe(false);
});

it("discarding another guide's partials leaves an unstamped completion's guide recordable", async () => {
  const b = openTab('b');
  b.queue.clear();
  const previousBuild = createQueueStorage<CompletionWriteBody>(
    StorageKeys.COMPLETION_WRITE_QUEUE_PREFIX,
    OWNER,
    'old'
  );
  const at = Date.parse(COMPLETED_AT);
  previousBuild.put({ id: 'unstamped-key', body: completionBody(100), attempts: 0, createdAt: at, nextAttemptAt: at });
  await completionEmittedStorage.markEmitted('guide:bundled:guide');

  openTab('a').queue.discardAttemptPartials({ guideSource: 'bundled', guideId: 'other' });

  expect(savedIds()).toEqual([]);
  expect(completionEmittedStorage.isEmitted('guide:bundled:guide')).toBe(false);
});

it('withdrawing a pre-reset completion keeps the guard of a post-reset completion of the same guide', async () => {
  const a = openTab('a');
  const b = openTab('b');
  b.queue.clear();
  const setItem = Storage.prototype.setItem;
  const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key.includes(':item:')) {
      throw new DOMException('quota', 'QuotaExceededError');
    }
    return setItem.call(this, key, value);
  });
  expect(a.queue.enqueue(completionBody(100), { id: 'pre-reset-key' })).toBe(false);
  quota.mockRestore();

  b.queue.clear();
  expect(b.queue.enqueue(completionBody(100), { id: 'post-reset-key' })).toBe(true);
  await completionEmittedStorage.markEmitted('guide:bundled:guide');

  a.queue.enqueue({ ...completionBody(100), guideId: 'other' }, { id: 'other-key' });
  let drained = false;
  const pass = a.queue.processDue().then(() => (drained = true));
  while (!drained) {
    a.respondToAll();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await pass;

  expect([...a.sent].sort()).toEqual(['other-key', 'post-reset-key']);
  expect(completionEmittedStorage.isEmitted('guide:bundled:guide')).toBe(true);
});
