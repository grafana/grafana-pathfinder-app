import { test, expect } from './fixtures';
import { testIds } from '../src/constants/testIds';
import { TIMEOUTS } from './constants';

test('the default-off authoring lesson leaves existing editor actions available', async ({ page }) => {
  await page.goto('/a/grafana-pathfinder-app?doc=bundled:welcome-to-grafana');
  await page.getByRole('button', { name: 'Close Welcome to Grafana', exact: true }).click();
  await page.getByRole('button', { name: 'More options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Create guide', exact: true }).click();
  const title = page.getByLabel('Guide title', { exact: true });
  await title.fill('Keep my operational guide');
  await expect(page.getByRole('button', { name: 'Create your first guide', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load example guide', exact: true })).toBeVisible();
  await page.mouse.move(0, 0);
  await page.getByTestId(testIds.blockEditor.moreActionsButton).click();
  await expect(page.getByRole('menuitem', { name: 'Create your first guide', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'New guide', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(title).toHaveValue('Keep my operational guide');
  await expect(page.getByRole('dialog', { name: 'Interactive learning floating panel', exact: true })).toHaveCount(0);
});

test('the disabled authoring lesson cannot open through a direct link', async ({ page }) => {
  await page.goto('/a/grafana-pathfinder-app?doc=bundled:create-your-first-guide/content.json');
  await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible({ timeout: TIMEOUTS.UI_READY });
  await expect(page).not.toHaveURL(/[?&]doc=/, { timeout: TIMEOUTS.UI_READY });
  await expect(page.getByText('Explain the task to your reader', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Interactive learning floating panel', exact: true })).toHaveCount(0);
});
