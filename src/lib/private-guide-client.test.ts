import { of, throwError } from 'rxjs';
import { getBackendSrv } from '@grafana/runtime';
import { expectsSdkBackend, recoverSdkBackend } from './backend-routes';
import { fetchPrivateGuideCatalogue, signPrivateGuide } from './private-guide-client';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'stacks-1' },
  getBackendSrv: jest.fn(),
}));
jest.mock('./backend-routes', () => ({
  ...jest.requireActual('./backend-routes'),
  expectsSdkBackend: jest.fn(),
  recoverSdkBackend: jest.fn(),
}));
jest.mock('../utils/dev-mode', () => ({ isDevModeEnabledGlobal: () => false }));

const fetch = jest.fn();
const signedURL = `https://interactive-learning-private.grafana-dev.net/internal/packages/guide-a/content.json?e=2000000055&k=key1&s=${'a'.repeat(64)}`;
const entry = { id: 'guide-a', title: 'Guide A', source: 'private-cdn' };

beforeEach(() => {
  jest.clearAllMocks();
  fetch.mockReset();
  jest.mocked(getBackendSrv).mockReturnValue({ fetch } as unknown as ReturnType<typeof getBackendSrv>);
  jest.mocked(expectsSdkBackend).mockReturnValue(true);
  jest.mocked(recoverSdkBackend).mockResolvedValue(true);
});

afterEach(() => jest.restoreAllMocks());

describe('signPrivateGuide', () => {
  it('uses the SDK route and accepts a signature even when the browser clock is ahead', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(2000000060 * 1000);
    fetch.mockReturnValue(of({ data: { url: signedURL, expiresAt: 2000000055 } }));
    await expect(signPrivateGuide('guide-a')).resolves.toBe(signedURL);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith({
      url: '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/stacks-1/backend/private-guide-sign',
      method: 'POST',
      data: { guide: 'guide-a' },
      showErrorAlert: false,
    });
  });

  it.each(['', '../secret', 'Uppercase', 'a'.repeat(129)])(
    'rejects invalid guide ID %s before any request',
    async (id) => {
      await expect(signPrivateGuide(id)).rejects.toThrow('Private guide unavailable');
      expect(recoverSdkBackend).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it('does not request a signature without the SDK backend', async () => {
    jest.mocked(recoverSdkBackend).mockResolvedValue(false);
    await expect(signPrivateGuide('guide-a')).rejects.toThrow('Private guide unavailable');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'private-cdn:guide-a',
    'bundled:guide-a/content.json',
    'backend-guide:guide-a',
    'api:guide-a',
    'https://grafana.com/docs/grafana/latest/',
    'https://interactive-learning.grafana.net/packages/guide-a/content.json',
    'https://interactive-learning-private.grafana-dev.net/internal/packages/guide-a/content.json',
  ])('rejects a signing response without a signed private CDN URL: %s', async (url) => {
    fetch.mockReturnValue(of({ data: { url, expiresAt: 2000000055 } }));
    await expect(signPrivateGuide('guide-a')).rejects.toThrow('Invalid private guide URL');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    undefined,
    {},
    { url: 'https://evil.example/content.json', expiresAt: 2000000055 },
    { url: 'javascript:alert(1)', expiresAt: 2000000055 },
    { url: 42, expiresAt: 2000000055 },
    { url: signedURL },
    { url: signedURL, expiresAt: '2000000055' },
    { url: signedURL, expiresAt: null },
    { url: signedURL, expiresAt: NaN },
    { url: signedURL, expiresAt: Infinity },
  ])('rejects malformed signing response %j', async (data) => {
    fetch.mockReturnValue(of({ data }));
    await expect(signPrivateGuide('guide-a')).rejects.toThrow('Invalid private guide URL');
  });
});

describe('fetchPrivateGuideCatalogue', () => {
  it('uses the SDK catalogue route', async () => {
    fetch.mockReturnValue(of({ data: { entries: [entry] } }));
    await expect(fetchPrivateGuideCatalogue()).resolves.toEqual([entry]);
    expect(fetch).toHaveBeenCalledWith({
      url: '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/stacks-1/backend/private-guide-catalogue',
      showErrorAlert: false,
    });
  });

  it('returns an empty catalogue without probing an unsupported SDK backend', async () => {
    jest.mocked(expectsSdkBackend).mockReturnValue(false);
    await expect(fetchPrivateGuideCatalogue()).resolves.toEqual([]);
    expect(recoverSdkBackend).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns an empty catalogue when the SDK backend cannot recover', async () => {
    jest.mocked(recoverSdkBackend).mockResolvedValue(false);
    await expect(fetchPrivateGuideCatalogue()).resolves.toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('filters malformed entries', async () => {
    fetch.mockReturnValue(
      of({
        data: {
          entries: [
            entry,
            null,
            {},
            { ...entry, source: 'public' },
            { ...entry, id: '../secret' },
            { ...entry, id: 42 },
            { ...entry, title: '' },
            { ...entry, title: null },
          ],
        },
      })
    );
    await expect(fetchPrivateGuideCatalogue()).resolves.toEqual([entry]);
  });

  it.each([undefined, {}, { entries: null }, { entries: {} }])('rejects malformed catalogue %j', async (data) => {
    fetch.mockReturnValue(of({ data }));
    await expect(fetchPrivateGuideCatalogue()).rejects.toThrow('Invalid private guide catalogue');
  });

  it('accepts an empty catalogue', async () => {
    fetch.mockReturnValue(of({ data: { entries: [] } }));
    await expect(fetchPrivateGuideCatalogue()).resolves.toEqual([]);
  });
});

it.each(['catalogue', 'sign'])('propagates a 503 from %s without a fallback request', async (route) => {
  const error = { status: 503 };
  fetch.mockReturnValue(throwError(() => error));
  await expect(route === 'catalogue' ? fetchPrivateGuideCatalogue() : signPrivateGuide('guide-a')).rejects.toBe(error);
  expect(fetch).toHaveBeenCalledTimes(1);
});
