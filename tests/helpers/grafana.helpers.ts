import type { BrowserContext, Page, Route } from '@playwright/test';

const OFREP_BULK_PATTERN = '**/ofrep/v*/evaluate/flags';
const OFREP_SINGLE_PATTERN = '**/ofrep/v*/evaluate/flags/*';
const SPLASH_FLAG = 'splashScreen';
const SPLASH_OVERRIDE = { key: SPLASH_FLAG, value: false, reason: 'STATIC', variant: 'playwright-override' };

export async function waitForGrafanaReady(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__pathfinderPluginConfig !== undefined);
  // An open modal marks the header aria-hidden, which removes Help from the default role lookup.
  await page
    .getByRole('button', { name: 'Help', exact: true, includeHidden: true })
    .filter({ visible: true })
    .first()
    .waitFor({ state: 'visible' });
}

export async function dismissWhatsNewOnInteraction(page: Page): Promise<void> {
  const modal = page.getByLabel("What's new in Grafana");
  await page.addLocatorHandler(modal, () => modal.getByLabel('Close').click());
}

async function overrideBulkSplashFlag(route: Route): Promise<void> {
  try {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const body = await response.json();
    const flags: Array<{ key: string }> = Array.isArray(body?.flags) ? body.flags : [];
    await route.fulfill({
      response,
      json: { ...body, flags: [...flags.filter((flag) => flag.key !== SPLASH_FLAG), SPLASH_OVERRIDE] },
    });
  } catch {
    // The page or context closed mid-request during teardown; nothing is left to answer.
  }
}

async function overrideSingleSplashFlag(route: Route): Promise<void> {
  if (new URL(route.request().url()).pathname.split('/').pop() !== SPLASH_FLAG) {
    await route.fallback();
    return;
  }
  await route.fulfill({ status: 200, json: SPLASH_OVERRIDE });
}

/**
 * `@grafana/plugin-e2e` turns the splash flag off with `page.route` on the fixture page only, so a
 * page from `context.newPage()` or a popup would show the "What's new" dialog. Page routes win over
 * context routes, so the fixture page keeps plugin-e2e's full override set.
 */
export async function suppressWhatsNewSplashForContext(context: BrowserContext): Promise<void> {
  await context.route(OFREP_BULK_PATTERN, overrideBulkSplashFlag);
  await context.route(OFREP_SINGLE_PATTERN, overrideSingleSplashFlag);
  context.on('page', (page) => {
    dismissWhatsNewOnInteraction(page).catch(() => undefined);
  });
}
