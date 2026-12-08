/**
 * Tests for useBackendSaveFlow — the block editor's backend draft/publish/unpublish
 * orchestration: resource-name tracking, overwrite-conflict confirmation, status
 * derivation, single reads of the tracked guide, notifications, and error handling.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { getAppEvents } from '@grafana/runtime';

import { StorageKeys } from '../../../lib/storage-keys';
import type { JsonGuide } from '../types';

import {
  useBackendSaveFlow,
  type BackendSaveFlowGuideEntry,
  type BackendSaveFlowGuidesInterface,
} from './useBackendSaveFlow';

import { trackBlockEditorSave } from '../block-editor-analytics';

jest.mock('@grafana/runtime', () => ({ getAppEvents: jest.fn() }));
const overwritePromptShown = jest.fn();
const spans: string[] = [];
jest.mock('../block-editor-analytics', () => ({
  saveSpanOutcome: jest.fn(),
  trackBlockEditorSave: jest.fn((_action, _context, work) =>
    work({
      request: (phase: string, run: () => Promise<unknown>) => {
        spans.push(phase);
        return run();
      },
      overwritePromptShown,
    })
  ),
}));
const trackSave = jest.mocked(trackBlockEditorSave);

const STORAGE_KEY = StorageKeys.BLOCK_EDITOR_BACKEND_TRACKING;
const publish = jest.fn();

beforeEach(() => {
  localStorage.clear();
  publish.mockClear();
  trackSave.mockClear();
  overwritePromptShown.mockClear();
  spans.length = 0;
  (getAppEvents as jest.Mock).mockReturnValue({ publish });
});

function guide(overrides: Partial<JsonGuide> = {}): JsonGuide {
  return {
    id: 'g1',
    title: 'Guide one',
    blocks: [{ id: 'b1', type: 'markdown', content: 'hi' }],
    ...overrides,
  } as unknown as JsonGuide;
}

function makeGuideEntry(
  name: string,
  title: string,
  status: 'draft' | 'published' = 'draft'
): BackendSaveFlowGuideEntry {
  return { metadata: { name }, spec: { title, status } };
}

/** `stored` is the server: readGuide serves a fresh copy from it, as a real read would, so a test can change it between reads. */
function makeBackendGuides(
  stored: BackendSaveFlowGuideEntry[] = [],
  overrides: Partial<BackendSaveFlowGuidesInterface> = {}
): BackendSaveFlowGuidesInterface {
  return {
    saveGuide: jest.fn().mockResolvedValue(undefined),
    readGuide: jest.fn(async (name: string) => {
      const found = stored.find((entry) => entry.metadata.name === name);
      return found && JSON.parse(JSON.stringify(found));
    }),
    unpublishGuide: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const flushReads = () => act(async () => {});

describe('useBackendSaveFlow — initial state', () => {
  it('starts as not-saved with no persisted tracking', () => {
    const editor = { getGuide: () => guide() };
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides: makeBackendGuides() }));

    expect(result.current.currentGuideResourceName).toBeNull();
    expect(result.current.publishedStatus).toBe('not-saved');
    expect(result.current.hasUnsyncedChanges).toBe(false);
  });

  it('restores resourceName and lastPublishedJson from localStorage on mount', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ resourceName: 'g1', backendStatus: 'draft', lastPublishedJson: '{"a":1}' })
    );
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Guide one', 'draft')]);

    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
    await flushReads();

    expect(result.current.currentGuideResourceName).toBe('g1');
    expect(result.current.publishedStatus).toBe('draft');
    expect(result.current.lastPublishedJson).toBe('{"a":1}');
    expect(backendGuides.readGuide).toHaveBeenCalledWith('g1');
  });

  it('shows a tracked guide as published from its single read, with no list to find it in', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ resourceName: 'g1', lastPublishedJson: null }));
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Guide one', 'published')]);

    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => guide() }, backendGuides }));

    await waitFor(() => expect(result.current.publishedStatus).toBe('published'));
  });

  it('keeps the tracked guide as a draft when its read fails', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ resourceName: 'g1', lastPublishedJson: null }));
    const backendGuides = makeBackendGuides([], { readGuide: jest.fn().mockRejectedValue(new Error('denied')) });

    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => guide() }, backendGuides }));
    await flushReads();

    expect(result.current.publishedStatus).toBe('draft');
    expect(result.current.currentGuideMetadata).toBeNull();
    warnSpy.mockRestore();
  });
});

