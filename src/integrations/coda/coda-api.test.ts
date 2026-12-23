import { of } from 'rxjs';
import { getBackendSrv } from '@grafana/runtime';
import { CodaClient, CodaError } from '@grafana/coda-client';

import { codaErrorCodeMessage, execInSession, isRoleForbidden, lifetimeClient, listVMs } from './coda-api';

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(),
  // An SDK workspace is addressed under the stack's namespace.
  config: { namespace: 'stacks-1', appSubUrl: '' },
}));

const mockedGetBackendSrv = getBackendSrv as jest.MockedFunction<typeof getBackendSrv>;

function mockFetch(response: unknown = { data: {} }): jest.Mock {
  const fetch = jest.fn(() => of(response));
  mockedGetBackendSrv.mockReturnValue({ fetch } as unknown as ReturnType<typeof getBackendSrv>);
  return fetch;
}

beforeEach(() => {
  jest.clearAllMocks();
});

it('forwards readiness and timeout to the connected session', async () => {
  const exec = jest
    .spyOn(CodaClient.prototype, 'exec')
    .mockResolvedValue({ exitCode: 0, stdout: '', stderr: '', durationMs: 1 });
  try {
    await execInSession('s_1', { command: 'true', readyFile: '/tmp/ready', timeoutMs: 5000 });
    expect(exec).toHaveBeenCalledWith('s_1', 'true', { readyFile: '/tmp/ready', timeoutMs: 5000 });
  } finally {
    exec.mockRestore();
  }
});

it('loads the workspace index after successful discovery', async () => {
  const original = global.fetch;
  const sdk = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ available: true }) })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ vms: [] }) });
  global.fetch = sdk;
  try {
    await expect(listVMs()).resolves.toEqual([]);
    expect(sdk.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['availability', 'workspace-index']);
  } finally {
    global.fetch = original;
  }
});

describe('isRoleForbidden', () => {
  it('reads the role_forbidden code', () => {
    expect(isRoleForbidden(new CodaError('nope', 'role_forbidden', 403))).toBe(true);
  });

  it('is false for any other code', () => {
    expect(isRoleForbidden(new CodaError('nope', 'internal', 500))).toBe(false);
  });
});

describe('codaErrorCodeMessage for the retired credential codes', () => {
  it.each(['mint_forbidden', 'invalid_token', 'credential_write_failed'] as const)(
    'keeps the backend sentence for %s',
    (code) => {
      expect(codaErrorCodeMessage(code, 'fallback')).toBe('fallback');
    }
  );

  it('still falls back for a code this build does not know', () => {
    expect(codaErrorCodeMessage('something_new_in_v1', 'the backend sentence')).toBe('the backend sentence');
  });
});

// The terminal's Extend button used to post to the plugin's `/v1/vms/{id}/extend`
// itself. That route only knows legacy VMs, so an SDK workspace was answered
// "Upstream Coda request failed". The shared client picks the route by the id.
describe('lifetimeClient.extendVM', () => {
  const expiresAt = '2026-12-08T17:23:53.977559066Z';

  it('extends an SDK workspace through its own lifecycle route, not the legacy one', async () => {
    const legacy = mockFetch();
    const workspace = `w-${'a'.repeat(32)}-0.${'b'.repeat(36)}`;
    const answer = { id: workspace, expiresAt: '2026-12-08T17:38:41Z' };
    const sdk = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => answer });
    const original = global.fetch;
    global.fetch = sdk as unknown as typeof fetch;
    try {
      await expect(lifetimeClient.extendVM(workspace, 'request-key-000001', expiresAt)).resolves.toEqual(answer);
    } finally {
      global.fetch = original;
    }
    expect(legacy).not.toHaveBeenCalled();
    const [url, init] = sdk.mock.calls[0];
    expect(url).toMatch(/\/workspace-lifecycle$/);
    expect(JSON.parse(init.body)).toEqual({
      workspace,
      operation: 'extend',
      requestKey: 'request-key-000001',
      expiresAt,
    });
  });
});
