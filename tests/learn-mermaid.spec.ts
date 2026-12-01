import { test, expect } from './fixtures';
import {
  LEARN_MERMAID_FIXTURE,
  LEARN_MERMAID_STEP_URL,
  readLearnFixture,
} from '../src/test-utils/learn-presentation-fixtures';

test('Learn diagrams render while diagram-specified image requests are blocked', async ({ page }) => {
  const image = 'https://diagram-image.invalid/example.png';
  const imageBlock = `<pre class="language-mermaid">flowchart LR\n A@{ img: "${image}", label: "Example image" }</pre>`;
  const html = readLearnFixture(LEARN_MERMAID_FIXTURE).replace('</article>', `${imageBlock}</article>`);
  let imageRequests = 0;
  await page.route(image, (route) => {
    imageRequests++;
    return route.abort();
  });
  await page.route(`${LEARN_MERMAID_STEP_URL}**`, (route) => {
    if (!new URL(route.request().url()).pathname.endsWith('.json')) {
      return route.fulfill({ contentType: 'text/html', body: html });
    }
    return route.fulfill({ status: 404 });
  });

  const blockedImage = page.waitForEvent(
    'console',
    (message) => message.text().includes(image) && message.text().includes('Content Security Policy')
  );
  await page.goto(`/?doc=${encodeURIComponent(LEARN_MERMAID_STEP_URL)}`);
  await blockedImage;
  await expect(page.getByTestId('mermaid-diagram-canvas').locator('svg')).toBeVisible();
  await expect(page.locator('pre code').filter({ hasText: image })).toBeVisible();
  await expect(page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
  expect(imageRequests).toBe(0);
});