describe('useBackendSaveFlow — performSaveDraft', () => {
  it('saves a new guide as draft, tracks the resource name, and notifies success', async () => {
    const g = guide();
    const editor = { getGuide: () => g };
    const backendGuides = makeBackendGuides();

    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).toHaveBeenCalledWith(g, undefined, undefined, 'draft', false, undefined);
    expect(result.current.currentGuideResourceName).toBe('g1');
    expect(result.current.lastPublishedJson).toBe(JSON.stringify(g));
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'alert-success', payload: ['Guide saved as draft.'] })
    );
  });

  it('rejects an empty guide without calling saveGuide', async () => {
    const editor = { getGuide: () => guide({ blocks: [] }) };
    const backendGuides = makeBackendGuides();
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'alert-error',
        payload: ['Cannot save guide', 'Add at least one block before saving.'],
      })
    );
  });

  it('notifies an error and does not throw when saveGuide rejects', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation();
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([], { saveGuide: jest.fn().mockRejectedValue(new Error('network down')) });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'alert-error', payload: ['Save failed', 'network down'] })
    );
    expect(result.current.currentGuideResourceName).toBeNull();
    errSpy.mockRestore();
  });
});

describe('useBackendSaveFlow — author details', () => {
  it('hands the guide details to saveGuide so an explicit author choice reaches the manifest', async () => {
    const g = guide();
    const guideDetails = { authorName: 'Dana', team: 'Docs' };
    const backendGuides = makeBackendGuides();
    const { result } = renderHook(() =>
      useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides, guideDetails })
    );

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).toHaveBeenCalledWith(g, undefined, undefined, 'draft', false, guideDetails);
  });

  it('announces the name a save chose for an unauthored guide', async () => {
    const announceAuthor = jest.fn();
    const backendGuides = makeBackendGuides([], {
      saveGuide: jest
        .fn()
        .mockResolvedValue({ defaultedAuthor: { name: 'Sam Rivera', replacedName: 'pathfinder-mcp' } }),
    });
    const { result } = renderHook(() =>
      useBackendSaveFlow({ editor: { getGuide: () => guide() }, backendGuides, announceAuthor })
    );

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(announceAuthor).toHaveBeenCalledWith({ name: 'Sam Rivera', replacedName: 'pathfinder-mcp' });
  });

  it('stays quiet when the guide already had an author', async () => {
    const announceAuthor = jest.fn();
    const backendGuides = makeBackendGuides([], { saveGuide: jest.fn().mockResolvedValue({}) });
    const { result } = renderHook(() =>
      useBackendSaveFlow({ editor: { getGuide: () => guide() }, backendGuides, announceAuthor })
    );

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(announceAuthor).not.toHaveBeenCalled();
  });

  describe('details that differ from the stored author', () => {
    const tracked = () => {
      const g = guide();
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ resourceName: 'g1', backendStatus: 'draft', lastPublishedJson: JSON.stringify(g) })
      );
      const entry = makeGuideEntry('g1', 'Guide one', 'draft');
      entry.spec.manifest = { author: { name: 'Sam Rivera', team: 'Docs' } };
      return { editor: { getGuide: () => g }, backendGuides: makeBackendGuides([entry]) };
    };

    it('count as unsynced changes on an otherwise synced draft', async () => {
      const { editor, backendGuides } = tracked();

      const { result, rerender } = renderHook(
        ({ guideDetails }) => useBackendSaveFlow({ editor, backendGuides, guideDetails }),
        { initialProps: { guideDetails: {} as { authorName?: string; team?: string } } }
      );
      await flushReads();
      expect(result.current.hasUnsyncedChanges).toBe(false);

      rerender({ guideDetails: { authorName: 'Dana' } });
      expect(result.current.hasUnsyncedChanges).toBe(true);

      rerender({ guideDetails: { team: '' } });
      expect(result.current.hasUnsyncedChanges).toBe(true);
    });

    it('do not count once they match what is stored', async () => {
      const { editor, backendGuides } = tracked();

      const { result } = renderHook(() =>
        useBackendSaveFlow({ editor, backendGuides, guideDetails: { authorName: 'Sam Rivera', team: 'Docs' } })
      );
      await flushReads();

      expect(result.current.hasUnsyncedChanges).toBe(false);
    });
  });
});

