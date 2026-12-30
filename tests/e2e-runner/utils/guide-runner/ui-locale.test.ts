/** @jest-environment node */

import type { Page } from '@playwright/test';

import { readUiLocale } from './ui-locale';

const targetUrl = 'http://localhost:3000/';

function page(overrides: { url?: string; closed?: boolean } = {}) {
  return {
    url: () => overrides.url ?? 'http://localhost:3000/dashboards',
    isClosed: () => overrides.closed ?? false,
    evaluate: jest.fn(async (read: () => unknown) => read()),
  };
}

function read(currentPage: ReturnType<typeof page>): Promise<string | undefined> {
  return readUiLocale(currentPage as unknown as Page, targetUrl);
}

function setBootData(grafanaBootData: unknown): void {
  Object.assign(global, { window: { grafanaBootData } });
}

describe('readUiLocale', () => {
  afterEach(() => {
    delete (global as { window?: unknown }).window;
  });

  it('reads the user language from the boot data', async () => {
    setBootData({ user: { language: 'ja-JP' } });

    await expect(read(page())).resolves.toBe('ja-JP');
  });

  it.each([
    ['there is no boot data', undefined],
    ['there is no user', {}],
    ['the language is empty', { user: { language: '' } }],
    ['the language is not a tag', { user: { language: 'not a tag' } }],
    ['the language is not text', { user: { language: 7 } }],
  ])('says unknown when %s', async (_name, bootData) => {
    setBootData(bootData);

    await expect(read(page())).resolves.toBe('unknown');
  });

  it('says unknown when the page cannot be evaluated', async () => {
    const currentPage = page();
    currentPage.evaluate.mockRejectedValue(new Error('Execution context was destroyed'));

    await expect(read(currentPage)).resolves.toBe('unknown');
  });

  it.each([
    ['a blank page', { url: 'about:blank' }],
    ['another origin', { url: 'https://login.example/' }],
    ['a closed page', { closed: true }],
  ])('reads nothing from %s', async (_name, overrides) => {
    setBootData({ user: { language: 'ja-JP' } });
    const currentPage = page(overrides);

    await expect(read(currentPage)).resolves.toBeUndefined();
    expect(currentPage.evaluate).not.toHaveBeenCalled();
  });
});
