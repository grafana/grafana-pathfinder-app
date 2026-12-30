import { getAppEvents } from '@grafana/runtime';

import {
  __resetQuotaWarningForTests,
  completionEmittedStorage,
  completionReportedStorage,
  createHybridStorage,
  createLocalStorage,
  guideResponseStorage,
  interactiveCompletionStorage,
  interactiveStepStorage,
  journeyCompletionStorage,
  listPrTestContentKeys,
  milestoneCompletionStorage,
  sectionAcknowledgementStorage,
  sectionCollapseStorage,
  sectionDoneStorage,
  setGlobalStorage,
  tabStorage,
  unwrapEnvelope,
  wrapEnvelope,
} from './user-storage';
import { StorageEvents } from './event-names';
import { logger } from './logging';
import { StorageKeys, buildVersionedSectionStorageKey } from './storage-keys';

// Mock `@grafana/runtime` so the quota-toast helper can publish through a
// jest spy. The mock is also necessary because user-storage.ts statically
// imports `usePluginUserStorage` and `getAppEvents` from this module, and
// the helper calls `getAppEvents()` at runtime.
jest.mock('@grafana/runtime', () => ({
  usePluginUserStorage: jest.fn(),
  getAppEvents: jest.fn(),
}));

// ============================================================================
// ENVELOPE FORMAT TESTS
// ============================================================================

describe('wrapEnvelope', () => {
  it('should wrap a value and timestamp into a JSON envelope', () => {
    const result = wrapEnvelope('{"foo":"bar"}', 1700000000000);
    const parsed = JSON.parse(result);
    expect(parsed).toEqual({ v: '{"foo":"bar"}', t: 1700000000000 });
  });

  it('should handle empty string values (deletions)', () => {
    const result = wrapEnvelope('', 1700000000000);
    const parsed = JSON.parse(result);
    expect(parsed).toEqual({ v: '', t: 1700000000000 });
  });

  it('should produce valid JSON', () => {
    const result = wrapEnvelope('"hello"', 12345);
    expect(() => JSON.parse(result)).not.toThrow();
  });

  it('should handle values with special characters', () => {
    const value = '{"url":"https://example.com/path?q=1&b=2"}';
    const result = wrapEnvelope(value, 999);
    const parsed = JSON.parse(result);
    expect(parsed.v).toBe(value);
    expect(parsed.t).toBe(999);
  });
});

describe('unwrapEnvelope', () => {
  it('should unwrap a valid envelope', () => {
    const envelope = JSON.stringify({ v: '{"foo":"bar"}', t: 1700000000000 });
    const result = unwrapEnvelope(envelope);
    expect(result).toEqual({ v: '{"foo":"bar"}', t: 1700000000000 });
  });

  it('should unwrap an envelope with empty value (deletion)', () => {
    const envelope = JSON.stringify({ v: '', t: 1700000000000 });
    const result = unwrapEnvelope(envelope);
    expect(result).toEqual({ v: '', t: 1700000000000 });
  });

  it('should return null for null input', () => {
    expect(unwrapEnvelope(null)).toBeNull();
  });

  it('should return null for undefined input', () => {
    expect(unwrapEnvelope(undefined)).toBeNull();
  });

  it('should return null for empty string', () => {
    expect(unwrapEnvelope('')).toBeNull();
  });

  it('should return null for non-JSON strings (old-format raw data)', () => {
    // Old format: raw serialized value without envelope
    expect(unwrapEnvelope('{"foo":"bar"}')).toBeNull();
    expect(unwrapEnvelope('"just a string"')).toBeNull();
    expect(unwrapEnvelope('12345')).toBeNull();
  });

  it('should return null for objects missing the "v" field', () => {
    const noV = JSON.stringify({ t: 1700000000000 });
    expect(unwrapEnvelope(noV)).toBeNull();
  });

  it('should return null for objects missing the "t" field', () => {
    const noT = JSON.stringify({ v: '{"foo":"bar"}' });
    expect(unwrapEnvelope(noT)).toBeNull();
  });

  it('should return null for objects where "t" is not a number', () => {
    const stringT = JSON.stringify({ v: 'data', t: '1700000000000' });
    expect(unwrapEnvelope(stringT)).toBeNull();
  });

  it('should return null for arrays', () => {
    expect(unwrapEnvelope('[1,2,3]')).toBeNull();
  });

  it('should return null for invalid JSON', () => {
    expect(unwrapEnvelope('{broken json')).toBeNull();
  });

  it('should roundtrip with wrapEnvelope', () => {
    const original = '{"tabs":[{"id":"tab-1","title":"Test"}]}';
    const timestamp = Date.now();
    const wrapped = wrapEnvelope(original, timestamp);
    const unwrapped = unwrapEnvelope(wrapped);

    expect(unwrapped).not.toBeNull();
    expect(unwrapped!.v).toBe(original);
    expect(unwrapped!.t).toBe(timestamp);
  });

  it('should distinguish envelope from old-format JSON objects', () => {
    // Old format: a raw JSON object stored without envelope
    // This has "v" and "t" but "t" is a string, not a number
    const oldFormat = JSON.stringify({ v: 'data', t: 'not-a-number' });
    expect(unwrapEnvelope(oldFormat)).toBeNull();

    // A real envelope has a numeric timestamp
    const newFormat = JSON.stringify({ v: 'data', t: 42 });
    expect(unwrapEnvelope(newFormat)).toEqual({ v: 'data', t: 42 });
  });
});