describe('useBackendSaveFlow — handlePostToBackend', () => {
  it('publishes a new guide and marks it published', async () => {
    const g = guide();
    const editor = { getGuide: () => g };
    const stored: BackendSaveFlowGuideEntry[] = [];
    const backendGuides = makeBackendGuides(stored, {
      saveGuide: jest.fn(async () => {
        stored.push(makeGuideEntry('g1', 'Guide one', 'published'));
      }),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    await act(async () => {
      await result.current.handlePostToBackend();
    });

    expect(backendGuides.saveGuide).toHaveBeenCalledWith(g, undefined, undefined, 'published', false, undefined);
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ payload: ['Guide published.'] }));
    expect(result.current.publishedStatus).toBe('published');
  });
});

describe('useBackendSaveFlow — resourceVersion', () => {
  const trackedAt = (resourceVersion: string) => {
    const g = guide();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ resourceName: 'g1', backendStatus: 'draft', lastPublishedJson: JSON.stringify(g) })
    );
    const entry = makeGuideEntry('g1', 'Guide one');
    entry.metadata.resourceVersion = resourceVersion;
    return { g, entry };
  };

  it('saves with the resourceVersion of the tracked guide as last read', async () => {
    const { g, entry } = trackedAt('7');
    const backendGuides = makeBackendGuides([entry]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).toHaveBeenCalledWith(
      g,
      'g1',
      expect.objectContaining({ resourceVersion: '7' }),
      'draft',
      false,
      undefined
    );
  });

  it('re-reads after a save, so the next save carries the version that save wrote', async () => {
    const { g, entry } = trackedAt('7');
    const backendGuides = makeBackendGuides([entry], {
      saveGuide: jest.fn(async () => {
        entry.metadata.resourceVersion = String(Number(entry.metadata.resourceVersion) + 1);
      }),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();

    await act(async () => {
      await result.current.performSaveDraft();
    });
    await act(async () => {
      await result.current.performSaveDraft();
    });

    const versions = (backendGuides.saveGuide as jest.Mock).mock.calls.map(
      ([, , metadata]) => metadata.resourceVersion
    );
    expect(versions).toEqual(['7', '8']);
  });

  it('keeps the pre-save version when the write answers with no resource and the re-read fails, so the next save fails closed', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const { g, entry } = trackedAt('7');
    const backendGuides = makeBackendGuides([entry]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();
    (backendGuides.readGuide as jest.Mock).mockRejectedValueOnce(new Error('blip'));

    await act(async () => {
      await result.current.performSaveDraft();
    });
    await act(async () => {
      await result.current.performSaveDraft();
    });

    // Version 7 is stale once the first save landed, so the server answers the second save with a 409
    // instead of letting it overwrite whatever another author wrote in between.
    const [, second] = (backendGuides.saveGuide as jest.Mock).mock.calls;
    expect(second[2]).toMatchObject({ name: 'g1', resourceVersion: '7' });
    warnSpy.mockRestore();
  });

  it("takes the next save's version from the write's response, with no re-read", async () => {
    const { g, entry } = trackedAt('7');
    const written = makeGuideEntry('g1', 'Guide one');
    written.metadata.resourceVersion = '8';
    const backendGuides = makeBackendGuides([entry], { saveGuide: jest.fn().mockResolvedValue({ written }) });
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();
    const readsBeforeSaving = (backendGuides.readGuide as jest.Mock).mock.calls.length;

    await act(async () => {
      await result.current.performSaveDraft();
    });
    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect((backendGuides.readGuide as jest.Mock).mock.calls.length).toBe(readsBeforeSaving);
    const [, second] = (backendGuides.saveGuide as jest.Mock).mock.calls;
    expect(second[2]).toMatchObject({ resourceVersion: '8' });
  });

  it('takes the version and status from the unpublish response', async () => {
    const { g, entry } = trackedAt('7');
    entry.spec.status = 'published';
    const written = makeGuideEntry('g1', 'Guide one', 'draft');
    written.metadata.resourceVersion = '8';
    const backendGuides = makeBackendGuides([entry], { unpublishGuide: jest.fn().mockResolvedValue(written) });
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await waitFor(() => expect(result.current.publishedStatus).toBe('published'));

    await act(async () => {
      await result.current.performUnpublish();
    });

    expect(result.current.publishedStatus).toBe('draft');
    expect(result.current.currentGuideMetadata).toMatchObject({ resourceVersion: '8' });
  });

  it('keeps a just-published guide published when its re-read fails, so Save cannot unpublish it', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const { g, entry } = trackedAt('7');
    const backendGuides = makeBackendGuides([entry]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();
    expect(result.current.publishedStatus).toBe('draft');
    (backendGuides.readGuide as jest.Mock).mockRejectedValueOnce(new Error('blip'));

    await act(async () => {
      await result.current.handlePostToBackend();
    });

    expect(result.current.publishedStatus).toBe('published');
    expect(result.current.currentGuideMetadata).toMatchObject({ name: 'g1', resourceVersion: '7' });
    warnSpy.mockRestore();
  });
});

