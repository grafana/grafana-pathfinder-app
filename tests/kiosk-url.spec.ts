import { matchesBackendRoute } from './helpers/backend-route';
import type { Page } from '@playwright/test';
import { StorageKeys } from '../src/lib/storage-keys';
import { test, expect } from './fixtures';
import genericCatalog from '../src/components/kiosk/default-kiosk.json';
import { testIds } from '../src/constants/testIds';
import { TIMEOUTS } from './constants';

const defaultUrl = 'https://interactive-learning.grafana.net/kiosk-test-default.json';
const customUrl = 'https://interactive-learning.grafana.net/kiosk-test-custom.json';
const catalog = (title: string) => ({
  banner: `<h2>${title}</h2>`,
  rules: [
    { title: `${title} guide`, url: 'bundled:welcome-to-grafana', description: 'Learn Grafana', type: 'interactive' },
  ],
});

async function mockCoreConceptsPackage(page: Page) {
  const baseUrl = 'https://interactive-learning.grafana.net/packages/';
  const path = 'core-grafana-concepts-lj';
  const milestoneId = 'core-grafana-concepts-data-sources';
  const milestoneManifest = {
    schemaVersion: '1.1.0',
    id: milestoneId,
    type: 'guide',
    description: 'Learn how data source connections work.',
  };
  const responses: Record<string, unknown> = {
    [`${path}/content.json`]: {
      schemaVersion: '1.1.0',
      id: path,
      title: 'Core Grafana concepts',
      blocks: [{ type: 'markdown', content: 'Explore the core concepts in this learning path.' }],
    },
    [`${path}/manifest.json`]: {
      schemaVersion: '1.1.0',
      id: path,
      type: 'path',
      milestones: [milestoneId],
    },
    [`${path}/data-sources/manifest.json`]: milestoneManifest,
    [`${path}/data-sources/content.json`]: {
      schemaVersion: '1.1.0',
      id: milestoneId,
      title: 'Data sources',
      blocks: [{ type: 'markdown', content: 'Data source milestone loaded.' }],
    },
  };
  await page.route(`${baseUrl}${path}/**`, (route) => {
    const response = responses[route.request().url().slice(baseUrl.length)];
    return response
      ? route.fulfill({ json: response })
      : route.fulfill({ status: 404, body: 'Unknown fixture resource' });
  });
  await page.route(matchesBackendRoute('package-recommendations'), (route) =>
    route.fulfill({
      json: {
        baseUrl,
        packages: [
          {
            id: milestoneId,
            path: `${path}/data-sources/`,
            title: 'Data sources',
            type: 'guide',
            manifest: milestoneManifest,
          },
        ],
      },
    })
  );
}

function kioskSearch(rulesUrl?: string): string {
  const params = new URLSearchParams({ pathfinderKiosk: '1', orgId: '1' });
  if (rulesUrl) {
    params.set('kioskRulesUrl', rulesUrl);
  }
  return `/?${params}`;
}

test.beforeEach(async ({ page }) => {
  const settings = { enableKioskMode: false, kioskRulesUrl: defaultUrl, openPanelOnLaunch: true };
  await page.route('**/api/plugins/grafana-pathfinder-app/settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, jsonData: { ...body.jsonData, ...settings } } });
  });
  await page.route(matchesBackendRoute('pathfinder-settings'), (route) =>
    route.fulfill({ json: { metadata: { name: 'default', resourceVersion: '1' }, spec: settings } })
  );
  await page.route(defaultUrl, (route) => route.fulfill({ json: catalog('Default kiosk') }));
  await page.route(customUrl, (route) => route.fulfill({ json: catalog('Custom kiosk') }));
});