describe('milestoneCompletionStorage', () => {
  const journeyUrl = 'https://grafana.com/docs/learning-paths/linux-server-integration';
  const otherJourneyUrl = 'backend-guide:fe-alerting-path';

  const seedMilestones = (record: Record<string, string[]>) =>
    localStorage.setItem(StorageKeys.MILESTONE_COMPLETION, JSON.stringify(record));
  const readMilestones = () => JSON.parse(localStorage.getItem(StorageKeys.MILESTONE_COMPLETION) ?? '{}');

  beforeEach(() => {
    localStorage.clear();
  });

  it('reads completions stored under launch URL variants of the journey base URL', () => {
    seedMilestones({
      [`${journeyUrl}/`]: ['install-alloy'],
      [`${journeyUrl}/view-data/content.json`]: ['view-data'],
    });

    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set(['install-alloy', 'view-data']));
  });

  it('clears canonical and legacy URL variants together', async () => {
    seedMilestones({
      [journeyUrl]: ['install-alloy'],
      [`${journeyUrl}/`]: ['install-alloy'],
      [`${journeyUrl}/view-data/content.json`]: ['view-data'],
      [otherJourneyUrl]: ['fe-alerting-01'],
    });

    await milestoneCompletionStorage.clear(journeyUrl);

    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set());
    expect(readMilestones()).toEqual({ [otherJourneyUrl]: ['fe-alerting-01'] });
  });

  it('clearAll drops every journey', async () => {
    seedMilestones({ [journeyUrl]: ['install-alloy'], [otherJourneyUrl]: ['fe-alerting-01'] });

    await milestoneCompletionStorage.clearAll();

    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set());
    expect(milestoneCompletionStorage.getCompletedSync(otherJourneyUrl)).toEqual(new Set());
    expect(localStorage.getItem(StorageKeys.MILESTONE_COMPLETION)).toBeNull();
  });

  // The per-milestone toolbar reset needs to remove exactly ONE slug from a
  // journey's legacy record — `clear` above drops the whole journey, which
  // would silently un-reset every OTHER milestone in the same journey.
  it('removeCompleted removes only the named slug, across canonical and legacy URL variants, leaving siblings intact', async () => {
    seedMilestones({
      [journeyUrl]: ['install-alloy', 'view-data'],
      [`${journeyUrl}/`]: ['install-alloy', 'view-data'],
      [`${journeyUrl}/view-data/content.json`]: ['install-alloy', 'view-data'],
    });

    await milestoneCompletionStorage.removeCompleted(journeyUrl, 'install-alloy');

    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set(['view-data']));
    const stored = readMilestones();
    expect(stored[journeyUrl]).toEqual(['view-data']);
    expect(stored[`${journeyUrl}/`]).toEqual(['view-data']);
    expect(stored[`${journeyUrl}/view-data/content.json`]).toEqual(['view-data']);
  });

  // getCompletedSync also treats a milestone's own URL as an exact alias for
  // its journey's record (getStoredMilestoneSlugs' exactKeys), so a
  // pre-migration write under that URL — rather than under any key that
  // canonicalizes to the journey base — must be reachable by removeCompleted
  // too, or the read path keeps reporting the reset milestone as complete.
  it('removeCompleted also removes a legacy record stored under the milestone URL itself, given as an alias', async () => {
    const milestoneUrl = `${journeyUrl}/install-alloy/content.json`;
    seedMilestones({ [`${journeyUrl}/`]: ['view-data'], [milestoneUrl]: ['install-alloy'] });

    await milestoneCompletionStorage.removeCompleted(journeyUrl, 'install-alloy', [milestoneUrl]);

    expect(readMilestones()[milestoneUrl]).toEqual([]);
    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set(['view-data']));
  });

  it('removeCompleted is a no-op when the slug was never marked complete', async () => {
    seedMilestones({ [journeyUrl]: ['install-alloy'] });

    await milestoneCompletionStorage.removeCompleted(journeyUrl, 'never-completed');

    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set(['install-alloy']));
  });

  it('removeCompleted is a no-op when the journey has no record at all', async () => {
    await milestoneCompletionStorage.removeCompleted(journeyUrl, 'install-alloy');
    expect(localStorage.getItem(StorageKeys.MILESTONE_COMPLETION)).toBeNull();
  });

  // removeCompleted reads the whole record, mutates the matching entries, and
  // writes the whole record back — calls for DIFFERENT journeys fired without
  // an await between them would otherwise both read the same pre-write record,
  // and whichever write resolved last would silently discard the other's
  // removal (a lost update, mirroring bounded-record-storage.test.ts's "keeps
  // every key when two set() calls for DIFFERENT keys race" case).
  it('applies both removals when removeCompleted calls for DIFFERENT journeys race without an await between them', async () => {
    seedMilestones({
      [journeyUrl]: ['install-alloy', 'view-data'],
      [otherJourneyUrl]: ['fe-alerting-01', 'fe-alerting-02'],
    });

    await Promise.all([
      milestoneCompletionStorage.removeCompleted(journeyUrl, 'install-alloy'),
      milestoneCompletionStorage.removeCompleted(otherJourneyUrl, 'fe-alerting-01'),
    ]);

    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set(['view-data']));
    expect(milestoneCompletionStorage.getCompletedSync(otherJourneyUrl)).toEqual(new Set(['fe-alerting-02']));
  });

  it('keeps only the survivor when removeCompleted calls race inside Promise.all', async () => {
    seedMilestones({ [journeyUrl]: ['m1', 'm2', 'm3'] });

    await Promise.all([
      milestoneCompletionStorage.removeCompleted(journeyUrl, 'm1'),
      milestoneCompletionStorage.removeCompleted(journeyUrl, 'm2'),
    ]);

    expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set(['m3']));
  });

  it('runs the next queued mutation after a rejected one', async () => {
    seedMilestones({ [journeyUrl]: ['m1', 'm2'] });
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {
      throw new Error('logger failed');
    });
    const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
      throw new Error('read failed');
    });

    try {
      const [rejected] = await Promise.allSettled([
        milestoneCompletionStorage.removeCompleted(journeyUrl, 'm1'),
        milestoneCompletionStorage.removeCompleted(journeyUrl, 'm2'),
      ]);

      expect(rejected.status).toBe('rejected');
      expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set(['m1']));
    } finally {
      getItem.mockRestore();
      warn.mockRestore();
    }
  });

  describe('getCompletedSync', () => {
    it('returns an empty set before anything is written', () => {
      expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set());
    });

    it('resolves non-HTTP milestone aliases supplied by journey metadata', () => {
      seedMilestones({ 'bundled:demo-milestone/content.json': ['demo-milestone'] });

      expect(
        milestoneCompletionStorage.getCompletedSync('bundled:demo-cover/content.json', [
          'bundled:demo-milestone/content.json',
        ])
      ).toEqual(new Set(['demo-milestone']));
    });

    it('returns an empty set for malformed JSON rather than throwing', () => {
      localStorage.setItem(StorageKeys.MILESTONE_COMPLETION, '{not json');

      expect(milestoneCompletionStorage.getCompletedSync(journeyUrl)).toEqual(new Set());
    });
  });
});

// ============================================================================
// interactiveStepStorage.clearAll TESTS
// ============================================================================