describe('useBackendSaveFlow — while a write is settling', () => {
  function deferredRead() {
    let resolve!: (value: BackendSaveFlowGuideEntry | undefined) => void;
    const promise = new Promise<BackendSaveFlowGuideEntry | undefined>((r) => (resolve = r));
    return { promise, resolve };
  }

  it('shows a just-published guide as published, with its old version, before the re-read lands', async () => {
    const g = guide();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ resourceName: 'g1', lastPublishedJson: JSON.stringify(g) }));
    const entry = makeGuideEntry('g1', 'Guide one');
    entry.metadata.resourceVersion = '7';
    const backendGuides = makeBackendGuides([entry]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();
    const reread = deferredRead();
    (backendGuides.readGuide as jest.Mock).mockReturnValueOnce(reread.promise);

    let publishing!: Promise<void>;
    await act(async () => {
      publishing = result.current.handlePostToBackend();
    });

    expect(result.current.publishedStatus).toBe('published');
    expect(result.current.currentGuideMetadata).toMatchObject({ resourceVersion: '7' });
    expect(result.current.isBusy).toBe(true);

    const landed = makeGuideEntry('g1', 'Guide one', 'published');
    landed.metadata.resourceVersion = '8';
    await act(async () => {
      reread.resolve(landed);
      await publishing;
    });
    expect(result.current.isBusy).toBe(false);
    expect(result.current.currentGuideMetadata).toMatchObject({ resourceVersion: '8' });
  });

  it("tracks a first save's name at once and ignores a second save until the first settles", async () => {
    const g = guide();
    const backendGuides = makeBackendGuides();
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    const reread = deferredRead();
    (backendGuides.readGuide as jest.Mock)
      .mockResolvedValueOnce(undefined) // name-collision check: nothing stored yet
      .mockReturnValueOnce(reread.promise);

    let saving!: Promise<void>;
    await act(async () => {
      saving = result.current.performSaveDraft();
    });
    expect(result.current.currentGuideResourceName).toBe('g1');
    expect(result.current.publishedStatus).toBe('draft');

    await act(async () => {
      await result.current.performSaveDraft();
    });
    expect(backendGuides.saveGuide).toHaveBeenCalledTimes(1);

    await act(async () => {
      reread.resolve(makeGuideEntry('g1', 'Guide one'));
      await saving;
    });
    expect(result.current.isBusy).toBe(false);
  });
});

