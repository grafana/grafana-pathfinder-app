import type { Page } from '@playwright/test';
import { gunzipSync } from 'node:zlib';

import { test, expect } from './fixtures';
import { stubPluginUserStorage } from './helpers/plugin-user-storage';
import { matchesBackendRoute } from './helpers/backend-route';

const learnFlag = 'pathfinder.cohort-help-button-nudge-experiment';
const guideFlag = 'pathfinder.onboarding-exploring-auto-open-experiment';
const excluded = 'pathfinder-learn-button-treatment';
const guide = 'https://interactive-learning.grafana.net/packages/first-dashboard-infinity/content.json';
const experience = { guide, pages: ['/dashboards', '/dashboard/new*', '/profile', '/playlists'] };
const eligible = 'pathfinder_onboarding_exploring_auto_open_eligible';
const delivered = 'pathfinder_onboarding_exploring_auto_open_delivered';
const presented = 'pathfinder_help_button_presented';
const clicked = 'pathfinder_help_button_clicked_toolbar';

interface CapturedEvent {
  name: string;
  attributes: Record<string, string>;
}

async function configure(page: Page, flags: Record<string, unknown>) {
  const events: CapturedEvent[] = [];
  await stubPluginUserStorage(page);
  await page.route(/^https:\/\/(recommender\.grafana(-dev)?\.com|interactive-learning\.grafana\.net)\//, (route) =>
    route.abort()
  );
  const settings = { pathfinderEnabled: true, acceptedTermsAndConditions: true, openPanelOnLaunch: false };
  await page.route(matchesBackendRoute('health'), (route) => route.fulfill({ json: { status: 'ok' } }));
  await page.route(matchesBackendRoute('pathfinder-settings'), (route) =>
    route.fulfill({ json: { metadata: { name: 'default', resourceVersion: '1' }, spec: settings } })
  );
  await page.route('**/api/plugins/grafana-pathfinder-app/settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, jsonData: { ...body.jsonData, ...settings } } });
  });
  await page.route('**/ofrep/v*/evaluate/flags', (route) =>
    route.fulfill({
      json: {
        flags: Object.entries({ splashScreen: false, 'pathfinder.auto-open-sidebar': false, ...flags }).map(
          ([key, value]) => ({ key, value, reason: 'STATIC', variant: 'fixture' })
        ),
      },
    })
  );
  await page.route(/https:\/\/faro-collector-[^/]+\/collect\//, async (route) => {
    if (route.request().method() === 'POST') {
      const raw = route.request().postDataBuffer()!;
      const payload = JSON.parse((raw[0] === 0x1f ? gunzipSync(raw) : raw).toString());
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
        value.settings.buildInfo.versionString = 'Grafana Cloud';
        value.settings.analytics = { ...value.settings.analytics, enabled: true };
        value.settings.namespace = 'default';
        value.user.email = 'learner@example.test';
        boot = value;
      },
    });
  });
  return (name: string) => events.filter((e) => e.name === name);
}

async function savedExploring(page: Page) {
  await page.route('**/user-storage/grafana-setupguide-app*', (route) =>
    route.fulfill({
      json: { spec: { data: { 'onboarding-flow.survey-intent': JSON.stringify({ targetSystem: 'exploring' }) } } },
    })
  );
  await page.route(guide, (route) =>
    route.fulfill({
      json: {
        id: 'first-dashboard-infinity',
        title: 'Experiment guide',
        blocks: [{ type: 'markdown', content: 'The delayed guide rendered' }],
      },
    })
  );
  await page.route(guide.replace('content.json', 'manifest.json'), (route) => route.fulfill({ status: 404 }));
}

test('Learn keeps one initial presentation across a same-session reload', async ({ page }) => {
  const events = await configure(page, { [learnFlag]: { variant: 'treatment', cohorts: [excluded] } });
  await page.route('**/api/v1/cohorts', (route) => route.fulfill({ json: { cohorts: [] } }));
  await page.goto('/dashboards');
  const button = page.getByTestId('help-button-learn');
  await expect(button).toHaveAttribute('data-attention', 'true', { timeout: 20000 });
  await expect.poll(() => events(presented).length).toBe(1);
  await page.reload();
  await expect(button).toHaveAttribute('data-attention', 'false', { timeout: 20000 });
  await button.click();
  await expect.poll(() => events(clicked).length).toBe(1);
  expect(events('experiment_viewed')).toHaveLength(1);
  expect(events(presented)).toHaveLength(1);
  expect(events(presented)[0]!.attributes.attention).toBe('true');
  expect(events(clicked)[0]!.attributes.experiments).toContain(events('experiment_viewed')[0]!.attributes.exposure_id);
});

