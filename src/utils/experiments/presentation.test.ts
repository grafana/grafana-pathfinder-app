import { reservePresentation, type Presentation } from './presentation';

const key = 'qa:stack:user:experience';
const reserve = () => {
  let result: Presentation | undefined;
  const cancel = reservePresentation(key, (claim) => {
    result = claim;
  });
  return { claim: result, cancel };
};
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('holds the presentation until delivery and releases cancelled requests', () => {
  const first = reserve();
  expect(first.claim).toBeDefined();
  expect(reserve().claim).toBeUndefined();
  first.cancel();
  expect(localStorage.getItem(key)).toBeNull();
  expect(first.claim?.commit()).toBe(false);
  const second = reserve();
  expect(second.claim?.commit()).toBe(true);
  second.cancel();
  sessionStorage.clear();
  expect(localStorage.getItem(key)).toBe('true');
  expect(reserve().claim).toBeUndefined();
});
it.each(['cancel', 'commit'] as const)('ignores a delayed %s from a replaced fallback reservation', (action) => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
  const stale = reserve().claim!;
  now.mockReturnValue(62000);
  const next = reserve().claim!;
  expect(next).toBeDefined();
  if (action === 'cancel') {
    expect(next.commit()).toBe(true);
    stale.cancel();
    expect(localStorage.getItem(key)).toBe('true');
  } else {
    expect(stale.commit()).toBe(false);
    next.cancel();
    expect(localStorage.getItem(key)).toBeNull();
  }
});
it('declines the presentation if persistence fails', () => {
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('denied');
  });
  expect(reserve().claim).toBeUndefined();
});

it('releases the lock without calling a throwing presenter twice', async () => {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const request = jest.fn(async (_key, _options, callback) => callback({}));
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  try {
    const ready = jest.fn().mockImplementationOnce(() => {
      throw new Error('mount failed');
    });
    reservePresentation(key, ready);
    await request.mock.results[0]!.value.catch(() => {});
    expect(ready).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(key)).toBeNull();
  } finally {
    if (previous) {
      Object.defineProperty(navigator, 'locks', previous);
    } else {
      Reflect.deleteProperty(navigator, 'locks');
    }
  }
});