describe('recovering a deleted guide', () => {
  const draft = guide({ title: 'My local edits' });
  const saved = { metadata: { name: 'g1', resourceVersion: '4' }, spec: { title: 'Original' } };
  const editor = { getGuide: () => draft };

  it.each(['library', 'restore', 'update', 'unpublish'] as const)(
    'keeps the draft and creates it on request after a %s deletion',
    async (source) => {
      const backendGuides = makeBackendGuides([], { saveGuide: jest.fn().mockResolvedValue({ written: saved }) });
      const localDraft = JSON.stringify({ guide: draft, viewMode: 'edit', version: 2 });
      localStorage.setItem(StorageKeys.BLOCK_EDITOR_STATE, localDraft);
      if (source === 'restore') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ resourceName: 'g1' }));
      }
      const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
      await flushReads();
      if (source !== 'restore') {
        act(() => result.current.trackLoadedGuide(draft, 'g1', saved));
        if (source === 'library') {
          act(() => result.current.forgetDeletedGuide('another-guide'));
          expect(result.current.currentGuideResourceName).toBe('g1');
          act(() => result.current.forgetDeletedGuide('g1'));
        } else if (source === 'unpublish') {
          (backendGuides.unpublishGuide as jest.Mock).mockRejectedValueOnce({ status: 404 });
          await act(() => result.current.performUnpublish());
        } else {
          (backendGuides.saveGuide as jest.Mock).mockRejectedValueOnce({ status: 404 });
          await act(() => result.current.performSaveDraft());
        }
      }
      expect(result.current.canSaveAsNew).toBe(true);
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
      expect(localStorage.getItem(StorageKeys.BLOCK_EDITOR_STATE)).toBe(localDraft);
      expect(result.current.lastPublishedJson).toBeNull();
      await act(() => result.current.performSaveDraft());
      expect(backendGuides.readGuide).toHaveBeenCalledTimes(source === 'restore' ? 1 : 0);
      expect(backendGuides.saveGuide).toHaveBeenLastCalledWith(draft, undefined, undefined, 'draft', false, undefined);
      expect(result.current.canSaveAsNew).toBe(false);
    }
  );

  it('shares a pending restore read with a save made while the editor is opening', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ resourceName: 'g1' }));
    let finishRead!: (entry: undefined) => void;
    const backendGuides = makeBackendGuides([], {
      readGuide: jest.fn(
        () =>
          new Promise<undefined>((resolve) => {
            finishRead = resolve;
          })
      ),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
    await act(async () => {
      const saving = result.current.performSaveDraft();
      finishRead(undefined);
      await saving;
    });
    expect(backendGuides.readGuide).toHaveBeenCalledTimes(1);
    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
    expect(result.current.canSaveAsNew).toBe(true);
    await expect(trackSave.mock.results.at(-1)!.value).resolves.toEqual({ outcome: 'guide_deleted' });
  });

  it('stops on the first missing read during a save and handles a reclaimed name without overwriting', async () => {
    const backendGuides = makeBackendGuides();
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
    act(() => result.current.trackLoadedGuide(draft, 'g1', makeGuideEntry('g1', 'Original')));
    await act(() => result.current.performSaveDraft());
    expect(result.current.canSaveAsNew).toBe(true);
    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
    (backendGuides.saveGuide as jest.Mock).mockRejectedValueOnce({ status: 409 });
    await act(() => result.current.performSaveDraft());
    expect(backendGuides.readGuide).toHaveBeenCalledTimes(1);
    expect(backendGuides.saveGuide).toHaveBeenCalledTimes(1);
    expect(result.current.currentGuideResourceName).toBeNull();
    expect(result.current.canSaveAsNew).toBe(false);
    (backendGuides.readGuide as jest.Mock).mockResolvedValue(saved);
    let saving!: Promise<void>;
    await act(async () => {
      saving = result.current.performSaveDraft();
    });
    expect(result.current.confirmModal.isOpen).toBe(true);
    await act(async () => {
      result.current.confirmModal.onCancel();
      await saving;
    });
    expect(backendGuides.saveGuide).toHaveBeenCalledTimes(1);
  });
});

describe('useBackendSaveFlow — after a failed restore read', () => {
  // The restore read failed, so the editor holds no status or version for the guide it tracks.
  const restoredUnread = (
    stored: BackendSaveFlowGuideEntry[],
    overrides: Partial<BackendSaveFlowGuidesInterface> = {}
  ) => {
    const g = guide();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ resourceName: 'g1', lastPublishedJson: JSON.stringify(g) }));
    const backendGuides = makeBackendGuides(stored, overrides);
    (backendGuides.readGuide as jest.Mock).mockRejectedValueOnce(new Error('blip'));
    return { g, backendGuides };
  };

  it('reads the guide before a draft save and refuses to unpublish it', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const { g, backendGuides } = restoredUnread([makeGuideEntry('g1', 'Guide one', 'published')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();
    expect(result.current.publishedStatus).toBe('draft');

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'alert-error',
        payload: ['Save failed', 'This guide is published. Use Update to save your changes.'],
      })
    );
    expect(result.current.publishedStatus).toBe('published');
    warnSpy.mockRestore();
  });

  it('saves with the version that read returned', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const entry = makeGuideEntry('g1', 'Guide one');
    entry.metadata.resourceVersion = '7';
    const { g, backendGuides } = restoredUnread([entry]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).toHaveBeenCalledWith(
      g,
      'g1',
      expect.objectContaining({ resourceVersion: '7' }),
      'draft',
      false,
      undefined
    );
    warnSpy.mockRestore();
  });

  it("reads before a first guide's next save when its write held no resource and its re-read failed", async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const g = guide();
    const current = makeGuideEntry('g1', 'Guide one');
    current.metadata.resourceVersion = '5';
    const backendGuides = makeBackendGuides([], { saveGuide: jest.fn().mockResolvedValue({}) });
    (backendGuides.readGuide as jest.Mock)
      .mockResolvedValueOnce(undefined) // name-collision check: nothing stored yet
      .mockRejectedValueOnce(new Error('blip')) // the re-read after the first save
      .mockResolvedValueOnce(current); // the read before the second save
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));

    await act(async () => {
      await result.current.performSaveDraft();
    });
    expect(result.current.currentGuideMetadata).not.toHaveProperty('resourceVersion');
    await act(async () => {
      await result.current.performSaveDraft();
    });

    // Version 5 can only come from the read before the second save.
    const [, second] = (backendGuides.saveGuide as jest.Mock).mock.calls;
    expect(second[2]).toMatchObject({ resourceVersion: '5' });
    warnSpy.mockRestore();
  });

  it('fails the save closed when that read fails too', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
    const errSpy = jest.spyOn(console, 'error').mockImplementation();
    const { g, backendGuides } = restoredUnread([makeGuideEntry('g1', 'Guide one')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => g }, backendGuides }));
    await flushReads();
    (backendGuides.readGuide as jest.Mock).mockRejectedValueOnce(new Error('still down'));

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ payload: ['Save failed', 'still down'] }));
    warnSpy.mockRestore();
    errSpy.mockRestore();
  });
});