describe('interactiveStepStorage.clearAll', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('should remove all INTERACTIVE_STEPS_PREFIX keys from localStorage', async () => {
    // Seed step completion data for two different guides
    localStorage.setItem(`${StorageKeys.INTERACTIVE_STEPS_PREFIX}guide-a-section-1`, JSON.stringify(['step-1']));
    localStorage.setItem(`${StorageKeys.INTERACTIVE_STEPS_PREFIX}guide-b-section-1`, JSON.stringify(['step-2']));

    await interactiveStepStorage.clearAll();

    expect(localStorage.getItem(`${StorageKeys.INTERACTIVE_STEPS_PREFIX}guide-a-section-1`)).toBeNull();
    expect(localStorage.getItem(`${StorageKeys.INTERACTIVE_STEPS_PREFIX}guide-b-section-1`)).toBeNull();
  });

  it('should remove all SECTION_COLLAPSE_PREFIX keys from localStorage', async () => {
    localStorage.setItem(`${StorageKeys.SECTION_COLLAPSE_PREFIX}guide-a-section-1`, JSON.stringify(true));
    localStorage.setItem(`${StorageKeys.SECTION_COLLAPSE_PREFIX}guide-b-section-2`, JSON.stringify(false));

    await interactiveStepStorage.clearAll();

    expect(localStorage.getItem(`${StorageKeys.SECTION_COLLAPSE_PREFIX}guide-a-section-1`)).toBeNull();
    expect(localStorage.getItem(`${StorageKeys.SECTION_COLLAPSE_PREFIX}guide-b-section-2`)).toBeNull();
  });

  it('should not remove unrelated localStorage keys', async () => {
    localStorage.setItem('some-other-key', 'keep-me');
    localStorage.setItem(StorageKeys.LEARNING_PROGRESS, JSON.stringify({ completedGuides: [] }));
    localStorage.setItem(`${StorageKeys.INTERACTIVE_STEPS_PREFIX}guide-a-section-1`, JSON.stringify(['step-1']));

    await interactiveStepStorage.clearAll();

    expect(localStorage.getItem('some-other-key')).toBe('keep-me');
    expect(localStorage.getItem(StorageKeys.LEARNING_PROGRESS)).not.toBeNull();
  });

  it('should invalidate completedCountCache so countAllCompleted returns 0', async () => {
    // Seed data and prime the cache
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, 'guide-a', 'section-1'),
      JSON.stringify(['s1', 's2'])
    );
    const beforeClear = interactiveStepStorage.countAllCompleted('guide-a');
    expect(beforeClear).toBe(2);

    await interactiveStepStorage.clearAll();

    // Cache should be invalidated and localStorage should be empty
    const afterClear = interactiveStepStorage.countAllCompleted('guide-a');
    expect(afterClear).toBe(0);
  });

  it('should not throw on empty localStorage', async () => {
    await expect(interactiveStepStorage.clearAll()).resolves.toBeUndefined();
  });
});

// ============================================================================
// PR-tester preview record discovery
// ============================================================================

describe('listPrTestContentKeys', () => {
  beforeEach(() => {
    localStorage.clear();
    setGlobalStorage(createLocalStorage());
  });

  const marked = (url: string, fetchId: string) => `${url}#pf-pr-${fetchId}`;

  it('returns every content key carrying a PR-test marker and no real guide key', () => {
    const previewOne = marked('https://example.com/raw/guide.json', 'abc1');
    const previewTwo = marked('https://example.com/raw/guide.json', 'def2');
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, previewOne, 'section-1'),
      JSON.stringify(['step-1'])
    );
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.SECTION_ACKNOWLEDGED_PREFIX, previewTwo, 'section-1'),
      JSON.stringify(['section-1'])
    );
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, 'bundled:welcome-to-grafana', 'section-1'),
      JSON.stringify(['real-step'])
    );

    expect(new Set(listPrTestContentKeys())).toEqual(new Set([previewOne, previewTwo]));
  });

  it('includes a preview key that only has a completion-percentage record', async () => {
    const preview = marked('https://example.com/raw/guide.json', 'ghi3');
    await interactiveCompletionStorage.set(preview, 50);

    expect(listPrTestContentKeys()).toContain(preview);
  });

  it('returns an empty list when no preview records exist', () => {
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, 'bundled:welcome-to-grafana', 'section-1'),
      JSON.stringify(['real-step'])
    );

    expect(listPrTestContentKeys()).toEqual([]);
  });
});

// ============================================================================
// countAllCompleted ack-marker filter (#842)
// ============================================================================

describe('interactiveStepStorage.countAllCompleted — #842 ack-marker filter', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('does not count "::ack-marker" entries toward the document total', () => {
    // All-passive section stores only a synthetic marker so the reducer's
    // ACKNOWLEDGE invariant ("ack requires at least one completed step") is
    // satisfied. The marker is not a real step and must not inflate the
    // document completion numerator — getTotalDocumentSteps() excludes it
    // from the denominator.
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, 'guide-a', 'section-passive'),
      JSON.stringify(['section-passive::ack-marker'])
    );
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, 'guide-a', 'section-real'),
      JSON.stringify(['real-step-1', 'real-step-2'])
    );

    expect(interactiveStepStorage.countAllCompleted('guide-a')).toBe(2);
  });

  it('returns 0 for a guide whose only completed entries are ack-markers', () => {
    // Use a distinct content key so the in-memory completedCountCache from a
    // sibling test cannot bleed into this assertion.
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, 'guide-only-passive', 'section-passive'),
      JSON.stringify(['section-passive::ack-marker'])
    );

    expect(interactiveStepStorage.countAllCompleted('guide-only-passive')).toBe(0);
  });
});

// ============================================================================
// interactiveCompletionStorage.clearAll TESTS
// ============================================================================

describe('interactiveCompletionStorage.clearAll', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('should remove the INTERACTIVE_COMPLETION key from localStorage', async () => {
    localStorage.setItem(StorageKeys.INTERACTIVE_COMPLETION, JSON.stringify({ 'guide-a': 100, 'guide-b': 50 }));

    await interactiveCompletionStorage.clearAll();

    expect(localStorage.getItem(StorageKeys.INTERACTIVE_COMPLETION)).toBeNull();
  });

  it('should not throw on empty localStorage', async () => {
    await expect(interactiveCompletionStorage.clearAll()).resolves.toBeUndefined();
  });

  it('should not affect other storage keys', async () => {
    localStorage.setItem(StorageKeys.INTERACTIVE_COMPLETION, JSON.stringify({ 'guide-a': 100 }));
    localStorage.setItem(StorageKeys.LEARNING_PROGRESS, JSON.stringify({ completedGuides: ['g1'] }));

    await interactiveCompletionStorage.clearAll();

    expect(localStorage.getItem(StorageKeys.INTERACTIVE_COMPLETION)).toBeNull();
    expect(localStorage.getItem(StorageKeys.LEARNING_PROGRESS)).not.toBeNull();
  });
});

// ============================================================================
// interactiveCompletionStorage CAP TESTS
// ============================================================================