test('opens the default with the kiosk setting off and preserves unrelated parameters on close', async ({ page }) => {
  await page.goto(kioskSearch());
  await expect(page.getByRole('heading', { name: 'Default kiosk', exact: true })).toBeVisible({
    timeout: TIMEOUTS.UI_READY,
  });
  await expect(page.getByTestId(testIds.docsPanel.container)).not.toBeVisible();
  await page.getByTestId(testIds.kioskMode.closeButton).click();
  await expect(page.getByTestId(testIds.kioskMode.overlay)).not.toBeVisible();
  expect(new URL(page.url()).searchParams.get('pathfinderKiosk')).toBeNull();
  expect(new URL(page.url()).searchParams.get('orgId')).toBe('1');
});

test('selects a custom kiosk, survives refresh, and switches through Grafana SPA navigation', async ({ page }) => {
  await page.goto(kioskSearch(customUrl));
  await expect(page.getByRole('heading', { name: 'Custom kiosk', exact: true })).toBeVisible({
    timeout: TIMEOUTS.UI_READY,
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Custom kiosk', exact: true })).toBeVisible();
  await page.evaluate(async (search) => {
    const system = (
      window as unknown as {
        System: { import: (name: string) => Promise<{ locationService: { push: (url: string) => void } }> };
      }
    ).System;
    const { locationService } = await system.import('@grafana/runtime');
    locationService.push(search);
  }, kioskSearch());
  await expect(page.getByRole('heading', { name: 'Default kiosk', exact: true })).toBeVisible();
  await expect(page.getByTestId(testIds.kioskMode.overlay)).toHaveCount(1);
});

test('falls back to the configured default after a failed override', async ({ page }) => {
  await page.route(customUrl, (route) => route.fulfill({ status: 404, body: 'Missing' }));
  await page.goto(kioskSearch(customUrl));
  await expect(page.getByRole('heading', { name: 'Default kiosk', exact: true })).toBeVisible({
    timeout: TIMEOUTS.UI_READY,
  });
  await expect(page.getByTestId(testIds.kioskMode.warning)).toContainText('Showing the configured default kiosk');
});

test('rejects untrusted sources without fetching them', async ({ page }) => {
  let fetched = false;
  const untrusted = 'https://untrusted.example.com/kiosk.json';
  await page.route(untrusted, (route) => {
    fetched = true;
    return route.abort();
  });
  await page.goto(kioskSearch(untrusted));
  await expect(page.getByRole('heading', { name: 'Default kiosk', exact: true })).toBeVisible({
    timeout: TIMEOUTS.UI_READY,
  });
  expect(fetched).toBe(false);
});

test('blocks redirects before contacting an untrusted destination', async ({ page }) => {
  let redirected = false;
  const destination = 'https://untrusted.example.com/redirected.json';
  await page.route(destination, (route) => {
    redirected = true;
    return route.abort();
  });
  await page.route(customUrl, (route) => route.fulfill({ status: 302, headers: { location: destination }, body: '' }));
  await page.goto(kioskSearch(customUrl));
  await expect(page.getByRole('heading', { name: 'Default kiosk', exact: true })).toBeVisible({
    timeout: TIMEOUTS.UI_READY,
  });
  await expect(page.getByTestId(testIds.kioskMode.warning)).toBeVisible();
  expect(redirected).toBe(false);
});

test('launches a guide on the selected page in the same tab and instance', async ({ page, context }) => {
  await page.route(customUrl, (route) =>
    route.fulfill({
      json: {
        ...catalog('Custom kiosk'),
        rules: [
          {
            ...catalog('Custom kiosk').rules[0],
            page: '/dashboards?query=kiosk',
            targetUrl: 'https://play.grafana.org',
          },
        ],
      },
    })
  );
  await page.goto(kioskSearch(customUrl));
  await expect(page.getByTestId(testIds.kioskMode.tile(0))).toBeVisible({ timeout: TIMEOUTS.UI_READY });
  await page.evaluate((key) => localStorage.setItem(key, 'floating'), StorageKeys.PANEL_MODE);
  expect(await page.evaluate((key) => localStorage.getItem(key), StorageKeys.PANEL_MODE)).toBe('floating');
  const pagesBefore = context.pages().length;
  await page.getByTestId(testIds.kioskMode.tile(0)).click();
  await expect(page.getByTestId(testIds.kioskMode.overlay)).not.toBeVisible();
  await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible();
  await expect(page.getByTestId(testIds.docsPanel.container)).toContainText('Welcome to Grafana');
  expect(context.pages()).toHaveLength(pagesBefore);
  expect(await page.evaluate((key) => localStorage.getItem(key), StorageKeys.PANEL_MODE)).toBe('floating');
  expect(new URL(page.url()).pathname).toBe('/dashboards');
  expect(new URL(page.url()).searchParams.get('query')).toBe('kiosk');
  expect(new URL(page.url()).hostname).toBe('localhost');
  expect(new URL(page.url()).searchParams.has('pathfinderKiosk')).toBe(false);
});

for (const theme of ['light', 'dark']) {
  test(`keeps the exit visible and keyboard accessible in the ${theme} theme`, async ({ page }) => {
    await page.route(customUrl, (route) =>
      route.fulfill({
        json: {
          ...catalog('Theme preview'),
          banner: '',
          rules: Array.from({ length: 30 }, (_, i) => ({
            ...catalog('Theme preview').rules[0],
            title: `Guide ${i}`,
            url: `bundled:welcome-to-grafana#${i}`,
          })),
        },
      })
    );
    await page.goto(`${kioskSearch(customUrl)}&theme=${theme}`);
    const overlay = page.getByTestId(testIds.kioskMode.overlay);
    const exit = page.getByRole('button', { name: 'Skip this and show all options', exact: true });
    await expect(overlay).toBeVisible({ timeout: TIMEOUTS.UI_READY });
    await expect(exit).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Learn Grafana' })).toBeVisible({ timeout: TIMEOUTS.UI_READY });
    await expect(page.getByTestId(testIds.kioskMode.tile(29))).toBeAttached();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId(testIds.kioskMode.tile(29))).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(exit).toBeFocused();
    await overlay.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(exit).toBeInViewport();
    const background = await overlay.evaluate((element) => getComputedStyle(element).backgroundColor);
    const channels = background.match(/\d+/g)!.slice(0, 3).map(Number);
    expect(channels.every((channel) => (theme === 'light' ? channel > 230 : channel < 80))).toBe(true);
    await overlay.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: `/tmp/pathfinder-kiosk-${theme}.png` });
    await page.keyboard.press('Escape');
    await expect(overlay).not.toBeVisible();
    expect(new URL(page.url()).searchParams.get('theme')).toBe(theme);
  });
}

