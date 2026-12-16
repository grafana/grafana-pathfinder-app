import { gunzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { StorageKeys } from '../src/lib/storage-keys';
import { openDocsPanel } from './helpers/completion.helpers';
import { matchesBackendRoute } from './helpers/backend-route';
import { test, expect } from './fixtures';
import { testIds } from '../src/constants/testIds';
import { TIMEOUTS } from './constants';

interface FaroEvent {
  name: string;
  attributes: Record<string, string>;
}

interface FaroPayload {
  meta: { app: { name: string; environment: string } };
  events?: FaroEvent[];
}

async function captureLocalFaro(page: Page) {
  const events: FaroEvent[] = [];
  const payloads: FaroPayload[] = [];
  let compressedPosts = 0;
  await page.route(/https:\/\/faro-collector-[^/]+\/collect\//, async (route) => {
    if (route.request().method() === 'POST') {
      let body = route.request().postDataBuffer()!;
      if (body[0] === 0x1f && body[1] === 0x8b) {
        body = gunzipSync(body);
        compressedPosts++;
      }
      const payload = JSON.parse(body.toString()) as FaroPayload;
      payloads.push(payload);
      events.push(...(payload.events ?? []));
    }
    await route.fulfill({ status: 202, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.addInitScript(() => {
    localStorage.setItem('pathfinder.faro.local', 'true');
    let boot: unknown;
    Object.defineProperty(window, 'grafanaBootData', {
      configurable: true,
      get: () => boot,
      set: (value) => {
        value.settings.buildInfo.env = 'development';
        value.settings.featureToggles['appplugins.loadAppManifest'] = true;
        value.settings.featureToggles['appplugins.registerAPIServer'] = true;
        value.settings.namespace = 'default';
        boot = value;
      },
    });
  });
  await page.route(matchesBackendRoute('health'), (route) => route.fulfill({ json: { status: 'ok' } }));
  await page.route(matchesBackendRoute('pathfinder-settings'), (route) =>
    route.fulfill({ json: { state: 'not-configured' } })
  );
  return { events, payloads, compressedPosts: () => compressedPosts };
}

test('sends local Faro guide telemetry without session replay across sidebar opens', async ({ page }) => {
  expect(await countReplayPostsDuringGuide(page)).toBe(0);
});

test('legacy replay flags at full sampling cannot restart recording', async ({ page }) => {
  const flags = { enabled: 'pathfinder.session-replay', rate: 'pathfinder.session-replay-sampling-rate' };
  await page.addInitScript(({ enabled, rate }) => {
    localStorage.setItem(`grafana.openfeature.${enabled}`, 'true');
    localStorage.setItem(`grafana.openfeature.${rate}`, '1');
  }, flags);
  const replayPosts = await countReplayPostsDuringGuide(page);

  const resolved = await page.evaluate(async ({ enabled, rate }) => {
    const { System } = window as unknown as {
      System: { import(name: string): Promise<typeof import('@grafana/runtime')> };
    };
    const runtime = await System.import('@grafana/runtime');
    const provider = runtime.createOpenFeatureLocalStorageProvider();
    return {
      enabled: provider.resolveBooleanEvaluation(enabled, false, {}, console).value,
      rate: provider.resolveNumberEvaluation(rate, 0, {}, console).value,
    };
  }, flags);
  expect(resolved).toEqual({ enabled: true, rate: 1 });
  expect(replayPosts).toBe(0);
});

async function countReplayPostsDuringGuide(page: Page) {
  const { payloads, compressedPosts } = await captureLocalFaro(page);
  const batches = () =>
    payloads.filter(({ meta }) => meta.app.name === 'grafana-pathfinder-app' && meta.app.environment === 'local');
  const events = () => batches().flatMap((batch) => batch.events ?? []);
  const renderCount = () =>
    events().filter((event) => event.name === 'pathfinder_guide_render' && event.attributes.outcome === 'rendered')
      .length;

  await page.goto('/');
  await openDocsPanel(page);
  await page.evaluate((key) => {
    const guide = {
      id: 'telemetry-quiz',
      title: 'Query languages',
      blocks: [
        {
          type: 'quiz',
          question: 'Which language does Prometheus use?',
          choices: [
            { id: 'a', text: 'PromQL', correct: true },
            { id: 'b', text: 'SQL' },
          ],
        },
      ],
    };
    localStorage.setItem(key, JSON.stringify(guide));
    document.dispatchEvent(
      new CustomEvent('pathfinder-auto-open-docs', { detail: { url: 'bundled:e2e-test', title: guide.title } })
    );
  }, StorageKeys.E2E_TEST_GUIDE);
  await page.getByText('PromQL', { exact: true }).click();
  await expect.poll(renderCount).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await expect(page.getByTestId(testIds.docsPanel.container)).toBeHidden();
  const beforeReopen = renderCount();
  await openDocsPanel(page);
  await expect.poll(renderCount).toBeGreaterThan(beforeReopen);

  const recordingEvents = events().filter((event) => event.name.startsWith('faro.session_recording.'));
  const replayPosts = batches().filter((batch) =>
    /faro\.session_recording\.|"recording_id"|rrweb/.test(JSON.stringify(batch))
  );
  console.log('Local Faro traffic', {
    posts: batches().length,
    compressedPosts: compressedPosts(),
    events: events().length,
    renders: renderCount(),
    replayPosts: replayPosts.length,
    snapshotsAndMutations: recordingEvents.filter((event) => event.name === 'faro.session_recording.event').length,
    lifecycleEvents: recordingEvents.filter((event) => event.name !== 'faro.session_recording.event').length,
  });
  return replayPosts.length;
}

test('correlates private and CDN failures with committed rendering without leaking private content', async ({
  page,
}) => {
  const { events, payloads } = await captureLocalFaro(page);
  await page.route(matchesBackendRoute('custom-guide'), async (route) => {
    const id = new URL(route.request().url()).searchParams.get('name');
    if (id === 'private-missing') {
      await route.fulfill({ status: 404, json: { error: 'private upstream body' } });
      return;
    }
    await route.fulfill({
      json: {
        metadata: { name: id },
        spec: {
          id,
          title: 'Private fixture title',
          status: 'published',
          blocks: [{ type: 'markdown', content: id === 'private-invalid' ? 42 : 'Private fixture rendered' }],
        },
      },
    });
  });
  await page.route('https://interactive-learning.grafana.net/packages/telemetry-test/*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{invalid json' })
  );
  await page.route('https://interactive-learning.grafana.net/packages/telemetry-recovered/*', (route) =>
    route.request().url().endsWith('unstyled.html')
      ? route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Recovered CDN fixture</p>' })
      : route.fulfill({ status: 404, body: 'Not found' })
  );
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__pathfinderPluginConfig), undefined, {
    timeout: TIMEOUTS.UI_READY,
  });
  const helpButton = page.getByRole('button', { name: 'Help', exact: true });
  await expect(helpButton).toBeVisible({ timeout: TIMEOUTS.UI_READY });
  await helpButton.click();
  await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible({ timeout: TIMEOUTS.UI_READY });

  const openGuide = async (url: string) => {
    await page.evaluate(
      (guideUrl) =>
        document.dispatchEvent(
          new CustomEvent('pathfinder-auto-open-docs', {
            detail: {
              url: guideUrl,
              title: guideUrl.startsWith('backend-guide:') ? 'Private fixture title' : 'Public fixture',
              source: 'content_link',
            },
          })
        ),
      url
    );
  };
  const outcomes = () => events.filter((event) => event.name === 'pathfinder_guide_render');
  await openGuide('backend-guide:private-missing');
  await expect(page.getByText('Unable to load documentation')).toBeVisible();
  await expect.poll(() => outcomes().some((event) => event.attributes.http_status === '404')).toBe(true);
  await openGuide('backend-guide:private-invalid');
  await expect.poll(() => outcomes().some((event) => event.attributes.reason === 'schema_invalid')).toBe(true);
  await openGuide('backend-guide:private-valid');
  await expect(page.getByText('Private fixture rendered')).toBeVisible();
  await expect.poll(() => outcomes().some((event) => event.attributes.outcome === 'rendered')).toBe(true);
  await openGuide('https://interactive-learning.grafana.net/packages/telemetry-test/content.json');
  await expect
    .poll(() => outcomes().some((event) => event.attributes.stage === 'decode' && event.attributes.outcome === 'error'))
    .toBe(true);

  await openGuide('https://interactive-learning.grafana.net/packages/telemetry-recovered');
  await expect(page.getByText('Recovered CDN fixture')).toBeVisible();
  await expect.poll(() => outcomes().filter((event) => event.attributes.outcome === 'rendered').length).toBe(2);

  const terminal = outcomes().filter((event) =>
    ['rendered', 'error', 'timeout', 'cancelled'].includes(event.attributes.outcome!)
  );
  expect(new Set(terminal.map((event) => event.attributes.load_id)).size).toBe(terminal.length);
  const completed = terminal.filter((event) => event.attributes.outcome !== 'cancelled');
  expect(completed).toHaveLength(5);
  for (const outcome of completed) {
    expect(
      events.some(
        (event) => event.name === 'pathfinder_guide_request' && event.attributes.load_id === outcome.attributes.load_id
      )
    ).toBe(true);
  }
  const serialized = JSON.stringify(payloads);
  for (const privateValue of [
    'private-missing',
    'private-invalid',
    'private-valid',
    'Private fixture title',
    'Private fixture rendered',
    'private upstream body',
  ]) {
    expect(serialized).not.toContain(privateValue);
  }
});