describe('interactiveCompletionStorage at its cap', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const storedCount = () =>
    Object.keys(JSON.parse(localStorage.getItem(StorageKeys.INTERACTIVE_COMPLETION) || '{}')).length;

  it('keeps progress on a guide the reader is still using once the cap is exceeded', async () => {
    // Fill the record right up to the cap, oldest first.
    const seeded: Record<string, number> = {};
    for (let i = 0; i < 250; i++) {
      seeded[`guide-${i}`] = 10;
    }
    localStorage.setItem(StorageKeys.INTERACTIVE_COMPLETION, JSON.stringify(seeded));

    // The reader returns to the guide they opened first and earns more progress.
    await interactiveCompletionStorage.set('guide-0', 80);

    // Then they open a guide they have never seen, pushing the record over budget.
    await interactiveCompletionStorage.set('brand-new-guide', 5);

    expect(await interactiveCompletionStorage.get('guide-0')).toBe(80);
    expect(await interactiveCompletionStorage.get('brand-new-guide')).toBe(5);
    expect(storedCount()).toBe(250);
  });
});

// ============================================================================
// sectionAcknowledgementStorage TESTS (issue #842 gate)
// ============================================================================

describe('sectionAcknowledgementStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns null when no acknowledgement entry exists', async () => {
    const value = await sectionAcknowledgementStorage.get('guide-a', 'section-1');
    expect(value).toBeNull();
  });

  it('round-trips an explicit true', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    const value = await sectionAcknowledgementStorage.get('guide-a', 'section-1');
    expect(value).toBe(true);
  });

  it('clear() removes the entry — subsequent get returns null again', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    await sectionAcknowledgementStorage.clear('guide-a', 'section-1');
    const value = await sectionAcknowledgementStorage.get('guide-a', 'section-1');
    expect(value).toBeNull();
  });

  it('isolates state by content key', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    expect(await sectionAcknowledgementStorage.get('guide-b', 'section-1')).toBeNull();
  });

  it('isolates state by section id', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    expect(await sectionAcknowledgementStorage.get('guide-a', 'section-2')).toBeNull();
  });

  it('writes under the collision-safe SECTION_ACKNOWLEDGED_PREFIX key shape', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    const key = buildVersionedSectionStorageKey(StorageKeys.SECTION_ACKNOWLEDGED_PREFIX, 'guide-a', 'section-1');
    expect(localStorage.getItem(key)).not.toBeNull();
    expect(localStorage.getItem(`${StorageKeys.SECTION_ACKNOWLEDGED_PREFIX}guide-a-section-1`)).toBeNull();
  });
});

// ============================================================================
// Progress-scan caching — the completion percentage reads these on a render
// path (the Mark complete footer's useSyncExternalStore snapshot), so a
// repeated read must not re-sweep localStorage, and a write must still be
// seen immediately.
// ============================================================================

describe('progress scans are cached per content key and invalidated by writes', () => {
  const CONTENT_KEY = 'bundled:scan-cache';

  beforeEach(async () => {
    localStorage.clear();
    // Through the API, so the caches are invalidated along with storage.
    await interactiveStepStorage.clearAllForContent(CONTENT_KEY);
  });

  function countStorageKeyReads(read: () => void): number {
    const spy = jest.spyOn(Storage.prototype, 'key');
    try {
      read();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  }

  it('does not re-scan localStorage for a repeated step-evidence read', async () => {
    await interactiveStepStorage.setCompleted(CONTENT_KEY, 'section-1', new Set(['step-1', 'step-2']));

    const firstRead = countStorageKeyReads(() => {
      expect(interactiveStepStorage.listAllCompleted(CONTENT_KEY)).toEqual(['step-1', 'step-2']);
    });
    const repeatedReads = countStorageKeyReads(() => {
      interactiveStepStorage.listAllCompleted(CONTENT_KEY);
      interactiveStepStorage.countAllCompleted(CONTENT_KEY);
      interactiveStepStorage.listAllCompleted(CONTENT_KEY);
    });

    expect(firstRead).toBeGreaterThan(0);
    expect(repeatedReads).toBe(0);
  });

  it('sees a step written after a cached read', async () => {
    await interactiveStepStorage.setCompleted(CONTENT_KEY, 'section-1', new Set(['step-1']));
    expect(interactiveStepStorage.countAllCompleted(CONTENT_KEY)).toBe(1);

    await interactiveStepStorage.setCompleted(CONTENT_KEY, 'section-1', new Set(['step-1', 'step-2']));

    expect(interactiveStepStorage.listAllCompleted(CONTENT_KEY)).toEqual(['step-1', 'step-2']);
  });

  it('does not re-scan localStorage for a repeated acknowledgement read', async () => {
    await sectionAcknowledgementStorage.set(CONTENT_KEY, 'section-1', true);

    const firstRead = countStorageKeyReads(() => {
      expect(sectionAcknowledgementStorage.listAllAcknowledged(CONTENT_KEY)).toEqual(['section-1']);
    });
    const repeatedReads = countStorageKeyReads(() => {
      sectionAcknowledgementStorage.listAllAcknowledged(CONTENT_KEY);
      sectionAcknowledgementStorage.countAllAcknowledged(CONTENT_KEY);
    });

    expect(firstRead).toBeGreaterThan(0);
    expect(repeatedReads).toBe(0);
  });

  it('sees an acknowledgement cleared after a cached read', async () => {
    await sectionAcknowledgementStorage.set(CONTENT_KEY, 'section-1', true);
    expect(sectionAcknowledgementStorage.countAllAcknowledged(CONTENT_KEY)).toBe(1);

    await sectionAcknowledgementStorage.clear(CONTENT_KEY, 'section-1');

    expect(sectionAcknowledgementStorage.listAllAcknowledged(CONTENT_KEY)).toEqual([]);
  });

  it('re-scans after the cross-tab invalidation hooks', async () => {
    await interactiveStepStorage.setCompleted(CONTENT_KEY, 'section-1', new Set(['step-1']));
    await sectionAcknowledgementStorage.set(CONTENT_KEY, 'section-1', true);
    expect(interactiveStepStorage.countAllCompleted(CONTENT_KEY)).toBe(1);
    expect(sectionAcknowledgementStorage.countAllAcknowledged(CONTENT_KEY)).toBe(1);

    // Another tab's write lands in localStorage without passing through this
    // tab's storage API, which is exactly what these hooks exist for.
    localStorage.setItem(
      buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, CONTENT_KEY, 'section-2'),
      JSON.stringify(['step-9'])
    );
    localStorage.removeItem(
      buildVersionedSectionStorageKey(StorageKeys.SECTION_ACKNOWLEDGED_PREFIX, CONTENT_KEY, 'section-1')
    );
    interactiveStepStorage.invalidateCountCache(CONTENT_KEY);
    sectionAcknowledgementStorage.invalidateAcknowledgementCache(CONTENT_KEY);

    expect(interactiveStepStorage.countAllCompleted(CONTENT_KEY)).toBe(2);
    expect(sectionAcknowledgementStorage.countAllAcknowledged(CONTENT_KEY)).toBe(0);
  });
});