for (const offline of [false, true]) {
  test(`shows the generic ${offline ? 'bundled' : 'CDN'} catalog when selected catalogs fail`, async ({ page }) => {
    await mockCoreConceptsPackage(page);
    await page.route(customUrl, (route) => route.fulfill({ status: 404, body: 'Missing' }));
    await page.route(defaultUrl, (route) => route.fulfill({ status: 404, body: 'Missing' }));
    await page.route('https://interactive-learning.grafana.net/guides/kiosk/default/rules.json', (route) =>
      offline ? route.abort() : route.fulfill({ json: genericCatalog })
    );
    await page.goto(kioskSearch(customUrl));
    await expect(page.getByRole('heading', { name: 'Learn Grafana', exact: true })).toBeVisible({
      timeout: TIMEOUTS.UI_READY,
    });
    for (const rule of genericCatalog.rules) {
      await expect(page.getByRole('button', { name: new RegExp(rule.title) })).toBeVisible();
    }
    await expect(page.getByTestId(testIds.kioskMode.warning)).toBeVisible();
    const pagesBefore = page.context().pages().length;
    await page.getByRole('button', { name: /Core Grafana concepts/ }).click();
    await expect(page.getByTestId(testIds.kioskMode.overlay)).not.toBeVisible();
    await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/a/grafana-pathfinder-app');
    await expect(page.getByTestId(testIds.docsPanel.container)).toContainText('Core Grafana concepts');
    await page.getByTestId(testIds.learningPaths.tableOfContentsCta).click();
    await expect(page.getByTestId(testIds.docsPanel.container)).toContainText('Data source milestone loaded.');
    expect(new URL(page.url()).searchParams.has('pathfinderKiosk')).toBe(false);
    expect(page.context().pages()).toHaveLength(pagesBefore);
  });
}

