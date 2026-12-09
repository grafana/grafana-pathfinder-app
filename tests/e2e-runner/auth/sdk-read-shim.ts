import type { Page } from '@playwright/test';

const SDK_READ_PATH =
  /^\/apis\/pathfinderbackend\.ext\.grafana\.app\/v1alpha1\/namespaces\/stacks-[0-9]+\/backend\/(health|pathfinder-settings)$/;
const POOL_STACK_HOST = /^(?:pfe2eprodproduction[a-z0-9]+\.grafana\.net|pfe2edevci[0-9a-f]{10}\.grafana-dev\.net)$/;

// These simulated reads do not test SDK health. Remove the shim and worker opt-ins together
// after both real SDK startup reads and a guide pass with a normal pool JWT and the shim off
// on CI and scheduled stacks: https://github.com/grafana/grafana-pathfinder-app/issues/2692
export function sdkReadStub(requestUrl: string, targetUrl: string, method: string): string | undefined {
  let target: URL;
  let request: URL;
  try {
    target = new URL(targetUrl);
    request = new URL(requestUrl);
  } catch {
    return undefined;
  }
  if (
    target.protocol !== 'https:' ||
    !POOL_STACK_HOST.test(target.hostname) ||
    request.origin !== target.origin ||
    method !== 'GET'
  ) {
    return undefined;
  }
  const route = SDK_READ_PATH.exec(request.pathname)?.[1];
  if (route === 'health' && !request.search) {
    return '{"status":"ok"}';
  }
  if (route === 'pathfinder-settings' && request.searchParams.get('absence') === 'explicit') {
    return '{"state":"not-configured"}';
  }
  return undefined;
}

export async function installDiagnosticSdkReadShim(page: Page, targetUrl: string, bearerToken?: string): Promise<void> {
  if (process.env.PATHFINDER_E2E_STUB_SDK_READS !== '1') {
    return;
  }
  if (!bearerToken || !POOL_STACK_HOST.test(new URL(targetUrl).hostname)) {
    return;
  }
  console.warn('[diagnostic SDK stub] health and settings responses are simulated; this run does not test SDK access');
  await page.route('**/*', async (route) => {
    const request = route.request();
    const body = sdkReadStub(request.url(), targetUrl, request.method());
    if (body === undefined) {
      await route.fallback();
      return;
    }
    console.log(
      '[diagnostic SDK stub]',
      new URL(request.url()).pathname.endsWith('/health') ? 'health' : 'pathfinder-settings'
    );
    await route.fulfill({ status: 200, contentType: 'application/json', body });
  });
}
