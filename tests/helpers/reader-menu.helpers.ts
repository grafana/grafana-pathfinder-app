import { expect, type Locator, type Page } from '@playwright/test';
import { testIds } from '../../src/constants/testIds';

/**
 * Open the reader's More actions menu and wait for `item` to show.
 *
 * Grafana's `Icon` swaps a placeholder `<svg>` for the loaded one on a freshly
 * mounted panel, and a click that lands during the swap fires `pointerdown`
 * but never `click`, so the menu stays shut. Retrying until the item is
 * visible absorbs that; a click on an already-open menu would close it, so
 * each attempt re-checks first.
 */
export async function openReaderActionsMenu(
  page: Page,
  item: Locator = page.getByTestId(testIds.docsPanel.openControllerTabButton)
): Promise<void> {
  const trigger = page.getByTestId(testIds.docsPanel.milestoneMoreActionsButton);
  await expect(async () => {
    if (!(await item.isVisible())) {
      await trigger.click({ timeout: 2_000 });
    }
    await expect(item).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
