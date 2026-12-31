/** @jest-environment node */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { Page } from '@playwright/test';

import { E2E_ENV } from '../../../../src/cli/e2e/e2e-runner-contract';
import { readUiLocale, recordUiLocale } from './ui-locale';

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

  it('reads nothing when the page cannot be evaluated', async () => {
    const currentPage = page();
    currentPage.evaluate.mockRejectedValue(new Error('Execution context was destroyed'));

    await expect(read(currentPage)).resolves.toBeUndefined();
  });

  it('reads nothing when the page does not answer in time', async () => {
    const currentPage = page();
    currentPage.evaluate.mockImplementation(() => new Promise(() => undefined));

    await expect(read(currentPage)).resolves.toBeUndefined();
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

describe('recordUiLocale', () => {
  let tempRoot: string;
  let uiLocaleFile: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-ui-locale-'));
    uiLocaleFile = join(tempRoot, 'ui-locale.txt');
    process.env[E2E_ENV.UI_LOCALE_FILE] = uiLocaleFile;
  });

  afterEach(() => {
    delete process.env[E2E_ENV.UI_LOCALE_FILE];
    delete (global as { window?: unknown }).window;
    rmSync(tempRoot, { recursive: true, force: true });
  });

  const record = (language: unknown, overrides = {}) => {
    setBootData({ user: { language } });
    return recordUiLocale(page(overrides) as unknown as Page, targetUrl);
  };

  it('writes the locale, and keeps it when a later read says unknown', async () => {
    await record('ja-JP');
    await record(undefined);

    expect(readFileSync(uiLocaleFile, 'utf-8')).toBe('ja-JP');
  });

  it('replaces an unknown locale with one that is read later', async () => {
    await record(undefined);
    expect(readFileSync(uiLocaleFile, 'utf-8')).toBe('unknown');

    await record('ja-JP');
    expect(readFileSync(uiLocaleFile, 'utf-8')).toBe('ja-JP');
  });

  it('warns instead of throwing when the file cannot be written', async () => {
    process.env[E2E_ENV.UI_LOCALE_FILE] = join(tempRoot, 'missing', 'ui-locale.txt');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(record('ja-JP')).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not record the UI locale'));
    warn.mockRestore();
  });

  it('writes nothing when Grafana is not open', async () => {
    await record('ja-JP', { url: 'about:blank' });

    expect(existsSync(uiLocaleFile)).toBe(false);
  });
});
