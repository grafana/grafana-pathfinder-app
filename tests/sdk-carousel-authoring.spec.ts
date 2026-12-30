import { test, expect } from './fixtures';
import { testIds } from '../src/constants/testIds';
import { openBlockEditor } from './helpers/block-editor.helpers';

const guideRoute = '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/backend/custom-guide';

const carousel = {
  type: 'carousel',
  id: 'example-images',
  items: [
    { src: './assets/overview.png', alt: 'Dashboard overview', caption: 'Overview' },
    { src: 'https://example.com/details.png', alt: 'Dashboard detail', caption: 'Detail' },
  ],
};

test('a carousel survives saving, reopening, and saving again', async ({ page, request }) => {
  test.skip(process.env.PATHFINDER_SDK_E2E !== '1', 'Requires the locally registered SDK provider');
  test.setTimeout(60000);
  page.setDefaultTimeout(10000);

  const id = `carousel-${Date.now()}`;
  const title = `Carousel authoring ${id}`;
  await page.route(carousel.items[1].src, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50"/></svg>',
    })
  );
  await page.goto('/');
  await openBlockEditor(page);
  await page.getByTestId(testIds.blockEditor.moreActionsButton).click();
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  const importDialog = page.getByRole('dialog', { name: 'Import guide' });
  await importDialog.locator('input[type="file"]').setInputFiles({
    name: 'carousel.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ id, title, blocks: [carousel] })),
  });
  await importDialog.getByTestId(testIds.blockEditor.importButton).click();
  await expect(importDialog).toBeHidden();

  const created = page.waitForResponse((res) => res.url().includes(guideRoute) && res.request().method() === 'POST');
  await page.getByTestId(testIds.blockEditor.saveDraftButton).click();
  const createResponse = await created;
  expect(createResponse.status(), await createResponse.text()).toBe(201);
  const name = (await createResponse.json()).metadata.name;
  const resource = `${guideRoute}?name=${encodeURIComponent(name)}`;

  try {
    const stored = await request.get(resource);
    expect(stored.ok()).toBe(true);
    expect((await stored.json()).spec.blocks).toMatchObject([carousel]);

    await page.reload();
    await expect(page.getByTestId(testIds.blockEditor.container)).toBeVisible();
    await page.getByTestId(testIds.blockEditor.moreActionsButton).click();
    await page.getByTestId(testIds.blockEditor.libraryButton).click();
    const row = page
      .getByRole('dialog')
      .locator('div')
      .filter({ has: page.getByText(name, { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Load', exact: true }) })
      .last();
    await row.getByRole('button', { name: 'Load', exact: true }).click();

    const titleField = page.getByLabel('Guide title', { exact: true });
    await expect(titleField).toHaveValue(title);
    await titleField.fill(`${title} reopened`);
    await titleField.blur();
    const updated = page.waitForResponse((res) => res.url().includes(guideRoute) && res.request().method() === 'PUT');
    await page.getByTestId(testIds.blockEditor.saveDraftButton).click();
    expect((await updated).status()).toBe(200);
    const reloaded = await request.get(resource);
    expect(reloaded.ok()).toBe(true);
    const { spec } = await reloaded.json();
    expect(spec.title).toBe(`${title} reopened`);
    expect(spec.blocks).toMatchObject([carousel]);

    await page.getByRole('radio', { name: 'Preview', exact: true }).click();
    const group = page.getByRole('group', { name: 'Image carousel' });
    await expect(group.getByRole('status')).toHaveText('Image 1 of 2: Dashboard overview');
    await group.focus();
    await page.keyboard.press('ArrowRight');
    await expect(group.getByRole('status')).toHaveText('Image 2 of 2: Dashboard detail');
    const trigger = group.getByRole('button', { name: 'Enlarge image: Dashboard detail' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const lightbox = page.getByRole('dialog', { name: 'Image preview' });
    await expect(lightbox.getByRole('img', { name: 'Dashboard detail' })).toBeVisible();
    const close = lightbox.getByRole('button', { name: 'Close image' });
    const next = lightbox.getByRole('button', { name: 'Next image' });
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(lightbox.getByRole('button', { name: 'Previous image' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(next).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(lightbox.getByRole('status')).toHaveText('Image 1 of 2: Dashboard overview');
    await expect(lightbox.getByText('Overview', { exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(lightbox.getByRole('status')).toHaveText('Image 2 of 2: Dashboard detail');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Escape');
    await expect(lightbox).toHaveCount(0);
    await expect(group.getByRole('button', { name: 'Enlarge image: Dashboard overview' })).toBeFocused();
    await expect(group.getByRole('status')).toHaveText('Image 1 of 2: Dashboard overview');
  } finally {
    expect((await request.delete(resource)).ok()).toBe(true);
  }
});
