import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { testIds } from '../src/constants/testIds';
import { TIMEOUTS } from './constants';

const CONFIGURED_GUIDE = 'bundled:welcome-to-grafana';
const CONFIGURED_GUIDE_TEXT = 'Welcome to your Grafana journey!';

async function withTutorialUrl(page: Page, tutorialUrl: string): Promise<void> {
  await page.route('**/api/plugins/grafana-pathfinder-app/settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, jsonData: { ...body.jsonData, tutorialUrl } } });
  });
}

async function waitForPlugin(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__pathfinderPluginConfig !== undefined, undefined, {
    timeout: TIMEOUTS.UI_READY,
  });
}

const helpButton = (page: Page) => page.getByRole('button', { name: 'Help', exact: true });

test.describe('configured auto-launch guide', () => {
  test.setTimeout(60_000);

  test('opens the guide configured in the setting the first time Help opens', async ({ page }) => {
    await withTutorialUrl(page, CONFIGURED_GUIDE);
    await page.goto('/');
    await waitForPlugin(page);

    await helpButton(page).click();
    await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
    await expect(page.getByText(CONFIGURED_GUIDE_TEXT)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
  });

  test('leaves the opening to a ?doc= link instead of opening the configured guide', async ({ page }) => {
    await withTutorialUrl(page, CONFIGURED_GUIDE);
    await page.goto('/a/grafana-pathfinder-app?doc=bundled:first-dashboard');
    await waitForPlugin(page);

    await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
    await helpButton(page).click();
    await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
    await expect(page.getByText(CONFIGURED_GUIDE_TEXT)).toHaveCount(0);
  });

  test('opens nothing when the setting holds a value that is not allowed', async ({ page }) => {
    await withTutorialUrl(page, 'https://evil.example/guide');
    await page.goto('/');
    await waitForPlugin(page);

    await helpButton(page).click();
    await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
    await expect(page.getByText(CONFIGURED_GUIDE_TEXT)).toHaveCount(0);
  });
});