// ============================================================================
// sectionAcknowledgementStorage.countAllAcknowledged (F-1 follow-up to #909)
// ============================================================================

describe('sectionAcknowledgementStorage.countAllAcknowledged', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns 0 when no acknowledgement entries exist', () => {
    expect(sectionAcknowledgementStorage.countAllAcknowledged('guide-a')).toBe(0);
  });

  it('counts each acknowledged section for the given content key', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    await sectionAcknowledgementStorage.set('guide-a', 'section-2', true);
    expect(sectionAcknowledgementStorage.countAllAcknowledged('guide-a')).toBe(2);
  });

  it('ignores acknowledgement entries belonging to other content keys', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    await sectionAcknowledgementStorage.set('guide-b', 'section-1', true);
    expect(sectionAcknowledgementStorage.countAllAcknowledged('guide-a')).toBe(1);
    expect(sectionAcknowledgementStorage.countAllAcknowledged('guide-b')).toBe(1);
  });

  it('drops cleared entries from the count', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    await sectionAcknowledgementStorage.set('guide-a', 'section-2', true);
    await sectionAcknowledgementStorage.clear('guide-a', 'section-1');
    expect(sectionAcknowledgementStorage.countAllAcknowledged('guide-a')).toBe(1);
  });
});

// ============================================================================
// interactiveStepStorage.clearAllForContent — content-key isolation tests
// ============================================================================

describe('interactiveStepStorage.clearAllForContent — content-key isolation (#1846)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('removes acknowledgement entries for the matched content key', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    await sectionAcknowledgementStorage.set('guide-a', 'section-2', true);

    await interactiveStepStorage.clearAllForContent('guide-a');

    expect(await sectionAcknowledgementStorage.get('guide-a', 'section-1')).toBeNull();
    expect(await sectionAcknowledgementStorage.get('guide-a', 'section-2')).toBeNull();
  });

  it('does NOT remove acknowledgement entries for other content keys', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    await sectionAcknowledgementStorage.set('guide-b', 'section-1', true);

    await interactiveStepStorage.clearAllForContent('guide-a');

    expect(await sectionAcknowledgementStorage.get('guide-a', 'section-1')).toBeNull();
    expect(await sectionAcknowledgementStorage.get('guide-b', 'section-1')).toBe(true);
  });

  it('does not remove progress when another content key shares its prefix', async () => {
    const target = 'bundled:welcome-to-grafana';
    const sibling = 'bundled:welcome-to-grafana-cloud';
    const sectionId = 'section-1';

    await interactiveStepStorage.setCompleted(target, sectionId, new Set(['step-1']));
    await sectionCollapseStorage.set(target, sectionId, true);
    await sectionAcknowledgementStorage.set(target, sectionId, true);
    await sectionDoneStorage.set(target, sectionId, true);

    await interactiveStepStorage.setCompleted(sibling, sectionId, new Set(['step-1']));
    await sectionCollapseStorage.set(sibling, sectionId, true);
    await sectionAcknowledgementStorage.set(sibling, sectionId, true);
    await sectionDoneStorage.set(sibling, sectionId, true);

    await interactiveStepStorage.clearAllForContent(target);

    expect(await interactiveStepStorage.getCompleted(target, sectionId)).toEqual(new Set());
    expect(await sectionCollapseStorage.get(target, sectionId)).toBe(false);
    expect(await sectionAcknowledgementStorage.get(target, sectionId)).toBeNull();
    expect(await sectionDoneStorage.get(target, sectionId)).toBeNull();

    expect(await interactiveStepStorage.getCompleted(sibling, sectionId)).toEqual(new Set(['step-1']));
    expect(await sectionCollapseStorage.get(sibling, sectionId)).toBe(true);
    expect(await sectionAcknowledgementStorage.get(sibling, sectionId)).toBe(true);
    expect(await sectionDoneStorage.get(sibling, sectionId)).toBe(true);
  });

  it('clears versioned progress on subsequent resets without affecting a prefix-sharing sibling', async () => {
    const target = 'bundled:welcome-to-grafana';
    const sibling = 'bundled:welcome-to-grafana-cloud';
    const sectionId = 'section-1';

    await interactiveStepStorage.setCompleted(target, sectionId, new Set(['legacy-step']));
    await interactiveStepStorage.setCompleted(sibling, sectionId, new Set(['sibling-step']));

    await interactiveStepStorage.clearAllForContent(target);

    await interactiveStepStorage.setCompleted(target, sectionId, new Set(['versioned-step']));
    await sectionCollapseStorage.set(target, sectionId, true);
    await sectionAcknowledgementStorage.set(target, sectionId, true);
    await sectionDoneStorage.set(target, sectionId, true);

    await interactiveStepStorage.clearAllForContent(target);

    expect(await interactiveStepStorage.getCompleted(target, sectionId)).toEqual(new Set());
    expect(await sectionCollapseStorage.get(target, sectionId)).toBe(false);
    expect(await sectionAcknowledgementStorage.get(target, sectionId)).toBeNull();
    expect(await sectionDoneStorage.get(target, sectionId)).toBeNull();

    expect(await interactiveStepStorage.getCompleted(sibling, sectionId)).toEqual(new Set(['sibling-step']));
  });
});

// ============================================================================
// interactiveStepStorage.clearAll — ack-prefix sweep TESTS
// ============================================================================

describe('interactiveStepStorage.clearAll — ack prefix sweep (#842)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('removes all SECTION_ACKNOWLEDGED_PREFIX keys from localStorage', async () => {
    await sectionAcknowledgementStorage.set('guide-a', 'section-1', true);
    await sectionAcknowledgementStorage.set('guide-b', 'section-2', true);

    await interactiveStepStorage.clearAll();

    expect(await sectionAcknowledgementStorage.get('guide-a', 'section-1')).toBeNull();
    expect(await sectionAcknowledgementStorage.get('guide-b', 'section-2')).toBeNull();
  });
});

// ============================================================================
// QUOTA-EXCEEDED TOAST (N-3 follow-up from PR #909)
// ============================================================================

