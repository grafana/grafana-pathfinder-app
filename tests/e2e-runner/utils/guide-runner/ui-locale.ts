import type { Page } from '@playwright/test';

import { parseBcp47Tag } from '../../../../src/lib/guide-language';
import { settleWithin } from './execution';

const UI_LOCALE_TIMEOUT_MS = 1_000;

function isGrafanaOpen(page: Page, targetUrl: string): boolean {
  try {
    return !page.isClosed() && new URL(page.url()).origin === new URL(targetUrl).origin;
  } catch {
    return false;
  }
}

/**
 * Grafana's UI language, from the boot data the plugin itself reads. `unknown`
 * when Grafana is open and gives no language tag, undefined when it is not open.
 */
export async function readUiLocale(page: Page, targetUrl: string): Promise<string | undefined> {
  if (!isGrafanaOpen(page, targetUrl)) {
    return undefined;
  }
  const language = await settleWithin(
    page.evaluate(
      () => (window as { grafanaBootData?: { user?: { language?: unknown } } }).grafanaBootData?.user?.language
    ),
    UI_LOCALE_TIMEOUT_MS
  );
  return (language.status === 'fulfilled' ? parseBcp47Tag(language.value) : null) ?? 'unknown';
}