describe('useBackendSaveFlow — overwrite conflict', () => {
  it('opens the confirm modal, and confirming saves over the existing guide', async () => {
    const g = guide({ id: 'existing-guide', title: 'Existing guide' });
    const editor = { getGuide: () => g };
    const backendGuides = makeBackendGuides([makeGuideEntry('existing-guide', 'Existing guide (old)', 'draft')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = result.current.performSaveDraft();
    });

    expect(backendGuides.readGuide).toHaveBeenCalledWith('existing-guide');
    expect(result.current.confirmModal.isOpen).toBe(true);
    expect(result.current.confirmModal.resourceName).toBe('existing-guide');
    expect(result.current.confirmModal.existingTitle).toBe('Existing guide (old)');
    expect(backendGuides.saveGuide).not.toHaveBeenCalled();

    await act(async () => {
      result.current.confirmModal.onConfirm();
      await savePromise;
    });

    // The last argument is the point: an overwrite replaces a resource this guide did not come
    // from, so saveGuide must not inherit its manifest or provenance annotations.
    expect(backendGuides.saveGuide).toHaveBeenCalledWith(
      g,
      'existing-guide',
      { name: 'existing-guide' },
      'draft',
      true,
      undefined
    );
    expect(result.current.confirmModal.isOpen).toBe(false);
    expect(result.current.currentGuideResourceName).toBe('existing-guide');
  });

  it('leaves the guide untracked when the overwrite fails, so the next save re-asks', async () => {
    const g = guide({ id: 'existing-guide', title: 'Existing guide' });
    const editor = { getGuide: () => g };
    const backendGuides = makeBackendGuides([makeGuideEntry('existing-guide', 'Existing guide (old)', 'draft')], {
      saveGuide: jest.fn().mockRejectedValue(new Error('network down')),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = result.current.performSaveDraft();
    });
    await act(async () => {
      result.current.confirmModal.onConfirm();
      await savePromise;
    });

    // Tracking the foreign resource here would make the retry an ordinary update, which inherits
    // its manifest and provenance annotations — the fail-open this whole guard exists to prevent.
    expect(result.current.currentGuideResourceName).toBeNull();

    (backendGuides.saveGuide as jest.Mock).mockClear().mockResolvedValue(undefined);
    await act(async () => {
      savePromise = result.current.performSaveDraft();
    });

    expect(result.current.confirmModal.isOpen).toBe(true);
    await act(async () => {
      result.current.confirmModal.onConfirm();
      await savePromise;
    });
    expect(backendGuides.saveGuide).toHaveBeenCalledWith(
      g,
      'existing-guide',
      { name: 'existing-guide' },
      'draft',
      true,
      undefined
    );
  });

  it('cancelling the conflict prompt does not save', async () => {
    const g = guide({ id: 'existing-guide', title: 'Existing guide' });
    const editor = { getGuide: () => g };
    const backendGuides = makeBackendGuides([makeGuideEntry('existing-guide', 'Existing guide (old)', 'draft')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = result.current.performSaveDraft();
    });
    expect(result.current.confirmModal.isOpen).toBe(true);

    await act(async () => {
      result.current.closeConfirmModal();
      // Flush the deferred onCancel resolve() scheduled via setTimeout(0).
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await savePromise;

    expect(result.current.confirmModal.isOpen).toBe(false);
    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
  });

  it('refuses to save when the collision read fails, rather than overwrite unasked', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation();
    const backendGuides = makeBackendGuides([], { readGuide: jest.fn().mockRejectedValue(new Error('denied')) });
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => guide() }, backendGuides }));

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ payload: ['Save failed', 'denied'] }));
    errSpy.mockRestore();
  });
});