describe('warnQuotaExceededOnce — surfaces a single toast across writes', () => {
  const publishMock = jest.fn();
  const originalSetItem = Storage.prototype.setItem;
  let setItemSpy: jest.SpyInstance;
  // When true, the next `setItem` call throws a QuotaExceededError and then
  // the flag flips back to false so the storage helper's fallback / retry
  // write can complete normally. This mirrors the real browser shape where a
  // single write trips the quota but a smaller / cleaned-up write succeeds.
  let throwQuotaOnNextWrite = false;

  beforeEach(() => {
    localStorage.clear();
    publishMock.mockClear();
    __resetQuotaWarningForTests();
    (getAppEvents as jest.Mock).mockReturnValue({ publish: publishMock });
    throwQuotaOnNextWrite = false;

    setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      if (throwQuotaOnNextWrite) {
        throwQuotaOnNextWrite = false;
        const err = new Error('Quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      return originalSetItem.call(this, key, value);
    });
  });

  afterEach(() => {
    setItemSpy.mockRestore();
  });

  it('publishes exactly one alert-warning toast across many quota-exceeded writes', async () => {
    // tabStorage.setTabs: first write throws → catch reduces & retries.
    throwQuotaOnNextWrite = true;
    await tabStorage.setTabs(['tab-1']);

    throwQuotaOnNextWrite = true;
    await tabStorage.setTabs(['tab-2']);

    // journeyCompletionStorage.set: first write throws → catch runs
    // cleanup() (no-op here, since entries < MAX) then retries via recursive
    // set(), which writes successfully because the flag has already flipped.
    throwQuotaOnNextWrite = true;
    await journeyCompletionStorage.set('journey-a', 50);

    throwQuotaOnNextWrite = true;
    await journeyCompletionStorage.set('journey-b', 75);

    // interactiveCompletionStorage.set: identical shape to the journey path.
    throwQuotaOnNextWrite = true;
    await interactiveCompletionStorage.set('guide-a', 25);

    throwQuotaOnNextWrite = true;
    await interactiveCompletionStorage.set('guide-b', 90);

    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledWith({
      type: 'alert-warning',
      payload: [
        'Browser storage full',
        'Your progress may not be saved. Try resetting old guide progress via My Learning to free up space.',
      ],
    });
  });

  it('publishes the toast again after the module flag is reset', async () => {
    throwQuotaOnNextWrite = true;
    await tabStorage.setTabs(['tab-1']);
    expect(publishMock).toHaveBeenCalledTimes(1);

    // Simulate a fresh page lifecycle.
    __resetQuotaWarningForTests();

    throwQuotaOnNextWrite = true;
    await tabStorage.setTabs(['tab-2']);
    expect(publishMock).toHaveBeenCalledTimes(2);
  });

  it('does not throw when getAppEvents() itself throws (e.g. uninitialized runtime)', async () => {
    (getAppEvents as jest.Mock).mockImplementation(() => {
      throw new Error('grafana/runtime not initialized');
    });

    throwQuotaOnNextWrite = true;
    await expect(tabStorage.setTabs(['tab-1'])).resolves.toBeUndefined();
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('retries the toast on a later write when getAppEvents() threw on the first attempt', async () => {
    // First write: runtime not initialized → publish never runs, flag
    // must remain false so a later write can still surface the toast.
    (getAppEvents as jest.Mock).mockImplementation(() => {
      throw new Error('grafana/runtime not initialized');
    });

    throwQuotaOnNextWrite = true;
    await tabStorage.setTabs(['tab-1']);
    expect(publishMock).not.toHaveBeenCalled();

    // Runtime initialized between writes — the helper must surface the
    // toast now instead of staying permanently silent.
    (getAppEvents as jest.Mock).mockImplementation(() => ({ publish: publishMock }));

    throwQuotaOnNextWrite = true;
    await tabStorage.setTabs(['tab-2']);
    expect(publishMock).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// GUIDE RESPONSE STORAGE — OWN-KEY LOOKUPS
// ============================================================================

describe('guideResponseStorage — own-key lookups', () => {
  it('serializes rapid writes, deletes, and merges without losing another guide', async () => {
    await Promise.all([
      guideResponseStorage.setResponse('first', 'signals', 'logs'),
      guideResponseStorage.setResponse('first', 'environments', 'development'),
      guideResponseStorage.setResponse('second', 'signals', 'metrics'),
      guideResponseStorage.setResponse('first', 'signals', 'logs,traces'),
      guideResponseStorage.deleteResponse('first', 'environments'),
      guideResponseStorage.mergeResponses('first', { regions: 'west' }),
    ]);
    expect(await guideResponseStorage.getForGuide('first')).toEqual({ signals: 'logs,traces', regions: 'west' });
    expect(await guideResponseStorage.getForGuide('second')).toEqual({ signals: 'metrics' });
  });
  beforeEach(() => {
    localStorage.clear();
    // Seeded so getAll() parses a fresh container instead of returning the module default.
    localStorage.setItem(StorageKeys.GUIDE_RESPONSES, JSON.stringify({}));
  });

  it('round-trips responses for an ordinary guide id', async () => {
    await guideResponseStorage.setResponse('docs-grafana-alerting', 'region', 'us-east-1');

    await expect(guideResponseStorage.getForGuide('docs-grafana-alerting')).resolves.toEqual({ region: 'us-east-1' });
    await expect(guideResponseStorage.getResponse('docs-grafana-alerting', 'region')).resolves.toBe('us-east-1');

    await guideResponseStorage.deleteResponse('docs-grafana-alerting', 'region');

    await expect(guideResponseStorage.getForGuide('docs-grafana-alerting')).resolves.toEqual({});
    await expect(guideResponseStorage.getResponse('docs-grafana-alerting', 'region')).resolves.toBeUndefined();
  });

  it('keeps legitimate falsy values distinguishable from an absent response', async () => {
    await guideResponseStorage.setResponse('docs-grafana-alerting', 'enabled', false);
    await guideResponseStorage.setResponse('docs-grafana-alerting', 'count', 0);
    await guideResponseStorage.setResponse('docs-grafana-alerting', 'note', '');

    await expect(guideResponseStorage.getResponse('docs-grafana-alerting', 'enabled')).resolves.toBe(false);
    await expect(guideResponseStorage.getResponse('docs-grafana-alerting', 'count')).resolves.toBe(0);
    await expect(guideResponseStorage.getResponse('docs-grafana-alerting', 'note')).resolves.toBe('');
    await expect(guideResponseStorage.getResponse('docs-grafana-alerting', 'missing')).resolves.toBeUndefined();
  });

  it('misses a guide id naming an inherited member instead of resolving through the prototype chain', async () => {
    const responses = await guideResponseStorage.getForGuide('__proto__');

    expect(responses).not.toBe(Object.prototype);
    expect(responses).toEqual({});
    await expect(guideResponseStorage.getResponse('__proto__', 'toString')).resolves.toBeUndefined();
  });

  it('leaves Object.prototype unmodified when writing under a guide id naming an inherited member', async () => {
    try {
      await guideResponseStorage.setResponse('__proto__', 'ownKeyProbe', 'written');

      expect(({} as Record<string, unknown>).ownKeyProbe).toBeUndefined();
      expect(Object.hasOwn(Object.prototype, 'ownKeyProbe')).toBe(false);
    } finally {
      delete (Object.prototype as unknown as Record<string, unknown>).ownKeyProbe;
    }
  });

  it('leaves Object.prototype unmodified when deleting under a guide id naming an inherited member', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, 'toLocaleString');

    try {
      await guideResponseStorage.deleteResponse('__proto__', 'toLocaleString');

      expect(Object.hasOwn(Object.prototype, 'toLocaleString')).toBe(true);
    } finally {
      if (descriptor && !Object.hasOwn(Object.prototype, 'toLocaleString')) {
        Object.defineProperty(Object.prototype, 'toLocaleString', descriptor);
      }
    }
  });

  it('misses a variable name naming an inherited member', async () => {
    await guideResponseStorage.setResponse('docs-grafana-alerting', 'region', 'us-east-1');

    await expect(guideResponseStorage.getResponse('docs-grafana-alerting', 'toString')).resolves.toBeUndefined();
  });
});

// ============================================================================
// Prefix-sharing content keys (#1846)
//
// `bundled:welcome-to-grafana` and `bundled:welcome-to-grafana-cloud` both
// ship. The superseded key shape joined the content key and the section id
// with a hyphen and marked neither boundary, so a scan for the first also
// matched every record belonging to the second.
// ============================================================================

const SHORT_GUIDE = 'bundled:welcome-to-grafana';
const LONG_GUIDE = 'bundled:welcome-to-grafana-cloud';

describe('progress counters — prefix-sharing content keys', () => {
  beforeEach(() => {
    localStorage.clear();
    interactiveStepStorage.invalidateCountCache(SHORT_GUIDE);
    interactiveStepStorage.invalidateCountCache(LONG_GUIDE);
  });

  it('counts no steps for a guide whose only records belong to a longer-named neighbour', async () => {
    await interactiveStepStorage.setCompleted(LONG_GUIDE, 'section-1', new Set(['cloud-step-1', 'cloud-step-2']));

    expect(interactiveStepStorage.countAllCompleted(SHORT_GUIDE)).toBe(0);
    expect(interactiveStepStorage.countAllCompleted(LONG_GUIDE)).toBe(2);
  });

  it('counts only its own steps when both guides have records', async () => {
    await interactiveStepStorage.setCompleted(SHORT_GUIDE, 'section-1', new Set(['step-1']));
    await interactiveStepStorage.setCompleted(LONG_GUIDE, 'section-1', new Set(['cloud-step-1', 'cloud-step-2']));

    expect(interactiveStepStorage.countAllCompleted(SHORT_GUIDE)).toBe(1);
    expect(interactiveStepStorage.countAllCompleted(LONG_GUIDE)).toBe(2);
  });

  it('counts no acknowledgements for a guide whose only records belong to a longer-named neighbour', async () => {
    await sectionAcknowledgementStorage.set(LONG_GUIDE, 'section-1', true);

    expect(sectionAcknowledgementStorage.countAllAcknowledged(SHORT_GUIDE)).toBe(0);
    expect(sectionAcknowledgementStorage.countAllAcknowledged(LONG_GUIDE)).toBe(1);
  });

  it('reports no progress for a guide whose neighbour holds the only records', async () => {
    await interactiveStepStorage.setCompleted(LONG_GUIDE, 'section-1', new Set(['cloud-step-1']));

    expect(await interactiveStepStorage.hasProgress(SHORT_GUIDE)).toBe(false);
    expect(await interactiveStepStorage.hasProgress(LONG_GUIDE)).toBe(true);
  });

  it('reads back only its own section state, section by section', async () => {
    await interactiveStepStorage.setCompleted(LONG_GUIDE, 'section-1', new Set(['cloud-step-1']));
    await sectionCollapseStorage.set(LONG_GUIDE, 'section-1', true);
    await sectionDoneStorage.set(LONG_GUIDE, 'section-1', true);

    expect(await interactiveStepStorage.getCompleted(SHORT_GUIDE, 'section-1')).toEqual(new Set());
    expect(await sectionCollapseStorage.get(SHORT_GUIDE, 'section-1')).toBe(false);
    expect(await sectionDoneStorage.get(SHORT_GUIDE, 'section-1')).toBeNull();
  });

  it('keeps the two guides isolated after only one of them has been reset', async () => {
    await interactiveStepStorage.setCompleted(SHORT_GUIDE, 'section-1', new Set(['step-1']));
    await interactiveStepStorage.setCompleted(LONG_GUIDE, 'section-1', new Set(['cloud-step-1', 'cloud-step-2']));

    await interactiveStepStorage.clearAllForContent(LONG_GUIDE);
    interactiveStepStorage.invalidateCountCache(SHORT_GUIDE);

    expect(interactiveStepStorage.countAllCompleted(LONG_GUIDE)).toBe(0);
    expect(interactiveStepStorage.countAllCompleted(SHORT_GUIDE)).toBe(1);
  });
});

describe('interactiveStepStorage.clearAllForContent — a reset that cannot complete says so', () => {
  beforeEach(() => {
    localStorage.clear();
    interactiveStepStorage.invalidateCountCache(SHORT_GUIDE);
  });

  it('rejects when a record survives the reset', async () => {
    await interactiveStepStorage.setCompleted(SHORT_GUIDE, 'section-1', new Set(['step-1']));
    const removeItem = jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => undefined);

    try {
      await expect(interactiveStepStorage.clearAllForContent(SHORT_GUIDE)).rejects.toThrow(/left 1 record/);
    } finally {
      removeItem.mockRestore();
    }

    expect(await interactiveStepStorage.getCompleted(SHORT_GUIDE, 'section-1')).toEqual(new Set(['step-1']));
  });

  it('resolves once every record for the guide is gone', async () => {
    await interactiveStepStorage.setCompleted(SHORT_GUIDE, 'section-1', new Set(['step-1']));
    await sectionCollapseStorage.set(SHORT_GUIDE, 'section-1', true);
    await sectionAcknowledgementStorage.set(SHORT_GUIDE, 'section-1', true);
    await sectionDoneStorage.set(SHORT_GUIDE, 'section-1', true);

    await expect(interactiveStepStorage.clearAllForContent(SHORT_GUIDE)).resolves.toBeUndefined();

    expect(await interactiveStepStorage.getCompleted(SHORT_GUIDE, 'section-1')).toEqual(new Set());
    expect(await sectionCollapseStorage.get(SHORT_GUIDE, 'section-1')).toBe(false);
    expect(await sectionAcknowledgementStorage.get(SHORT_GUIDE, 'section-1')).toBeNull();
    expect(await sectionDoneStorage.get(SHORT_GUIDE, 'section-1')).toBeNull();
  });

  // owd-emitted-guard-remote-tombstones: this namespace is local-only
  // (createLocalStorage(), never createUserStorage()) precisely so it never
  // breeds a hybrid-backend timestamp companion — even when a real Grafana
  // user-storage backend IS active for every other namespace, which this
  // case sets up deliberately to prove the guard opts out of it.
  it('clears every completion dedupe guard with a plain delete, no backend companion, even with a hybrid backend active', async () => {
    jest.useFakeTimers();
    const grafanaStorage = {
      getItem: jest.fn(async () => null),
      setItem: jest.fn(async () => undefined),
    };
    setGlobalStorage(createHybridStorage(grafanaStorage));

    try {
      await completionEmittedStorage.markEmitted('guide:bundled:one');
      await completionEmittedStorage.markEmitted('guide:bundled:two');

      const setItem = jest.spyOn(Storage.prototype, 'setItem');
      await completionEmittedStorage.clearAll();
      const writtenKeys = setItem.mock.calls
        .map(([key]) => key)
        .filter((key): key is string => typeof key === 'string');
      setItem.mockRestore();

      expect(completionEmittedStorage.isEmitted('guide:bundled:one')).toBe(false);
      expect(completionEmittedStorage.isEmitted('guide:bundled:two')).toBe(false);
      // A plain delete writes nothing — no companion, unlike the hybrid
      // backend's removeItem, which this namespace no longer goes through.
      expect(writtenKeys).toEqual([]);
      expect(grafanaStorage.setItem).not.toHaveBeenCalled();
      // Nothing left under the namespace at all, guards or companions.
      expect(Object.keys(localStorage).filter((key) => key.startsWith(StorageKeys.COMPLETION_EMITTED_PREFIX))).toEqual(
        []
      );
    } finally {
      setGlobalStorage(createLocalStorage());
      jest.useRealTimers();
    }
  });

  // The other half of owd-emitted-guard-remote-tombstones's required fix:
  // clearing a guard that was never set must not write anything either.
  it('does not write when clearing a guard that was never set', async () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem');
    const removeItem = jest.spyOn(Storage.prototype, 'removeItem');

    await completionEmittedStorage.clear('guide:bundled:never-marked');

    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    setItem.mockRestore();
    removeItem.mockRestore();
  });

  it('keeps the analytics once-guard apart from the durable completion guard', async () => {
    await completionEmittedStorage.markEmitted('guide:bundled:shared');
    await completionReportedStorage.markEmitted('guide:bundled:shared');

    await completionReportedStorage.clearAll();

    expect(completionEmittedStorage.isEmitted('guide:bundled:shared')).toBe(true);
    expect(completionReportedStorage.isEmitted('guide:bundled:shared')).toBe(false);
    expect(Object.keys(localStorage).filter((key) => key.startsWith(StorageKeys.COMPLETION_REPORTED_PREFIX))).toEqual(
      []
    );
    await completionEmittedStorage.clearAll();
  });

  it('writes no record of its own, and sends nothing to Grafana', async () => {
    // The interim scheme completed a reset by writing a per-content marker, so
    // a refused write left the old progress live and still read. Nothing is
    // written now: progress records are local-only, so their removal leaves no
    // deletion companion and queues no remote tombstone either.
    jest.useFakeTimers();
    const grafanaStorage = {
      getItem: jest.fn(async () => null),
      setItem: jest.fn(async () => undefined),
    };
    setGlobalStorage(createHybridStorage(grafanaStorage));

    try {
      await interactiveStepStorage.setCompleted(SHORT_GUIDE, 'section-1', new Set(['step-1']));
      await sectionDoneStorage.set(SHORT_GUIDE, 'section-1', true);
      const progressKeys = [
        buildVersionedSectionStorageKey(StorageKeys.INTERACTIVE_STEPS_PREFIX, SHORT_GUIDE, 'section-1'),
        buildVersionedSectionStorageKey(StorageKeys.SECTION_DONE_PREFIX, SHORT_GUIDE, 'section-1'),
      ];
      expect(progressKeys.map((key) => localStorage.getItem(key))).not.toContain(null);
      const setItem = jest.spyOn(Storage.prototype, 'setItem');

      await expect(interactiveStepStorage.clearAllForContent(SHORT_GUIDE)).resolves.toBeUndefined();

      const writtenKeys = setItem.mock.calls
        .map(([key]) => key)
        .filter((key): key is string => typeof key === 'string' && key.startsWith('grafana-pathfinder-app-'));
      setItem.mockRestore();

      expect(progressKeys.map((key) => localStorage.getItem(key))).toEqual([null, null]);
      expect(writtenKeys).toEqual([]);
      await jest.runAllTimersAsync();
      expect(grafanaStorage.setItem).not.toHaveBeenCalled();
      expect(Object.keys(localStorage).filter((key) => key.startsWith(StorageKeys.CONTENT_PROGRESS_V2_PREFIX))).toEqual(
        []
      );
    } finally {
      setGlobalStorage(createLocalStorage());
      jest.useRealTimers();
    }
  });
});

describe('kiosk response persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    setGlobalStorage(createLocalStorage());
  });
  it('announces merged responses with the guide-scoped wildcard event', async () => {
    const listener = jest.fn();
    window.addEventListener(StorageEvents.GuideResponseChanged, listener);
    try {
      await guideResponseStorage.mergeResponses('first', { appUrl: 'https://example.com' });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].detail).toEqual({ guideId: 'first', variableName: '*', value: undefined });
    } finally {
      window.removeEventListener(StorageEvents.GuideResponseChanged, listener);
    }
  });
  it('merges submitted keys, survives a storage reload and isolates guides', async () => {
    await guideResponseStorage.setResponse('first', 'other', 'preserved');
    await guideResponseStorage.mergeResponses('second', { appUrl: 'https://second.example' });
    await guideResponseStorage.mergeResponses('first', { appUrl: 'https://old.example' });
    await guideResponseStorage.mergeResponses('first', { appUrl: 'https://new.example' });
    setGlobalStorage(createLocalStorage());
    expect(await guideResponseStorage.getForGuide('first')).toEqual({
      other: 'preserved',
      appUrl: 'https://new.example',
    });
    expect(await guideResponseStorage.getForGuide('second')).toEqual({ appUrl: 'https://second.example' });
  });
  it('reports storage failures instead of claiming success', async () => {
    setGlobalStorage({
      ...createLocalStorage(),
      setItem: async () => {
        throw new Error('Unavailable');
      },
    });
    await expect(guideResponseStorage.mergeResponses('first', { appUrl: 'https://example.com' })).rejects.toThrow(
      'Unavailable'
    );
  });
  it('rejects prototype keys', async () => {
    await expect(guideResponseStorage.mergeResponses('first', JSON.parse('{"__proto__":"x"}'))).rejects.toThrow(
      'Invalid'
    );
  });
});
