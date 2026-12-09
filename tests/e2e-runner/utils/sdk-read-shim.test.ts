import type { Page } from '@playwright/test';

import { installDiagnosticSdkReadShim, sdkReadStub } from '../auth/sdk-read-shim';

const target = 'https://pfe2eprodproduction123abc.grafana.net';
const ciTarget = 'https://pfe2edevci0123456789.grafana-dev.net';
const sdkPath = '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/stacks-123/backend';
const sdk = `${target}${sdkPath}`;

describe('diagnostic SDK read stub', () => {
  it.each([target, ciTarget])('stubs startup reads on %s', (origin) => {
    expect(sdkReadStub(`${origin}${sdkPath}/health`, origin, 'GET')).toBe('{"status":"ok"}');
    expect(sdkReadStub(`${origin}${sdkPath}/pathfinder-settings?absence=explicit`, origin, 'GET')).toBe(
      '{"state":"not-configured"}'
    );
  });

  it.each([target, ciTarget])('requires opt-in and a token to install on %s', async (origin) => {
    const previous = process.env.PATHFINDER_E2E_STUB_SDK_READS;
    const page = { route: jest.fn() } as unknown as Page;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      delete process.env.PATHFINDER_E2E_STUB_SDK_READS;
      await installDiagnosticSdkReadShim(page, origin, 'test-token');
      process.env.PATHFINDER_E2E_STUB_SDK_READS = '1';
      await installDiagnosticSdkReadShim(page, origin);
      await installDiagnosticSdkReadShim(page, 'https://customer.grafana.net', 'test-token');
      expect(page.route).not.toHaveBeenCalled();
      await installDiagnosticSdkReadShim(page, origin, 'test-token');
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
    [`${sdk}/health`, ciTarget, 'GET'],
    [`${ciTarget}${sdkPath}/pathfinder-settings`, ciTarget, 'POST'],
    ...[
      'https://pfe2edevdevelop0123456789.grafana-dev.net',
      'https://pfe2edevci0123456789.grafana.net',
      'https://pfe2edevci0123456789.grafana-dev.net.example.com',
      'https://pfe2edevci012345678g.grafana-dev.net',
    ].map((origin) => [`${origin}${sdkPath}/health`, origin, 'GET']),
  ])('does not stub other requests: %s', (url, stack, method) => {
    expect(sdkReadStub(url, stack, method)).toBeUndefined();
  });
});