describe('useBackendSaveFlow — performUnpublish', () => {
  it('unpublishes a published guide back to draft and preserves lastPublishedJson', async () => {
    const g = guide();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ resourceName: 'g1', backendStatus: 'published', lastPublishedJson: JSON.stringify(g) })
    );
    const editor = { getGuide: () => g };
    const entry = makeGuideEntry('g1', 'Guide one', 'published');
    const backendGuides = makeBackendGuides([entry], {
      unpublishGuide: jest.fn(async () => {
        entry.spec.status = 'draft';
      }),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
    await waitFor(() => expect(result.current.publishedStatus).toBe('published'));

    await act(async () => {
      await result.current.performUnpublish();
    });

    expect(backendGuides.unpublishGuide).toHaveBeenCalledWith('g1');
    expect(result.current.publishedStatus).toBe('draft');
    expect(result.current.lastPublishedJson).toBe(JSON.stringify(g));
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ payload: ['Guide unpublished.'] }));
  });

  it('is a no-op when there is no tracked guide', async () => {
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides();
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    await act(async () => {
      await result.current.performUnpublish();
    });

    expect(backendGuides.unpublishGuide).not.toHaveBeenCalled();
  });

  it('notifies an error and does not throw when unpublishGuide rejects', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ resourceName: 'g1', backendStatus: 'published', lastPublishedJson: null })
    );
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Guide one', 'published')], {
      unpublishGuide: jest.fn().mockRejectedValue(new Error('boom')),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    await act(async () => {
      await result.current.performUnpublish();
    });

    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'alert-error', payload: ['Unpublish failed', 'boom'] })
    );
    errSpy.mockRestore();
  });
});

describe('useBackendSaveFlow — trackLoadedGuide / handleClearBackendTracking', () => {
  it('trackLoadedGuide sets resourceName and a normalized lastPublishedJson', () => {
    const editor = { getGuide: () => guide() };
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides: makeBackendGuides() }));

    const loaded = guide({ id: 'loaded-guide', title: 'Loaded' });
    act(() => {
      result.current.trackLoadedGuide(loaded, 'loaded-guide', makeGuideEntry('loaded-guide', 'Loaded'));
    });

    expect(result.current.currentGuideResourceName).toBe('loaded-guide');
    expect(result.current.lastPublishedJson).toBe(
      JSON.stringify({ id: loaded.id, title: loaded.title, blocks: loaded.blocks })
    );
  });

  it('trackLoadedGuide takes status and version from the loaded resource at once, without a second read', async () => {
    const backendGuides = makeBackendGuides();
    const { result } = renderHook(() => useBackendSaveFlow({ editor: { getGuide: () => guide() }, backendGuides }));
    const stored = makeGuideEntry('loaded-guide', 'Loaded', 'published');
    stored.metadata.resourceVersion = '12';

    act(() => {
      result.current.trackLoadedGuide(guide({ id: 'loaded-guide' }), 'loaded-guide', stored);
    });

    expect(result.current.publishedStatus).toBe('published');
    expect(result.current.currentGuideMetadata).toMatchObject({ resourceVersion: '12' });
    await flushReads();
    expect(backendGuides.readGuide).not.toHaveBeenCalled();
  });

  it('handleClearBackendTracking resets tracking to not-saved and clears localStorage', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ resourceName: 'g1', backendStatus: 'draft', lastPublishedJson: '{}' })
    );
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Guide one', 'draft')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
    await flushReads();

    expect(result.current.publishedStatus).toBe('draft');

    act(() => {
      result.current.handleClearBackendTracking();
    });

    expect(result.current.publishedStatus).toBe('not-saved');
    expect(result.current.currentGuideResourceName).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe('useBackendSaveFlow — hasUnsyncedChanges', () => {
  it('is true once tracked content diverges from the last backend save', async () => {
    const savedGuide = guide();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ resourceName: 'g1', backendStatus: 'draft', lastPublishedJson: JSON.stringify(savedGuide) })
    );
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Guide one', 'draft')]);

    let currentGuide = savedGuide;
    const editor = { getGuide: () => currentGuide };
    const { result, rerender } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
    await flushReads();

    expect(result.current.hasUnsyncedChanges).toBe(false);

    currentGuide = guide({ title: 'Changed title' });
    rerender();

    expect(result.current.hasUnsyncedChanges).toBe(true);
  });
});

