import type { UserStorage } from '../../types/storage.types';
import { createBoundedRecordStorage } from './bounded-record-storage';
import { createLocalStorage } from '../user-storage';
import { createResetTokens } from './reset-tokens';

jest.mock('@grafana/runtime', () => ({
  usePluginUserStorage: jest.fn(),
  getAppEvents: jest.fn(() => ({ publish: jest.fn() })),
}));

beforeEach(() => localStorage.clear());

function makeStore(resetsKey?: string, createStorage: () => UserStorage = createLocalStorage) {
  return createBoundedRecordStorage({
    storageKey: 'record',
    resetsKey,
    limit: 10,
    label: 'test',
    createStorage,
    onQuotaExceeded: jest.fn(),
  });
}

describe('createResetTokens', () => {
  it('changes only the tokens of the stamped keys', () => {
    const tokens = createResetTokens('resets');
    const [a, b] = [tokens.tokenFor('a'), tokens.tokenFor('b')];

    tokens.stamp(['a']);

    expect(tokens.tokenFor('a')).not.toBe(a);
    expect(tokens.tokenFor('b')).toBe(b);
  });

  it('changes every token when the whole record is cleared', () => {
    const tokens = createResetTokens('resets');
    tokens.stamp(['a']);
    const [a, b] = [tokens.tokenFor('a'), tokens.tokenFor('b')];

    tokens.stamp('all');

    expect(tokens.tokenFor('a')).not.toBe(a);
    expect(tokens.tokenFor('b')).not.toBe(b);
  });

  it('keeps a bounded number of keys, dropping the oldest', () => {
    const tokens = createResetTokens('resets');
    tokens.stamp(['first']);
    tokens.stamp(Array.from({ length: 250 }, (_, i) => `key-${i}`));

    expect(Object.keys(JSON.parse(localStorage.getItem('resets')!).keys)).toHaveLength(250);
    expect(tokens.tokenFor('first')).toBe(':');
  });

  it('treats a malformed record as no resets', () => {
    localStorage.setItem('resets', '{not json');
    expect(createResetTokens('resets').tokenFor('a')).toBe(':');
  });
});

describe('a bounded record with reset tokens', () => {
  it.each([
    ['clear', (store: ReturnType<typeof makeStore>) => store.clear('a')],
    ['clearMany', (store: ReturnType<typeof makeStore>) => store.clearMany(['a'])],
    ['clearAll', (store: ReturnType<typeof makeStore>) => store.clearAll()],
  ])('drops a write tracked before %s and accepts one tracked after it', async (_name, reset) => {
    const store = makeStore('resets');
    const before = store.trackResets(['a']);
    await reset(store);

    await store.set('a', 100, before);
    expect(before()).toBe(false);
    expect(await store.get('a')).toBe(0);

    await store.set('a', 50, store.trackResets(['a']));
    expect(await store.get('a')).toBe(50);
  });

  it('accepts a tracked write when a different key was cleared', async () => {
    const store = makeStore('resets');
    const isCurrent = store.trackResets(['a']);
    await store.clear('b');

    await store.set('a', 100, isCurrent);

    expect(await store.get('a')).toBe(100);
  });

  it.each([
    ['clear', (store: ReturnType<typeof makeStore>) => store.clear('b')],
    ['cleanup', (store: ReturnType<typeof makeStore>) => store.cleanup()],
  ])('%s does not restore a key that another tab cleared in the meantime', async (_name, rewrite) => {
    const keys = Array.from({ length: 12 }, (_, i) => `old-${i}`);
    localStorage.setItem(
      'record',
      JSON.stringify({ ...Object.fromEntries(keys.map((key) => [key, 5])), b: 10, a: 100 })
    );
    const otherTab = makeStore('resets');
    let clearedElsewhere = false;
    const store = makeStore('resets', () => {
      const local = createLocalStorage();
      return {
        ...local,
        async getItem<T>(key: string) {
          const value = await local.getItem<T>(key);
          if (!clearedElsewhere) {
            clearedElsewhere = true;
            await otherTab.clear('a');
          }
          return value;
        },
      };
    });

    await rewrite(store);

    expect(store.peekAll()).not.toHaveProperty('a');
  });

  it('writes nothing extra for a store that did not ask for tokens', async () => {
    const store = makeStore();
    const isCurrent = store.trackResets(['a']);
    await store.clear('a');

    expect(isCurrent()).toBe(true);
    expect(Object.keys(localStorage)).toEqual(['record']);
  });
});