test('opens an ordinary same-instance kiosk link without reloading Grafana', async ({ page }) => {
  await page.goto(kioskSearch());
  await expect(page.getByTestId(testIds.kioskMode.overlay)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
  await page.getByRole('button', { name: 'Skip this and show all options', exact: true }).click();
  await page.evaluate((href) => {
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.textContent = 'Open demo learning kiosk';
    anchor.id = 'kiosk-demo-navigation-marker';
    Object.assign(anchor.style, { position: 'fixed', top: '100px', left: '100px', zIndex: '10000' });
    document.body.appendChild(anchor);
  }, kioskSearch(customUrl));
  await page.getByRole('link', { name: 'Open demo learning kiosk' }).click();
  await expect(page.getByRole('heading', { name: 'Custom kiosk', exact: true })).toBeVisible();
  await expect(page.locator('#kiosk-demo-navigation-marker')).toBeAttached();
  expect(new URL(page.url()).searchParams.get('kioskRulesUrl')).toBe(customUrl);
  expect(new URL(page.url()).searchParams.get('pathfinderKiosk')).toBe('1');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Custom kiosk', exact: true })).toBeVisible();
});

test('does not replay a closed kiosk when Grafana updates dashboard query parameters', async ({ page }) => {
  await page.goto(kioskSearch());
  await expect(page.getByTestId(testIds.kioskMode.overlay)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
  await page.getByRole('button', { name: 'Skip this and show all options', exact: true }).click();
  const search = await page.evaluate(async () => {
    const system = (
      window as unknown as {
        System: {
          import: (name: string) => Promise<{
            locationService: {
              partial: (query: Record<string, string>, replace: boolean) => void;
              getLocation: () => { search: string };
            };
          }>;
        };
      }
    ).System;
    const { locationService } = await system.import('@grafana/runtime');
    locationService.partial({ from: 'now-30m' }, true);
    return locationService.getLocation().search;
  });
  expect(new URLSearchParams(search).has('pathfinderKiosk')).toBe(false);
  await expect(page.getByTestId(testIds.kioskMode.overlay)).not.toBeVisible();
});

test('keeps the kiosk URL for refresh and Back while preserving product query parameters', async ({ page }) => {
  await page.route(customUrl, (route) =>
    route.fulfill({
      json: {
        ...catalog('Product kiosk'),
        rules: [
          {
            ...catalog('Product kiosk').rules[0],
            interactiveLearning: false,
            page: '/dashboards?type=prometheus&page=2&source=kiosk-test',
          },
        ],
      },
    })
  );
  await page.goto(kioskSearch(customUrl));
  await expect(page.getByRole('heading', { name: 'Product kiosk', exact: true })).toBeVisible({
    timeout: TIMEOUTS.UI_READY,
  });
  expect(new URL(page.url()).searchParams.get('kioskRulesUrl')).toBe(customUrl);
  await page.reload();
  await page.getByRole('button', { name: /Open product/ }).click();
  await expect(page.getByTestId(testIds.kioskMode.overlay)).not.toBeVisible();
  await expect(page.getByTestId(testIds.docsPanel.container)).not.toBeVisible();
  const destination = new URL(page.url());
  expect(destination.pathname).toBe('/dashboards');
  expect(destination.searchParams.get('type')).toBe('prometheus');
  expect(destination.searchParams.get('page')).toBe('2');
  expect(destination.searchParams.get('source')).toBe('kiosk-test');
  expect(destination.searchParams.has('pathfinderKiosk')).toBe(false);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Product kiosk', exact: true })).toBeVisible();
  await page.getByTestId(testIds.kioskMode.closeButton).click();
  await page.reload();
  await expect(page.getByTestId(testIds.kioskMode.overlay)).not.toBeVisible();
});