describe('useBackendSaveFlow — save tracking', () => {
  const lastResult = () => trackSave.mock.results.at(-1)!.value;

  it('tracks a first draft save with the status and block count at the click', async () => {
    const editor = { getGuide: () => guide() };
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides: makeBackendGuides() }));

    await act(async () => {
      await result.current.performSaveDraft();
    });

    expect(trackSave).toHaveBeenCalledWith(
      'save_draft',
      { previousStatus: 'not-saved', blockCount: 1 },
      expect.any(Function)
    );
    await expect(lastResult()).resolves.toEqual({ outcome: 'ok' });
  });

  it('tracks an empty guide as rejected', async () => {
    const editor = { getGuide: () => guide({ blocks: [] }) };
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides: makeBackendGuides() }));

    await act(async () => {
      await result.current.handlePostToBackend();
    });

    expect(trackSave).toHaveBeenCalledWith('publish', expect.objectContaining({ blockCount: 0 }), expect.any(Function));
    await expect(lastResult()).resolves.toEqual({ outcome: 'rejected' });
  });

  it('tracks a failed save with its HTTP status', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation();
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([], {
      saveGuide: jest.fn().mockRejectedValue({ status: 403, data: { message: 'forbidden' } }),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    await act(async () => {
      await result.current.performSaveDraft();
    });

    await expect(lastResult()).resolves.toEqual({ outcome: 'error', httpStatus: 403 });
    errSpy.mockRestore();
  });

  it('tracks a declined overwrite as cancelled', async () => {
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Existing')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    let save!: Promise<void>;
    await act(async () => {
      save = result.current.performSaveDraft();
    });
    await act(async () => {
      result.current.closeConfirmModal();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await save;

    await expect(lastResult()).resolves.toEqual({ outcome: 'cancelled' });
    expect(backendGuides.saveGuide).not.toHaveBeenCalled();
  });

  it('tracks an unpublish of a published guide', async () => {
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Guide one', 'published')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));
    act(() => {
      result.current.trackLoadedGuide(guide(), 'g1', makeGuideEntry('g1', 'Guide one', 'published'));
    });

    await act(async () => {
      await result.current.performUnpublish();
    });

    expect(trackSave).toHaveBeenCalledWith(
      'unpublish',
      { previousStatus: 'published', blockCount: 1 },
      expect.any(Function)
    );
    await expect(lastResult()).resolves.toEqual({ outcome: 'ok' });
  });

  it('keeps the wait on the overwrite prompt outside both spans', async () => {
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Existing')]);
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    let save!: Promise<void>;
    await act(async () => {
      save = result.current.performSaveDraft();
    });
    expect(spans).toEqual(['save']);
    expect(overwritePromptShown).toHaveBeenCalledTimes(1);

    await act(async () => {
      result.current.confirmModal.onConfirm();
      await save;
    });

    expect(spans).toEqual(['save', 'overwrite']);
    await expect(lastResult()).resolves.toEqual({ outcome: 'ok' });
  });

  it('settles and frees the editor when reporting an overwrite failure throws', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation();
    publish.mockImplementation((event: { type: string }) => {
      if (event.type === 'alert-error') {
        throw new Error('event bus down');
      }
    });
    const editor = { getGuide: () => guide() };
    const backendGuides = makeBackendGuides([makeGuideEntry('g1', 'Existing')], {
      saveGuide: jest.fn().mockRejectedValueOnce(new Error('write failed')).mockResolvedValue(undefined),
    });
    const { result } = renderHook(() => useBackendSaveFlow({ editor, backendGuides }));

    let save!: Promise<void>;
    await act(async () => {
      save = result.current.performSaveDraft();
    });
    await act(async () => {
      result.current.confirmModal.onConfirm();
      await expect(save).rejects.toThrow('event bus down');
    });
    expect(result.current.isBusy).toBe(false);

    publish.mockReset();
    await act(async () => {
      save = result.current.performSaveDraft();
    });
    await act(async () => {
      result.current.confirmModal.onConfirm();
      await save;
    });
    expect(backendGuides.saveGuide).toHaveBeenCalledTimes(2);
    await expect(lastResult()).resolves.toEqual({ outcome: 'ok' });
    errSpy.mockRestore();
  });
});
