import { act, cleanup, renderHook } from '@testing-library/react';
import { config, getBackendSrv } from '@grafana/runtime';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { discoverSdkBackend } from '../lib/backend-routes';
import { useSdkBackendAvailable } from './useSdkBackendAvailable';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: '', featureToggles: {} },
  getBackendSrv: jest.fn(),
}));

let namespaceId = 0;
let fetch: jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  config.namespace = `org-${++namespaceId}`;
  config.featureToggles = {
    'appplugins.loadAppManifest': true,
    'appplugins.registerAPIServer': true,
  } as typeof config.featureToggles;
  Object.assign(config, { buildInfo: { version: '13.4.0' }, bootData: { user: { isSignedIn: true } } });
  fetch = jest.fn().mockReturnValue(throwError(() => ({ status: 404 })));
  jest.mocked(getBackendSrv).mockReturnValue({ fetch } as unknown as ReturnType<typeof getBackendSrv>);
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

it('does not poll while idle and recovers on focus', async () => {
  const { result } = renderHook(useSdkBackendAvailable);
  await act(async () => {});
  expect(result.current).toBe(false);
  await act(() => jest.advanceTimersByTimeAsync(300_000));
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockReturnValue(of({ data: { status: 'ok' } }));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(result.current).toBe(true);
  await act(() => jest.advanceTimersByTimeAsync(60_000));
  act(() => window.dispatchEvent(new Event('focus')));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
});

it('rechecks when the editor remounts after the cooldown', async () => {
  const first = renderHook(useSdkBackendAvailable);
  await act(async () => {});
  first.unmount();
  await act(() => jest.advanceTimersByTimeAsync(5000));
  fetch.mockReturnValue(of({ data: { status: 'ok' } }));
  const second = renderHook(useSdkBackendAvailable);
  await act(async () => {});
  expect(second.result.current).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('updates immediately when another caller discovers the backend', async () => {
  const { result } = renderHook(useSdkBackendAvailable);
  await act(async () => {});
  fetch.mockReturnValue(of({ data: { status: 'ok' } }));
  await act(discoverSdkBackend);
  expect(result.current).toBe(true);
  await act(() => jest.advanceTimersByTimeAsync(60_000));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
});

it('rechecks on focus after a timed-out health request', async () => {
  fetch.mockReturnValueOnce(NEVER).mockReturnValue(of({ data: { status: 'ok' } }));
  const { result } = renderHook(useSdkBackendAvailable);
  await act(() => jest.advanceTimersByTimeAsync(2000));
  expect(result.current).toBe(false);
  await act(() => jest.advanceTimersByTimeAsync(5000));
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(result.current).toBe(true);
});

it('coalesces concurrent consumers and respects the cooldown on focus', async () => {
  const response = new Subject<{ data: { status: string } }>();
  fetch.mockReturnValue(response);
  const first = renderHook(useSdkBackendAvailable);
  const second = renderHook(useSdkBackendAvailable);
  act(() => window.dispatchEvent(new Event('focus')));
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => response.error({ status: 503 }));
  act(() => window.dispatchEvent(new Event('focus')));
  await act(async () => {});
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockReturnValue(of({ data: { status: 'ok' } }));
  await act(() => jest.advanceTimersByTimeAsync(5000));
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(first.result.current).toBe(true);
  expect(second.result.current).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each(['pending', 'failed'])('cleans up when unmounted with a %s probe', async (state) => {
  const response = new Subject<{ data: { status: string } }>();
  if (state === 'pending') {
    fetch.mockReturnValue(response);
  }
  const { unmount } = renderHook(useSdkBackendAvailable);
  await act(async () => {});
  unmount();
  await act(async () => response.error({ status: 503 }));
  act(() => window.dispatchEvent(new Event('focus')));
  await act(() => jest.advanceTimersByTimeAsync(60_000));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it.each(['unregistered', 'missing namespace', 'wildcard namespace', 'signed-out Cloud'])(
  'does not probe an ineligible host: %s',
  async (host) => {
    if (host === 'unregistered') {
      config.featureToggles = {};
    } else if (host === 'missing namespace') {
      config.namespace = '';
    } else if (host === 'wildcard namespace') {
      config.namespace = '*';
    } else {
      config.namespace = 'stacks-98765';
      Object.assign(config.bootData.user, { isSignedIn: false });
    }
    const { result } = renderHook(useSdkBackendAvailable);
    await act(() => jest.advanceTimersByTimeAsync(60_000));
    expect(result.current).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  }
);
