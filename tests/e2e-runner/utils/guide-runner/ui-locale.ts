import { existsSync, writeFileSync } from 'fs';

import type { Page } from '@playwright/test';

import { E2E_ENV } from '../../../../src/cli/e2e/e2e-runner-contract';
import { parseBcp47Tag } from '../../../../src/lib/guide-language';
import { settleWithin } from './execution';

const UI_LOCALE_TIMEOUT_MS = 1_000;
const UNKNOWN_UI_LOCALE = 'unknown';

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
  return (language.status === 'fulfilled' ? parseBcp47Tag(language.value) : null) ?? UNKNOWN_UI_LOCALE;
}

/**
 * Hands the UI locale to the CLI in a file, so a run that stops early still
 * reports it. A later `unknown` does not replace a locale that was read before.
 */
export async function recordUiLocale(page: Page, targetUrl: string): Promise<void> {
  const uiLocaleFile = process.env[E2E_ENV.UI_LOCALE_FILE];
  const uiLocale = uiLocaleFile && (await readUiLocale(page, targetUrl));
  if (!uiLocale || (uiLocale === UNKNOWN_UI_LOCALE && existsSync(uiLocaleFile))) {
    return;
  }
  writeFileSync(uiLocaleFile, uiLocale, 'utf-8');
}
