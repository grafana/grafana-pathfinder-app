import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  LEARN_MERMAID_FIXTURE,
  LEARN_MERMAID_STEP_URL,
  readLearnFixture,
} from '../src/test-utils/learn-presentation-fixtures';

const imageUrl = 'https://grafana.com/static/img/pathfinder-lightbox-test.svg';
const alt = 'Example dashboard';
const dialogName = 'Image preview';

async function openGuide(page: Page) {
  const html = readLearnFixture(LEARN_MERMAID_FIXTURE).replace(
    '</article>',
    `<p><a href="#details">Jump to details</a></p>
     <p><img src="${imageUrl}" alt="${alt}" width="240" height="120"></p>
     <p id="details"><a href="#details"><img src="${imageUrl}" alt="Linked diagram"></a></p>
     <p><img src="${imageUrl}" alt="" width="240" height="120"></p>
     <p><img src="${imageUrl}" alt="ViewBox-only diagram"></p></article>`
  );

  await page.route(`${LEARN_MERMAID_STEP_URL}**`, (route) =>
    new URL(route.request().url()).pathname.endsWith('.json')
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: 'text/html', body: html })
  );
  await page.route(imageUrl, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320"><rect width="640" height="320" fill="blue"/></svg>',
    })
  );
  await page.goto(`/?doc=${encodeURIComponent(LEARN_MERMAID_STEP_URL)}`);
}

test('instructional images open and dismiss without losing keyboard focus', async ({ page }) => {
  await openGuide(page);
  const trigger = page.getByRole('button', { name: `Enlarge image: ${alt}`, exact: true });
  const dialog = page.getByRole('dialog', { name: dialogName });
  const close = dialog.getByRole('button', { name: 'Close image' });
  const linkedImage = page.getByRole('link', { name: 'Linked diagram' });
  await expect(linkedImage).toBeVisible();
  await expect(linkedImage.getByRole('button')).toHaveCount(0);

  await page.getByRole('link', { name: 'Jump to details' }).focus();
  await page.keyboard.press('Tab');
  await expect(trigger).toBeFocused();
  const previewWidth = await trigger.evaluate((element) => element.getBoundingClientRect().width);

  const body = page.locator('body');
  const initialOverflow = await body.evaluate((element) => {
    element.style.setProperty('overflow-y', 'auto', 'important');
    return getComputedStyle(element).overflow;
  });
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog.getByRole('heading')).toHaveCount(0);
  const dialogImage = dialog.getByRole('img', { name: alt });
  await expect(dialogImage).toBeVisible();
  await expect
    .poll(() => dialogImage.evaluate((element) => element.getBoundingClientRect().width))
    .toBeGreaterThan(previewWidth);
  await expect(body).toHaveCSS('overflow', 'hidden');
  await expect(close).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(body).toHaveCSS('overflow', initialOverflow);

  await page.keyboard.press('Space');
  await expect(close).toBeFocused();
  await close.click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  const noAlt = page.getByRole('button', { name: 'Enlarge image', exact: true });
  await noAlt.click();
  const enlarged = dialog.locator('img');
  await expect(enlarged).toHaveAttribute('alt', '');
  await enlarged.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await expect(noAlt).toBeFocused();
  await expect(body).toHaveCSS('overflow', initialOverflow);
  expect(await body.evaluate((element) => element.style.getPropertyValue('overflow-x'))).toBe('');
  expect(await body.evaluate((element) => element.style.getPropertyPriority('overflow-y'))).toBe('important');
});

test('a viewBox-only SVG has a visible, clickable thumbnail', async ({ page }) => {
  await openGuide(page);
  const trigger = page.getByRole('button', { name: 'Enlarge image: ViewBox-only diagram' });
  const thumbnail = trigger.getByRole('img', { name: 'ViewBox-only diagram' });
  await expect(thumbnail).toHaveJSProperty('naturalWidth', 300);
  await expect.poll(() => thumbnail.evaluate((image) => image.getBoundingClientRect().width)).toBeGreaterThan(0);
  const widths = await trigger.evaluate((button) => ({
    button: button.getBoundingClientRect().width,
    image: button.querySelector('img')!.getBoundingClientRect().width,
  }));
  expect(widths.button).toBeCloseTo(widths.image, 0);
  await thumbnail.click();
  await expect(page.getByRole('dialog', { name: dialogName })).toBeVisible();
});

test.describe('touch input', () => {
  test.use({ hasTouch: true });

  test('a tap opens the image and a backdrop tap dismisses it', async ({ page }) => {
    await openGuide(page);
    const trigger = page.getByRole('button', { name: `Enlarge image: ${alt}`, exact: true });
    const dialog = page.getByRole('dialog', { name: dialogName });
    await trigger.tap();
    await expect(dialog).toBeVisible();
    await page.touchscreen.tap(5, 5);
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});
