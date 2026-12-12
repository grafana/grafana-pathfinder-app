/**
 * This adapter is now a thin wrapper around `@grafana/coda-client`'s
 * `CodaClient` — request classification, `isCodaUsable`, `codaSessionEligibility`
 * and friends are plain re-exports and covered by the package's own test suite.
 * These tests cover only what's Pathfinder-local: the `execInSession` request
 * re-join, `isRoleForbidden`, and the error sentences.
 */

import { of } from 'rxjs';
import { getBackendSrv } from '@grafana/runtime';
import { CodaError } from '@grafana/coda-client';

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

describe('execInSession', () => {
  it('re-joins the command with the rest of the options for CodaClient.exec', async () => {
    const fetch = mockFetch();
    await execInSession('s_1', { command: 'true', readyFile: '/tmp/ready', timeoutMs: 5000 });

    const [request] = fetch.mock.calls[0]!;
    expect(request).toMatchObject({
      url: expect.stringContaining('/sessions/s_1/exec'),
      data: { command: 'true', readyFile: '/tmp/ready', timeoutMs: 5000 },
    });
  });
});

describe('listVMs', () => {
  it('returns the caller VM list from the v1 endpoint', async () => {
    const vms = [
      {
        id: 'vm-1',
        template: 'vm-aws',
        state: 'active',
        owner: 'user-1',
        expiresAt: '2026-09-14T12:00:00Z',
        createdAt: '2026-09-14T11:30:00Z',
      },
    ];
    const fetch = mockFetch({ data: { vms } });

    await expect(listVMs()).resolves.toEqual(vms);
    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', url: expect.stringMatching(/\/vms$/) })
    );
  });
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

  it('extends a legacy VM through the plugin backend', async () => {
    const fetch = mockFetch({ data: { id: 'vm-1', expiresAt } });
    await lifetimeClient.extendVM('vm-1', 'request-key-000001', expiresAt);
    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: expect.stringMatching(/\/v1\/vms\/vm-1\/extend$/),
        data: { requestKey: 'request-key-000001', expiresAt },
      })
    );
  });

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