test('saved exploring waits for its dock and delivers once', async ({ page }) => {
  const events = await configure(page, { [guideFlag]: { variant: 'treatment', experiences: [experience] } });
  await savedExploring(page);
  await page.addInitScript(() => {
    window.addEventListener(
      'pathfinder-sidebar-mounted',
      (event) => {
        event.stopImmediatePropagation();
        localStorage.setItem(
          'grafana.navigation.extensionSidebarDocked',
          JSON.stringify({ pluginId: 'grafana-pathfinder-app', componentTitle: 'Interactive learning' })
        );
        // Hold the mount signal across the first retry, then let two surfaces compete.
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('pathfinder-sidebar-mounted'));
          document.dispatchEvent(new CustomEvent('pathfinder-panel-mounted'));
        }, 750);
      },
      { capture: true, once: true }
    );
  });
  await page.goto('/dashboards');
  await expect(page.getByText('The delayed guide rendered')).toBeVisible({ timeout: 20000 });
  await expect
    .poll(() => events('pathfinder_guide_render').some((e) => e.attributes.outcome === 'rendered'))
    .toBe(true);
  expect(events('experiment_viewed')).toHaveLength(1);
  expect(events(eligible)).toHaveLength(1);
  expect(events(delivered)).toHaveLength(1);
  expect(events(delivered)[0]!.attributes.experiments).toContain(
    events('experiment_viewed')[0]!.attributes.exposure_id
  );
});

test('Learn resumes the hint on a toolbar remount without a second presentation', async ({ page }) => {
  const events = await configure(page, { [learnFlag]: { variant: 'treatment', cohorts: [excluded] } });
  await page.route('**/api/v1/cohorts', (route) =>
    route.fulfill({ json: { cohorts: ['OSS-Community', 'OSS-Interest'] } })
  );
  await page.goto('/dashboards');
  const button = page.getByTestId('help-button-learn');
  const hint = page.getByTestId('help-button-learning-hint');
  await expect(hint).toBeVisible({ timeout: 20000 });
  await button.evaluate((element) => element.remove());
  await expect(button).toHaveAttribute('data-attention', 'true');
  await hint.getByRole('button').click();
  await expect(button).toHaveAttribute('data-attention', 'false');
  await expect.poll(() => events('pathfinder_help_button_dismissed_hint').length).toBe(1);
  expect(events(presented)).toHaveLength(1);
  expect(events('experiment_viewed')).toHaveLength(1);
});

test('settled Learn remains usable without attributed clicks after a failed cohort refresh', async ({ page }) => {
  const events = await configure(page, { [learnFlag]: { variant: 'treatment', cohorts: [excluded] } });
  let requests = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/v1/cohorts', async (route) => {
    if (++requests === 1) {
      await route.fulfill({ json: { cohorts: [] } });
      return;
    }
    await pending;
    await route.fulfill({ status: 503, json: {} });
  });
  await page.addInitScript(() => {
    // Fire the membership timer without advancing the Faro session clock.
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) => {
      const timer = schedule(callback, delay, ...args);
      if (delay === 900000 && typeof callback === 'function' && callback.name) {
        window.addEventListener(
          'expire-test-membership',
          () => {
            window.clearTimeout(timer);
            callback(...args);
          },
          { once: true }
        );
      }
      return timer;
    };
  });
  await page.goto('/dashboards');
  const button = page.getByTestId('help-button-learn');
  await expect(button).toHaveAttribute('data-attention', 'true', { timeout: 20000 });
  await expect(button).toHaveAttribute('data-attention', 'false', { timeout: 12000 });
  const response = page.waitForResponse((r) => r.url().endsWith('/api/v1/cohorts') && r.status() === 503);
  await page.evaluate(() => window.dispatchEvent(new Event('expire-test-membership')));
  await expect.poll(() => requests).toBe(2);
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute('data-attention', 'false');
  release();
  await (await response).finished();
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(requests).toBe(2);
  expect(events('experiment_viewed')).toHaveLength(1);
  expect(events(presented)).toHaveLength(1);
  expect(events(clicked)).toHaveLength(0);
});

test('saved exploring retries an interrupted launch on reload with one eligibility event', async ({ page }) => {
  const events = await configure(page, { [guideFlag]: { variant: 'treatment', experiences: [experience] } });
  await savedExploring(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem('test-hold-guide-mount')) {
      return;
    }
    const hold = (event: Event) => {
      sessionStorage.setItem('test-hold-guide-mount', 'true');
      event.stopImmediatePropagation();
    };
    window.addEventListener('pathfinder-sidebar-mounted', hold, true);
    document.addEventListener('pathfinder-panel-mounted', hold, true);
  });
  await page.goto('/dashboards');
  await expect.poll(() => events(eligible).length, { timeout: 15000 }).toBe(1);
  await page.waitForFunction(() => sessionStorage.getItem('test-hold-guide-mount'));
  expect(events(delivered)).toHaveLength(0);
  await page.evaluate(() => localStorage.removeItem('grafana.navigation.extensionSidebarDocked'));
  await page.reload();
  await expect(page.getByText('The delayed guide rendered')).toBeVisible({ timeout: 15000 });
  await expect.poll(() => events(delivered).length).toBe(1);
  expect(events(eligible)).toHaveLength(1);
  expect(events('experiment_viewed')).toHaveLength(1);
});
