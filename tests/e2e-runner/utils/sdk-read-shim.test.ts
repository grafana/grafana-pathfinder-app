import type { Page } from '@playwright/test';

import { installDiagnosticSdkReadShim, sdkReadStub } from '../auth/sdk-read-shim';

const target = 'https://pfe2eprodproduction123abc.grafana.net';
const sdk = `${target}/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/stacks-123/backend`;

describe('diagnostic SDK read stub', () => {
  it('returns only the health and explicitly absent settings responses', () => {
    expect(sdkReadStub(`${sdk}/health`, target, 'GET')).toBe('{"status":"ok"}');
    expect(sdkReadStub(`${sdk}/pathfinder-settings?absence=explicit`, target, 'GET')).toBe(
      '{"state":"not-configured"}'
    );
  });

  it('installs only when explicitly enabled for a disposable pool stack with a token', async () => {
    const previous = process.env.PATHFINDER_E2E_STUB_SDK_READS;
    const page = { route: jest.fn() } as unknown as Page;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      delete process.env.PATHFINDER_E2E_STUB_SDK_READS;
      await installDiagnosticSdkReadShim(page, target, 'test-token');
      process.env.PATHFINDER_E2E_STUB_SDK_READS = '1';
      await installDiagnosticSdkReadShim(page, target);
      await installDiagnosticSdkReadShim(page, 'https://customer.grafana.net', 'test-token');
      expect(page.route).not.toHaveBeenCalled();
      await installDiagnosticSdkReadShim(page, target, 'test-token');
      expect(page.route).toHaveBeenCalledTimes(1);
    } finally {
      if (previous === undefined) {
        delete process.env.PATHFINDER_E2E_STUB_SDK_READS;
      } else {
        process.env.PATHFINDER_E2E_STUB_SDK_READS = previous;
      }
      warn.mockRestore();
    }
  });

  it.each([
    [`${sdk}/custom-guide`, target, 'GET'],
    [`${sdk}/completion-records`, target, 'POST'],
    [`${sdk}/pathfinder-settings`, target, 'GET'],
    [`${sdk}/health?unexpected=1`, target, 'GET'],
    [`${sdk}/health`, target, 'POST'],
    [`${sdk}/health`, 'https://other.grafana.net', 'GET'],
    [`https://other.grafana.net${new URL(`${sdk}/health`).pathname}`, target, 'GET'],
    [`${target}/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/other/backend/health`, target, 'GET'],
    [`${sdk}/health`, 'http://pfe2eprodproduction123abc.grafana.net', 'GET'],
    [`${sdk}/health`, 'https://customer.grafana.net', 'GET'],
  ])('does not stub other requests: %s', (url, stack, method) => {
    expect(sdkReadStub(url, stack, method)).toBeUndefined();
  });
});
