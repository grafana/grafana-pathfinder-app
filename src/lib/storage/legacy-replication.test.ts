/** The replication module, and the seam that keeps `user-storage.ts` on the same implementations and state. */
import type { GrafanaUserStorage } from '../../types/storage.types';
import { logger } from '../logging';
import { StorageKeys } from '../storage-keys';
import * as facade from '../user-storage';
import * as replication from './legacy-replication';
import * as localAdapter from './local-storage-adapter';
import * as quotaWarning from './quota-warning';

const mockPublish = jest.fn();
jest.mock('@grafana/runtime', () => ({
  usePluginUserStorage: jest.fn(),
  getAppEvents: () => ({ publish: mockPublish }),
}));

const { createHybridStorage, syncFromGrafanaStorage, unwrapEnvelope, wrapEnvelope } = replication;
const KEY = StorageKeys.LEARNING_PROGRESS;
const TIMESTAMP_KEY = `${KEY}__timestamp`;

function makeGrafanaStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getItem: jest.fn(async (key: string) => store.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
  } satisfies GrafanaUserStorage & { store: Map<string, string> };
}

beforeEach(() => {
  localStorage.clear();
  mockPublish.mockClear();
  facade.__resetSyncedForTests();
  facade.__resetQuotaWarningForTests();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the user-storage facade', () => {
  it('exports the same functions as the storage modules', () => {
    expect(facade.createHybridStorage).toBe(replication.createHybridStorage);
    expect(facade.syncFromGrafanaStorage).toBe(replication.syncFromGrafanaStorage);
    expect(facade.wrapEnvelope).toBe(replication.wrapEnvelope);
    expect(facade.unwrapEnvelope).toBe(replication.unwrapEnvelope);
    expect(facade.createLocalStorage).toBe(localAdapter.createLocalStorage);
    expect(facade.warnQuotaExceededOnce).toBe(quotaWarning.warnQuotaExceededOnce);
    expect(facade.__resetQuotaWarningForTests).toBe(quotaWarning.__resetQuotaWarningForTests);
  });

  it('shares one reconciliation guard with the module, and resets it', async () => {
    await replication.syncFromGrafanaStorage(makeGrafanaStorage());

    const second = makeGrafanaStorage();
    await facade.syncFromGrafanaStorage(second);
    expect(second.getItem).not.toHaveBeenCalled();

    facade.__resetSyncedForTests();
    await replication.syncFromGrafanaStorage(second);
    expect(second.getItem).toHaveBeenCalled();
  });

  it('shares one quota warning across a failed local write and a direct call', async () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    });

    await expect(localAdapter.createLocalStorage().setItem('any', 1)).rejects.toThrow('full');
    facade.warnQuotaExceededOnce();

    expect(mockPublish).toHaveBeenCalledTimes(1);
  });
});

describe('write queue', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('keeps a newer remote envelope when the backend can update in place', async () => {
    const newer = wrapEnvelope('"newer"', Date.now() + 60_000);
    const updates: Array<string | undefined> = [];
    const grafana: GrafanaUserStorage = {
      ...makeGrafanaStorage(),
      updateItem: async (_key, update) => {
        updates.push(update(newer), update(null));
      },
    };

    await createHybridStorage(grafana).setItem(KEY, 'mine');
    await jest.advanceTimersByTimeAsync(500);

    expect(updates[0]).toBeUndefined();
    expect(unwrapEnvelope(updates[1])?.v).toBe('"mine"');
  });

  it('logs a failed remote write and still sends the next one', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const grafana = makeGrafanaStorage();
    grafana.setItem.mockRejectedValueOnce(new Error('offline'));
    const hybrid = createHybridStorage(grafana);

    await hybrid.setItem(KEY, 'first');
    await jest.advanceTimersByTimeAsync(500);
    await hybrid.setItem(KEY, 'second');
    await jest.advanceTimersByTimeAsync(500);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining(KEY), expect.anything());
    expect(unwrapEnvelope(grafana.store.get(KEY))?.v).toBe('"second"');
  });
});

describe('startup reconciliation', () => {
  it('moves an old separate-timestamp record to one envelope and restores it', async () => {
    const grafana = makeGrafanaStorage({ [KEY]: '"old"', [TIMESTAMP_KEY]: '200' });

    await syncFromGrafanaStorage(grafana);

    expect(unwrapEnvelope(grafana.store.get(KEY))).toEqual({ v: '"old"', t: 200 });
    expect(grafana.store.get(TIMESTAMP_KEY)).toBe('');
    expect(localStorage.getItem(KEY)).toBe('"old"');
    expect(localStorage.getItem(TIMESTAMP_KEY)).toBe('200');
  });

  it('keeps local data that has no timestamp, and stamps it', async () => {
    localStorage.setItem(KEY, '"local"');
    const grafana = makeGrafanaStorage({ [KEY]: wrapEnvelope('"remote"', 200) });

    await syncFromGrafanaStorage(grafana);

    expect(localStorage.getItem(KEY)).toBe('"local"');
    expect(Number(localStorage.getItem(TIMESTAMP_KEY))).toBeGreaterThan(200);
    expect(unwrapEnvelope(grafana.store.get(KEY))?.v).toBe('"local"');
  });

  it('continues with the other records when one cannot be read', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const grafana = makeGrafanaStorage({ [KEY]: wrapEnvelope('"remote"', 200) });
    grafana.getItem.mockRejectedValueOnce(new Error('offline'));

    await syncFromGrafanaStorage(grafana);

    expect(localStorage.getItem(KEY)).toBe('"remote"');
  });
});
